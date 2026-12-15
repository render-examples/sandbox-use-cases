// The run flow against a fake SDK: warm-on-miss, exit codes, and no leaked sandboxes.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AbortError, SandboxEndedError } from "@renderinc/sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readConfig, ROOT } from "../config.ts";
import { snapshotKey } from "../key.ts";
import { main, runRemote } from "../run.ts";
import { FakeSandboxes } from "./fake-sdk.ts";

let output: string;

beforeEach(() => {
  output = "";
  vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    output += String(chunk);
    return true;
  });
  vi.spyOn(process.stderr, "write").mockImplementation(() => true);
});

afterEach(() => {
  vi.restoreAllMocks();
});

const config = () => ({ ...readConfig({}), root: ROOT });

async function warmFake(): Promise<FakeSandboxes> {
  const fake = new FakeSandboxes();
  fake.snapshots.names.add(await snapshotKey(ROOT, "ts", "4c-8g"));
  return fake;
}

describe("runRemote", () => {
  it("restores, syncs, runs make test and deletes the sandbox", async () => {
    const fake = await warmFake();
    expect(await runRemote(fake.asClient(), config())).toBe(0);
    expect(fake.calls).toEqual([expect.stringMatching(/^create from ci-runner-ts-4c-8g-/), "terminate sbx-1"]);
    expect(fake.uploads).toEqual(["/tmp/ci-runner-sync.tgz"]);
    expect(fake.execs.at(-2)).toBe('cd "$HOME/ci-runner" && make test');
    expect(fake.live()).toEqual([]);
    expect(output).toMatch(
      /✓ passed · \d+\.\ds wall \(create \d+\.\ds · sync \d+\.\ds · test \d+\.\ds\) · 4c-8g · (<\$0\.001|~\$\d\.\d{3})\n$/,
    );
  });

  it("passes env and the hard timeout at restore, not at warm", async () => {
    const fake = new FakeSandboxes();
    await runRemote(fake.asClient(), { ...config(), egress: "deny-all" });
    const [warmBox, testBox] = [...fake.sandboxes.values()] as Record<string, unknown>[];
    expect(warmBox.env).toBeUndefined();
    expect(testBox).toMatchObject({ env: { CI: "true" }, timeoutSeconds: 600, networkPolicy: { type: "deny-all" } });
  });

  it("warms when the snapshot is missing, then retries once", async () => {
    const fake = new FakeSandboxes();
    expect(await runRemote(fake.asClient(), config())).toBe(0);
    const key = await snapshotKey(ROOT, "ts", "4c-8g");
    expect(fake.calls).toEqual([
      `create from ${key}`,
      "create", // the warm sandbox
      `snapshot ${key}`,
      "terminate sbx-1",
      `create from ${key}`,
      "terminate sbx-2",
    ]);
    expect(output).toContain(`no warm snapshot for ${key}, warming (one-time, ~90s)\n`);
    expect(fake.execs).toContain('cd "$HOME/ci-runner" && bash ci/setup.sh');
    expect(fake.live()).toEqual([]);
  });

  it("gives up if the snapshot is still missing after warming", async () => {
    const fake = new FakeSandboxes();
    fake.snapshots.create = async () => ({}) as never; // a snapshot that never shows up
    await expect(runRemote(fake.asClient(), config())).rejects.toThrow(/not found/);
    expect(fake.calls.filter((c) => c.startsWith("create from"))).toHaveLength(2);
    expect(fake.live()).toEqual([]);
  });

  it("propagates the remote exit code and deletes the sandbox on test failure", async () => {
    const fake = await warmFake();
    fake.makeTest = async function* () {
      yield { type: "output", stream: "stderr", data: "1 failed\n" };
      yield { type: "exit", exit_code: 2 };
    };
    expect(await runRemote(fake.asClient(), config())).toBe(2);
    expect(fake.live()).toEqual([]);
    expect(output).toMatch(/✗ exit 2 · /);
  });

  it("deletes the sandbox when the run throws", async () => {
    const fake = await warmFake();
    fake.makeTest = async function* () {
      yield { type: "output", stream: "stdout", data: "starting\n" };
      throw new SandboxEndedError("sandbox terminated", 409, "terminated");
    };
    await expect(runRemote(fake.asClient(), config())).rejects.toThrow("sandbox terminated");
    expect(fake.calls.at(-1)).toBe("terminate sbx-1");
    expect(fake.live()).toEqual([]);
  });

  it("downloads reports/ and counts the tests", async () => {
    const root = mkdtempSync(join(tmpdir(), "run-"));
    for (const file of ["package-lock.json", "compose.yaml", "ci/setup.sh", "app/migrations/001.sql"]) {
      mkdirSync(join(root, file, ".."), { recursive: true });
      writeFileSync(join(root, file), file);
    }
    const reports = mkdtempSync(join(tmpdir(), "reports-"));
    mkdirSync(join(reports, "reports"));
    writeFileSync(join(reports, "reports/junit.xml"), '<testcase name="a"/><testcase name="b"><failure/></testcase>');
    const fake = new FakeSandboxes();
    fake.snapshots.names.add(await snapshotKey(root, "ts", "4c-8g"));
    fake.reports = execFileSync("tar", ["-C", reports, "-czf", "-", "reports"]);
    fake.makeTest = async function* () {
      yield { type: "exit", exit_code: 1 };
    };

    expect(await runRemote(fake.asClient(), { ...config(), root })).toBe(1);
    expect(existsSync(join(root, "reports/junit.xml"))).toBe(true);
    expect(output).toContain("→ reports/ downloaded\n");
    expect(output).toMatch(/✗ 1 failed, 1 passed · /);
  });
});

