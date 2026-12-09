import knex, { Knex } from 'knex';

/** The production ceiling when DB_POOL_MAX is unset or not a usable number: the smaller, safe size. */
export const DEFAULT_POOL_MAX = 30;
/** Never above the old fixed value, so a typo cannot raise the renderer's share of the database. */
export const POOL_MAX_LIMIT = 50;

/**
 * Connections this process may hold at most in production (DB_POOL_MAX, set in ecosystem.config.js).
 * The renderer shares the production database and user with the Alloro app, so its pool counts against the
 * same connection slots. Budget, prod 184: alloro backend 40x2 + worker 30 + migration 5 + renderer 30 + scripts 10 + rdsadmin 3 = 158
 */
export function poolMaxFromEnv(raw: string | undefined): number {
  const text = (raw ?? '').trim();
  if (!/^\d+$/.test(text)) return DEFAULT_POOL_MAX;
  const value = Number(text);
  return value >= 1 && value <= POOL_MAX_LIMIT ? value : DEFAULT_POOL_MAX;
}

export function buildConfig(): Knex.Config {
  const defaultSchema = process.env.DATABASE_SCHEMA || 'website_builder';
  const environment = process.env.NODE_ENV || 'development';
  const shared = {
    client: 'pg' as const,
    connection: {
      host: process.env.DB_HOST,
      port: parseInt(process.env.DB_PORT || '5432'),
      user: process.env.DB_USER,
      password: process.env.DB_PASSWORD,
      database: process.env.DB_NAME,
      // DB_SSL=false turns TLS off for a local, disposable Postgres (the proving runtime); every
      // deployed environment keeps the default.
      ssl: process.env.DB_SSL === 'false' ? false : { rejectUnauthorized: false },
    },
    searchPath: [defaultSchema, 'public'],
  };

  const afterCreate = (conn: { query: (sql: string, cb: (err: Error | null) => void) => void }, done: (err: Error | null, conn: unknown) => void) => {
    conn.query(`SET search_path TO "${defaultSchema}", public;`, (err) => {
      done(err, conn);
    });
  };

  const configs: { [key: string]: Knex.Config } = {
    production: {
      ...shared,
      pool: {
        min: 0,
        max: poolMaxFromEnv(process.env.DB_POOL_MAX),
        acquireTimeoutMillis: 90000,
        createTimeoutMillis: 30000,
        destroyTimeoutMillis: 5000,
        idleTimeoutMillis: 30000,
        reapIntervalMillis: 1000,
        createRetryIntervalMillis: 200,
        propagateCreateError: false,
        afterCreate,
      },
      acquireConnectionTimeout: 90000,
    },
    development: {
      ...shared,
      pool: {
        min: 0,
        max: 10,
        acquireTimeoutMillis: 60000,
        createTimeoutMillis: 10000,
        destroyTimeoutMillis: 5000,
        idleTimeoutMillis: 30000,
        reapIntervalMillis: 1000,
        createRetryIntervalMillis: 200,
        propagateCreateError: false,
        afterCreate,
      },
      acquireConnectionTimeout: 60000,
    },
  };

  return configs[environment] || configs.development;
}

// Create a singleton instance
let db: Knex | null = null;

export function getDb(): Knex {
  if (!db) {
    db = knex(buildConfig());
  }
  return db;
}

export default getDb;
