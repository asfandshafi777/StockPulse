-- StockPulse schema (six tables, per proposal section 6)
CREATE TABLE IF NOT EXISTS companies (
    id            SERIAL PRIMARY KEY,
    name          TEXT,
    symbol        TEXT NOT NULL,
    exchange      TEXT NOT NULL DEFAULT 'UNKNOWN',
    shares_outstanding NUMERIC,
    sector        TEXT,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (symbol, exchange)
);

CREATE TABLE IF NOT EXISTS data_sources (
    id          SERIAL PRIMARY KEY,
    name        TEXT NOT NULL UNIQUE,
    kind        TEXT NOT NULL,
    description TEXT
);

INSERT INTO data_sources (name, kind, description) VALUES
    ('massive', 'api', 'Massive REST API (daily history, volume, company details)'),
    ('alphavantage', 'api', 'Alpha Vantage REST API (earlier data only)'),
    ('finnhub',      'api', 'Finnhub REST API (quote, company profile)'),
    ('csv',          'file', 'CSV inbox sample dataset with deliberate faults')
ON CONFLICT (name) DO NOTHING;

CREATE TABLE IF NOT EXISTS stock_records (
    id         BIGSERIAL PRIMARY KEY,
    symbol     TEXT NOT NULL,
    source     TEXT NOT NULL REFERENCES data_sources(name),
    ts         TIMESTAMPTZ NOT NULL,
    open       NUMERIC(18,4),
    high       NUMERIC(18,4),
    low        NUMERIC(18,4),
    close      NUMERIC(18,4) NOT NULL,
    prev_close NUMERIC(18,4),
    volume     BIGINT,
    flagged    TEXT,
    ingested_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (symbol, source, ts)
);
CREATE INDEX IF NOT EXISTS idx_stock_symbol_ts ON stock_records (symbol, ts DESC);

CREATE TABLE IF NOT EXISTS market_analytics (
    id            BIGSERIAL PRIMARY KEY,
    symbol        TEXT NOT NULL,
    as_of_date    DATE NOT NULL,
    name          TEXT,
    price         NUMERIC(18,4),
    price_ts      TIMESTAMPTZ,
    volume        BIGINT,
    market_cap    NUMERIC(24,2),
    cap_is_calculated BOOLEAN NOT NULL DEFAULT FALSE,
    market_share  NUMERIC(8,4),
    change_1d     NUMERIC(10,4),
    change_1w     NUMERIC(10,4),
    change_1m     NUMERIC(10,4),
    rank_cap      INT,
    rank_price    INT,
    rank_volume   INT,
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (symbol, as_of_date)
);

CREATE TABLE IF NOT EXISTS staging_files (
    id         SERIAL PRIMARY KEY,
    file_path  TEXT NOT NULL UNIQUE,
    source     TEXT NOT NULL,
    checksum   TEXT NOT NULL,
    status     TEXT NOT NULL DEFAULT 'pending'
               CHECK (status IN ('pending','processing','done','failed')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS processing_batches (
    batch_id      TEXT PRIMARY KEY,
    file_path     TEXT NOT NULL,
    attempts      INT NOT NULL DEFAULT 0,
    status        TEXT NOT NULL DEFAULT 'pending',
    records_ok    INT NOT NULL DEFAULT 0,
    records_bad   INT NOT NULL DEFAULT 0,
    failure_details TEXT,
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- v2.0 additions (idempotent): company profile facts and the date a volume figure belongs to.
ALTER TABLE companies ADD COLUMN IF NOT EXISTS logo_url    TEXT;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS website     TEXT;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS country     TEXT;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS ipo_date    TEXT;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS currency    TEXT;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS description TEXT;
ALTER TABLE market_analytics ADD COLUMN IF NOT EXISTS volume_ts TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS idx_staging_status ON staging_files (status, updated_at);

-- v2.1 (idempotent): speeds up every "one point per day" query (sparklines, history, trend, performance).
-- Measured on 310,000 quote rows (about 3 months of 5-minute polling): sparkline query 450 ms -> 118 ms.
CREATE INDEX IF NOT EXISTS idx_stock_daily ON stock_records (symbol, ((ts AT TIME ZONE 'UTC')::date), ((source = 'finnhub')), ts DESC);
