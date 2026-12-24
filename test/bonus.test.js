import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import sharp from "sharp";
import { randomUUID } from "node:crypto";

process.env.JWT_SECRET = "bonus-integration-secret-at-least-32-characters";
const { createDatabase, migrate, one } = await import("../src/db.js");
const { createApp } = await import("../src/app.js");
const { createPayments } = await import("../src/payments.js");
const { createEmailWorker } = await import("../src/notifications.js");
const { bookingCalendar } = await import("../src/documents.js");
const { config } = await import("../src/config.js");
let db,
  app,
  service,
  server,
  player,
  owner,
  stranger,
  otherOwner,
  admin,
  court,
  photo;
const date = new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10);
function send(agent, method, path, body = {}) {
  return agent[method](path)
    .set("Origin", config.frontendUrl)
    .set("Content-Type", "application/json")
    .send(body);
}
async function account(role) {
  const agent = request.agent(app);
  const response = await send(agent, "post", "/api/auth/register", {
    name: `Bonus ${role}`,
    email: `bonus-${randomUUID()}@example.com`,
    password: "BonusPassword123!",
  });
  assert.equal(response.status, 201, response.text);
  await db.query("UPDATE users SET role=$2 WHERE id=$1", [
    response.body.user.id,
    role,
  ]);
  return {
    agent,
    id: response.body.user.id,
    cookie: response.headers["set-cookie"][0].split(";")[0],
  };
}
const input = {
  name: "Bonus Tennis Club",
  sport: "Tennis",
  area: "Banani",
  address: "Road 10, Banani, Dhaka",
  description:
    "A welcoming tennis court with lighting for evening games and a friendly host.",
  price: 2700,
  image: "https://images.unsplash.com/photo-1554068865-24cecd4e34b8",
  amenities: ["Parking"],
  indoor: false,
  open_hour: 6,
  close_hour: 23,
};
async function book(hour) {
  const response = await send(player.agent, "post", "/api/bookings", {
    court_id: court.id,
    play_date: date,
    hour,
  });
  assert.equal(response.status, 201, response.text);
  return response.body.booking;
}
before(async () => {
  db = await createDatabase(process.env.TEST_DATABASE_URL, ":memory:");
  await migrate(db);
  const payments = createPayments(db, {
    refunds: { create: async () => ({ status: "succeeded" }) },
  });
  service = createApp(db, payments);
  app = service.app;
  player = await account("player");
  owner = await account("owner");
  stranger = await account("player");
  otherOwner = await account("owner");
  admin = await account("admin");
  const response = await send(owner.agent, "post", "/api/courts", input);
  assert.equal(response.status, 201, response.text);
  court = response.body.court;
});
after(async () => {
  service?.closeEvents();
  if (server) await new Promise((resolve) => server.close(resolve));
  await db?.close();
});

