// Small helpers around the Render SDK that both warm.ts and run.ts use.
import { randomBytes } from "node:crypto";
import type { SandboxesClient, SandboxGroup } from "@renderinc/sdk";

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
    if (page.length < 100) break;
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

/** Runs `command` with `bash -c` in the sandbox, streams its output live, and returns its exit code. */
export async function execStream(
  sandboxes: SandboxesClient,
  sandboxId: string,
  command: string,
  signal?: AbortSignal,
): Promise<number> {
  for await (const event of await sandboxes.exec(sandboxId, command, undefined, signal)) {
    if (event.type === "exit") return event.exit_code;
    (event.stream === "stderr" ? process.stderr : process.stdout).write(event.data);
  }
  throw new Error(`exec ended without an exit code: ${command}`);
}

/** Runs `command` and returns its exit code without printing its output. */
export async function execQuiet(sandboxes: SandboxesClient, sandboxId: string, command: string): Promise<number> {
  const { exitCode } = await sandboxes.exec(sandboxId, command).result();
  return exitCode;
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
      : (await sandboxes.list({ name }))
          .filter((entry) => entry.sandbox.status !== "terminated")
          .map((entry) => entry.sandbox.id);
    for (const id of ids) {
      await sandboxes.terminate(id);
      log(`→ sandbox ${id} deleted`);
    }
  } catch (err) {
    log(`! could not delete sandbox ${sandboxId ?? name}: ${(err as Error).message} (its timeout will end it)`);
  }
}
