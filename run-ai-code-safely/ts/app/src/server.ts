// The control layer: a small HTTP API in front of the sandbox runner. It holds the Render API key;
// the sandboxes it creates never see it.
import { createHash, timingSafeEqual } from "node:crypto";
import type { SandboxesClient } from "@renderinc/sdk";
import Fastify, { type FastifyInstance } from "fastify";
import { parseRunRequest, ValidationError } from "./policy.ts";
import { type Logger, type RunResult, redact, runCode } from "./runner.ts";

/** Room for 64 KiB of code plus 1 MiB of files, with JSON escaping on top. */
export const BODY_LIMIT_BYTES = 3 * 1024 * 1024;

export type ServerOptions = {
  sandboxes: SandboxesClient;
  /** The shared secret callers send as `Authorization: Bearer <token>`. */
  runnerToken: string;
  log?: Logger;
  /** Swappable so the server tests don't depend on the runner's internals. */
  run?: typeof runCode;
};

/** Hash both sides first so the comparison takes the same time whatever the lengths are. */
export function tokenMatches(header: string | undefined, token: string): boolean {
  const given = header?.startsWith("Bearer ") ? header.slice("Bearer ".length) : "";
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(given), digest(token));
}

export function buildServer({ sandboxes, runnerToken, log, run = runCode }: ServerOptions): FastifyInstance {
  if (!runnerToken) throw new Error("RUNNER_TOKEN must be set: /run runs arbitrary code and must not be open");
  const app = Fastify({ bodyLimit: BODY_LIMIT_BYTES });

  // No SDK call: a health check shouldn't create sandboxes or fail when the Render API is slow.
  app.get("/healthz", async () => ({ ok: true }));

  app.post<{ Body: unknown }>(
    "/run",
    {
      // onRequest runs before the body is read, so an unauthenticated caller can't make us parse 3 MiB.
      onRequest: async (req, reply) => {
        if (!tokenMatches(req.headers.authorization, runnerToken)) {
          return reply.code(401).send({ error: "missing or wrong bearer token" });
        }
      },
    },
    async (req, reply) => {
      let request: ReturnType<typeof parseRunRequest>;
      try {
        request = parseRunRequest(req.body);
      } catch (err) {
        if (err instanceof ValidationError) return reply.code(400).send({ error: err.message });
        throw err;
      }
      try {
        const result: RunResult = await run(sandboxes, request, log);
        return result;
      } catch (err) {
        // The runner already logged it. The caller gets the reason, minus anything secret.
        return reply.code(502).send({ error: `sandbox error: ${redact(err)}` });
      }
    },
  );

  return app;
}
