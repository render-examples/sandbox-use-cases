// The HTTP layer: auth, validation, error mapping. The runner is swapped out; runner.test.ts covers it.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RunRequest } from "../src/policy.ts";
import type { RunResult } from "../src/runner.ts";
import { buildServer, tokenMatches } from "../src/server.ts";
import { FakeSandboxes } from "./fake-sdk.ts";

const TOKEN = "test-runner-token";
const auth = { authorization: `Bearer ${TOKEN}` };
const body = { language: "python", code: "print('hi')" };

const okResult: RunResult = {
  stdout: "hi\n",
  stderr: "",
  exitCode: 0,
  timedOut: false,
  files: [],
  sandboxId: "sbx-1",
  durationMs: 1234,
};

function server(run = vi.fn(async (_sandboxes: unknown, _request: RunRequest) => okResult)) {
  const fake = new FakeSandboxes();
  const app = buildServer({ sandboxes: fake.asClient(), runnerToken: TOKEN, log: () => {}, run });
  return { app, fake, run };
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("server", () => {
  it("GET /healthz is 200 and makes no SDK call", async () => {
    const { app, fake } = server();
    const res = await app.inject({ method: "GET", url: "/healthz" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });
    expect(fake.calls).toEqual([]);
  });

  it("POST /run without a token is 401, and nothing runs", async () => {
    const { app, run } = server();
    const res = await app.inject({ method: "POST", url: "/run", payload: body });
    expect(res.statusCode).toBe(401);
    expect(run).not.toHaveBeenCalled();
  });

  it.each([
    ["wrong token", "Bearer nope"],
    ["token with a different length", `Bearer ${TOKEN}x`],
    ["no Bearer prefix", TOKEN],
    ["empty bearer", "Bearer "],
    ["basic auth", `Basic ${TOKEN}`],
  ])("POST /run with %s is 401", async (_name, authorization) => {
    const { app, run } = server();
    const res = await app.inject({ method: "POST", url: "/run", headers: { authorization }, payload: body });
    expect(res.statusCode).toBe(401);
    expect(run).not.toHaveBeenCalled();
  });

  it("POST /run with a bad body is 400 with the reason", async () => {
    const { app, run } = server();
    const res = await app.inject({
      method: "POST",
      url: "/run",
      headers: auth,
      payload: { ...body, egress: { allow: ["https://evil.example.com"] } },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toMatch(/without a scheme/);
    expect(run).not.toHaveBeenCalled();
  });

  it("POST /run with valid input returns the run result", async () => {
    const { app, run } = server();
    const res = await app.inject({ method: "POST", url: "/run", headers: auth, payload: body });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual(okResult);
    expect(run.mock.calls[0]?.[1]).toEqual({ ...body, files: [], egress: "deny-all", timeoutSeconds: 10 });
  });

  it("maps SDK errors to 502 without leaking the API key", async () => {
    vi.stubEnv("RENDER_API_KEY", "rnd_leakme123");
    const { app } = server(
      vi.fn(async () => {
        throw new Error("auth failed for rnd_leakme123");
      }),
    );
    const res = await app.inject({ method: "POST", url: "/run", headers: auth, payload: body });
    expect(res.statusCode).toBe(502);
    expect(res.body).not.toContain("rnd_leakme123");
    expect(res.json().error).toBe("sandbox error: auth failed for [redacted]");
  });

  it("runs the real runner end to end against the fake SDK", async () => {
    const fake = new FakeSandboxes();
    const app = buildServer({ sandboxes: fake.asClient(), runnerToken: TOKEN, log: () => {} });
    const res = await app.inject({ method: "POST", url: "/run", headers: auth, payload: body });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ stdout: "hello from the sandbox\n", exitCode: 0, sandboxId: "sbx-1" });
    expect(fake.live()).toEqual([]);
  });

  it("refuses to build without a runner token", () => {
    expect(() => buildServer({ sandboxes: new FakeSandboxes().asClient(), runnerToken: "" })).toThrow(/RUNNER_TOKEN/);
  });
});

describe("tokenMatches", () => {
  it("matches only the exact bearer token", () => {
    expect(tokenMatches(`Bearer ${TOKEN}`, TOKEN)).toBe(true);
    expect(tokenMatches(undefined, TOKEN)).toBe(false);
    expect(tokenMatches(`Bearer ${TOKEN.slice(0, -1)}`, TOKEN)).toBe(false);
  });
});
