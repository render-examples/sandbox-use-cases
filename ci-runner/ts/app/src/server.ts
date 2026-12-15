import { readFile } from "node:fs/promises";
import Fastify, { type FastifyInstance } from "fastify";
import type pg from "pg";
import { parseId, parseTitle } from "./todos.ts";

const INDEX_HTML = new URL("../public/index.html", import.meta.url);

type Todo = { id: number; title: string; done: boolean };
const COLUMNS = "id::int, title, done";

export function buildServer(pool: pg.Pool): FastifyInstance {
  const app = Fastify();

  app.get("/", async (_req, reply) => {
    reply.type("text/html").send(await readFile(INDEX_HTML));
  });

  app.get("/healthz", async () => {
    await pool.query("SELECT 1");
    return { ok: true };
  });

  app.get("/api/todos", async () => {
    const { rows } = await pool.query<Todo>(`SELECT ${COLUMNS} FROM todos ORDER BY id`);
    return rows;
  });

  app.post<{ Body: { title?: unknown } }>("/api/todos", async (req, reply) => {
    const title = parseTitle(req.body?.title);
    if (!title.ok) return reply.code(400).send({ error: title.error });
    const { rows } = await pool.query<Todo>(
      `INSERT INTO todos (title) VALUES ($1) RETURNING ${COLUMNS}`,
      [title.value],
    );
    return reply.code(201).send(rows[0]);
  });

  app.patch<{ Params: { id: string }; Body: { done?: unknown } }>("/api/todos/:id", async (req, reply) => {
    const id = parseId(req.params.id);
    if (!id.ok) return reply.code(400).send({ error: id.error });
    if (typeof req.body?.done !== "boolean") return reply.code(400).send({ error: "done must be a boolean" });
    const { rows } = await pool.query<Todo>(
      `UPDATE todos SET done = $2 WHERE id = $1 RETURNING ${COLUMNS}`,
      [id.value, req.body.done],
    );
    if (rows.length === 0) return reply.code(404).send({ error: "not found" });
    return rows[0];
  });

  app.delete<{ Params: { id: string } }>("/api/todos/:id", async (req, reply) => {
    const id = parseId(req.params.id);
    if (!id.ok) return reply.code(400).send({ error: id.error });
    const { rowCount } = await pool.query("DELETE FROM todos WHERE id = $1", [id.value]);
    return reply.code(rowCount ? 204 : 404).send();
  });

  return app;
}
