// Small helpers around the Render SDK that both warm.ts and run.ts use.
import { randomBytes } from "node:crypto";
import { SandboxEndedError, type SandboxesClient, type SandboxGroup, SandboxNotFoundError } from "@renderinc/sdk";

export function log(line: string): void {
  process.stdout.write(`${line}\n`);
}

/** Groups scope snapshot names, so every run looks in the same group. There's no get-by-name: list, then create. */
export async function getOrCreateGroup(sandboxes: SandboxesClient, name: string): Promise<SandboxGroup> {
  let cursor: string | undefined;
  for (;;) {
    const page = await sandboxes.listGroups({ cursor, limit: 100 });
    const match = page.find((entry) => entry.sandboxGroup.name === name);
    if (match) return match.sandboxGroup;
    if (page.length === 0) break; // a short page isn't the last one; only an empty page is
    cursor = page.at(-1)?.cursor;
  }
  return sandboxes.createGroup({ name });
}

/**
 * A unique label for one sandbox. If we're interrupted before `create()` returns its ID, cleanup
 * can still find the sandbox by this name.
 */
export function sandboxName(lang: string): string {
  return `ci-runner-${lang}-${randomBytes(4).toString("hex")}`;
}

/**
 * Runs `command` with `bash -c` in the sandbox, streams its output live, and returns its exit code.
 * Throws `SandboxEndedError` if the sandbox ended mid-command, for example at its `timeoutSeconds`.
 */
export async function execStream(
  sandboxes: SandboxesClient,
  sandboxId: string,
  command: string,
  signal?: AbortSignal,
): Promise<number> {
  try {
    for await (const event of await sandboxes.exec(sandboxId, command, undefined, signal)) {
      if (event.type === "exit") return event.exit_code;
      (event.stream === "stderr" ? process.stderr : process.stdout).write(event.data);
    }
    throw new Error(`exec ended without an exit code: ${command}`);
  } catch (err) {
    if (!signal?.aborted && !(err instanceof SandboxEndedError)) await throwIfEnded(sandboxes, sandboxId);
    throw err;
  }
}

/** The API can still report `running` for a moment after a timed-out sandbox's stream closes. */
export const ENDED_CHECK_MS = 5_000;
const ENDED_POLL_MS = 500;

/**
 * When a sandbox hits its timeout mid-exec, the stream just stops: the SDK reports a stream that
 * ended without an exit event, the same as a dropped connection. Ask the API which one it was.
 */
async function throwIfEnded(sandboxes: SandboxesClient, sandboxId: string): Promise<void> {
  for (let waited = 0; ; waited += ENDED_POLL_MS) {
    let status: string;
    try {
      ({ status } = await sandboxes.get(sandboxId));
    } catch (err) {
      if (!(err instanceof SandboxNotFoundError)) return; // can't tell; let the original error through
      status = "terminated";
    }
    if (status === "terminated" || status === "errored") {
      throw new SandboxEndedError(`sandbox ${sandboxId} is ${status}`, 409, status);
    }
    if (waited >= ENDED_CHECK_MS) return;
    await new Promise((resolve) => setTimeout(resolve, ENDED_POLL_MS));
  }
}

/**
 * Cleanup runs after Ctrl-C, and a second Ctrl-C is ignored until it's done, so it must not hang.
 * `terminate()` takes no AbortSignal, so race it against a timer instead.
 */
export const CLEANUP_TIMEOUT_MS = 15_000;

function withinCleanupTimeout<T>(promise: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer in ${CLEANUP_TIMEOUT_MS / 1000}s`)), CLEANUP_TIMEOUT_MS);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Terminates the sandbox. Without an ID (interrupted mid-create), finds it by name instead.
 * Never throws: it runs in `finally`, where an error would hide the one that got us there.
 */
export async function terminate(
  sandboxes: SandboxesClient,
  sandboxId: string | undefined,
  name: string,
): Promise<void> {
  try {
    const ids = sandboxId
      ? [sandboxId]
      : (await withinCleanupTimeout(sandboxes.list({ name })))
          .filter((entry) => entry.sandbox.status !== "terminated")
          .map((entry) => entry.sandbox.id);
    for (const id of ids) {
      await withinCleanupTimeout(sandboxes.terminate(id));
      log(`→ sandbox ${id} deleted`);
    }
  } catch (err) {
    log(`! could not delete sandbox ${sandboxId ?? name}: ${(err as Error).message} (its timeout will end it)`);
  }
}
