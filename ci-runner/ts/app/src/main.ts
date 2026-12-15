// Starts the app: `npm start`. Applies pending migrations first.
import { createPool } from "./db.ts";
import { migrate } from "./migrate.ts";
import { buildServer } from "./server.ts";

const pool = createPool();
await migrate(pool);

const app = buildServer(pool);
const port = Number(process.env.PORT ?? 3000);
await app.listen({ port, host: process.env.HOST ?? "127.0.0.1" });
console.log(`listening on http://localhost:${port}`);
