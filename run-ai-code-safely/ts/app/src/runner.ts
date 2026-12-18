// The sandbox lifecycle for one run: create (no env, locked-down egress, hard timeout) → upload →
// exec under `timeout` → collect output → download /out → terminate, always.
import { randomBytes } from "node:crypto";
import {
  AbortError,
  SandboxCreateWaitError,
  SandboxEndedError,
  type SandboxesClient,
  type SandboxPlan,
} from "@renderinc/sdk";
import { networkPolicy, type RunRequest } from "./policy.ts";

/** The smallest plan. Untrusted snippets rarely need more, and a small box caps what a runaway can burn. */
export const PLAN: SandboxPlan = "1c-2g";

/**
 * Added to the request's timeout to get the sandbox's own `timeoutSeconds`. It covers create,
 * uploads and downloads. If the service dies mid-run, Render still ends the sandbox at this cap.
 */
export const SANDBOX_TIMEOUT_MARGIN_SECONDS = 120;

/** Longest we wait for a new sandbox to be `running`. */
export const CREATE_WAIT_MS = 60_000;

/** stdout and stderr are each cut off here, so a guest printing in a loop can't exhaust our memory. */
export const MAX_OUTPUT_BYTES = 256 * 1024;
export const TRUNCATED_MARKER = "\n[output truncated]\n";

/** Caps on what comes back from /out. Larger files and files past the count are skipped. */
export const MAX_OUT_FILES = 16;
export const MAX_OUT_FILE_BYTES = 1024 * 1024;
export const MAX_OUT_TOTAL_BYTES = 4 * 1024 * 1024;

/** How long after the guest's own timeout we stop waiting for the exec stream to close. */
const EXEC_GRACE_MS = 30_000;

/** Exit codes from `timeout`: 124 when it sent the signal, 128 + 9 when the signal was KILL (see runCommand). */
const TIMEOUT_EXIT_CODES = new Set([124, 137]);

/**
 * Creates /work, /in and /out. The default image may run commands as a non-root user, so use sudo
 * when needed and hand the folders to that user.
 */
export const PREPARE_COMMAND =
  'set -e; S=""; if [ "$(id -u)" -ne 0 ]; then S=sudo; fi; ' +
  '$S mkdir -p /work /in /out; $S chown "$(id -u):$(id -g)" /work /in /out';

/**
 * `timeout -s KILL` can't be caught or ignored by the guest. GNU timeout signals its whole process
 * group, so children the code forks die too, and so does `timeout` itself. That's why `timeout` is
 * not the last command: bash has to wait for it and report the kill as exit 137, instead of
 * exec-ing it and leaving the exit status to however the sandbox reports a killed process.
 * stdin is /dev/null so `input()` can't hang the run.
 */
export function runCommand(timeoutSeconds: number): string {
  return `cd /work || exit 1; timeout -s KILL ${timeoutSeconds} python3 /work/main.py < /dev/null; exit $?`;
}

/** NUL-separated `<size>\t<path relative to /out>` for each regular file. Symlinks are skipped. */
export const LIST_OUT_COMMAND = `find /out -type f -printf '%s\\t%P\\0' 2>/dev/null | head -z -n ${MAX_OUT_FILES + 1}`;

export type OutputFile = { path: string; content: string };

export type RunResult = {
  stdout: string;
  stderr: string;
  /** null when the run produced no exit code, because the sandbox ended or the stream was cut off. */
  exitCode: number | null;
  timedOut: boolean;
  /** Files the code wrote to /out, with paths relative to /out. */
  files: OutputFile[];
  sandboxId: string;
  durationMs: number;
};

/** One line per run: IDs and outcome only. Code and output can contain anything, so they stay out of logs. */
export type Logger = (line: string) => void;
const defaultLogger: Logger = (line) => process.stdout.write(`${line}\n`);

export function sandboxName(): string {
  return `run-ai-code-${randomBytes(4).toString("hex")}`;
}

