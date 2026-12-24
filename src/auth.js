import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { OAuth2Client } from "google-auth-library";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { config } from "./config.js";
import { one } from "./db.js";
import { assert, HttpError, registrationSchema, safeUser } from "./lib.js";

const cookieOptions = {
  httpOnly: true,
  secure: config.production,
  sameSite: "lax",
  path: "/",
};
export function issueSession(res, user) {
  const token = jwt.sign({ ver: user.session_version }, config.jwtSecret, {
    subject: user.id,
    issuer: "courtly-api",
    audience: "courtly-web",
    expiresIn: "8h",
    algorithm: "HS256",
  });
  res.cookie("courtly_session", token, {
    ...cookieOptions,
    maxAge: 8 * 60 * 60 * 1000,
  });
  return safeUser(user);
}
export function authenticate(db) {
  return async (req, res, next) => {
    try {
      const payload = jwt.verify(
        req.cookies.courtly_session || "",
        config.jwtSecret,
        {
          algorithms: ["HS256"],
          issuer: "courtly-api",
          audience: "courtly-web",
        },
      );
      const user = await one(db, "SELECT * FROM users WHERE id=$1", [
        payload.sub,
      ]);
      assert(
        user && !user.blocked && user.session_version === payload.ver,
        401,
        "Please sign in again.",
      );
      req.user = user;
      req.sessionExpiresAt = payload.exp * 1000;
      next();
    } catch (error) {
      if (
        error instanceof HttpError ||
        error instanceof jwt.JsonWebTokenError
      ) {
        return res.status(401).json({ message: "Please sign in to continue." });
      }
      next(error);
    }
  };
}
export const allow =
  (...roles) =>
  (req, res, next) => {
    if (!roles.includes(req.user.role))
      return res
        .status(403)
        .json({ message: "Your role cannot perform this action." });
    next();
  };
export function authRoutes(db) {
  const router = Router();
  const limiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 30,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { message: "Too many attempts. Please try again in 15 minutes." },
  });
  router.post("/register", limiter, async (req, res) => {
    const input = registrationSchema.parse(req.body);
    const hash = await bcrypt.hash(input.password, 12);
    const user = await one(
      db,
      `INSERT INTO users(id,name,email,password_hash) VALUES($1,$2,$3,$4) RETURNING *`,
      [randomUUID(), input.name, input.email, hash],
    );
    res.status(201).json({ user: issueSession(res, user) });
  });
  router.post("/login", limiter, async (req, res) => {
    const { email, password } = z
      .object({ email: z.email().toLowerCase(), password: z.string().max(100) })
      .parse(req.body);
    const user = await one(db, "SELECT * FROM users WHERE email=$1", [email]);
    // A dummy comparison keeps missing-account responses on the same slow path.
    const valid = await bcrypt.compare(
      password,
      user?.password_hash ||
        "$2b$12$LQv3c1yqBWVHxkd0LHAkCOYz6TtxJgxkGJm3fV9S7jsVjR1Y0Fh3W",
    );
    assert(
      user && valid && !user.blocked,
      401,
      "Email or password is incorrect, or the account is unavailable.",
    );
    res.json({ user: issueSession(res, user) });
  });
  router.post("/google", limiter, async (req, res) => {
    assert(config.googleClientId, 503, "Google login has not been configured.");
    const { credential } = z
      .object({ credential: z.string().min(20).max(10000) })
      .parse(req.body);
    let payload;
    try {
      const ticket = await new OAuth2Client(
        config.googleClientId,
      ).verifyIdToken({ idToken: credential, audience: config.googleClientId });
      payload = ticket.getPayload();
    } catch {
      throw new HttpError(401, "Google could not verify this sign-in.");
    }
    assert(
      payload?.email_verified && payload.sub && payload.email,
      401,
      "Use a verified Google email.",
    );
    let user = await one(db, "SELECT * FROM users WHERE google_sub=$1", [
      payload.sub,
    ]);
    if (!user) {
      const existing = await one(db, "SELECT id FROM users WHERE email=$1", [
        payload.email.toLowerCase(),
      ]);
      assert(
        !existing,
        409,
        "This email already has an account. Sign in with its password.",
      );
      user = await one(
        db,
        "INSERT INTO users(id,name,email,google_sub) VALUES($1,$2,$3,$4) RETURNING *",
        [
          randomUUID(),
          (payload.name || "Player").slice(0, 80),
          payload.email.toLowerCase(),
          payload.sub,
        ],
      );
    }
    assert(!user.blocked, 403, "This account is blocked.");
    res.json({ user: issueSession(res, user) });
  });
  router.get("/me", authenticate(db), (req, res) =>
    res.json({ user: safeUser(req.user) }),
  );
  router.post("/logout", authenticate(db), async (req, res) => {
    await db.query(
      "UPDATE users SET session_version=session_version+1 WHERE id=$1",
      [req.user.id],
    );
    res.clearCookie("courtly_session", cookieOptions).json({ ok: true });
  });
  return router;
}
