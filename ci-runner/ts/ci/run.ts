// `make test-remote`: run `make test` on your working tree in a sandbox restored from the warm snapshot.
//
//   node ci/run.ts [test|warm|clean-snapshots]
//
// Exit code: the remote `make test` exit code; 1 for runner errors; 124 if the sandbox hit its timeout;
// 130 on Ctrl-C. The sandbox is deleted in every case.
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  AbortError,
  Render,
  type Sandbox,
  SandboxEndedError,
  type SandboxesClient,
  SandboxSnapshotNotFoundError,
} from "@renderinc/sdk";
import { type Config, ConfigError, checkCredentials, readConfig, WORKDIR } from "./config.ts";
import { formatBytes, formatSeconds, formatUsd, runCostUsd } from "./cost.ts";
import { snapshotKey } from "./key.ts";
import { execStream, getOrCreateGroup, log, sandboxName, terminate } from "./sandbox.ts";
import { countTests, fetchReports, syncTree, type TestCounts } from "./sync.ts";
import { cleanSnapshots, warm } from "./warm.ts";

export type Timings = { wall: number; create: number; sync: number; test: number; billed: number };

export async function runRemote(sandboxes: SandboxesClient, config: Config, signal?: AbortSignal): Promise<number> {
  const now = () => performance.now() / 1000;
  const started = now();
  const key = await snapshotKey(config.root, config.lang, config.plan);
  const group = await getOrCreateGroup(sandboxes, config.group);
  const name = sandboxName(config.lang);
  const timings: Timings = { wall: 0, create: 0, sync: 0, test: 0, billed: 0 };

  const restore = () =>
    sandboxes.create({
      sandboxGroupId: group.id,
      snapshotName: key, // the newest available snapshot with this name
      name,
      plan: config.plan, // a runtime snapshot restores only on its own plan
      timeoutSeconds: config.timeoutSeconds, // hard cap: a hung test can't keep billing
      env: config.env,
      ...(config.egress === "deny-all" ? { networkPolicy: { type: "deny-all" as const } } : {}),
      wait: { timeoutMs: 60_000, signal },
    });

  let sandboxId: string | undefined;
  let createdAt = now();
  let exitCode = 1;
  let counts: TestCounts | undefined;
  log(`→ restoring ${key} on ${config.plan}`);
  try {
    let sandbox: Sandbox;
    try {
      sandbox = await restore();
    } catch (err) {
      if (!(err instanceof SandboxSnapshotNotFoundError)) throw err;
      log(`no warm snapshot for ${key}, warming (one-time, about a minute)`);
      await warm(sandboxes, config, group.id, key, signal);
      createdAt = now();
      sandbox = await restore(); // retry once; a second miss is a real error
    }
    sandboxId = sandbox.id;
    timings.create = now() - createdAt;
    log(`→ sandbox ${sandboxId} ready (${formatSeconds(timings.create)})`);

    let t = now();
    const synced = await syncTree(sandboxes, sandboxId, config.root, signal);
    timings.sync = now() - t;
    log(`→ synced ${synced.files} files, ${formatBytes(synced.bytes)} (${formatSeconds(timings.sync)})`);

    log("→ make test");
    t = now();
    exitCode = await execStream(sandboxes, sandboxId, `cd "${WORKDIR}" && make test`, signal);
    timings.test = now() - t;
  } finally {
    // Reports first (they show why a test failed), then the sandbox. Ctrl-C comes through here too.
    if (sandboxId) {
      try {
        if (await fetchReports(sandboxes, sandboxId, config.root)) {
          log("→ reports/ downloaded");
          counts = countTests(join(config.root, "reports"));
        }
      } catch (err) {
        log(`! could not download reports/: ${(err as Error).message}`);
      }
    }
    await terminate(sandboxes, sandboxId, name);
    timings.billed = now() - createdAt;
  }
  timings.wall = now() - started;
  log(summary(exitCode, counts, timings, config));
  return exitCode;
}

/** `✓ 214 passed · 19.8s wall (create 1.9s · sync 0.6s · test 17.3s) · 4c-8g · ~$0.004` */
export function summary(exitCode: number, counts: TestCounts | undefined, timings: Timings, config: Config): string {
  const parts: string[] = [];
  if (exitCode !== 0 && !counts?.failed) parts.push(`exit ${exitCode}`);
  if (counts?.failed) parts.push(`${counts.failed} failed`);
  if (counts) parts.push(`${counts.passed} passed`);
  if (!counts && exitCode === 0) parts.push("passed");
  const { wall, create, sync, test, billed } = timings;
  return (
    `${exitCode === 0 ? "✓" : "✗"} ${parts.join(", ")} · ${formatSeconds(wall)} wall ` +
    `(create ${formatSeconds(create)} · sync ${formatSeconds(sync)} · test ${formatSeconds(test)}) · ` +
    `${config.plan} · ${formatUsd(runCostUsd(config.plan, billed))}`
  );
}

/** The CLI. `sandboxes` is injectable so the tests can pass a fake. */
export async function main(args: string[], sandboxes?: SandboxesClient): Promise<number> {
  const command = args[0] ?? "test";
  const controller = new AbortController();
  const onSigint = () => {
    if (!controller.signal.aborted) log("✗ interrupted, cleaning up…");
    controller.abort(); // every SDK call below takes this signal; `finally` blocks still run
  };
  process.on("SIGINT", onSigint);
  try {
    const config = readConfig();
    if (!sandboxes) {
      checkCredentials();
      sandboxes = new Render().sandboxes;
    }
    switch (command) {
      case "test":
        return await runRemote(sandboxes, config, controller.signal);
      case "warm": {
        const group = await getOrCreateGroup(sandboxes, config.group);
        const key = await snapshotKey(config.root, config.lang, config.plan);
        await warm(sandboxes, config, group.id, key, controller.signal);
        return 0;
      }
      case "clean-snapshots": {
        const group = await getOrCreateGroup(sandboxes, config.group);
        log(`✓ deleted ${await cleanSnapshots(sandboxes, config, group.id)} snapshots`);
        return 0;
      }
      default:
        throw new ConfigError(`unknown command "${command}" (expected test, warm or clean-snapshots)`);
    }
  } catch (err) {
    if (controller.signal.aborted || err instanceof AbortError) return 130;
    if (err instanceof SandboxEndedError) {
      log("✗ the sandbox ended before the tests finished (did it hit TIMEOUT_SECONDS?)");
      return 124;
    }
    log(`✗ ${err instanceof ConfigError ? "" : "error: "}${(err as Error).message}`);
    return 1;
  } finally {
    process.off("SIGINT", onSigint);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exit(await main(process.argv.slice(2)));
}
