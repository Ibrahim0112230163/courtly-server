import { spawn, execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";
import { parseEnv } from "node:util";

// Local development only. Keep the API key out of command arguments and logs.
const envPath = fileURLToPath(new URL("../.env", import.meta.url));
const settings = parseEnv(readFileSync(envPath, "utf8"));
if (settings.NODE_ENV === "production") {
  throw new Error("Use a registered HTTPS webhook endpoint in production.");
}
if (!/^sk_test_/.test(settings.STRIPE_SECRET_KEY || "")) {
  throw new Error("Set STRIPE_SECRET_KEY to a sandbox key in server/.env.");
}

const bundled = fileURLToPath(
  new URL("../node_modules/.bin/stripe.exe", import.meta.url),
);
const executable = process.env.STRIPE_CLI_PATH ||
  (process.platform === "win32" && existsSync(bundled) ? bundled : "stripe");
const childEnv = {
  ...process.env,
  STRIPE_API_KEY: settings.STRIPE_SECRET_KEY,
  STRIPE_DEVICE_NAME: "courtly-local",
};
const redact = (text) => String(text).replace(
  /(?:[sr]k_(?:test|live)_|whsec_)[A-Za-z0-9_]+/g,
  "[redacted]",
);
const commonArgs = ["listen", "--skip-update", "--color", "off"];

try {
  const secret = execFileSync(executable, [...commonArgs, "--print-secret"], {
    env: childEnv,
    encoding: "utf8",
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 30000,
  }).match(/whsec_[A-Za-z0-9_]+/)?.[0];
  if (!secret) throw new Error("Stripe did not return a webhook signing secret.");
  const original = readFileSync(envPath, "utf8");
  const line = `STRIPE_WEBHOOK_SECRET=${secret}`;
  const updated = /^STRIPE_WEBHOOK_SECRET=.*$/m.test(original)
    ? original.replace(/^STRIPE_WEBHOOK_SECRET=[^\r\n]*/m, line)
    : `${original.trimEnd()}\n${line}\n`;
  if (updated !== original) writeFileSync(envPath, updated);
  console.log("Sandbox webhook secret saved to server/.env. Start or restart the API.");
} catch (error) {
  console.error(redact(error.stderr || error.message));
  process.exit(1);
}

const port = Number(settings.PORT || 4000);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("PORT must be a valid local port.");
}
const listener = spawn(executable, [
  ...commonArgs,
  "--events", "checkout.session.completed,checkout.session.expired",
  "--forward-to", `http://localhost:${port}/api/payments/webhook`,
], { env: childEnv, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
for (const stream of [listener.stdout, listener.stderr]) {
  createInterface({ input: stream }).on("line", (line) => console.log(redact(line)));
}
listener.on("error", (error) => {
  console.error(redact(error.message));
  process.exitCode = 1;
});
listener.on("exit", (code) => { process.exitCode = code ?? 0; });
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => listener.kill());
}
