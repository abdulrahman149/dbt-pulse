import os
import queue
import threading
import time
from contextlib import contextmanager

from dotenv import load_dotenv
import psycopg
from psycopg.rows import dict_row

load_dotenv()

DATABASE_URL = os.getenv("DATABASE_URL")
if not DATABASE_URL:
    raise RuntimeError("DATABASE_URL is not set in backend/.env")

DB_POOL_MAX_SIZE = max(1, int(os.getenv("DB_POOL_MAX_SIZE", "10")))
DB_CONNECT_TIMEOUT = max(1, int(os.getenv("DB_CONNECT_TIMEOUT", "5")))
DB_IDLE_PING_SECONDS = max(5, int(os.getenv("DB_IDLE_PING_SECONDS", "30")))


class PoolExhaustedError(RuntimeError):
    """Raised when no database connection slot is available within timeout."""


class _BoundedConnectionPool:
    """Lightweight thread-safe bounded psycopg connection pool with liveness checks."""

    def __init__(
        self,
        dsn: str,
        max_size: int = 10,
        connect_timeout: int = 5,
        idle_ping_seconds: int = 30,
    ) -> None:
        self._dsn = dsn
        self._connect_timeout = connect_timeout
        self._idle_ping_seconds = idle_ping_seconds
        self._slots = threading.BoundedSemaphore(max_size)
        self._idle: queue.LifoQueue[tuple[psycopg.Connection, float]] = queue.LifoQueue(
            maxsize=max_size
        )

    def _open_connection(self) -> psycopg.Connection:
        return psycopg.connect(
            self._dsn,
            row_factory=dict_row,
            connect_timeout=self._connect_timeout,
        )

    def _is_alive(self, conn: psycopg.Connection, returned_at: float) -> bool:
        if conn.closed or conn.broken:
            return False
        if (time.monotonic() - returned_at) >= self._idle_ping_seconds:
            try:
                conn.execute("SELECT 1")
                conn.rollback()
            except Exception:
                try:
                    conn.close()
                except Exception:
                    pass
                return False
        return True

    @contextmanager
    def connection(self):
        acquired = self._slots.acquire(timeout=self._connect_timeout)
        if not acquired:
            raise PoolExhaustedError("Database connection pool exhausted.")

        conn: psycopg.Connection | None = None
        try:
            while True:
                try:
                    candidate, returned_at = self._idle.get_nowait()
                except queue.Empty:
                    conn = self._open_connection()
                    break
                if self._is_alive(candidate, returned_at):
                    conn = candidate
                    break

            yield conn
        except Exception:
            if conn is not None and not conn.closed:
                try:
                    conn.rollback()
                except Exception:
                    conn.close()
            raise
        finally:
            if conn is not None:
                if conn.closed or conn.broken:
                    try:
                        conn.close()
                    except Exception:
                        pass
                else:
                    try:
                        # Ensure no uncommitted transaction state leaks to the next borrower
                        if conn.info.transaction_status != psycopg.pq.TransactionStatus.IDLE:
                            conn.rollback()
                        self._idle.put_nowait((conn, time.monotonic()))
                    except Exception:
                        try:
                            conn.close()
                        except Exception:
                            pass
            self._slots.release()

    def close_all(self) -> None:
        while True:
            try:
                conn, _ = self._idle.get_nowait()
            except queue.Empty:
                break
            try:
                if not conn.closed:
                    conn.close()
            except Exception:
                pass


_pool = _BoundedConnectionPool(
    DATABASE_URL,
    max_size=DB_POOL_MAX_SIZE,
    connect_timeout=DB_CONNECT_TIMEOUT,
    idle_ping_seconds=DB_IDLE_PING_SECONDS,
)


@contextmanager
def get_db():
    with _pool.connection() as conn:
        yield conn


def check_db_health() -> bool:
    try:
        with get_db() as conn:
            conn.execute("SELECT 1")
        return True
    except Exception:
        return False


def close_db_pool() -> None:
    _pool.close_all()


_V02_MIGRATION_STATEMENTS = (
    """
    CREATE TABLE IF NOT EXISTS column_lineage_edges (
        id BIGSERIAL PRIMARY KEY,
        project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        source_node_id TEXT,
        source_column TEXT,
        target_node_id TEXT NOT NULL,
        target_column TEXT NOT NULL,
        transformation_type TEXT NOT NULL CHECK (
            transformation_type IN ('passthrough', 'renamed', 'derived', 'source', 'unknown')
        ),
        expression TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        CHECK ((source_node_id IS NULL) = (source_column IS NULL))
    )
    """,
    """
    CREATE INDEX IF NOT EXISTS idx_cll_edges_target
        ON column_lineage_edges (project_id, target_node_id, lower(target_column))
    """,
    """
    CREATE INDEX IF NOT EXISTS idx_cll_edges_source
        ON column_lineage_edges (project_id, source_node_id, lower(source_column))
        WHERE source_node_id IS NOT NULL
    """,
    """
    CREATE INDEX IF NOT EXISTS idx_cll_edges_project_target_node
        ON column_lineage_edges (project_id, target_node_id)
    """,
    """
    CREATE TABLE IF NOT EXISTS column_lineage_status (
        project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        unique_id TEXT NOT NULL,
        dialect TEXT,
        status TEXT NOT NULL CHECK (status IN ('complete', 'partial', 'skipped', 'failed')),
        warning_code TEXT,
        warning_message TEXT,
        column_warnings JSONB NOT NULL DEFAULT '{}'::jsonb,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (project_id, unique_id)
    )
    """,
    """
    CREATE INDEX IF NOT EXISTS idx_cll_status_project_status
        ON column_lineage_status (project_id, status)
    """,
)


def ensure_v02_schema() -> None:
    """Idempotently create v0.2 column-lineage tables and indexes on existing databases."""
    with get_db() as conn:
        for stmt in _V02_MIGRATION_STATEMENTS:
            conn.execute(stmt)
        conn.commit()
