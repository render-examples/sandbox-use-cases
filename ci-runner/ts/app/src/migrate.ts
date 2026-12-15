// Applies app/migrations/*.sql in name order, once each. Run with `npm run migrate`.
import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import type pg from "pg";
import { createPool } from "./db.ts";

const MIGRATIONS_DIR = new URL("../migrations/", import.meta.url);

export async function migrate(pool: pg.Pool): Promise<string[]> {
  await pool.query(
    "CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())",
  );
  const files = (await readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith(".sql")).sort();
  const applied: string[] = [];
  for (const file of files) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const { rowCount } = await client.query(
        "INSERT INTO schema_migrations (name) VALUES ($1) ON CONFLICT DO NOTHING",
        [file],
      );
      if (rowCount === 1) {
        await client.query(await readFile(new URL(file, MIGRATIONS_DIR), "utf8"));
        applied.push(file);
      }
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }
  return applied;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const pool = createPool();
  const applied = await migrate(pool);
  console.log(applied.length ? `applied ${applied.join(", ")}` : "migrations up to date");
  await pool.end();
}
