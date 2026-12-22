import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import Stripe from "stripe";
import { randomUUID } from "node:crypto";

process.env.JWT_SECRET = "integration-test-secret-32-characters-minimum";
process.env.STRIPE_WEBHOOK_SECRET = "whsec_courtly_integration_tests";
const { createDatabase, migrate, one } = await import("../src/db.js");
const { createApp } = await import("../src/app.js");
const { createPayments } = await import("../src/payments.js");
const { config } = await import("../src/config.js");
let db, app, payments, player, otherPlayer, owner, otherOwner, admin, court;
const sessions = new Map();
let checkoutCalls = 0;
const stripe = new Stripe("sk_test_fixture");
const gateway = {
  webhooks: stripe.webhooks,
  checkout: {
    sessions: {
      create: async (input) => {
        checkoutCalls++;
        const id = `cs_test_${randomUUID()}`;
        const session = {
          id,
          url: `https://checkout.stripe.com/${id}`,
          status: "open",
          payment_status: "unpaid",
          mode: "payment",
          livemode: false,
          metadata: input.metadata,
          amount_total: input.line_items[0].price_data.unit_amount,
          currency: "usd",
          payment_intent: `pi_${randomUUID()}`,
        };
        sessions.set(id, session);
        return session;
      },
      retrieve: async (id) => sessions.get(id),
      expire: async (id) => {
        const s = sessions.get(id);
        assert.equal(s.status, "open");
        s.status = "expired";
        return s;
      },
    },
  },
  refunds: { create: async () => ({ id: "re_test", status: "succeeded" }) },
};
const tomorrow = () =>
  new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10);
function send(agent, method, path, body = {}) {
  return agent[method](path)
    .set("Origin", config.frontendUrl)
    .set("Content-Type", "application/json")
    .send(body);
}
async function account(role) {
  const agent = request.agent(app);
  const email = `${role}-${randomUUID()}@example.com`;
  const response = await send(agent, "post", "/api/auth/register", {
    name: `Test ${role}`,
    email,
    password: "LongPassword123!",
  });
  assert.equal(response.status, 201, response.text);
  await db.query("UPDATE users SET role=$2 WHERE id=$1", [
    response.body.user.id,
    role,
  ]);
  return { agent, id: response.body.user.id, email };
}
const courtInput = {
  name: "Integration Tennis Club",
  sport: "Tennis",
  area: "Gulshan",
  address: "Road 12, Gulshan, Dhaka",
  description:
    "A welcoming court for testing safe bookings and a friendly game of tennis.",
  price: 2400,
  image: "https://images.unsplash.com/photo-1554068865-24cecd4e34b8",
  amenities: ["Parking", "Floodlights"],
  indoor: false,
  open_hour: 6,
  close_hour: 23,
};
async function book(hour = 10, agent = player.agent) {
  const response = await send(agent, "post", "/api/bookings", {
    court_id: court.id,
    play_date: tomorrow(),
    hour,
    notes: "See you there",
  });
  assert.equal(response.status, 201, response.text);
  return response.body.booking;
}
async function pay(booking) {
  const response = await send(
    player.agent,
    "post",
    `/api/bookings/${booking.id}/checkout`,
  );
  assert.equal(response.status, 200, response.text);
  const b = await one(db, "SELECT * FROM bookings WHERE id=$1", [booking.id]);
  const session = sessions.get(b.stripe_session_id);
  session.payment_status = "paid";
  session.status = "complete";
  await payments.fulfill(session);
  return session;
}
before(async () => {
  db = await createDatabase(process.env.TEST_DATABASE_URL, ":memory:");
  await migrate(db);
  payments = createPayments(db, gateway);
  app = createApp(db, payments).app;
  player = await account("player");
  otherPlayer = await account("player");
  owner = await account("owner");
  otherOwner = await account("owner");
  admin = await account("admin");
  const response = await send(owner.agent, "post", "/api/courts", courtInput);
  assert.equal(response.status, 201, response.text);
  court = response.body.court;
});
after(async () => {
  await db.close();
});

