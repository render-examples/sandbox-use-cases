import { SandboxNotRunningError } from "@renderinc/sdk";
import { describe, expect, it } from "vitest";
import { suspendSandbox, waitForStatus, wakeSandbox } from "../src/lifecycle.ts";
import { endTurn, memoryStore, sandboxForTurn } from "../src/session.ts";
import { FakeSandboxes } from "./fake-sdk.ts";

const fast = { intervalMs: 1 };

describe("suspendSandbox", () => {
  it("polls get() until the sandbox is suspended", async () => {
    const fake = new FakeSandboxes();
    const { id } = await fake.create();
    await suspendSandbox(fake.asClient(), id);
    expect((await fake.get(id)).status).toBe("suspended");
    expect(fake.calls.filter((c) => c.startsWith("get")).length).toBeGreaterThanOrEqual(2);
  });

  it("gives up at the deadline", async () => {
    const fake = new FakeSandboxes();
    fake.suspendPolls = 1_000_000;
    const { id } = await fake.create();
    await fake.suspend(id);
    await expect(waitForStatus(fake.asClient(), id, "suspended", { timeoutMs: 20, ...fast })).rejects.toThrow(
      /still suspending/,
    );
  });
});

describe("wakeSandbox", () => {
  it("wakes with an exec before waiting for running", async () => {
    const fake = new FakeSandboxes();
    const { id } = await fake.create();
    await suspendSandbox(fake.asClient(), id);
    await expect(fake.waitUntilRunning(id)).rejects.toBeInstanceOf(SandboxNotRunningError);
    const out = await wakeSandbox(fake.asClient(), id, "cat /work/state.txt");
    expect(out).toBe("ran cat /work/state.txt");
    expect((await fake.get(id)).status).toBe("running");
    const order = fake.calls.filter((c) => c.startsWith("exec") || c.startsWith("waitUntilRunning")).slice(-2);
    expect(order).toEqual([`exec ${id} cat /work/state.txt`, `waitUntilRunning ${id}`]);
  });

  it("retries with backoff when the group is full (HTTP 429)", async () => {
    const fake = new FakeSandboxes();
    const { id } = await fake.create();
    await suspendSandbox(fake.asClient(), id);
    fake.fullGroupFor = 2;
    await wakeSandbox(fake.asClient(), id, "true", { backoffMs: 1 });
    expect((await fake.get(id)).status).toBe("running");
  });

  it("gives up after its retries", async () => {
    const fake = new FakeSandboxes();
    const { id } = await fake.create();
    await suspendSandbox(fake.asClient(), id);
    fake.fullGroupFor = 10;
    await expect(wakeSandbox(fake.asClient(), id, "true", { retries: 2, backoffMs: 1 })).rejects.toMatchObject({
      statusCode: 429,
    });
  });
});

describe("agent session", () => {
  it("reuses and wakes the session's sandbox, and replaces a terminated one", async () => {
    const fake = new FakeSandboxes();
    const sandboxes = fake.asClient();
    const store = memoryStore();

    const first = await sandboxForTurn(sandboxes, store, "user-1");
    await endTurn(sandboxes, store, "user-1");
    expect((await fake.get(first)).status).toBe("suspended");

    expect(await sandboxForTurn(sandboxes, store, "user-1")).toBe(first);
    expect((await fake.get(first)).status).toBe("running");

    await fake.terminate(first);
    const replacement = await sandboxForTurn(sandboxes, store, "user-1");
    expect(replacement).not.toBe(first);
    expect(await store.get("user-1")).toBe(replacement);
  });
});
