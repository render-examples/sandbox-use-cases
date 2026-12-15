// Talks to a real Postgres at DATABASE_URL (see compose.yaml / `make db-up`).
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createPool } from "../../src/db.ts";
import { migrate } from "../../src/migrate.ts";
import { buildServer } from "../../src/server.ts";

const pool = createPool();
const app = buildServer(pool);

beforeAll(async () => {
  await migrate(pool);
});

beforeEach(async () => {
  await pool.query("TRUNCATE todos RESTART IDENTITY");
});

afterAll(async () => {
  await app.close();
  await pool.end();
});

describe("todos API", () => {
  it("creates and lists todos", async () => {
    const created = await app.inject({ method: "POST", url: "/api/todos", payload: { title: " write tests " } });
    expect(created.statusCode).toBe(201);
    expect(created.json()).toEqual({ id: 1, title: "write tests", done: false });

    const list = await app.inject({ method: "GET", url: "/api/todos" });
    expect(list.json()).toEqual([{ id: 1, title: "write tests", done: false }]);
  });

  it("rejects an empty title", async () => {
    const res = await app.inject({ method: "POST", url: "/api/todos", payload: { title: "" } });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: "title is required" });
  });

  it("marks a todo done", async () => {
    await app.inject({ method: "POST", url: "/api/todos", payload: { title: "ship it" } });
    const res = await app.inject({ method: "PATCH", url: "/api/todos/1", payload: { done: true } });
    expect(res.json()).toEqual({ id: 1, title: "ship it", done: true });
  });

  it("deletes a todo", async () => {
    await app.inject({ method: "POST", url: "/api/todos", payload: { title: "temporary" } });
    expect((await app.inject({ method: "DELETE", url: "/api/todos/1" })).statusCode).toBe(204);
    expect((await app.inject({ method: "DELETE", url: "/api/todos/1" })).statusCode).toBe(404);
  });

  it("reports health", async () => {
    const res = await app.inject({ method: "GET", url: "/healthz" });
    expect(res.json()).toEqual({ ok: true });
  });
});
