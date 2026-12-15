"""Applies app/migrations/*.sql in name order, once each. Run with `uv run python -m app.migrate`."""

from pathlib import Path

import psycopg

from app.db import connect

MIGRATIONS_DIR = Path(__file__).parent / "migrations"


def migrate(conn: psycopg.Connection) -> list[str]:
    conn.execute(
        "CREATE TABLE IF NOT EXISTS schema_migrations"
        " (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())"
    )
    applied = []
    for path in sorted(MIGRATIONS_DIR.glob("*.sql")):
        with conn.transaction():
            cur = conn.execute(
                "INSERT INTO schema_migrations (name) VALUES (%s) ON CONFLICT DO NOTHING",
                [path.name],
            )
            if cur.rowcount == 1:
                conn.execute(path.read_text())
                applied.append(path.name)
    return applied


if __name__ == "__main__":
    with connect() as conn:
        applied = migrate(conn)
    print(f"applied {', '.join(applied)}" if applied else "migrations up to date")
