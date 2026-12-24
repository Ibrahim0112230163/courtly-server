import { randomBytes } from "node:crypto";

const production = process.env.NODE_ENV === "production";
if (
  production &&
  (!process.env.DATABASE_URL ||
    !process.env.JWT_SECRET ||
    !process.env.FRONTEND_URL)
) {
  throw new Error(
    "Production requires DATABASE_URL, JWT_SECRET and FRONTEND_URL.",
  );
}
const secret = process.env.JWT_SECRET || randomBytes(48).toString("base64url");
if (secret.length < 32 || (production && secret.startsWith("replace-"))) {
  throw new Error(
    "Set JWT_SECRET to a random value of at least 32 characters.",
  );
}
export const config = {
  production,
  port: Number(process.env.PORT || 4000),
  frontendUrl: (process.env.FRONTEND_URL || "http://localhost:3000").replace(
    /\/$/,
    "",
  ),
  jwtSecret: secret,
  databaseUrl: process.env.DATABASE_URL,
  pglitePath: process.env.PGLITE_PATH || "./data/courtly",
  googleClientId: process.env.GOOGLE_CLIENT_ID,
  stripeKey: process.env.STRIPE_SECRET_KEY,
  stripeWebhookSecret: process.env.STRIPE_WEBHOOK_SECRET,
  resendKey: process.env.RESEND_API_KEY,
  emailFrom: process.env.EMAIL_FROM,
};
if (config.stripeKey && !/^sk_test_/.test(config.stripeKey)) {
  throw new Error("This assessment accepts Stripe TEST keys only.");
}
