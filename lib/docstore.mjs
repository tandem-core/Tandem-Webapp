// Records in Postgres, for deployments whose disk doesn't last (Vercel: each
// instance's /tmp is cleared when it stops). Every record is a JSON document
// keyed by kind and id, so the shapes the app already uses don't change.
//
// Used when DATABASE_URL (or POSTGRES_URL) is set, as the Neon integration in
// the Vercel Marketplace does. Without it (the Raspberry Pi, local development)
// the modules that call this keep using files under DATA_DIR.
// TANDEM_STORAGE=files forces files even when a database URL is set.
import { neon } from "@neondatabase/serverless";

export const databaseUrl = (env = process.env) => env.DATABASE_URL || env.POSTGRES_URL || null;
export const usingDatabase = (env = process.env) => Boolean(databaseUrl(env)) && env.TANDEM_STORAGE !== "files";

const SCHEMA = `CREATE TABLE IF NOT EXISTS tandem_documents (
  kind text NOT NULL,
  id text NOT NULL,
  body jsonb NOT NULL,
  version integer NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (kind, id)
)`;

let runQuery = null; // (text, params) => Promise<row[]>
let ready = null;

/** Replaces the database connection, for tests. `fn(text, params)` resolves to rows. */
export function useQuery(fn) {
  runQuery = fn;
  ready = null;
}

async function q(text, params = []) {
  if (!runQuery) {
    const url = databaseUrl();
    if (!url) throw new Error("No database configured. Set DATABASE_URL.");
    const sql = neon(url);
    runQuery = (t, p) => sql.query(t, p);
  }
  ready ??= runQuery(SCHEMA).catch((err) => {
    ready = null;
    throw err;
  });
  await ready;
  return runQuery(text, params);
}

/** @returns {Promise<object|null>} */
export async function getDoc(kind, id) {
  const rows = await q("SELECT body FROM tandem_documents WHERE kind = $1 AND id = $2", [kind, id]);
  return rows[0]?.body ?? null;
}

/** Every document of a kind, oldest first. */
export async function listDocs(kind) {
  const rows = await q("SELECT body FROM tandem_documents WHERE kind = $1 ORDER BY updated_at, id", [kind]);
  return rows.map((r) => r.body);
}

export async function putDoc(kind, id, body) {
  await q(
    `INSERT INTO tandem_documents (kind, id, body) VALUES ($1, $2, $3::jsonb)
     ON CONFLICT (kind, id) DO UPDATE SET body = EXCLUDED.body, version = tandem_documents.version + 1, updated_at = now()`,
    [kind, id, JSON.stringify(body)],
  );
}

/** Stores the document only if there is none yet. Returns true if it was stored. */
export async function insertIfAbsent(kind, id, body) {
  const rows = await q(
    "INSERT INTO tandem_documents (kind, id, body) VALUES ($1, $2, $3::jsonb) ON CONFLICT (kind, id) DO NOTHING RETURNING id",
    [kind, id, JSON.stringify(body)],
  );
  return rows.length > 0;
}

/** Deletes documents of a kind not written for `ms` milliseconds. */
export async function deleteOlderThan(kind, ms) {
  await q("DELETE FROM tandem_documents WHERE kind = $1 AND updated_at < now() - ($2::text || ' milliseconds')::interval", [kind, String(Math.round(ms))]);
}

/**
 * Read-modify-write that survives two server instances writing at once: the
 * write only lands if nobody else wrote in between, otherwise `fn` runs again
 * on the newer document.
 * @param {(current: object|null) => Promise<{ body: object, result?: any }>} fn
 * @returns {Promise<any>} fn's result
 */
export async function updateDoc(kind, id, fn, { attempts = 8 } = {}) {
  for (let i = 0; i < attempts; i++) {
    const rows = await q("SELECT body, version FROM tandem_documents WHERE kind = $1 AND id = $2", [kind, id]);
    const current = rows[0] ?? null;
    const { body, result } = await fn(current ? current.body : null);
    const written = current
      ? await q(
          "UPDATE tandem_documents SET body = $3::jsonb, version = version + 1, updated_at = now() WHERE kind = $1 AND id = $2 AND version = $4 RETURNING id",
          [kind, id, JSON.stringify(body), current.version],
        )
      : await q("INSERT INTO tandem_documents (kind, id, body) VALUES ($1, $2, $3::jsonb) ON CONFLICT (kind, id) DO NOTHING RETURNING id", [kind, id, JSON.stringify(body)]);
    if (written.length) return result;
  }
  throw new Error(`Couldn't save ${kind}/${id}: it kept changing underneath`);
}
