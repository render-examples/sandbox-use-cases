// Builds the warm snapshot: a sandbox with Docker, Postgres, deps and browsers installed and running.
// Runs only when the snapshot key changes (or on `make warm`).
import { type SandboxesClient, SandboxSnapshotNotReadyError } from "@renderinc/sdk";
import { type Config, SNAPSHOT_TTL_SECONDS, WARM_TIMEOUT_SECONDS, WORKDIR } from "./config.ts";
import { formatBytes, formatSeconds, formatUsd, runCostUsd, storageUsdPerMonth } from "./cost.ts";
import { execStream, log, sandboxName, terminate } from "./sandbox.ts";
import { syncTree } from "./sync.ts";

export async function warm(
  sandboxes: SandboxesClient,
  config: Config,
  groupId: string,
  key: string,
  signal?: AbortSignal,
): Promise<void> {
  const started = performance.now() / 1000;
  const name = sandboxName(config.lang);
  let sandboxId: string | undefined;
  log(`→ warming ${key} on ${config.plan}`);
  try {
    // No `env` here: whatever this sandbox sees ends up in the snapshot.
    const sandbox = await sandboxes.create({
      sandboxGroupId: groupId,
      name,
      plan: config.plan,
      timeoutSeconds: WARM_TIMEOUT_SECONDS,
      wait: { timeoutMs: 120_000, signal },
    });
    sandboxId = sandbox.id;
    log(`→ sandbox ${sandboxId} ready (${formatSeconds(performance.now() / 1000 - started)})`);

    const syncStarted = performance.now() / 1000;
    const synced = await syncTree(sandboxes, sandboxId, config.root, signal);
    const syncSeconds = performance.now() / 1000 - syncStarted;
    log(`→ synced ${synced.files} files, ${formatBytes(synced.bytes)} (${formatSeconds(syncSeconds)})`);

    log("→ ci/setup.sh");
    const setup = await execStream(sandboxes, sandboxId, `cd "${WORKDIR}" && bash ci/setup.sh`, signal);
    if (setup !== 0) throw new Error(`ci/setup.sh exited ${setup}`);

    // One full run warms the JIT, the page cache and the test tools' caches. The snapshot keeps them.
    log("→ make test (warm-up run)");
    const test = await execStream(sandboxes, sandboxId, `cd "${WORKDIR}" && make test`, signal);
    if (test !== 0) log(`! warm-up run exited ${test}; snapshotting anyway`);

    const snapshotStarted = performance.now() / 1000;
    const snapshot = await sandboxes.snapshots.create({
      sandboxId,
      kind: "runtime", // memory too: Docker and Postgres are running when we restore
      name: key,
      ttlSeconds: SNAPSHOT_TTL_SECONDS, // unused snapshots expire on their own; no cleanup job
      wait: { timeoutMs: 10 * 60_000, signal },
    });
    const size = snapshot.sizeBytes
      ? `, ${formatBytes(snapshot.sizeBytes)}, ${formatUsd(storageUsdPerMonth(snapshot.sizeBytes))}/month`
      : "";
    log(`→ snapshot ${key} captured (${formatSeconds(performance.now() / 1000 - snapshotStarted)}${size})`);
  } finally {
    await terminate(sandboxes, sandboxId, name);
  }
  const seconds = performance.now() / 1000 - started;
  log(`✓ warmed ${key} in ${formatSeconds(seconds)} · ${config.plan} · ${formatUsd(runCostUsd(config.plan, seconds))}`);
}

/** Deletes this language's snapshots in the group. Rarely needed: snapshots expire after their TTL. */
export async function cleanSnapshots(sandboxes: SandboxesClient, config: Config, groupId: string): Promise<number> {
  const prefix = `ci-runner-${config.lang}-`;
  let deleted = 0;
  let cursor: string | undefined;
  for (;;) {
    const page = await sandboxes.snapshots.list({ sandboxGroupId: groupId, cursor, limit: 100 });
    for (const { snapshot } of page) {
      if (!snapshot.name?.startsWith(prefix)) continue;
      try {
        await sandboxes.snapshots.delete({ sandboxGroupId: groupId, snapshotId: snapshot.id });
        log(`→ deleted ${snapshot.id} ${snapshot.name}`);
        deleted++;
      } catch (err) {
        if (!(err instanceof SandboxSnapshotNotReadyError)) throw err;
        log(`! skipped ${snapshot.id} ${snapshot.name}: still being captured`);
      }
    }
    if (page.length === 0) break; // a short page isn't the last one; only an empty page is
    cursor = page.at(-1)?.cursor;
  }
  return deleted;
}