/** Collects a stream's text up to MAX_OUTPUT_BYTES and drops the rest. */
class CappedText {
  private chunks: string[] = [];
  private size = 0;
  private truncated = false;

  add(data: string): void {
    if (this.truncated) return;
    const room = MAX_OUTPUT_BYTES - this.size;
    const chunk = Buffer.from(data, "utf8");
    if (chunk.length <= room) {
      this.chunks.push(data);
      this.size += chunk.length;
      return;
    }
    this.chunks.push(chunk.subarray(0, room).toString("utf8"));
    this.size = MAX_OUTPUT_BYTES;
    this.truncated = true;
  }

  toString(): string {
    return this.chunks.join("") + (this.truncated ? TRUNCATED_MARKER : "");
  }
}

export async function runCode(
  sandboxes: SandboxesClient,
  request: RunRequest,
  log: Logger = defaultLogger,
): Promise<RunResult> {
  const started = performance.now();
  const elapsed = () => Math.round(performance.now() - started);
  const name = sandboxName();
  let sandboxId: string | undefined;
  let outcome: Omit<RunResult, "sandboxId" | "durationMs">;
  try {
    try {
      const sandbox = await sandboxes.create({
        name,
        plan: PLAN,
        // Hard cap on the sandbox's life, enforced by Render, not by this process.
        timeoutSeconds: request.timeoutSeconds + SANDBOX_TIMEOUT_MARGIN_SECONDS,
        networkPolicy: networkPolicy(request.egress),
        // Nothing from process.env goes in. The guest can read every env value it's given, and this
        // process holds RENDER_API_KEY and RUNNER_TOKEN.
        env: {},
        wait: { timeoutMs: CREATE_WAIT_MS },
      });
      sandboxId = sandbox.id;
    } catch (err) {
      // The sandbox exists but never reached `running`. Keep its ID so `finally` can end it.
      if (err instanceof SandboxCreateWaitError) sandboxId = err.sandboxId;
      throw err;
    }

    await checkedExec(sandboxes, sandboxId, PREPARE_COMMAND, "preparing /work, /in and /out");
    await sandboxes.upload(sandboxId, "/work/main.py", request.code);
    for (const file of request.files) {
      await sandboxes.upload(sandboxId, `/in/${file.path}`, file.content);
    }

    const exec = await execUserCode(sandboxes, sandboxId, request.timeoutSeconds);
    // If the sandbox already ended there is nothing left to download.
    const files = exec.ended ? [] : await downloadOut(sandboxes, sandboxId);
    outcome = { stdout: exec.stdout, stderr: exec.stderr, exitCode: exec.exitCode, timedOut: exec.timedOut, files };
  } catch (err) {
    log(JSON.stringify({ msg: "run failed", sandboxId: sandboxId ?? null, durationMs: elapsed(), error: redact(err) }));
    throw err;
  } finally {
    // Every path comes through here: success, a timeout, a failed upload, a failed exec.
    await terminate(sandboxes, sandboxId, name, log);
  }
  const durationMs = elapsed();
  log(JSON.stringify({ msg: "run", sandboxId, exitCode: outcome.exitCode, timedOut: outcome.timedOut, durationMs }));
  return { ...outcome, sandboxId, durationMs };
}

/**
 * An error message that is safe to log or return: any secret this process holds, and anything that
 * looks like a Render API key, is replaced. SDK messages shouldn't contain the key, but a 502 body
 * goes to whoever called /run, so don't rely on it.
 */
export function redact(err: unknown, secrets = [process.env.RENDER_API_KEY, process.env.RUNNER_TOKEN]): string {
  let message = err instanceof Error ? err.message : String(err);
  for (const secret of secrets) {
    if (secret) message = message.split(secret).join("[redacted]");
  }
  return message.replace(/rnd_[A-Za-z0-9]+/g, "[redacted]");
}

type ExecOutcome = { stdout: string; stderr: string; exitCode: number | null; timedOut: boolean; ended: boolean };

