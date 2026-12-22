import Stripe from "stripe";
import { randomUUID } from "node:crypto";
import { config } from "./config.js";
import { one } from "./db.js";
import { assert } from "./lib.js";

export function createPayments(
  db,
  gateway = config.stripeKey
    ? new Stripe(config.stripeKey, { timeout: 15000, maxNetworkRetries: 1 })
    : null,
) {
  // Called only with a server-retrieved session or a signature-verified event.
  async function fulfill(session) {
    assert(
      session.mode === "payment" && session.payment_status === "paid",
      409,
      "Payment is not complete yet.",
    );
    assert(
      session.livemode === false,
      400,
      "Only sandbox payments are supported.",
    );
    await db.transaction(async (tx) => {
      const booking = await one(
        tx,
        "SELECT * FROM bookings WHERE id=$1 FOR UPDATE",
        [session.metadata?.bookingId],
      );
      assert(
        booking && booking.stripe_session_id === session.id,
        400,
        "Payment does not match a booking.",
      );
      assert(
        session.amount_total === booking.amount && session.currency === "usd",
        400,
        "Payment amount or currency does not match.",
      );
      assert(
        booking.status !== "cancelled",
        409,
        "This booking has been cancelled.",
      );
      if (booking.payment_status !== "unpaid") return;
      await tx.query(
        `INSERT INTO payments(id,booking_id,stripe_session_id,stripe_payment_intent,amount,status)
        VALUES($1,$2,$3,$4,$5,'paid') ON CONFLICT(stripe_session_id) DO NOTHING`,
        [
          randomUUID(),
          booking.id,
          session.id,
          typeof session.payment_intent === "string"
            ? session.payment_intent
            : session.payment_intent?.id,
          booking.amount,
        ],
      );
      await tx.query(
        "UPDATE bookings SET status='paid',payment_status='paid' WHERE id=$1",
        [booking.id],
      );
    });
  }
  async function expire(session) {
    // Expiry is established by Stripe, never just the local clock.
    if (session.status !== "expired") return;
    await db.query(
      `UPDATE bookings SET status='cancelled' WHERE stripe_session_id=$1 AND status='pending' AND payment_status='unpaid'`,
      [session.id],
    );
  }
  async function reconcile() {
    await db.query(
      `UPDATE bookings SET status='cancelled' WHERE status='pending' AND stripe_session_id IS NULL AND checkout_expires_at IS NULL AND hold_until<now()`,
    );
    if (!gateway) return;
    const { rows } = await db.query(
      `SELECT stripe_session_id FROM bookings WHERE status='pending' AND stripe_session_id IS NOT NULL AND hold_until<now() LIMIT 50`,
    );
    for (const row of rows) {
      const session = await gateway.checkout.sessions.retrieve(
        row.stripe_session_id,
      );
      if (session.payment_status === "paid") await fulfill(session);
      else await expire(session);
    }
  }
  async function checkout(id, userId) {
    assert(
      gateway && config.stripeWebhookSecret,
      503,
      "Payments need a Stripe test key and webhook secret. Your booking is saved; payment is not complete.",
    );
    // Commit a stable attempt before contacting Stripe. A process crash after
    // Stripe succeeds must never make the slot look safe to release.
    await db.transaction(async (tx) => {
      const b = await one(
        tx,
        "SELECT * FROM bookings WHERE id=$1 AND player_id=$2 FOR UPDATE",
        [id, userId],
      );
      assert(b, 404, "Booking not found.");
      assert(b.status === "pending", 409, "Only pending bookings can be paid.");
      assert(
        new Date(b.hold_until).getTime() > Date.now(),
        409,
        "This reservation has expired. Book another slot.",
      );
      if (!b.checkout_expires_at && !b.stripe_session_id) {
        await tx.query(
          "UPDATE bookings SET checkout_expires_at=date_trunc('second',now())+interval '31 minutes',hold_until=now()+interval '36 minutes' WHERE id=$1",
          [id],
        );
      }
    });
    return db.transaction(async (tx) => {
      const b = await one(
        tx,
        `SELECT b.*, b.play_date::text AS play_date, c.name FROM bookings b JOIN courts c ON c.id=b.court_id WHERE b.id=$1 AND b.player_id=$2 FOR UPDATE OF b`,
        [id, userId],
      );
      assert(b, 404, "Booking not found.");
      assert(b.status === "pending", 409, "Only pending bookings can be paid.");
      assert(
        new Date(b.hold_until).getTime() > Date.now(),
        409,
        "This reservation has expired. Book another slot.",
      );
      if (b.stripe_session_id) {
        const existing = await gateway.checkout.sessions.retrieve(
          b.stripe_session_id,
        );
        assert(
          existing.status === "open" && existing.url,
          409,
          "Checkout is closed. Refresh your booking history.",
        );
        return existing.url;
      }
      // Keep the row locked through session creation to serialize pay/cancel clicks.
      // The key makes a retry safe if the process loses its DB transaction afterward.
      const session = await gateway.checkout.sessions.create(
        {
          mode: "payment",
          payment_method_types: ["card"],
          line_items: [
            {
              price_data: {
                currency: "usd",
                unit_amount: b.amount,
                product_data: {
                  name: `${b.name} · ${String(b.play_date).slice(0, 10)} · ${b.hour}:00 (Dhaka)`,
                },
              },
              quantity: 1,
            },
          ],
          metadata: { bookingId: b.id },
          success_url: `${config.frontendUrl}/dashboard/player?session_id={CHECKOUT_SESSION_ID}`,
          cancel_url: `${config.frontendUrl}/dashboard/player?checkout=cancelled`,
          expires_at: Math.floor(
            new Date(b.checkout_expires_at).getTime() / 1000,
          ),
        },
        { idempotencyKey: `checkout-${b.id}` },
      );
      await tx.query(
        "UPDATE bookings SET stripe_session_id=$2,hold_until=now()+interval '35 minutes' WHERE id=$1",
        [b.id, session.id],
      );
      return session.url;
    });
  }
  async function cancel(tx, b) {
    assert(
      !b.checkout_expires_at || b.stripe_session_id,
      409,
      "A checkout attempt needs reconciliation. Retry Pay first, or contact the administrator.",
    );
    if (b.stripe_session_id && b.payment_status === "unpaid") {
      assert(gateway, 503, "Payment service is unavailable. Please retry.");
      const session = await gateway.checkout.sessions.retrieve(
        b.stripe_session_id,
      );
      assert(
        session.payment_status !== "paid",
        409,
        "Payment has completed. Refresh to see your paid booking.",
      );
      if (session.status === "open")
        await gateway.checkout.sessions.expire(session.id);
      else
        assert(
          session.status === "expired",
          409,
          "Checkout is being processed. Please retry shortly.",
        );
    }
    if (b.payment_status === "paid") {
      assert(gateway, 503, "Payment service is unavailable. Please retry.");
      const payment = await one(
        tx,
        "SELECT * FROM payments WHERE booking_id=$1",
        [b.id],
      );
      assert(
        payment?.stripe_payment_intent,
        409,
        "Payment record is unavailable for a refund.",
      );
      const refund = await gateway.refunds.create(
        { payment_intent: payment.stripe_payment_intent },
        { idempotencyKey: `refund-${b.id}` },
      );
      assert(
        refund.status === "succeeded",
        409,
        "Refund is pending. Please retry cancellation shortly.",
      );
      await tx.query(
        "UPDATE payments SET status='refunded' WHERE booking_id=$1",
        [b.id],
      );
    }
    await tx.query(
      "UPDATE bookings SET status='cancelled',payment_status=CASE WHEN payment_status='paid' THEN 'refunded' ELSE payment_status END WHERE id=$1",
      [b.id],
    );
  }
  async function webhook(req, res) {
    assert(
      gateway && config.stripeWebhookSecret,
      503,
      "Stripe webhook is not configured.",
    );
    let event;
    try {
      event = gateway.webhooks.constructEvent(
        req.body,
        req.headers["stripe-signature"],
        config.stripeWebhookSecret,
      );
    } catch {
      return res.status(400).json({ message: "Invalid webhook signature." });
    }
    if (event.type === "checkout.session.completed")
      await fulfill(event.data.object);
    if (event.type === "checkout.session.expired")
      await expire(event.data.object);
    res.json({ received: true });
  }
  return { gateway, fulfill, reconcile, checkout, cancel, webhook };
}
