// The sandbox lifecycle against a fake SDK: what goes in, what comes out, and that nothing leaks.
import { SandboxCreateWaitError, SandboxEndedError } from "@renderinc/sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseRunRequest } from "../src/policy.ts";
import {
  MAX_OUT_FILE_BYTES,
  MAX_OUT_FILES,
  MAX_OUTPUT_BYTES,
  redact,
  runCode,
  SANDBOX_TIMEOUT_MARGIN_SECONDS,
  TRUNCATED_MARKER,
  terminate,
} from "../src/runner.ts";
import { FakeSandboxes } from "./fake-sdk.ts";

let logs: string[];
const log = (line: string) => logs.push(line);
const request = (body: Record<string, unknown> = {}) =>
  parseRunRequest({ language: "python", code: "print(1)", ...body });

beforeEach(() => {
  logs = [];
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("runCode", () => {
  it("creates, uploads, runs, downloads /out and terminates", async () => {
    const fake = new FakeSandboxes();
    fake.out.set("result.csv", "total\n6\n");
    const result = await runCode(fake.asClient(), request({ files: [{ path: "input.csv", content: "a\n1\n" }] }), log);

    expect(result).toMatchObject({
      stdout: "hello from the sandbox\n",
      stderr: "",
      exitCode: 0,
      timedOut: false,
      files: [{ path: "result.csv", content: "total\n6\n" }],
      sandboxId: "sbx-1",
    });
    expect(result.durationMs).toBeGreaterThanOrEqual(0);
    expect(fake.uploads).toEqual(
      new Map([
        ["/work/main.py", "print(1)"],
        ["/in/input.csv", "a\n1\n"],
      ]),
    );
    expect(fake.execs[1]).toBe("cd /work || exit 1; timeout -s KILL 10 python3 /work/main.py < /dev/null; exit $?");
    expect(fake.calls.at(-1)).toBe("terminate sbx-1");
    expect(fake.live()).toEqual([]);
  });

  it("creates a small sandbox with a hard timeout and a run-ai-code- name", async () => {
    const fake = new FakeSandboxes();
    await runCode(fake.asClient(), request({ timeoutSeconds: 7 }), log);
    expect(fake.created()).toMatchObject({
      plan: "1c-2g",
      timeoutSeconds: 7 + SANDBOX_TIMEOUT_MARGIN_SECONDS,
      name: expect.stringMatching(/^run-ai-code-[0-9a-f]{8}$/),
      wait: { timeoutMs: expect.any(Number) },
    });
  });

  it("uses deny-all egress by default", async () => {
    const fake = new FakeSandboxes();
    await runCode(fake.asClient(), request(), log);
    expect(fake.created().networkPolicy).toEqual({ type: "deny-all" });
  });

  it("passes an allow-list through as HTTPS rules", async () => {
    const fake = new FakeSandboxes();
    await runCode(fake.asClient(), request({ egress: { allow: ["pypi.org", "*.pythonhosted.org"] } }), log);
    expect(fake.created().networkPolicy).toEqual({
      type: "allow-list",
      rules: [
        { domain: "pypi.org", protocol: "https" },
        { domain: "*.pythonhosted.org", protocol: "https" },
      ],
    });
  });

  it("gives the guest an empty env even when this process holds secrets", async () => {
    vi.stubEnv("RENDER_API_KEY", "rnd_supersecret");
    vi.stubEnv("RUNNER_TOKEN", "runner-secret");
    const fake = new FakeSandboxes();
    await runCode(fake.asClient(), request(), log);
    expect(fake.created().env).toEqual({});
    expect(JSON.stringify([...fake.sandboxes.values()])).not.toContain("secret");
  });

  it("reports a guest-side timeout (exit 137 from timeout -s KILL) as timedOut", async () => {
    const fake = new FakeSandboxes();
    fake.userCode = async function* () {
      yield { type: "output", stream: "stdout", data: "looping\n" };
      yield { type: "exit", exit_code: 137 };
    };
    const result = await runCode(fake.asClient(), request({ timeoutSeconds: 5 }), log);
    expect(result).toMatchObject({ exitCode: 137, timedOut: true, stdout: "looping\n" });
    expect(fake.execs[1]).toContain("timeout -s KILL 5 ");
    expect(fake.live()).toEqual([]);
  });

  it("treats exit 124 as a timeout too, and a plain failure as not one", async () => {
    for (const [code, timedOut] of [
      [124, true],
      [1, false],
    ] as const) {
      const fake = new FakeSandboxes();
      fake.userCode = async function* () {
        yield { type: "exit", exit_code: code };
      };
      expect(await runCode(fake.asClient(), request(), log)).toMatchObject({ exitCode: code, timedOut });
    }
  });

  it("reports a sandbox that hit its hard cap mid-run as timedOut, and still terminates", async () => {
    const fake = new FakeSandboxes();
    fake.userCode = async function* () {
      yield { type: "output", stream: "stderr", data: "partial\n" };
      throw new SandboxEndedError("sandbox sbx-1 is terminated", 409, "terminated");
    };
    const result = await runCode(fake.asClient(), request(), log);
    expect(result).toMatchObject({ exitCode: null, timedOut: true, stderr: "partial\n", files: [] });
    expect(fake.calls).not.toContain("download /out/result.csv");
    expect(fake.calls.at(-1)).toBe("terminate sbx-1");
  });

  it("truncates stdout and stderr at 256 KiB each", async () => {
    const fake = new FakeSandboxes();
    const chunk = "x".repeat(100 * 1024);
    fake.userCode = async function* () {
      for (let i = 0; i < 5; i++) yield { type: "output", stream: "stdout", data: chunk };
      yield { type: "output", stream: "stderr", data: "small" };
      yield { type: "exit", exit_code: 0 };
    };
    const result = await runCode(fake.asClient(), request(), log);
    expect(result.stdout).toBe("x".repeat(MAX_OUTPUT_BYTES) + TRUNCATED_MARKER);
    expect(result.stderr).toBe("small");
  });

  it("downloads every file in /out, sorted, within the caps", async () => {
    const fake = new FakeSandboxes();
    fake.out.set("b.txt", "b");
    fake.out.set("a.txt", "a");
    fake.out.set("nested/c.txt", "c");
    fake.out.set("huge.bin", "x".repeat(MAX_OUT_FILE_BYTES + 1));
    const result = await runCode(fake.asClient(), request(), log);
    expect(result.files).toEqual([
      { path: "a.txt", content: "a" },
      { path: "b.txt", content: "b" },
      { path: "nested/c.txt", content: "c" },
    ]);
  });

  it("returns at most MAX_OUT_FILES files", async () => {
    const fake = new FakeSandboxes();
    for (let i = 0; i < MAX_OUT_FILES + 5; i++) fake.out.set(`f${String(i).padStart(2, "0")}`, "x");
    expect((await runCode(fake.asClient(), request(), log)).files).toHaveLength(MAX_OUT_FILES);
  });

  it("terminates when an upload fails, and rethrows", async () => {
    const fake = new FakeSandboxes();
    fake.uploadError = new Error("upload refused");
    await expect(runCode(fake.asClient(), request(), log)).rejects.toThrow("upload refused");
    expect(fake.calls.at(-1)).toBe("terminate sbx-1");
    expect(fake.live()).toEqual([]);
  });

  it("terminates when exec fails, and rethrows", async () => {
    const fake = new FakeSandboxes();
    fake.userCode = async function* () {
      yield* [];
      throw new Error("stream broke");
    };
    await expect(runCode(fake.asClient(), request(), log)).rejects.toThrow("stream broke");
    expect(fake.live()).toEqual([]);
  });

  it("terminates a sandbox that was created but never reached running", async () => {
    const fake = new FakeSandboxes();
    const create = fake.create.bind(fake);
    fake.create = async (input) => {
      const sandbox = await create(input);
      throw new SandboxCreateWaitError(`created sandbox ${sandbox.id}, but it is not running`, sandbox.id, null);
    };
    await expect(runCode(fake.asClient(), request(), log)).rejects.toThrow(SandboxCreateWaitError);
    expect(fake.live()).toEqual([]);
  });

  it("finds the sandbox by name when create failed without returning an ID", async () => {
    const fake = new FakeSandboxes();
    const create = fake.create.bind(fake);
    fake.create = async (input) => {
      await create(input);
      throw new Error("connection reset");
    };
    await expect(runCode(fake.asClient(), request(), log)).rejects.toThrow("connection reset");
    expect(fake.live()).toEqual([]);
  });

  it("logs one line per run with IDs and outcome, never code or output", async () => {
    const fake = new FakeSandboxes();
    await runCode(fake.asClient(), request({ code: "print('top secret code')" }), log);
    expect(logs).toHaveLength(1);
    expect(JSON.parse(logs[0] ?? "")).toEqual({
      msg: "run",
      sandboxId: "sbx-1",
      exitCode: 0,
      timedOut: false,
      durationMs: expect.any(Number),
    });
    expect(logs[0]).not.toMatch(/top secret|hello from/);
  });
});

describe("terminate", () => {
  it("never throws, and logs instead", async () => {
    const fake = new FakeSandboxes();
    fake.terminateError = new Error("API down");
    await expect(terminate(fake.asClient(), "sbx-9", "run-ai-code-x", log)).resolves.toBeUndefined();
    expect(logs[0]).toContain("API down");
  });

  it("still returns the run's result when cleanup fails", async () => {
    const fake = new FakeSandboxes();
    fake.terminateError = new Error("API down");
    const result = await runCode(fake.asClient(), request(), log);
    expect(result.exitCode).toBe(0);
  });
});

describe("redact", () => {
  it("removes the secrets this process holds and anything shaped like a Render key", () => {
    const message = redact(new Error("bad key rnd_abc123 and token t0k3n and other rnd_ZZZ9"), ["t0k3n"]);
    expect(message).toBe("bad key [redacted] and token [redacted] and other [redacted]");
  });
});