test("photos are owner-only, re-encoded, persisted, and cannot be claimed by another owner", async () => {
  const png = await sharp({
    create: { width: 1800, height: 900, channels: 3, background: "#146443" },
  })
    .png()
    .toBuffer();
  const upload = (agent, bytes = png, origin = config.frontendUrl) =>
    agent
      .post("/api/images")
      .set("Origin", origin)
      .set("Content-Type", "image/png")
      .send(bytes);
  assert.equal((await upload(request(app))).status, 401);
  assert.equal((await upload(player.agent)).status, 403);
  assert.equal(
    (await upload(owner.agent, png, "https://wrong.example")).status,
    403,
  );
  assert.equal(
    (await upload(owner.agent, Buffer.from("<svg onload='alert(1)'/>"))).status,
    400,
  );
  assert.equal(
    (await upload(owner.agent, Buffer.alloc(5 * 1048576 + 1))).status,
    413,
  );
  const result = await upload(owner.agent);
  assert.equal(result.status, 201, result.text);
  photo = result.body.image;
  const image = await request(app).get(photo);
  assert.equal(image.status, 200);
  assert.match(image.headers["content-type"], /image\/webp/);
  const metadata = await sharp(image.body).metadata();
  assert.equal(metadata.width, 1600);
  assert.equal(metadata.exif, undefined);
  assert.equal(
    (
      await send(otherOwner.agent, "post", "/api/courts", {
        ...input,
        image: photo,
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await send(owner.agent, "put", `/api/courts/${court.id}`, {
        ...input,
        image: photo,
      })
    ).status,
    200,
  );
  assert.equal((await send(owner.agent, "delete", photo)).status, 409);
  await migrate(db);
  assert.equal((await request(app).get(photo)).status, 200);
});

test("booking notifications are scoped, readable, and roll back with failed transactions", async () => {
  const booking = await book(8);
  const result = await player.agent.get("/api/notifications");
  assert.equal(result.status, 200);
  const notice = result.body.notifications.find(
    (n) => n.booking_id === booking.id,
  );
  assert.equal(notice.subject, "Reservation saved");
  assert.match(notice.body, /Payment: unpaid/);
  assert.equal(result.body.unread, 1);
  assert.equal(
    (await owner.agent.get("/api/notifications")).body.notifications[0]
      .booking_id,
    booking.id,
  );
  assert.equal((await stranger.agent.get("/api/notifications")).body.total, 0);
  assert.equal(
    (
      await send(
        stranger.agent,
        "patch",
        `/api/notifications/${notice.id}/read`,
      )
    ).status,
    404,
  );
  assert.equal(
    (await send(player.agent, "patch", `/api/notifications/${notice.id}/read`))
      .status,
    200,
  );
  assert.equal((await player.agent.get("/api/notifications")).body.unread, 0);
  const initial = await one(
    db,
    "SELECT count(*)::int AS total FROM notifications WHERE booking_id=$1",
    [booking.id],
  );
  await assert.rejects(
    db.transaction(async (tx) => {
      await tx.query(
        "UPDATE bookings SET notes='This must roll back' WHERE id=$1",
        [booking.id],
      );
      throw new Error("rollback fixture");
    }),
    /rollback fixture/,
  );
  assert.deepEqual(
    await one(
      db,
      "SELECT count(*)::int AS total FROM notifications WHERE booking_id=$1",
      [booking.id],
    ),
    initial,
  );
  assert.equal(
    (
      await send(player.agent, "put", `/api/bookings/${booking.id}`, {
        play_date: date,
        hour: 9,
        notes: "New time",
      })
    ).status,
    200,
  );
  const updated = (await player.agent.get("/api/notifications")).body
    .notifications[0];
  assert.equal(updated.subject, "Reservation updated");
  assert.match(updated.body, /09:00/);
});

test("receipts require verified payments and ownership; calendar requires approval and uses UTC", async () => {
  const booking = await book(10);
  assert.equal(
    (await player.agent.get(`/api/bookings/${booking.id}/receipt`)).status,
    409,
  );
  assert.equal(
    (await player.agent.get(`/api/bookings/${booking.id}/calendar`)).status,
    409,
  );
  const session = {
    id: `cs_test_${randomUUID()}`,
    mode: "payment",
    payment_status: "paid",
    livemode: false,
    metadata: { bookingId: booking.id },
    amount_total: 2700,
    currency: "usd",
    payment_intent: `pi_${randomUUID()}`,
  };
  await db.query("UPDATE bookings SET stripe_session_id=$2 WHERE id=$1", [
    booking.id,
    session.id,
  ]);
  await service.payments.fulfill(session);
  await service.payments.fulfill(session);
  const messages = await one(
    db,
    "SELECT count(*)::int AS total FROM notifications WHERE booking_id=$1 AND subject='Payment received'",
    [booking.id],
  );
  assert.equal(messages.total, 2); // one per recipient, despite duplicate fulfillment
  for (const agent of [player.agent, owner.agent, admin.agent]) {
    const receipt = await agent
      .get(`/api/bookings/${booking.id}/receipt`)
      .buffer(true)
      .parse((res, callback) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => callback(null, Buffer.concat(chunks)));
      });
    assert.equal(receipt.status, 200);
    assert.match(receipt.headers["content-type"], /application\/pdf/);
    assert.match(receipt.headers["content-disposition"], /attachment/);
    assert.equal(receipt.body.subarray(0, 5).toString(), "%PDF-");
  }
  assert.equal(
    (await stranger.agent.get(`/api/bookings/${booking.id}/receipt`)).status,
    404,
  );
  assert.equal(
    (await otherOwner.agent.get(`/api/bookings/${booking.id}/receipt`)).status,
    404,
  );
  assert.equal(
    (await request(app).get(`/api/bookings/${booking.id}/receipt`)).status,
    401,
  );
  assert.equal(
    (
      await send(owner.agent, "patch", `/api/bookings/${booking.id}/status`, {
        status: "approved",
      })
    ).status,
    200,
  );
  const calendar = await player.agent.get(
    `/api/bookings/${booking.id}/calendar`,
  );
  assert.equal(calendar.status, 200);
  assert.match(
    calendar.text,
    new RegExp(`DTSTART:${date.replaceAll("-", "")}T040000Z`),
  );
  assert.match(calendar.text, /TRIGGER:-PT1H/);
  assert.equal(
    (await stranger.agent.get(`/api/bookings/${booking.id}/calendar`)).status,
    404,
  );
  assert.equal(
    (
      await send(player.agent, "patch", `/api/bookings/${booking.id}/status`, {
        status: "cancelled",
      })
    ).status,
    200,
  );
  assert.equal(
    (await player.agent.get(`/api/bookings/${booking.id}/receipt`)).status,
    200,
  );
  assert.equal(
    (await player.agent.get(`/api/bookings/${booking.id}/calendar`)).status,
    409,
  );
  const refund = (await player.agent.get("/api/notifications")).body
    .notifications[0];
  assert.match(refund.body, /fully|full sandbox payment has been refunded/);
});

test("calendar escapes text and folds UTF-8 lines without allowing injected properties", () => {
  const ics = bookingCalendar({
    id: randomUUID(),
    play_date: date,
    hour: 8,
    court_name: "Tennis, club;\\\r\nATTENDEE:bad@example.com",
    address: "ঢাকা ".repeat(40),
  });
  assert.match(ics, /Tennis\\, club\\;/);
  assert.ok(!ics.includes("\r\nATTENDEE:"));
  for (const line of ics.split("\r\n"))
    assert.ok(Buffer.byteLength(line) <= 75);
  assert.ok(!ics.includes("\ufffd"));
});

