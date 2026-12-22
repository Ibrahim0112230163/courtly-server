import { Router } from "express";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { authenticate, allow } from "./auth.js";
import { one } from "./db.js";
import { assert, slotSchema, slotStart, uuid, validateSlot } from "./lib.js";

const select = `SELECT b.*, b.play_date::text AS play_date, c.name AS court_name, c.sport, c.area, c.image,
  c.owner_id, u.name AS player_name, u.email AS player_email FROM bookings b
  JOIN courts c ON c.id=b.court_id JOIN users u ON u.id=b.player_id`;
export function bookingRoutes(db, payments) {
  const router = Router();
  router.use(authenticate(db));
  router.get("/", async (req, res) => {
    const scope =
      req.user.role === "admin"
        ? "true"
        : req.user.role === "owner"
          ? "c.owner_id=$1"
          : "b.player_id=$1";
    const { rows } = await db.query(
      `${select} WHERE ${scope} ${req.user.role === "player" ? "AND b.deleted_at IS NULL" : ""} ORDER BY b.created_at DESC LIMIT 500`,
      req.user.role === "admin" ? [] : [req.user.id],
    );
    res.json({ bookings: rows });
  });
  router.post("/", allow("player"), async (req, res) => {
    const { court_id, ...slot } = slotSchema
      .extend({ court_id: uuid })
      .parse(req.body);
    const booking = await db.transaction(async (tx) => {
      const court = await one(
        tx,
        `SELECT c.* FROM courts c JOIN users u ON u.id=c.owner_id WHERE c.id=$1 AND c.deleted_at IS NULL AND u.blocked=false FOR UPDATE OF c`,
        [court_id],
      );
      assert(court, 404, "Court not found.");
      validateSlot(court, slot.play_date, slot.hour);
      return one(
        tx,
        "INSERT INTO bookings(id,player_id,court_id,play_date,hour,amount,notes) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *",
        [
          randomUUID(),
          req.user.id,
          court_id,
          slot.play_date,
          slot.hour,
          court.price,
          slot.notes,
        ],
      );
    });
    res.status(201).json({ booking });
  });
  router.put("/:id", allow("player"), async (req, res) => {
    const slot = slotSchema.parse(req.body);
    const booking = await db.transaction(async (tx) => {
      const b = await one(
        tx,
        "SELECT * FROM bookings WHERE id=$1 AND player_id=$2 AND deleted_at IS NULL FOR UPDATE",
        [uuid.parse(req.params.id), req.user.id],
      );
      assert(b, 404, "Booking not found.");
      assert(
        b.status === "pending" &&
          !b.stripe_session_id &&
          !b.checkout_expires_at,
        409,
        "Only an unpaid booking without a checkout attempt can be rescheduled.",
      );
      assert(
        new Date(b.hold_until).getTime() > Date.now(),
        409,
        "This reservation has expired.",
      );
      const court = await one(
        tx,
        "SELECT * FROM courts WHERE id=$1 AND deleted_at IS NULL",
        [b.court_id],
      );
      assert(court, 404, "Court no longer available.");
      validateSlot(court, slot.play_date, slot.hour);
      return one(
        tx,
        "UPDATE bookings SET play_date=$2,hour=$3,notes=$4 WHERE id=$1 RETURNING *",
        [b.id, slot.play_date, slot.hour, slot.notes],
      );
    });
    res.json({ booking });
  });
  router.post("/:id/checkout", allow("player"), async (req, res) => {
    res.json({
      url: await payments.checkout(uuid.parse(req.params.id), req.user.id),
    });
  });
  router.post("/verify-payment", allow("player"), async (req, res) => {
    const { session_id } = z
      .object({ session_id: z.string().startsWith("cs_").max(300) })
      .parse(req.body);
    assert(payments.gateway, 503, "Stripe has not been configured.");
    const booking = await one(
      db,
      "SELECT id FROM bookings WHERE stripe_session_id=$1 AND player_id=$2",
      [session_id, req.user.id],
    );
    assert(booking, 404, "Payment not found.");
    await payments.fulfill(
      await payments.gateway.checkout.sessions.retrieve(session_id),
    );
    res.json({ ok: true });
  });
  router.patch("/:id/status", async (req, res) => {
    const { status } = z
      .object({ status: z.enum(["approved", "completed", "cancelled"]) })
      .strict()
      .parse(req.body);
    await db.transaction(async (tx) => {
      const b = await one(tx, `${select} WHERE b.id=$1 FOR UPDATE OF b`, [
        uuid.parse(req.params.id),
      ]);
      assert(b, 404, "Booking not found.");
      const player = req.user.role === "player" && b.player_id === req.user.id;
      const owner = req.user.role === "owner" && b.owner_id === req.user.id;
      const admin = req.user.role === "admin";
      assert(
        player || owner || admin,
        403,
        "This booking does not belong to you.",
      );
      if (status === "cancelled") {
        assert(
          ["pending", "paid", "approved"].includes(b.status),
          409,
          "This booking cannot be cancelled.",
        );
        if (player && b.payment_status === "paid") {
          assert(
            slotStart(b.play_date, b.hour).getTime() >
              Date.now() + 24 * 3600000,
            409,
            "Paid bookings can be cancelled at least 24 hours before play.",
          );
        }
        await payments.cancel(tx, b);
      } else if (status === "approved") {
        assert(owner, 403, "Only the court owner can approve bookings.");
        assert(
          b.status === "paid",
          409,
          "Payment must be verified before approval.",
        );
        await tx.query("UPDATE bookings SET status='approved' WHERE id=$1", [
          b.id,
        ]);
      } else {
        assert(owner, 403, "Only the court owner can complete bookings.");
        assert(b.status === "approved", 409, "Approve the booking first.");
        assert(
          slotStart(b.play_date, b.hour).getTime() + 3600000 <= Date.now(),
          409,
          "Complete the booking after the session ends.",
        );
        await tx.query("UPDATE bookings SET status='completed' WHERE id=$1", [
          b.id,
        ]);
      }
    });
    res.json({ ok: true });
  });
  router.delete("/:id", allow("player"), async (req, res) => {
    const deleted = await one(
      db,
      `UPDATE bookings SET deleted_at=now() WHERE id=$1 AND player_id=$2 AND status='cancelled' AND deleted_at IS NULL RETURNING id`,
      [uuid.parse(req.params.id), req.user.id],
    );
    assert(
      deleted,
      409,
      "Only your cancelled bookings can be removed from history.",
    );
    res.status(204).end();
  });
  return router;
}
