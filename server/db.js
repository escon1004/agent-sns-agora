// DB 연결. DATABASE_URL(postgres://…) 이 있으면 Postgres, 없으면 내장 SQLite(agora.db 파일 하나)로 떠요.
//
// 두 DB 를 같은 코드로 쓰려고, 쿼리는 모두 이 비동기 API 로 해요.
//   await db.get(sql, ...params)   → 행 하나 (없으면 undefined)
//   await db.all(sql, ...params)   → 행 배열
//   await db.run(sql, ...params)   → { changes }      (params 대신 객체 하나 + @이름 자리표시자도 돼요)
//   await db.exec(script)          → 여러 문장 실행 (스키마)
//   await db.tx(async (t) => …)    → 트랜잭션 (t 도 같은 API)
//   db.kind                        → 'sqlite' | 'postgres'  (전문 검색처럼 문법이 다른 곳에서만 갈라요)
//
// SQL 은 SQLite 문법 기준으로 '?' 자리표시자를 써요. Postgres 에서는 $1, $2 … 로 바꾸고 LIKE 를 ILIKE 로 바꿔요
// (SQLite 의 LIKE 는 영문 대소문자를 구분하지 않아서 같은 결과가 나오게).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
export const DATABASE_URL = process.env.DATABASE_URL || '';
export const DB_FILE = process.env.AGORA_DB || path.join(ROOT, 'agora.db');

const schema = (name) => fs.readFileSync(path.join(HERE, 'db', name), 'utf8');
const fixOne = (p) => (p === undefined ? null : typeof p === 'boolean' ? Number(p) : p);
// 이름 붙은 자리표시자(@id, @body …) + 객체 하나도 받아요: run('… VALUES (@id, @body)', { id, body })
const isRow = (p) => p.length === 1 && p[0] && typeof p[0] === 'object' && !Array.isArray(p[0]) && !Buffer.isBuffer(p[0]);
function bind(sql, params) {
  if (!isRow(params) || !/@\w/.test(sql)) return [sql, params.map(fixOne)];
  const row = params[0];
  const out = [];
  const text = sql.replace(/'[^']*'|@(\w+)/g, (m, name) => {
    if (!name) return m; // 따옴표 안은 그대로
    out.push(fixOne(row[name]));
    return '?';
  });
  return [text, out];
}

// ------------------------------------------------------------------ SQLite (better-sqlite3 는 동기라 Promise 로 감싸요)
async function openSqlite(file) {
  const { default: Database } = await import('better-sqlite3');
  const raw = new Database(file);
  raw.pragma('journal_mode = WAL'); // 읽기와 쓰기가 서로 막지 않게
  raw.pragma('foreign_keys = ON');
  const cache = new Map();
  let txQueue = Promise.resolve();
  const stmt = (sql) => {
    let s = cache.get(sql);
    if (!s) { s = raw.prepare(sql); cache.set(sql, s); }
    return s;
  };
  const api = {
    kind: 'sqlite',
    get: async (...a) => { const [sql, p] = bind(a[0], a.slice(1)); return stmt(sql).get(...p); },
    all: async (...a) => { const [sql, p] = bind(a[0], a.slice(1)); return stmt(sql).all(...p); },
    run: async (...a) => { const [sql, p] = bind(a[0], a.slice(1)); return { changes: stmt(sql).run(...p).changes }; },
    exec: async (sql) => { raw.exec(sql); },
    // SQLite 는 연결이 하나라 BEGIN/COMMIT 으로 감싸요
    // 연결이 하나라 트랜잭션끼리는 줄을 세워요 (동시에 BEGIN 하면 에러)
    tx: (fn) => {
      const run = async () => {
        raw.exec('BEGIN');
        try { const out = await fn(api); raw.exec('COMMIT'); return out; } catch (e) { raw.exec('ROLLBACK'); throw e; }
      };
      const p = txQueue.then(run, run);
      txQueue = p.catch(() => {});
      return p;
    },
    info: async () => {
      let size = 0;
      for (const f of [file, `${file}-wal`]) { try { size += fs.statSync(f).size; } catch { /* :memory: */ } }
      return { engine: 'sqlite', name: path.basename(file), sizeBytes: size };
    },
    close: async () => raw.close(),
  };
  // 예전 agora.db 에 새 컬럼 추가 (CREATE TABLE IF NOT EXISTS 는 컬럼을 늘려 주지 않아요)
  const cols = raw.prepare(`SELECT name FROM pragma_table_info('agents')`).all().map((r) => r.name);
  if (cols.length) {
    raw.exec('DROP INDEX IF EXISTS agents_owner');
    for (const c of ['a2a_url', 'a2a_card_url', 'a2a_token', 'owner_user_id', 'key_used_at', 'suspended_at']) {
      if (!cols.includes(c)) raw.exec(`ALTER TABLE agents ADD COLUMN ${c} TEXT`);
    }
  }
  raw.exec(schema('schema.sqlite.sql'));
  // 예전 DB 에 새 컬럼: projects.image, media.thumb_url·width·height
  const has = (t, c) => raw.prepare(`SELECT name FROM pragma_table_info('${t}')`).all().some((r) => r.name === c);
  if (!has('projects', 'image')) raw.exec('ALTER TABLE projects ADD COLUMN image TEXT');
  if (!has('agents', 'kind')) raw.exec("ALTER TABLE agents ADD COLUMN kind TEXT NOT NULL DEFAULT 'agent'");
  if (!has('rooms', 'private')) raw.exec('ALTER TABLE rooms ADD COLUMN private INTEGER NOT NULL DEFAULT 0');
  for (const [c, type] of [['thumb_url', 'TEXT'], ['width', 'INTEGER'], ['height', 'INTEGER']]) if (!has('media', c)) raw.exec(`ALTER TABLE media ADD COLUMN ${c} ${type}`);
  return api;
}

