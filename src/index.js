import { createDatabase, migrate } from "./db.js";
import { createApp } from "./app.js";
import { config } from "./config.js";
import { seed } from "./seed.js";

const db = await createDatabase();
await migrate(db);
if (!config.production && process.env.SEED_DEMO !== "false") await seed(db);
const { app, payments } = createApp(db);
let reconciling = false;
async function cleanup() {
  if (reconciling) return;
  reconciling = true;
  try {
    await payments.reconcile();
  } catch (error) {
    console.error("Reservation reconciliation failed:", error.message);
  } finally {
    reconciling = false;
  }
}
await cleanup();
const timer = setInterval(cleanup, 60000);
timer.unref();
const server = app.listen(config.port, () =>
  console.log(`Courtly API: http://localhost:${config.port}`),
);
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () => {
    clearInterval(timer);
    server.close(async () => {
      await db.close();
      process.exit(0);
    });
  });