async function execUserCode(
  sandboxes: SandboxesClient,
  sandboxId: string,
  timeoutSeconds: number,
): Promise<ExecOutcome> {
  const stdout = new CappedText();
  const stderr = new CappedText();
  const outcome = (exitCode: number | null, timedOut: boolean, ended = false): ExecOutcome => ({
    stdout: stdout.toString(),
    stderr: stderr.toString(),
    exitCode,
    timedOut,
    ended,
  });
  // A backstop in case the stream stays open after `timeout` fired, for example because a process
  // that escaped the group still holds stdout. The sandbox is terminated right after either way.
  const signal = AbortSignal.timeout(timeoutSeconds * 1000 + EXEC_GRACE_MS);
  try {
    for await (const event of await sandboxes.exec(sandboxId, runCommand(timeoutSeconds), undefined, signal)) {
      if (event.type === "exit") return outcome(event.exit_code, TIMEOUT_EXIT_CODES.has(event.exit_code));
      (event.stream === "stderr" ? stderr : stdout).add(event.data);
    }
    throw new Error("the command's output stream ended without an exit code");
  } catch (err) {
    // The sandbox hit its own hard cap mid-run.
    if (err instanceof SandboxEndedError) return outcome(null, true, true);
    if (err instanceof AbortError || signal.aborted) return outcome(null, true);
    throw err;
  }
}

async function checkedExec(sandboxes: SandboxesClient, sandboxId: string, command: string, what: string) {
  const { exitCode, stdout, stderr } = await sandboxes.exec(sandboxId, command).result();
  if (exitCode !== 0) throw new Error(`${what} failed (exit ${exitCode}): ${(stderr || stdout).slice(0, 500)}`);
  return stdout;
}

/** Every regular file in /out, as UTF-8 text, within the caps above. */
async function downloadOut(sandboxes: SandboxesClient, sandboxId: string): Promise<OutputFile[]> {
  const listing = await checkedExec(sandboxes, sandboxId, LIST_OUT_COMMAND, "listing /out");
  const entries = listing
    .split("\0")
    .filter(Boolean)
    .map((line) => {
      const tab = line.indexOf("\t");
      return { size: Number(line.slice(0, tab)), path: line.slice(tab + 1) };
    })
    .sort((a, b) => a.path.localeCompare(b.path))
    .slice(0, MAX_OUT_FILES);
  const files: OutputFile[] = [];
  let total = 0;
  for (const { size, path } of entries) {
    if (!(size <= MAX_OUT_FILE_BYTES) || total + size > MAX_OUT_TOTAL_BYTES) continue;
    // maxSizeBytes guards against the file growing between the listing and the download.
    const { data } = await sandboxes.download(sandboxId, `/out/${path}`, undefined, {
      maxSizeBytes: MAX_OUT_FILE_BYTES,
    });
    total += data.length;
    files.push({ path, content: data.toString("utf8") });
  }
  return files;
}

/**
 * Cleanup must not hang a request. `terminate()` takes no AbortSignal, so race it against a timer.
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
 * Terminates the sandbox. Without an ID (create failed before returning one), finds it by name.
 * Never throws: it runs in `finally`, where an error would hide the one that got us there. If it
 * fails, the sandbox's own `timeoutSeconds` still ends it.
 */
export async function terminate(
  sandboxes: SandboxesClient,
  sandboxId: string | undefined,
  name: string,
  log: Logger = defaultLogger,
): Promise<void> {
  try {
    const ids = sandboxId
      ? [sandboxId]
      : (await withinCleanupTimeout(sandboxes.list({ name })))
          .filter((entry) => entry.sandbox.status !== "terminated")
          .map((entry) => entry.sandbox.id);
    for (const id of ids) await withinCleanupTimeout(sandboxes.terminate(id));
  } catch (err) {
    log(
      JSON.stringify({
        msg: "terminate failed; the sandbox's timeout will end it",
        sandbox: sandboxId ?? name,
        error: redact(err),
      }),
    );
  }
}
