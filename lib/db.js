/*
 * Acesso ao Postgres. Na Vercel a conexão vem de DATABASE_URL (ou POSTGRES_URL), criada ao ligar
 * o banco Neon em Storage. Os testes e o modo local usam o PGlite (Postgres em memória).
 *
 * Interface: { query(sql, params) -> {rows}, tx(async (q) => ...) }
 */
import pg from 'pg';

export const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS server_keys (
     id            INT PRIMARY KEY,
     public_key    TEXT NOT NULL,
     sealed_private TEXT NOT NULL,
     salt          TEXT NOT NULL,
     iv            TEXT NOT NULL,
     created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
   )`,
  `CREATE TABLE IF NOT EXISTS rooms (
     id               TEXT PRIMARY KEY,
     name_enc         TEXT NOT NULL,
     admin_token_hash TEXT NOT NULL,
     status           TEXT NOT NULL DEFAULT 'OPEN',
     created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
     drawn_at         TIMESTAMPTZ
   )`,
  `CREATE TABLE IF NOT EXISTS participants (
     id          TEXT PRIMARY KEY,
     room_id     TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
     seq         BIGSERIAL,
     name_enc    TEXT NOT NULL,
     public_key  TEXT NOT NULL,
     token_hash  TEXT NOT NULL,
     result_enc  TEXT,
     is_admin    BOOLEAN NOT NULL DEFAULT false,
     joined_at   TIMESTAMPTZ NOT NULL DEFAULT now()
   )`,
  `CREATE INDEX IF NOT EXISTS participants_room_idx ON participants(room_id, seq)`,
];

export function connectionStringFromEnv() {
  return process.env.DATABASE_URL || process.env.POSTGRES_URL || '';
}

export function createPgDb(connectionString) {
  const pool = new pg.Pool({ connectionString, max: 3, idleTimeoutMillis: 10_000 });
  return {
    query: (sql, params) => pool.query(sql, params),
    async tx(fn) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const out = await fn((sql, params) => client.query(sql, params));
        await client.query('COMMIT');
        return out;
      } catch (e) {
        await client.query('ROLLBACK').catch(() => {});
        throw e;
      } finally {
        client.release();
      }
    },
  };
}

export function createPgliteDb(pglite) {
  return {
    query: (sql, params) => pglite.query(sql, params),
    tx: (fn) => pglite.transaction((t) => fn((sql, params) => t.query(sql, params))),
  };
}

export async function migrate(db) {
  for (const stmt of SCHEMA) await db.query(stmt);
}
