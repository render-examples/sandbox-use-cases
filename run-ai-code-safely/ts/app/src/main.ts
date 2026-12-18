// Starts the code-runner API: `npm start`. Refuses to start without RUNNER_TOKEN (fail closed).
import { Render } from "@renderinc/sdk";
import { buildServer } from "./server.ts";

// RENDER_API_KEY and RENDER_WORKSPACE_ID are read by the SDK; RUNNER_TOKEN protects /run. Checking
// them here gives one clear message at boot instead of a 502 on the first request.
const missing = ["RUNNER_TOKEN", "RENDER_API_KEY", "RENDER_WORKSPACE_ID"].filter((name) => !process.env[name]);
if (missing.length > 0) {
  console.error(`refusing to start: ${missing.join(", ")} not set (see .env.example)`);
  process.exit(1);
}

const app = buildServer({ sandboxes: new Render().sandboxes, runnerToken: process.env.RUNNER_TOKEN ?? "" });
const port = Number(process.env.PORT ?? 3000);
// Render sets RENDER=true and needs the service on 0.0.0.0. Locally, stay on loopback.
const host = process.env.HOST ?? (process.env.RENDER ? "0.0.0.0" : "127.0.0.1");
await app.listen({ port, host });
console.log(`listening on http://${host}:${port}`);
