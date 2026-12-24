import { Router } from "express";
import { authenticate } from "./auth.js";
import { one } from "./db.js";

// Database revisions work across API processes and include background/webhook writes.
// Events contain cache names only; private records always come from authorized APIs.
export function eventRoutes(
  db,
  { intervalMs = 2000, lifetimeMs = 25000 } = {},
) {
  const router = Router();
  const clients = new Set();
  const counts = new Map();
  async function stream(req, res) {
    const key = req.user?.id || "public";
    if ((counts.get(key) || 0) >= (req.user ? 6 : 100))
      return res.status(429).json({ message: "Too many live connections." });
    counts.set(key, (counts.get(key) || 0) + 1);
    res
      .status(200)
      .set({
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      });
    res.flushHeaders();
    res.write("retry: 3000\n\n");
    let stopped = false;
    let polling = false;
    let previous = null;
    const scopes = [
      "public",
      ...(req.user ? [`user:${req.user.id}`] : []),
      ...(req.user?.role === "admin" ? ["admin"] : []),
    ];
    const emit = (event, data) =>
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    const stop = () => {
      if (stopped) return;
      stopped = true;
      clearInterval(timer);
      clearTimeout(expiry);
      counts.set(key, Math.max(0, (counts.get(key) || 1) - 1));
      if (!counts.get(key)) counts.delete(key);
      clients.delete(stop);
      res.end();
    };
    async function poll() {
      if (polling || stopped) return;
      polling = true;
      try {
        if (req.user) {
          const user = await one(
            db,
            "SELECT blocked,session_version FROM users WHERE id=$1",
            [req.user.id],
          );
          if (
            !user ||
            user.blocked ||
            user.session_version !== req.user.session_version ||
            Date.now() >= req.sessionExpiresAt
          ) {
            emit("session-ended", {});
            stop();
            return;
          }
        }
        const { rows } = await db.query(
          "SELECT scope,version::text FROM realtime_versions WHERE scope=ANY($1::text[]) ORDER BY scope",
          [scopes],
        );
        if (stopped) return;
        const current = JSON.stringify(rows);
        if (previous === null || previous !== current) {
          emit("changed", {
            keys: req.user
              ? [
                  "courts",
                  "court",
                  "slots",
                  "featured",
                  "bookings",
                  "stats",
                  "my-courts",
                  "users",
                  "payments",
                  "notifications",
                ]
              : ["courts", "court", "slots", "featured"],
          });
          previous = current;
        } else res.write(": heartbeat\n\n");
      } catch {
        stop();
      } finally {
        polling = false;
      }
    }
    const timer = setInterval(poll, intervalMs);
    const expiry = setTimeout(stop, lifetimeMs);
    clients.add(stop);
    res.on("close", stop);
    await poll();
  }
  router.get("/public", stream);
  router.get("/", authenticate(db), stream);
  return {
    router,
    close: () => {
      for (const stop of clients) stop();
    },
  };
}
