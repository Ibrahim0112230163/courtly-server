import { readFile, mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import pg from "pg";
import { PGlite } from "@electric-sql/pglite";
import { config } from "./config.js";

// One SQL schema, two adapters: real PostgreSQL in production, embedded PG locally.
export async function createDatabase(
  url = config.databaseUrl,
  localPath = config.pglitePath,
) {
  if (url) {
    const pool = new pg.Pool({ connectionString: url, max: 10 });
    return {
      query: (sql, params = []) => pool.query(sql, params),
      exec: (sql) => pool.query(sql),
      transaction: async (work) => {
        const client = await pool.connect();
        try {
          await client.query("BEGIN");
          const result = await work(client);
          await client.query("COMMIT");
          return result;
        } catch (error) {
          await client.query("ROLLBACK");
          throw error;
        } finally {
          client.release();
        }
      },
      close: () => pool.end(),
    };
  }
  if (localPath !== ":memory:")
    await mkdir(dirname(resolve(localPath)), { recursive: true });
  const local = new PGlite(localPath === ":memory:" ? undefined : localPath);
  await local.waitReady;
  return {
    query: (sql, params = []) => local.query(sql, params),
    exec: (sql) => local.exec(sql),
    transaction: (work) => local.transaction(work),
    close: () => local.close(),
  };
}
export async function migrate(db) {
  await db.exec(
    await readFile(new URL("./schema.sql", import.meta.url), "utf8"),
  );
  await db.exec(
    await readFile(new URL("./bonus.sql", import.meta.url), "utf8"),
  );
}
export async function one(db, sql, params = []) {
  return (await db.query(sql, params)).rows[0];
}