describe("main", () => {
  it("returns 130 and deletes the sandbox on Ctrl-C during the tests", async () => {
    const fake = await warmFake();
    fake.makeTest = async function* (_command, signal) {
      yield { type: "output", stream: "stdout", data: "running…\n" };
      process.emit("SIGINT", "SIGINT"); // what the terminal sends on Ctrl-C
      if (!signal?.aborted) await new Promise((resolve) => signal?.addEventListener("abort", resolve));
      throw new AbortError();
    };
    expect(await main(["test"], fake.asClient())).toBe(130);
    expect(output).toContain("✗ interrupted, cleaning up…\n");
    expect(fake.live()).toEqual([]);
    expect(process.listenerCount("SIGINT")).toBe(0);
  });

  it("finds and deletes the sandbox by name on Ctrl-C before create() returns", async () => {
    const fake = await warmFake();
    fake.interruptDuringCreate = true;
    expect(await main(["test"], fake.asClient())).toBe(130);
    expect(fake.sandboxes.size).toBe(1);
    expect(fake.live()).toEqual([]);
  });

  it("returns 124 when the sandbox hits its timeout", async () => {
    const fake = await warmFake();
    fake.makeTest = async function* () {
      yield { type: "output", stream: "stdout", data: "hanging…\n" };
      throw new SandboxEndedError("sandbox terminated", 409, "terminated");
    };
    expect(await main(["test"], fake.asClient())).toBe(124);
    expect(fake.live()).toEqual([]);
  });

  it("returns 1 with a message for bad settings", async () => {
    vi.stubEnv("PLAN", "3c-6g");
    expect(await main(["test"], new FakeSandboxes().asClient())).toBe(1);
    expect(output).toContain("✗ PLAN must be one of 1c-2g, 2c-4g, 4c-8g, 8c-16g");
    vi.unstubAllEnvs();
  });

  it("deletes only this language's snapshots", async () => {
    const fake = new FakeSandboxes();
    for (const name of ["ci-runner-ts-4c-8g-aaa", "ci-runner-py-4c-8g-bbb", "ci-runner-ts-2c-4g-ccc"]) {
      fake.snapshots.names.add(name);
    }
    expect(await main(["clean-snapshots"], fake.asClient())).toBe(0);
    expect(fake.calls).toEqual(["delete snp-1", "delete snp-3"]);
    expect(output).toContain("✓ deleted 2 snapshots\n");
  });
});
