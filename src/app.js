import express from "express";
import cookieParser from "cookie-parser";
import cors from "cors";
import helmet from "helmet";
import { rateLimit } from "express-rate-limit";
import { ZodError } from "zod";
import { config } from "./config.js";
import { authRoutes } from "./auth.js";
import { courtRoutes } from "./courts.js";
import { bookingRoutes } from "./bookings.js";
import { dashboardRoutes } from "./dashboard.js";
import { createPayments } from "./payments.js";
import { imageRoutes } from "./images.js";
import { notificationRoutes } from "./notifications.js";
import { eventRoutes } from "./events.js";
import { documentRoutes } from "./documents.js";

export function createApp(db, paymentService) {
  const app = express();
  const payments = paymentService || createPayments(db);
  app.disable("x-powered-by");
  app.set("trust proxy", 1);
  app.use(helmet());
  app.use(cors({ origin: config.frontendUrl, credentials: true }));
  // Signature validation requires the original, unparsed bytes.
  app.post(
    "/api/payments/webhook",
    express.raw({ type: "application/json", limit: "256kb" }),
    payments.webhook,
  );
  app.use(express.json({ limit: "32kb" }));
  app.use(cookieParser());
  app.use(
    "/api",
    rateLimit({
      windowMs: 60000,
      limit: 300,
      standardHeaders: "draft-8",
      legacyHeaders: false,
      message: { message: "Too many requests. Please wait a minute." },
    }),
  );
  app.use("/api", (req, res, next) => {
    res.set("Cache-Control", "no-store");
    if (!["GET", "HEAD", "OPTIONS"].includes(req.method)) {
      // Same-origin proxy + strict Origin/JSON checks protect cookie-authenticated writes.
      if (req.get("origin") !== config.frontendUrl)
        return res
          .status(403)
          .json({ message: "Request origin is not allowed." });
      const photoUpload =
        req.method === "POST" &&
        /^\/images\/?$/.test(req.path) &&
        req.is(["image/jpeg", "image/png", "image/webp"]);
      if (!req.is("application/json") && !photoUpload)
        return res.status(415).json({ message: "Send application/json." });
    }
    next();
  });
  app.get("/api/health", async (req, res) => {
    await db.query("SELECT 1");
    res.json({ status: "ok" });
  });
  app.get("/api/config", (req, res) =>
    res.json({
      googleClientId: config.googleClientId || null,
      paymentsEnabled: Boolean(config.stripeKey && config.stripeWebhookSecret),
      demo: !config.production && process.env.SEED_DEMO !== "false",
    }),
  );
  app.use("/api/auth", authRoutes(db));
  app.use("/api/images", imageRoutes(db));
  app.use("/api/notifications", notificationRoutes(db));
  const events = eventRoutes(db);
  app.use("/api/events", events.router);
  app.use("/api/bookings", documentRoutes(db));
  app.use("/api/courts", courtRoutes(db));
  app.use("/api/bookings", bookingRoutes(db, payments));
  app.use("/api/dashboard", dashboardRoutes(db));
  app.use((req, res) =>
    res.status(404).json({ message: "API route not found." }),
  );
  app.use((error, req, res, next) => {
    if (error instanceof ZodError)
      return res.status(400).json({
        message: error.issues[0]?.message || "Invalid input.",
        issues: error.issues,
      });
    if (error.code === "23505")
      return res.status(409).json({
        message:
          error.constraint === "one_booking_per_slot"
            ? "That slot was just booked. Please choose another."
            : "This record already exists.",
      });
    if (error.code === "23503")
      return res
        .status(409)
        .json({
          message: "This record is still in use. Refresh and try again.",
        });
    if (error.status && error.status < 500)
      return res.status(error.status).json({ message: error.message });
    if (error.status === 503)
      return res.status(503).json({ message: error.message });
    console.error("Request failed:", error.message);
    res
      .status(500)
      .json({ message: "Something went wrong. Please try again." });
  });
  return { app, payments, closeEvents: events.close };
}
