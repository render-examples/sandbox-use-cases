// Helpers for suspending and waking a sandbox. Render calls pausing a sandbox "suspending" it,
// and there is no resume call: the next exec, file transfer, or request to a public URL resumes it.
import { ClientError, type Sandbox, type SandboxesClient } from "@renderinc/sdk";

type Status = Sandbox["status"];

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Polls `get()` until the sandbox reaches `status` or `timeoutMs` passes. Reading a sandbox's
 * status never wakes it, so this is safe to call on a suspended sandbox.
 */
export async function waitForStatus(
  sandboxes: SandboxesClient,
  sandboxId: string,
  status: Status,
  { timeoutMs = 120_000, intervalMs = 1_000 } = {},
): Promise<Status> {
  const deadline = Date.now() + timeoutMs;
  let current: Status;
  for (;;) {
    ({ status: current } = await sandboxes.get(sandboxId));
    if (current === status) return current;
    if (current === "terminated" || current === "errored") {
      throw new Error(`sandbox ${sandboxId} is ${current}, not ${status}`);
    }
    if (Date.now() >= deadline) {
      throw new Error(`sandbox ${sandboxId} is still ${current} after ${timeoutMs / 1000}s, wanted ${status}`);
    }
    await sleep(intervalMs);
  }
}

/**
 * Suspends a sandbox and waits until it is `suspended`. `suspend()` returns as soon as suspension
 * starts (and also when the sandbox is already suspending or suspended), so poll for the end state.
 */
export async function suspendSandbox(
  sandboxes: SandboxesClient,
  sandboxId: string,
  { timeoutMs = 120_000 } = {},
): Promise<void> {
  await sandboxes.suspend(sandboxId);
  await waitForStatus(sandboxes, sandboxId, "suspended", { timeoutMs });
}

/** Resuming needs a free slot in the sandbox group. A full group answers with HTTP 429. */
export function isConcurrencyLimit(err: unknown): boolean {
  return err instanceof ClientError && err.statusCode === 429;
}

export type WakeOptions = {
  /** Caller timeout for the waking exec. Resuming takes a moment, so allow more than a plain exec. */
  execTimeoutMs?: number;
  /** Separate deadline for `waitUntilRunning` once the exec has returned. */
  runningTimeoutMs?: number;
  /** How many times to retry when the group is at its concurrency limit (HTTP 429). */
  retries?: number;
  /** First backoff delay after a 429. It doubles on each retry. */
  backoffMs?: number;
};

/**
 * Wakes a suspended sandbox and returns once it is `running`.
 *
 * Don't call `waitUntilRunning()` on a suspended sandbox: it throws `SandboxNotRunningError` when
 * the sandbox is `suspending` or `suspended`, because waiting doesn't wake it. Run a harmless
 * command first (it resumes the sandbox), then wait for `running` with its own deadline.
 */
export async function wakeSandbox(
  sandboxes: SandboxesClient,
  sandboxId: string,
  command = "true",
  { execTimeoutMs = 120_000, runningTimeoutMs = 60_000, retries = 5, backoffMs = 2_000 }: WakeOptions = {},
): Promise<string> {
  for (let attempt = 0; ; attempt++) {
    try {
      const { stdout, exitCode } = await sandboxes
        .exec(sandboxId, command, undefined, AbortSignal.timeout(execTimeoutMs))
        .result();
      if (exitCode !== 0) throw new Error(`wake command exited ${exitCode}: ${command}`);
      await sandboxes.waitUntilRunning(sandboxId, { timeoutMs: runningTimeoutMs });
      return stdout;
    } catch (err) {
      if (!isConcurrencyLimit(err) || attempt >= retries) throw err;
      // The group is full. Wait for a slot, or suspend or terminate another sandbox to free one.
      await sleep(backoffMs * 2 ** attempt);
    }
  }
}
