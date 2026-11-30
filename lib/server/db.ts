import { readFileSync } from 'fs';
import { join } from 'path';
import { Pool, type PoolClient, type PoolConfig, type QueryResultRow } from 'pg';
import { HttpError } from '@/lib/server/http';

const globalState = globalThis as typeof globalThis & {
  liveTranslatorPool?: Pool;
  liveTranslatorSchema?: Promise<void>;
};

const SEARCH_PATH = 'public';
const SSL_QUERY_KEYS = new Set(['sslmode', 'ssl', 'sslcert', 'sslkey', 'sslrootcert', 'uselibpqcompat']);

function requireDatabaseUrl(): string {
  const connectionString = process.env.DATABASE_URL?.trim();
  if (!connectionString) {
    throw new HttpError(503, 'DATABASE_URL이 설정되지 않았습니다.', 'not_configured');
  }
  return connectionString;
}

function isServerlessRuntime(env: NodeJS.ProcessEnv): boolean {
  return env.VERCEL === '1';
}

function authorityTail(connectionString: string): string | null {
  const at = connectionString.lastIndexOf('@');
  if (at === -1) return null;
  return connectionString.slice(at + 1);
}

function isSupabasePoolerTail(tail: string): boolean {
  return /(?:^|\.)pooler\.supabase\.com(?::\d+)?(?=\/|\?|#|$)/i.test(tail);
}

function isSupabaseDirectTail(tail: string): boolean {
  return /(?:^|\.)supabase\.co(?::\d+)?(?=\/|\?|#|$)/i.test(tail);
}

function supabaseKind(connectionString: string): 'pooler' | 'direct' | null {
  const tail = authorityTail(connectionString);
  if (!tail) return null;
  if (isSupabasePoolerTail(tail)) return 'pooler';
  if (isSupabaseDirectTail(tail)) return 'direct';
  return null;
}

function projectRefFromApiUrl(value: string | undefined): string | null {
  if (!value) return null;
  try {
    const host = new URL(value).hostname.toLowerCase();
    const match = /^([a-z0-9]{8,})\.supabase\.co$/.exec(host);
    return match?.[1] ?? null;
  } catch {
    return null;
  }
}

function projectRefFromEnv(env: NodeJS.ProcessEnv): string | null {
  return projectRefFromApiUrl(env.SUPABASE_URL) ?? projectRefFromApiUrl(env.NEXT_PUBLIC_SUPABASE_URL);
}

function rewritePoolerPort(connectionString: string): string {
  const tail = authorityTail(connectionString);
  if (!tail || !isSupabasePoolerTail(tail)) return connectionString;
  const at = connectionString.lastIndexOf('@');
  if (/:6543(?=\/|\?|#|$)/.test(tail)) return connectionString;
  if (/:5432(?=\/|\?|#|$)/.test(tail)) {
    return connectionString.slice(0, at + 1) + tail.replace(/:5432(?=\/|\?|#|$)/, ':6543');
  }
  if (/([?&]port=)5432\b/i.test(tail)) {
    return connectionString.slice(0, at + 1) + tail.replace(/([?&]port=)5432\b/i, '$16543');
  }
  if (!/:\d+(?=\/|\?|#|$)/.test(tail)) {
    return connectionString.slice(0, at + 1) + tail.replace(/((?:^|\.)pooler\.supabase\.com)(?=\/|\?|#|$)/i, '$1:6543');
  }
  return connectionString;
}

function qualifyPoolerUser(connectionString: string, ref: string): string {
  if (!/^[a-z0-9]+$/.test(ref)) return connectionString;
  const tail = authorityTail(connectionString);
  if (!tail || !isSupabasePoolerTail(tail)) return connectionString;
  const at = connectionString.lastIndexOf('@');
  const head = connectionString.slice(0, at);
  const qualified = head.replace(/^(postgres(?:ql)?:\/\/)postgres(?=:|$)/i, `$1postgres.${ref}`);
  if (qualified === head) return connectionString;
  return qualified + connectionString.slice(at);
}

function stripSslQuery(connectionString: string): string {
  const queryAt = connectionString.indexOf('?');
  if (queryAt === -1) return connectionString;
  const hashAt = connectionString.indexOf('#', queryAt);
  const query = connectionString.slice(queryAt + 1, hashAt === -1 ? undefined : hashAt);
  const suffix = hashAt === -1 ? '' : connectionString.slice(hashAt);
  const parts = query.split('&').filter((part) => part.length > 0);
  const kept = parts.filter((part) => !SSL_QUERY_KEYS.has((part.split('=')[0] ?? '').toLowerCase()));
  if (kept.length === parts.length) return connectionString;
  const base = connectionString.slice(0, queryAt);
  return kept.length === 0 ? base + suffix : `${base}?${kept.join('&')}${suffix}`;
}

export function resolvePoolConfig(connectionString: string, env: NodeJS.ProcessEnv = process.env): PoolConfig {
  const kind = supabaseKind(connectionString);
  if (!kind) return { connectionString, max: 10 };
  const serverless = isServerlessRuntime(env);
  let next = connectionString;
  if (serverless && kind === 'pooler') next = rewritePoolerPort(next);
  if (kind === 'pooler') {
    const ref = projectRefFromEnv(env);
    if (ref) next = qualifyPoolerUser(next, ref);
  }
  next = stripSslQuery(next);
  return {
    connectionString: next,
    max: serverless ? 1 : 10,
    ssl: { rejectUnauthorized: false },
  };
}

export function getPool(): Pool {
  if (!globalState.liveTranslatorPool) {
    globalState.liveTranslatorPool = new Pool(resolvePoolConfig(requireDatabaseUrl()));
  }
  return globalState.liveTranslatorPool;
}

function readSchemaSql(): string {
  return readFileSync(join(process.cwd(), 'db/schema.sql'), 'utf8');
}

export async function ensureSchema(): Promise<void> {
  requireDatabaseUrl();
  if (!globalState.liveTranslatorSchema) {
    globalState.liveTranslatorSchema = applySchema().catch((error: unknown) => {
      globalState.liveTranslatorSchema = undefined;
      throw error;
    });
  }
  await globalState.liveTranslatorSchema;
}

async function beginWork(client: PoolClient): Promise<void> {
  await client.query('BEGIN');
  await client.query("SELECT set_config('search_path', $1, true)", [SEARCH_PATH]);
}

async function applySchema(): Promise<void> {
  const statements = splitSqlStatements(readSchemaSql());
  const client = await getPool().connect();
  try {
    await beginWork(client);
    await client.query('SELECT pg_advisory_xact_lock(872341001::bigint)');
    for (const statement of statements) {
      await client.query(statement);
    }
    await client.query('COMMIT');
  } catch (error) {
    await rollbackQuietly(client);
    throw error;
  } finally {
    client.release();
  }
}

async function rollbackQuietly(client: PoolClient): Promise<void> {
  try {
    await client.query('ROLLBACK');
  } catch {
    // The server may already have closed this connection.
  }
}

function splitSqlStatements(sql: string): string[] {
  const statements: string[] = [];
  let current = '';
  let index = 0;
  while (index < sql.length) {
    const char = sql[index];
    if (char === '-' && sql[index + 1] === '-') {
      const end = sql.indexOf('\n', index);
      const next = end === -1 ? sql.length : end + 1;
      current += sql.slice(index, next);
      index = next;
      continue;
    }
    if (char === '/' && sql[index + 1] === '*') {
      const end = sql.indexOf('*/', index + 2);
      const next = end === -1 ? sql.length : end + 2;
      current += sql.slice(index, next);
      index = next;
      continue;
    }
    if (char === "'") {
      let next = index + 1;
      while (next < sql.length) {
        if (sql[next] === "'" && sql[next + 1] === "'") {
          next += 2;
          continue;
        }
        if (sql[next] === "'") {
          next += 1;
          break;
        }
        next += 1;
      }
      current += sql.slice(index, next);
      index = next;
      continue;
    }
    if (char === '$') {
      const tag = /^\$[A-Za-z0-9_]*\$/.exec(sql.slice(index));
      if (tag) {
        const marker = tag[0];
        const end = sql.indexOf(marker, index + marker.length);
        const next = end === -1 ? sql.length : end + marker.length;
        current += sql.slice(index, next);
        index = next;
        continue;
      }
    }
    if (char === ';') {
      pushStatement(statements, current);
      current = '';
      index += 1;
      continue;
    }
    current += char;
    index += 1;
  }
  pushStatement(statements, current);
  return statements;
}

function pushStatement(statements: string[], raw: string): void {
  const statement = raw.trim();
  if (!statement) return;
  const withoutComments = statement.replace(/\/\*[\s\S]*?\*\//g, '').replace(/--.*$/gm, '');
  if (withoutComments.trim()) statements.push(statement);
}

export async function query<T extends QueryResultRow>(text: string, params: unknown[] = []): Promise<T[]> {
  await ensureSchema();
  const client = await getPool().connect();
  try {
    await beginWork(client);
    const result = await client.query<T>(text, params);
    await client.query('COMMIT');
    return result.rows;
  } catch (error) {
    await rollbackQuietly(client);
    throw error;
  } finally {
    client.release();
  }
}

export async function withTransaction<T>(run: (client: PoolClient) => Promise<T>): Promise<T> {
  await ensureSchema();
  const client = await getPool().connect();
  try {
    await beginWork(client);
    const value = await run(client);
    await client.query('COMMIT');
    return value;
  } catch (error) {
    await rollbackQuietly(client);
    throw error;
  } finally {
    client.release();
  }
}
