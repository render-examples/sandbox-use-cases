"""Talks to a real Postgres at DATABASE_URL (see compose.yaml / `make db-up`)."""

import pytest
from fastapi.testclient import TestClient

from app.db import connect
from app.server import app


@pytest.fixture
def client():
    with TestClient(app) as client:  # runs the lifespan, which applies migrations
        with connect() as conn:
            conn.execute("TRUNCATE todos RESTART IDENTITY")
        yield client


def test_creates_and_lists_todos(client):
    created = client.post("/api/todos", json={"title": " write tests "})
    assert created.status_code == 201
    assert created.json() == {"id": 1, "title": "write tests", "done": False}
    assert client.get("/api/todos").json() == [{"id": 1, "title": "write tests", "done": False}]


def test_rejects_an_empty_title(client):
    res = client.post("/api/todos", json={"title": ""})
    assert res.status_code == 400
    assert res.json() == {"error": "title is required"}


def test_marks_a_todo_done(client):
    client.post("/api/todos", json={"title": "ship it"})
    res = client.patch("/api/todos/1", json={"done": True})
    assert res.json() == {"id": 1, "title": "ship it", "done": True}


def test_deletes_a_todo(client):
    client.post("/api/todos", json={"title": "temporary"})
    assert client.delete("/api/todos/1").status_code == 204
    assert client.delete("/api/todos/1").status_code == 404


def test_reports_health(client):
    assert client.get("/healthz").json() == {"ok": True}
