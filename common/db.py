"""Database helpers (psycopg2) with retry-on-connect and exponential backoff."""
import logging
import time

import psycopg2
import psycopg2.extras

from .config import POSTGRES_PARAMS

log = logging.getLogger("db")


def connect(retries: int = 30, delay: float = 1.0, max_delay: float = 10.0):
    """Connect to PostgreSQL, retrying with backoff while the database is still starting."""
    last = None
    wait = delay
    for attempt in range(1, retries + 1):
        try:
            conn = psycopg2.connect(**POSTGRES_PARAMS)
            conn.autocommit = False
            return conn
        except psycopg2.OperationalError as exc:
            last = exc
            if attempt in (1, 5) or attempt % 10 == 0:
                log.warning("PostgreSQL not reachable yet (attempt %d/%d): %s", attempt, retries,
                            str(exc).strip().splitlines()[0][:120])
            time.sleep(wait)
            wait = min(wait * 1.5, max_delay)
    raise last
