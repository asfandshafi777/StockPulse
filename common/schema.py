"""Self-healing database schema.

PostgreSQL only runs db/init.sql when its data volume is brand new. If the volume already existed (an older
run, an interrupted first start), the tables would be missing and every service would fail with
"relation ... does not exist". db/init.sql is fully idempotent (CREATE ... IF NOT EXISTS), so each service
applies it at start-up; an advisory lock keeps the parallel services from racing each other."""
import logging
import os

log = logging.getLogger("schema")
_HERE = os.path.dirname(__file__)
# inside the Docker images the file is common/schema.sql; when running from the source tree it is db/init.sql
SCHEMA_PATH = next((p for p in (os.path.join(_HERE, "schema.sql"), os.path.join(_HERE, "..", "db", "init.sql"))
                    if os.path.exists(p)), os.path.join(_HERE, "schema.sql"))
LOCK_ID = 7317


def ensure_schema(conn) -> bool:
    if not os.path.exists(SCHEMA_PATH):
        log.warning("schema file %s not found; skipping schema check", SCHEMA_PATH)
        return False
    with open(SCHEMA_PATH, "r", encoding="utf-8") as fh:
        sql = fh.read()
    try:
        with conn.cursor() as cur:
            cur.execute("SELECT pg_advisory_lock(%s)", (LOCK_ID,))
            try:
                cur.execute(sql)
                conn.commit()
            finally:
                conn.rollback() if conn.get_transaction_status() == 3 else None
                cur.execute("SELECT pg_advisory_unlock(%s)", (LOCK_ID,))
                conn.commit()
        log.info("database schema verified")
        return True
    except Exception:  # noqa: BLE001 - never stop a service from starting because of the check itself
        conn.rollback()
        log.exception("could not verify database schema")
        return False
