// End-to-end check: suspend a sandbox, wake it, and prove memory, processes and files survived.
// Prints one PASS or FAIL line per assertion and exits non-zero if any fail. The sandbox is
// terminated in `finally`, so it's cleaned up even when a step throws.
//
//   npm run e2e               # about 2 minutes
//   E2E_IDLE=1 npm run e2e    # also checks idle auto-suspend (adds 5+ minutes)
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { Render, type SandboxesClient, SandboxNotFoundError, SandboxNotRunningError } from "@renderinc/sdk";
import { suspendSandbox, waitForStatus, wakeSandbox } from "../src/lifecycle.ts";

const PORT = 8000;
const STATE = `saved before suspend ${new Date().toISOString()}`;
const COUNTER_PY = readFileSync(new URL("../sandbox/counter.py", import.meta.url), "utf8");

let failures = 0;
function check(ok: boolean, label: string, detail = ""): void {
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}: ${label}${detail ? ` (${detail})` : ""}`);
}
const info = (line: string) => console.log(`  ${line}`);
const seconds = (since: number) => `${((Date.now() - since) / 1000).toFixed(1)}s`;

type Hit = { count: number; pid: number };

/** One request to the counter from inside the sandbox. This is an exec, so it also wakes it. */
async function hitInside(sandboxes: SandboxesClient, id: string): Promise<Hit> {
  const py = `import urllib.request; print(urllib.request.urlopen('http://localhost:${PORT}/').read().decode())`;
  const { stdout, exitCode, stderr } = await sandboxes.exec(id, `python3 -c "${py}"`).result();
  if (exitCode !== 0) throw new Error(`counter request failed: ${stderr}`);
  return JSON.parse(stdout) as Hit;
}

/** One request to the counter's public URL, retried until `deadlineMs` while the sandbox resumes. */
async function hitPublic(url: string, deadlineMs: number): Promise<{ hit: Hit; attempts: number }> {
  const deadline = Date.now() + deadlineMs;
  for (let attempts = 1; ; attempts++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
      if (res.ok) return { hit: (await res.json()) as Hit, attempts };
      if (Date.now() >= deadline) throw new Error(`HTTP ${res.status} from ${url}`);
    } catch (err) {
      if (Date.now() >= deadline) throw err;
    }
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  }
}

async function main(): Promise<void> {
  const { sandboxes } = new Render(); // reads RENDER_API_KEY and RENDER_WORKSPACE_ID
  let id: string | undefined;
  try {
    // 1. Create a sandbox, write a file, and start a server that keeps a counter in memory.
    const created = await sandboxes.create({
      name: `pause-resume-e2e-${Date.now()}`,
      exposePorts: [PORT],
      timeoutSeconds: 1800, // a safety net: the sandbox ends after 30 minutes even if cleanup fails
      wait: true,
    });
    id = created.id;
    const url = created.exposedPorts?.find((p) => p.port === PORT)?.url;
    info(`sandbox ${id}, public URL ${url ?? "(none)"}`);
    check(Boolean(url), "create: sandbox is running and port 8000 has a public URL");
    if (!url) throw new Error("no public URL; does this workspace have sandbox ingress?");

    await sandboxes.exec(id, "mkdir -p /work").result();
    await sandboxes.upload(id, "/work/state.txt", STATE);
    await sandboxes.upload(id, "/work/counter.py", COUNTER_PY);
    await sandboxes
      .exec(id, `cd /work; PORT=${PORT} setsid nohup python3 counter.py >server.log 2>&1 </dev/null &`)
      .result();
    let first: Hit | undefined;
    for (let i = 0; i < 30 && !first; i++) {
      first = await hitInside(sandboxes, id).catch(() => undefined);
      if (!first) await new Promise((resolve) => setTimeout(resolve, 500));
    }
    if (!first) throw new Error("counter server didn't start; see /work/server.log in the sandbox");
    await hitInside(sandboxes, id);
    const before = await hitInside(sandboxes, id);
    const publicBefore = await hitPublic(url, 60_000);
    const n = publicBefore.hit.count;
    check(
      before.count === 3 && n === 4 && publicBefore.hit.pid === first.pid,
      "create: wrote /work/state.txt, started the counter server, counter at N=4",
      `pid ${first.pid}`,
    );

    // 2. Suspend, and poll until the sandbox is `suspended`.
    let t = Date.now();
    await suspendSandbox(sandboxes, id);
    check(true, "suspend: status reached suspended", `observed ${seconds(t)}`);

    // Reading status doesn't wake a suspended sandbox.
    await new Promise((resolve) => setTimeout(resolve, 10_000));
    const stillSuspended = (await sandboxes.get(id)).status;
    check(stillSuspended === "suspended", "suspend: polling get() for 10s left it suspended", stillSuspended);

    // waitUntilRunning() doesn't wake it either: it throws on a suspended sandbox.
    const waitErr = await sandboxes.waitUntilRunning(id, { timeoutMs: 10_000 }).catch((err: unknown) => err);
    check(
      waitErr instanceof SandboxNotRunningError,
      "suspend: waitUntilRunning() throws SandboxNotRunningError while suspended",
      waitErr instanceof Error ? waitErr.constructor.name : "resolved",
    );

    // 3. Resume with a harmless exec, then wait for `running` with a separate deadline.
    t = Date.now();
    const state = await wakeSandbox(sandboxes, id, "cat /work/state.txt");
    const status = (await sandboxes.get(id)).status;
    check(status === "running", "resume: exec woke the sandbox and it is running", `observed ${seconds(t)}`);

    // 4. The file, the process and its memory all survived.
    check(state === STATE, "state: /work/state.txt is intact");
    const after = await hitInside(sandboxes, id);
    check(after.pid === first.pid, "state: server has the same PID", `pid ${after.pid}`);
    check(after.count === n + 1, "state: counter returned N+1, so memory survived", `got ${after.count}, N=${n}`);

    // 5. Suspend again, then wake it with a request to the public URL.
    await suspendSandbox(sandboxes, id);
    check((await sandboxes.get(id)).status === "suspended", "suspend again: status reached suspended");
    t = Date.now();
    const woke = await hitPublic(url, 120_000);
    check(
      woke.hit.count === n + 2 && woke.hit.pid === first.pid,
      "public URL: request woke the sandbox and the counter kept going",
      `got ${woke.hit.count} after ${woke.attempts} attempt(s), observed ${seconds(t)}`,
    );

    if (process.env.E2E_IDLE === "1") await idleCheck(sandboxes);
  } finally {
    // 6. Clean up, even if a step above failed.
    if (id) {
      await sandboxes.terminate(id);
      const final = await waitForStatus(sandboxes, id, "terminated", { timeoutMs: 60_000 }).catch((err: unknown) =>
        err instanceof SandboxNotFoundError ? "terminated" : String(err),
      );
      check(final === "terminated", "cleanup: sandbox terminated", id);
    }
  }
}

/** A sandbox with the shortest idle timeout auto-suspends when nothing calls it. */
async function idleCheck(sandboxes: SandboxesClient): Promise<void> {
  // The docs say positive values must be at least 300. Record what the API does with 60.
  const probe = await sandboxes
    .create({ name: `pause-resume-idle-probe-${Date.now()}`, idleTimeoutSeconds: 60, timeoutSeconds: 600 })
    .then(async (s) => {
      await sandboxes.terminate(s.id);
      return `accepted, returned idleTimeoutSeconds=${s.idleTimeoutSeconds}`;
    })
    .catch((err: Error) => `rejected: ${err.message}`);
  info(`idleTimeoutSeconds=60: ${probe}`);

  const idleSeconds = Number(process.env.E2E_IDLE_SECONDS ?? 300);
  let id: string | undefined;
  try {
    const s = await sandboxes.create({
      name: `pause-resume-idle-${Date.now()}`,
      idleTimeoutSeconds: idleSeconds,
      timeoutSeconds: 1800,
      wait: true,
    });
    id = s.id;
    const t = Date.now();
    await waitForStatus(sandboxes, id, "suspended", { timeoutMs: (idleSeconds + 300) * 1000, intervalMs: 10_000 });
    check(
      true,
      `idle: auto-suspended after idleTimeoutSeconds=${idleSeconds} with no suspend call`,
      `observed ${seconds(t)}`,
    );
  } catch (err) {
    check(false, `idle: auto-suspended after idleTimeoutSeconds=${idleSeconds}`, (err as Error).message);
  } finally {
    if (id) await sandboxes.terminate(id);
  }
}

function commit(): string {
  try {
    return execSync("git rev-parse HEAD", { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "unknown";
  }
}

try {
  await main();
} catch (err) {
  check(false, "e2e run completed", (err as Error).message);
}
console.log(`COMMIT=${commit()}`);
console.log(`VERIFIED_AT=${new Date().toISOString()}`);
process.exitCode = failures === 0 ? 0 : 1;
