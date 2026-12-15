"""The app: `uv run uvicorn app.server:app`. Applies pending migrations on startup."""

from contextlib import asynccontextmanager
from pathlib import Path
from typing import Annotated, Any

import psycopg
from fastapi import Body, Depends, FastAPI, Response
from fastapi.responses import FileResponse, JSONResponse
from psycopg.rows import dict_row

from app.db import connect, get_conn
from app.migrate import migrate
from app.todos import ValidationError, parse_id, parse_title

INDEX_HTML = Path(__file__).parent / "public" / "index.html"
COLUMNS = "id::int, title, done"

Conn = Annotated[psycopg.Connection, Depends(get_conn)]
Json = Annotated[dict[str, Any] | None, Body()]


@asynccontextmanager
async def lifespan(_app: FastAPI):
    with connect() as conn:
        migrate(conn)
    yield


app = FastAPI(lifespan=lifespan)


@app.exception_handler(ValidationError)
def validation_error(_request, exc: ValidationError) -> JSONResponse:
    return JSONResponse({"error": str(exc)}, status_code=400)


def not_found() -> JSONResponse:
    return JSONResponse({"error": "not found"}, status_code=404)


@app.get("/")
def index() -> FileResponse:
    return FileResponse(INDEX_HTML)


@app.get("/healthz")
def healthz(conn: Conn) -> dict:
    conn.execute("SELECT 1")
    return {"ok": True}


@app.get("/api/todos")
def list_todos(conn: Conn) -> list[dict]:
    return conn.cursor(row_factory=dict_row).execute(f"SELECT {COLUMNS} FROM todos ORDER BY id").fetchall()


@app.post("/api/todos", status_code=201)
def create_todo(conn: Conn, body: Json = None) -> dict:
    title = parse_title((body or {}).get("title"))
    cur = conn.cursor(row_factory=dict_row)
    return cur.execute(f"INSERT INTO todos (title) VALUES (%s) RETURNING {COLUMNS}", [title]).fetchone()


@app.patch("/api/todos/{todo_id}")
def update_todo(todo_id: str, conn: Conn, body: Json = None):
    done = (body or {}).get("done")
    if not isinstance(done, bool):
        raise ValidationError("done must be a boolean")
    cur = conn.cursor(row_factory=dict_row)
    row = cur.execute(
        f"UPDATE todos SET done = %s WHERE id = %s RETURNING {COLUMNS}", [done, parse_id(todo_id)]
    ).fetchone()
    return row or not_found()


@app.delete("/api/todos/{todo_id}", status_code=204)
def delete_todo(todo_id: str, conn: Conn):
    cur = conn.execute("DELETE FROM todos WHERE id = %s", [parse_id(todo_id)])
    return Response(status_code=204) if cur.rowcount else not_found()