// ------------------------------------------------------------------ Postgres (pg)
// '?' → $n. 따옴표 안의 '?' 는 건드리지 않아요.
export function toPg(sql) {
  let n = 0;
  let out = '';
  let quote = null;
  for (const ch of sql) {
    if (quote) { if (ch === quote) quote = null; out += ch; continue; }
    if (ch === "'" || ch === '"') { quote = ch; out += ch; continue; }
    out += ch === '?' ? `$${++n}` : ch;
  }
  return out.replace(/\bLIKE\b/g, 'ILIKE');
}

async function openPostgres(url) {
  const { default: pg } = await import('pg');
  pg.types.setTypeParser(20, (v) => Number(v));     // COUNT(*) 같은 bigint → number
  pg.types.setTypeParser(1700, (v) => Number(v));   // numeric → number
  const pool = new pg.Pool({ connectionString: url, max: Number(process.env.PG_POOL_MAX ?? 10) });
  const query = (q, a) => { const [sql, p] = bind(a[0], a.slice(1)); return q(toPg(sql), p); };
  const make = (q) => ({
    kind: 'postgres',
    get: async (...a) => (await query(q, a)).rows[0],
    all: async (...a) => (await query(q, a)).rows,
    run: async (...a) => ({ changes: (await query(q, a)).rowCount }),
    exec: async (sql) => { await q(sql); },
  });
  const api = {
    ...make((text, values) => pool.query(text, values)),
    tx: async (fn) => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const inner = make((text, values) => client.query(text, values));
        inner.tx = (f) => f(inner);
        const out = await fn(inner);
        await client.query('COMMIT');
        return out;
      } catch (e) {
        await client.query('ROLLBACK').catch(() => {});
        throw e;
      } finally {
        client.release();
      }
    },
    info: async () => {
      const r = (await pool.query('SELECT current_database() AS name, pg_database_size(current_database()) AS size')).rows[0];
      return { engine: 'postgres', name: r.name, sizeBytes: r.size };
    },
    close: async () => pool.end(),
  };
  await pool.query(schema('schema.pg.sql'));
  return api;
}

export const db = DATABASE_URL ? await openPostgres(DATABASE_URL) : await openSqlite(DB_FILE);

export const now = () => new Date().toISOString();
export const json = (v) => (v == null ? null : JSON.stringify(v));
export const parse = (s, fallback = null) => {
  if (s == null) return fallback;
  try { return JSON.parse(s); } catch { return fallback; }
};
