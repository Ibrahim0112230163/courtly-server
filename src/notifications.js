import { Router } from "express";
import { z } from "zod";
import { authenticate } from "./auth.js";
import { one } from "./db.js";
import { config } from "./config.js";
import { assert } from "./lib.js";

export function notificationRoutes(db) {
  const router = Router();
  router.use(authenticate(db));
  router.get("/", async (req, res) => {
    const page = z.coerce
      .number()
      .int()
      .min(1)
      .max(10000)
      .default(1)
      .parse(req.query.page);
    const { rows } = await db.query(
      `SELECT id::text,booking_id,subject,body,read_at,created_at,email_status
       FROM notifications WHERE user_id=$1 ORDER BY notifications.id DESC LIMIT 20 OFFSET $2`,
      [req.user.id, (page - 1) * 20],
    );
    const counts = await one(
      db,
      `SELECT count(*)::int AS total,count(*) FILTER(WHERE read_at IS NULL)::int AS unread
       FROM notifications WHERE user_id=$1`,
      [req.user.id],
    );
    res.json({
      notifications: rows,
      ...counts,
      page,
      emailEnabled: Boolean(config.resendKey && config.emailFrom),
      emailPreference: req.user.email_notifications,
    });
  });
  router.patch("/preferences", async (req, res) => {
    const { email } = z.object({ email: z.boolean() }).strict().parse(req.body);
    await db.transaction(async (tx) => {
      await tx.query("UPDATE users SET email_notifications=$2 WHERE id=$1", [
        req.user.id,
        email,
      ]);
      if (!email)
        await tx.query(
          "UPDATE notifications SET email_status='skipped' WHERE user_id=$1 AND email_status='queued'",
          [req.user.id],
        );
    });
    res.json({ ok: true });
  });
  router.patch("/:id/read", async (req, res) => {
    const id = z
      .string()
      .regex(/^\d{1,19}$/)
      .parse(req.params.id);
    const row = await one(
      db,
      "UPDATE notifications SET read_at=coalesce(read_at,now()) WHERE id=$1 AND user_id=$2 RETURNING id",
      [id, req.user.id],
    );
    assert(row, 404, "Notification not found.");
    await db.query("SELECT courtly_bump($1)", [`user:${req.user.id}`]);
    res.json({ ok: true });
  });
  return router;
}

// Durable outbox: a short DB claim, then network I/O outside the transaction.
// A lease permits recovery after crashes. The provider deduplicates retries.
export function createEmailWorker(
  db,
  { key = config.resendKey, from = config.emailFrom, send = fetch } = {},
) {
  let running = false;
  return async function deliver() {
    if (running || !key || !from) return;
    running = true;
    try {
      for (let i = 0; i < 10; i++) {
        const job = await db.transaction(async (tx) => {
          const row = await one(
            tx,
            `SELECT n.*,u.email_notifications,u.blocked FROM notifications n
             JOIN users u ON u.id=n.user_id
             WHERE n.email_status='queued' AND n.next_attempt_at<=now()
             ORDER BY n.id FOR UPDATE OF n SKIP LOCKED LIMIT 1`,
          );
          if (!row) return null;
          if (
            !row.email_notifications ||
            row.blocked ||
            row.recipient.endsWith(".local")
          ) {
            await tx.query(
              "UPDATE notifications SET email_status='skipped' WHERE id=$1",
              [row.id],
            );
            return { skipped: true };
          }
          // Never resend an uncertain attempt after the provider's 24h window.
          if (
            row.attempts >= 5 ||
            (row.first_attempt_at &&
              Date.now() - new Date(row.first_attempt_at).getTime() >
                23 * 3600000)
          ) {
            await tx.query(
              "UPDATE notifications SET email_status='failed',last_error='Retry window exhausted; reconcile with provider.' WHERE id=$1",
              [row.id],
            );
            return { skipped: true };
          }
          const payload = row.email_payload || {
            from,
            to: [row.recipient],
            subject: `Courtly: ${row.subject}`,
            text: `${row.body}\n\nOpen your dashboard: ${config.frontendUrl}/dashboard\nManage email preferences in your dashboard notifications.`,
          };
          await tx.query(
            `UPDATE notifications SET attempts=attempts+1,first_attempt_at=coalesce(first_attempt_at,now()),
             next_attempt_at=now()+interval '2 minutes',email_payload=$2 WHERE id=$1`,
            [row.id, JSON.stringify(payload)],
          );
          return { ...row, payload };
        });
        if (!job) break;
        if (job.skipped) continue;
        try {
          const response = await send("https://api.resend.com/emails", {
            method: "POST",
            signal: AbortSignal.timeout(15000),
            headers: {
              Authorization: `Bearer ${key}`,
              "Content-Type": "application/json",
              "Idempotency-Key": `courtly-${job.booking_id}-${job.user_id}-${job.id}`,
            },
            // JSONB reorders keys; keep the wire payload identical on retries.
            body: JSON.stringify({
              from: job.payload.from,
              to: job.payload.to,
              subject: job.payload.subject,
              text: job.payload.text,
            }),
          });
          const result = await response.json();
          if (!response.ok || !result.id)
            throw new Error(`Email provider response ${response.status}`);
          await db.query(
            "UPDATE notifications SET email_status='sent',provider_id=$2,last_error=NULL WHERE id=$1",
            [job.id, result.id],
          );
        } catch (error) {
          // Store a bounded diagnostic, never provider bodies or credentials.
          await db.query(
            `UPDATE notifications SET email_status=$2,last_error=$3,
             next_attempt_at=now()+($4 * interval '1 minute') WHERE id=$1`,
            [
              job.id,
              job.attempts >= 4 ? "failed" : "queued",
              error.name === "TimeoutError"
                ? "Email provider timed out"
                : "Email send failed; check provider configuration and logs.",
              2 ** (job.attempts + 1),
            ],
          );
        }
      }
    } finally {
      running = false;
    }
  };
}
