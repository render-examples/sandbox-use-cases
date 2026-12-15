import os
from collections.abc import Iterator

import psycopg

DEFAULT_DATABASE_URL = "postgres://postgres:postgres@localhost:5432/app"


def database_url() -> str:
    return os.environ.get("DATABASE_URL", DEFAULT_DATABASE_URL)


def connect() -> psycopg.Connection:
    return psycopg.connect(database_url(), autocommit=True)


def get_conn() -> Iterator[psycopg.Connection]:
    """FastAPI dependency: one connection per request."""
    with connect() as conn:
        yield conn
