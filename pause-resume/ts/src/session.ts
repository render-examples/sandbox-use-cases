// One sandbox per agent session. Suspend it when a turn ends so it costs no CPU or memory while
// the user is away; wake it when their next message arrives. Files, installed packages and
// running processes are where the last turn left them.
import { type SandboxesClient, SandboxNotFoundError } from "@renderinc/sdk";
import { suspendSandbox, wakeSandbox } from "./lifecycle.ts";

/** Anything that maps a session ID to a sandbox ID. Use a database or Redis in production. */
export type SessionStore = {
  get(sessionId: string): Promise<string | undefined>;
  set(sessionId: string, sandboxId: string): Promise<void>;
  delete(sessionId: string): Promise<void>;
};

/** An in-memory store for this example. It forgets every session when the process exits. */
export function memoryStore(): SessionStore {
  const map = new Map<string, string>();
  return {
    get: async (sessionId) => map.get(sessionId),
    set: async (sessionId, sandboxId) => void map.set(sessionId, sandboxId),
    delete: async (sessionId) => void map.delete(sessionId),
  };
}

/**
 * Returns a running sandbox for the session: the stored one, woken if it was suspended, or a new
 * one if there's none yet or the stored one is gone (terminated, errored, or suspended for more
 * than 30 days).
 */
export async function sandboxForTurn(sandboxes: SandboxesClient, store: SessionStore, sessionId: string) {
  const storedId = await store.get(sessionId);
  if (storedId) {
    const status = await sandboxes
      .get(storedId)
      .then((sandbox) => sandbox.status)
      .catch((err) => {
        if (err instanceof SandboxNotFoundError) return "terminated" as const;
        throw err;
      });
    if (status !== "terminated" && status !== "errored") {
      await wakeSandbox(sandboxes, storedId); // a harmless exec resumes it; a no-op if it's running
      return storedId;
    }
    await store.delete(sessionId);
  }
  const sandbox = await sandboxes.create({ name: `session-${sessionId}`, wait: true });
  await store.set(sessionId, sandbox.id);
  return sandbox.id;
}

/** Call when the agent finishes a turn. The sandbox stays resumable for 30 days. */
export async function endTurn(sandboxes: SandboxesClient, store: SessionStore, sessionId: string) {
  const sandboxId = await store.get(sessionId);
  if (sandboxId) await suspendSandbox(sandboxes, sandboxId);
}