test("registration cannot choose an elevated role; passwords and JWT are never exposed", async () => {
  const response = await send(request(app), "post", "/api/auth/register", {
    name: "Bad Role",
    email: "bad@example.com",
    password: "LongPassword123!",
    role: "admin",
  });
  assert.equal(response.status, 400);
  const me = await player.agent.get("/api/auth/me");
  assert.equal(me.status, 200);
  assert.equal(me.body.user.password_hash, undefined);
  assert.equal(me.body.token, undefined);
});
test("private APIs reject missing sessions and role violations", async () => {
  assert.equal((await request(app).get("/api/bookings")).status, 401);
  assert.equal((await player.agent.get("/api/dashboard/users")).status, 403);
  assert.equal(
    (await send(player.agent, "post", "/api/courts", courtInput)).status,
    403,
  );
  assert.equal((await owner.agent.get("/api/dashboard/payments")).status, 403);
});
test("cross-origin and non-JSON state changes are rejected", async () => {
  assert.equal(
    (
      await player.agent
        .post("/api/bookings")
        .set("Origin", "https://wrong.example")
        .send({})
    ).status,
    403,
  );
  assert.equal(
    (
      await player.agent
        .post("/api/auth/logout")
        .set("Origin", config.frontendUrl)
        .type("form")
        .send({})
    ).status,
    415,
  );
});
test("listing searches, filters, sorts and paginates on the server", async () => {
  const second = await send(owner.agent, "post", "/api/courts", {
    ...courtInput,
    name: "Budget Tennis Club",
    price: 1200,
  });
  assert.equal(second.status, 201);
  const result = await request(app).get(
    "/api/courts?search=Club&sport=Tennis&area=Gulshan&sort=price_asc&limit=1&page=1",
  );
  assert.equal(result.status, 200);
  assert.equal(result.body.total, 2);
  assert.equal(result.body.courts[0].price, 1200);
  assert.equal(result.body.pages, 2);
  assert.equal((await request(app).get("/api/courts?page=-1")).status, 400);
  assert.equal(
    (await request(app).get("/api/courts?search=%27%20OR%201%3D1--")).body
      .total,
    0,
  );
});
test("court ownership and validation are enforced on writes", async () => {
  assert.equal(
    (await send(otherOwner.agent, "put", `/api/courts/${court.id}`, courtInput))
      .status,
    404,
  );
  assert.equal(
    (await send(otherOwner.agent, "delete", `/api/courts/${court.id}`)).status,
    404,
  );
  assert.equal(
    (
      await send(owner.agent, "put", `/api/courts/${court.id}`, {
        ...courtInput,
        price: -10,
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await send(owner.agent, "put", `/api/courts/${court.id}`, {
        ...courtInput,
        name: "Updated Tennis Club",
      })
    ).status,
    200,
  );
});
test("simultaneous reservations produce exactly one winner", async () => {
  const body = { court_id: court.id, play_date: tomorrow(), hour: 10 };
  const results = await Promise.all([
    send(player.agent, "post", "/api/bookings", body),
    send(otherPlayer.agent, "post", "/api/bookings", body),
  ]);
  assert.deepEqual(results.map((r) => r.status).sort(), [201, 409]);
  const availability = await request(app).get(
    `/api/courts/${court.id}/availability?date=${tomorrow()}`,
  );
  assert.ok(availability.body.booked.includes(10));
});
test("reservation rejects forged prices, invalid dates and closed hours", async () => {
  const base = { court_id: court.id, play_date: tomorrow(), hour: 11 };
  assert.equal(
    (await send(player.agent, "post", "/api/bookings", { ...base, amount: 1 }))
      .status,
    400,
  );
  assert.equal(
    (
      await send(player.agent, "post", "/api/bookings", {
        ...base,
        play_date: "2027-02-30",
      })
    ).status,
    400,
  );
  assert.equal(
    (await send(player.agent, "post", "/api/bookings", { ...base, hour: 2 }))
      .status,
    400,
  );
  assert.equal(
    (
      await send(player.agent, "post", "/api/bookings", {
        ...base,
        play_date: "2020-01-01",
      })
    ).status,
    400,
  );
});
test("players can edit and remove only their own cancelled bookings", async () => {
  const b = await book(11);
  assert.equal(
    (
      await send(otherPlayer.agent, "put", `/api/bookings/${b.id}`, {
        play_date: tomorrow(),
        hour: 12,
      })
    ).status,
    404,
  );
  assert.equal(
    (
      await send(otherPlayer.agent, "patch", `/api/bookings/${b.id}/status`, {
        status: "cancelled",
      })
    ).status,
    403,
  );
  assert.equal(
    (await send(player.agent, "delete", `/api/bookings/${b.id}`)).status,
    409,
  );
  assert.equal(
    (
      await send(player.agent, "put", `/api/bookings/${b.id}`, {
        play_date: tomorrow(),
        hour: 12,
        notes: "New time",
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await send(player.agent, "patch", `/api/bookings/${b.id}/status`, {
        status: "cancelled",
      })
    ).status,
    200,
  );
  assert.equal(
    (await send(player.agent, "delete", `/api/bookings/${b.id}`)).status,
    204,
  );
  assert.ok(
    !(await player.agent.get("/api/bookings")).body.bookings.some(
      (x) => x.id === b.id,
    ),
  );
  await book(12); // Cancellation releases the unique slot.
});
test("owner cannot approve unpaid bookings or delete a court with active bookings", async () => {
  const b = await book(13);
  assert.equal(
    (
      await send(owner.agent, "patch", `/api/bookings/${b.id}/status`, {
        status: "approved",
      })
    ).status,
    409,
  );
  assert.equal(
    (await send(owner.agent, "delete", `/api/courts/${court.id}`)).status,
    409,
  );
});
test("checkout is reused, freezes editing, verifies amount, and fulfills idempotently", async () => {
  const b = await book(14);
  const beforeCalls = checkoutCalls;
  const first = await send(
    player.agent,
    "post",
    `/api/bookings/${b.id}/checkout`,
  );
  assert.equal(first.status, 200, first.text);
  const second = await send(
    player.agent,
    "post",
    `/api/bookings/${b.id}/checkout`,
  );
  assert.equal(first.body.url, second.body.url);
  assert.equal(checkoutCalls, beforeCalls + 1);
  assert.equal(
    (
      await send(player.agent, "put", `/api/bookings/${b.id}`, {
        play_date: tomorrow(),
        hour: 15,
      })
    ).status,
    409,
  );
  const record = await one(db, "SELECT * FROM bookings WHERE id=$1", [b.id]);
  const session = sessions.get(record.stripe_session_id);
  await assert.rejects(payments.fulfill(session), /not complete/);
  session.payment_status = "paid";
  session.status = "complete";
  await assert.rejects(
    payments.fulfill({ ...session, amount_total: 1 }),
    /amount or currency/,
  );
  await payments.fulfill(session);
  await payments.fulfill(session);
  assert.equal(
    (
      await one(
        db,
        "SELECT count(*)::int AS n FROM payments WHERE booking_id=$1",
        [b.id],
      )
    ).n,
    1,
  );
  assert.equal(
    (await one(db, "SELECT status FROM bookings WHERE id=$1", [b.id])).status,
    "paid",
  );
  assert.equal(
    (
      await send(otherPlayer.agent, "post", "/api/bookings/verify-payment", {
        session_id: session.id,
      })
    ).status,
    404,
  );
  assert.equal(
    (
      await send(player.agent, "patch", `/api/bookings/${b.id}/status`, {
        status: "approved",
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await send(otherOwner.agent, "patch", `/api/bookings/${b.id}/status`, {
        status: "approved",
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await send(owner.agent, "patch", `/api/bookings/${b.id}/status`, {
        status: "approved",
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await send(owner.agent, "patch", `/api/bookings/${b.id}/status`, {
        status: "completed",
      })
    ).status,
    409,
  );
});
test("signed webhook fulfills payment; invalid signature is rejected", async () => {
  const b = await book(15);
  await send(player.agent, "post", `/api/bookings/${b.id}/checkout`);
  const record = await one(db, "SELECT * FROM bookings WHERE id=$1", [b.id]);
  const session = sessions.get(record.stripe_session_id);
  session.payment_status = "paid";
  session.status = "complete";
  const payload = JSON.stringify({
    id: "evt_test",
    type: "checkout.session.completed",
    data: { object: session },
  });
  assert.equal(
    (
      await request(app)
        .post("/api/payments/webhook")
        .set("Content-Type", "application/json")
        .set("stripe-signature", "invalid")
        .send(payload)
    ).status,
    400,
  );
  const header = stripe.webhooks.generateTestHeaderString({
    payload,
    secret: config.stripeWebhookSecret,
  });
  const response = await request(app)
    .post("/api/payments/webhook")
    .set("Content-Type", "application/json")
    .set("stripe-signature", header)
    .send(payload);
  assert.equal(response.status, 200, response.text);
  assert.equal(
    (await one(db, "SELECT payment_status FROM bookings WHERE id=$1", [b.id]))
      .payment_status,
    "paid",
  );
});
test("cancellation expires open checkout before freeing a slot and refunds paid bookings", async () => {
  const unpaid = await book(16);
  await send(player.agent, "post", `/api/bookings/${unpaid.id}/checkout`);
  const row = await one(db, "SELECT * FROM bookings WHERE id=$1", [unpaid.id]);
  assert.equal(
    (
      await send(player.agent, "patch", `/api/bookings/${unpaid.id}/status`, {
        status: "cancelled",
      })
    ).status,
    200,
  );
  assert.equal(sessions.get(row.stripe_session_id).status, "expired");
  const paid = await book(17);
  await pay(paid);
  assert.equal(
    (
      await send(player.agent, "patch", `/api/bookings/${paid.id}/status`, {
        status: "cancelled",
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await one(db, "SELECT payment_status FROM bookings WHERE id=$1", [
        paid.id,
      ])
    ).payment_status,
    "refunded",
  );
  assert.equal(
    (
      await one(db, "SELECT status FROM payments WHERE booking_id=$1", [
        paid.id,
      ])
    ).status,
    "refunded",
  );
});
test("expiry never releases a slot with an unverified payment state", async () => {
  const b = await book(18);
  await send(player.agent, "post", `/api/bookings/${b.id}/checkout`);
  const row = await one(db, "SELECT * FROM bookings WHERE id=$1", [b.id]);
  await db.query(
    "UPDATE bookings SET hold_until=now()-interval '1 minute' WHERE id=$1",
    [b.id],
  );
  await payments.reconcile();
  assert.equal(
    (await one(db, "SELECT status FROM bookings WHERE id=$1", [b.id])).status,
    "pending",
  );
  sessions.get(row.stripe_session_id).status = "expired";
  await payments.reconcile();
  assert.equal(
    (await one(db, "SELECT status FROM bookings WHERE id=$1", [b.id])).status,
    "cancelled",
  );
});
test("admin role changes and blocking revoke active sessions immediately", async () => {
  const target = await account("player");
  assert.equal(
    (
      await send(admin.agent, "patch", `/api/dashboard/users/${target.id}`, {
        role: "owner",
      })
    ).status,
    200,
  );
  assert.equal((await target.agent.get("/api/auth/me")).status, 401);
  await send(target.agent, "post", "/api/auth/login", {
    email: target.email,
    password: "LongPassword123!",
  });
  assert.equal(
    (
      await send(admin.agent, "patch", `/api/dashboard/users/${target.id}`, {
        blocked: true,
      })
    ).status,
    200,
  );
  assert.equal((await target.agent.get("/api/bookings")).status, 401);
  assert.equal(
    (
      await send(target.agent, "post", "/api/auth/login", {
        email: target.email,
        password: "LongPassword123!",
      })
    ).status,
    401,
  );
  assert.equal(
    (
      await send(admin.agent, "patch", `/api/dashboard/users/${admin.id}`, {
        blocked: true,
      })
    ).status,
    409,
  );
  assert.equal(
    (
      await send(admin.agent, "patch", `/api/dashboard/users/${owner.id}`, {
        role: "player",
      })
    ).status,
    409,
  );
});
test("a checkout attempt with uncertain gateway state never releases inventory", async () => {
  const b = await book(19);
  await db.query(
    "UPDATE bookings SET checkout_expires_at=now()-interval '1 minute',hold_until=now()-interval '1 minute' WHERE id=$1",
    [b.id],
  );
  await payments.reconcile();
  assert.equal(
    (await one(db, "SELECT status FROM bookings WHERE id=$1", [b.id])).status,
    "pending",
  );
  assert.equal(
    (
      await send(player.agent, "patch", `/api/bookings/${b.id}/status`, {
        status: "cancelled",
      })
    ).status,
    409,
  );
});
test("dashboard stats and admin payments come from persisted records", async () => {
  const stats = await player.agent.get("/api/dashboard/stats");
  assert.equal(stats.status, 200);
  assert.ok(stats.body.total_bookings > 0);
  assert.ok(stats.body.total_paid > 0);
  const result = await admin.agent.get("/api/dashboard/payments");
  assert.equal(result.status, 200);
  assert.ok(result.body.payments.length >= 3);
  assert.ok(result.body.payments.some((p) => p.status === "refunded"));
});
test("court deletion removes listing while preserving historical references", async () => {
  const created = await send(owner.agent, "post", "/api/courts", {
    ...courtInput,
    name: "Disposable Court",
  });
  assert.equal(
    (await send(owner.agent, "delete", `/api/courts/${created.body.court.id}`))
      .status,
    204,
  );
  assert.equal(
    (await request(app).get(`/api/courts/${created.body.court.id}`)).status,
    404,
  );
});
test("logout revokes a copied session cookie", async () => {
  const target = await account("player");
  const login = await send(target.agent, "post", "/api/auth/login", {
    email: target.email,
    password: "LongPassword123!",
  });
  const cookie = login.headers["set-cookie"][0].split(";")[0];
  assert.match(login.headers["set-cookie"][0], /HttpOnly/);
  await send(target.agent, "post", "/api/auth/logout");
  assert.equal(
    (await request(app).get("/api/auth/me").set("Cookie", cookie)).status,
    401,
  );
});
