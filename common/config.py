"""Shared configuration read from environment variables."""
import os


def env(name: str, default: str | None = None) -> str | None:
    return os.environ.get(name, default)


from urllib.parse import quote

# Connection parameters are kept as separate values (not one DSN string) so that passwords containing spaces,
# quotes or '@' can never break the connection string.
POSTGRES_PARAMS = {
    "host": env("POSTGRES_HOST", "postgres"),
    "port": int(env("POSTGRES_PORT", "5432")),
    "dbname": env("POSTGRES_DB", "stockpulse"),
    "user": env("POSTGRES_USER", "stockpulse"),
    "password": env("POSTGRES_PASSWORD", "stockpulse"),
    "connect_timeout": 10,
}
# Kept for tools that want a DSN string.
POSTGRES_DSN = " ".join(f"{k}={v}" for k, v in POSTGRES_PARAMS.items())


def _rabbitmq_url() -> str:
    explicit = env("RABBITMQ_URL")
    if explicit:
        return explicit
    user, pwd = quote(env("RABBITMQ_USER", "guest"), safe=""), quote(env("RABBITMQ_PASSWORD", "guest"), safe="")
    return f"amqp://{user}:{pwd}@{env('RABBITMQ_HOST', 'rabbitmq')}:5672/"


RABBITMQ_URL = _rabbitmq_url()
REDIS_URL = env("REDIS_URL", "redis://redis:6379/0")
CORS_ORIGINS = [o.strip() for o in env("CORS_ORIGINS", "http://localhost:8080,http://127.0.0.1:8080").split(",") if o.strip()]
STALE_REPLAY_MINUTES = int(env("STALE_REPLAY_MINUTES", "10"))
STAGING_DIR = env("STAGING_DIR", "/data/staging")
INBOX_DIR = env("INBOX_DIR", "/data/inbox")
STATE_DIR = env("STATE_DIR", "/data/state")
PUSHGATEWAY_URL = env("PUSHGATEWAY_URL", "pushgateway:9091")

QUEUE_NAME = "stockpulse.batches"
DLQ_NAME = "stockpulse.batches.dlq"
DLX_NAME = "stockpulse.dlx"
REDIS_CHANNEL = "stockpulse:updates"
MAX_ATTEMPTS = int(env("MAX_ATTEMPTS", "3"))

FINNHUB_KEY = env("FINNHUB_API_KEY", "")
MASSIVE_KEY = env("MASSIVE_API_KEY", "")
MASSIVE_BASE_URL = env("MASSIVE_BASE_URL", "https://api.massive.com")   # Massive (formerly Polygon.io) REST API
# Proposal: a watchlist of about 10 to 15 listed companies.
WATCHLIST = [s.strip().upper() for s in env(
    "WATCHLIST", "AAPL,MSFT,GOOGL,AMZN,NVDA,META,TSLA,JPM,V,WMT,XOM,JNJ").split(",") if s.strip()]

# Free-plan limits ("a polling interval within the quota"):
#  - Finnhub: 60 calls/minute  -> quotes for the whole watchlist on every run
#  - Massive: 5 calls/minute, end-of-day data, about 2 years of history -> a few calls per run, spaced out
MASSIVE_CALLS_PER_RUN = int(env("MASSIVE_CALLS_PER_RUN", "4"))
MASSIVE_CALL_SPACING_SECONDS = float(env("MASSIVE_CALL_SPACING_SECONDS", "12.5"))
MASSIVE_DAILY_CALL_CAP = int(env("MASSIVE_DAILY_CALL_CAP", "1000"))   # safety guard only; the plan has no daily cap
MASSIVE_DAILY_REFRESH_HOURS = float(env("MASSIVE_DAILY_REFRESH_HOURS", "20"))
MASSIVE_OVERVIEW_REFRESH_HOURS = float(env("MASSIVE_OVERVIEW_REFRESH_HOURS", "168"))
MASSIVE_HISTORY_DAYS = int(env("MASSIVE_HISTORY_DAYS", "400"))        # a little over 1 year, enough for the 1Y chart
FH_PROFILE_REFRESH_HOURS = float(env("FH_PROFILE_REFRESH_HOURS", "24"))
INGEST_INTERVAL_MIN = int(env("INGEST_INTERVAL_MIN", "5"))

# Optional public contact details for the website footer. Nothing is shown unless it is set in .env.
SITE = {k: (env(v, "") or "").strip() for k, v in {
    "email": "CONTACT_EMAIL", "location": "CONTACT_LOCATION", "github": "SOCIAL_GITHUB_URL",
    "linkedin": "SOCIAL_LINKEDIN_URL", "x": "SOCIAL_X_URL", "youtube": "SOCIAL_YOUTUBE_URL"}.items()}