test("email queue retries with an immutable payload and idempotency key, and respects opt-out", async () => {
  await db.query(
    "UPDATE notifications SET email_status='skipped' WHERE email_status='queued'",
  );
  const booking = await book(12);
  const jobs = (
    await db.query(
      "SELECT * FROM notifications WHERE booking_id=$1 ORDER BY id",
      [booking.id],
    )
  ).rows;
  const calls = [];
  const sendEmail = async (url, options) => {
    calls.push({ url, ...options });
    if (calls.length === 1) throw new Error("network fixture");
    return {
      ok: true,
      status: 200,
      json: async () => ({ id: `email-${calls.length}` }),
    };
  };
  await createEmailWorker(db, {
    key: "fixture",
    from: "Courtly <first@example.com>",
    send: sendEmail,
  })();
  assert.equal(
    (
      await one(db, "SELECT email_status FROM notifications WHERE id=$1", [
        jobs[0].id,
      ])
    ).email_status,
    "queued",
  );
  await db.query("UPDATE notifications SET next_attempt_at=now() WHERE id=$1", [
    jobs[0].id,
  ]);
  await createEmailWorker(db, {
    key: "fixture",
    from: "Courtly <changed@example.com>",
    send: sendEmail,
  })();
  assert.equal(
    calls[0].headers["Idempotency-Key"],
    calls.at(-1).headers["Idempotency-Key"],
  );
  assert.equal(calls[0].body, calls.at(-1).body);
  assert.equal(
    (
      await one(db, "SELECT email_status FROM notifications WHERE id=$1", [
        jobs[0].id,
      ])
    ).email_status,
    "sent",
  );
  assert.equal(
    (
      await send(player.agent, "patch", "/api/notifications/preferences", {
        email: false,
      })
    ).status,
    200,
  );
  const optedOut = await book(13);
  const playerJob = await one(
    db,
    "SELECT email_status FROM notifications WHERE booking_id=$1 AND user_id=$2",
    [optedOut.id, player.id],
  );
  assert.equal(playerJob.email_status, "skipped");
  const ownerJob = await one(
    db,
    "SELECT id FROM notifications WHERE booking_id=$1 AND user_id=$2",
    [optedOut.id, owner.id],
  );
  await db.query(
    "UPDATE notifications SET first_attempt_at=now()-interval '25 hours',attempts=1 WHERE id=$1",
    [ownerJob.id],
  );
  const previousCalls = calls.length;
  await createEmailWorker(db, {
    key: "fixture",
    from: "Courtly <first@example.com>",
    send: sendEmail,
  })();
  assert.equal(calls.length, previousCalls);
  assert.equal(
    (
      await one(db, "SELECT email_status FROM notifications WHERE id=$1", [
        ownerJob.id,
      ])
    ).email_status,
    "failed",
  );
});

test("notification history is paginated and unread counts cover every page", async () => {
  const b = await book(14);
  for (let i = 0; i < 22; i++)
    await db.query("UPDATE bookings SET notes=$2 WHERE id=$1", [
      b.id,
      `Update ${i}`,
    ]);
  const first = (await player.agent.get("/api/notifications?page=1")).body;
  const second = (await player.agent.get("/api/notifications?page=2")).body;
  assert.equal(first.notifications.length, 20);
  assert.ok(second.notifications.length > 0);
  assert.equal(first.total, second.total);
  assert.ok(first.unread > 20);
  assert.ok(
    !first.notifications.some((n) =>
      second.notifications.some((other) => other.id === n.id),
    ),
  );
});

test("live stream sends invalidations, catches background changes, and closes revoked sessions", async () => {
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const controller = new AbortController();
  const response = await fetch(`${base}/api/events`, {
    headers: { Cookie: player.cookie },
    signal: controller.signal,
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /text\/event-stream/);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  async function until(text) {
    const timeout = setTimeout(() => controller.abort(), 8000);
    try {
      while (!buffer.includes(text)) {
        const next = await reader.read();
        assert.ok(!next.done, `stream ended before ${text}`);
        buffer += decoder.decode(next.value);
      }
      const result = buffer;
      buffer = "";
      return result;
    } finally {
      clearTimeout(timeout);
    }
  }
  try {
    const first = await until("event: changed");
    assert.match(first, /notifications/);
    assert.ok(!first.includes("@example.com"));
    await db.query("UPDATE courts SET name='Live updated court' WHERE id=$1", [
      court.id,
    ]);
    assert.match(await until("event: changed"), /slots/);
    await db.query(
      "UPDATE users SET blocked=true,session_version=session_version+1 WHERE id=$1",
      [player.id],
    );
    assert.match(await until("event: session-ended"), /session-ended/);
    assert.equal((await player.agent.get("/api/events")).status, 401);
  } finally {
    controller.abort();
    await reader.cancel().catch(() => {});
  }
});
