import { readFileSync } from 'fs';
import { join } from 'path';
import { Pool, type PoolClient, type PoolConfig, type QueryResultRow } from 'pg';
import { HttpError } from '@/lib/server/http';

const globalState = globalThis as typeof globalThis & {
  liveTranslatorPool?: Pool;
  liveTranslatorSchema?: Promise<void>;
};

const POSTGRES_DIRECT_PORT = '5432';
const SUPABASE_TRANSACTION_PORT = '6543';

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

function isSupabaseDatabaseHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return host.endsWith('.supabase.co') || host === 'pooler.supabase.com' || host.endsWith('.pooler.supabase.com');
}

function preferSupabaseTransactionPooler(connectionString: string, serverless: boolean): string {
  let url: URL;
  try {
    url = new URL(connectionString);
  } catch {
    return connectionString;
  }
  if (!isSupabaseDatabaseHost(url.hostname)) return connectionString;
  const port = url.searchParams.get('port') || url.port || POSTGRES_DIRECT_PORT;
  if (serverless && port === POSTGRES_DIRECT_PORT) {
    url.port = SUPABASE_TRANSACTION_PORT;
    if (url.searchParams.has('port')) url.searchParams.set('port', SUPABASE_TRANSACTION_PORT);
  }
  for (const name of ['sslmode', 'ssl', 'sslcert', 'sslkey', 'sslrootcert', 'uselibpqcompat']) {
    url.searchParams.delete(name);
  }
  return url.toString();
}

export function resolvePoolConfig(connectionString: string, env: NodeJS.ProcessEnv = process.env): PoolConfig {
  let supabase = false;
  try {
    supabase = isSupabaseDatabaseHost(new URL(connectionString).hostname);
  } catch {
    supabase = false;
  }
  if (!supabase) return { connectionString, max: 10 };
  const serverless = isServerlessRuntime(env);
  return {
    connectionString: preferSupabaseTransactionPooler(connectionString, serverless),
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

async function applySchema(): Promise<void> {
  const statements = splitSqlStatements(readSchemaSql());
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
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
  const result = await getPool().query<T>(text, params);
  return result.rows;
}

export async function withTransaction<T>(run: (client: PoolClient) => Promise<T>): Promise<T> {
  await ensureSchema();
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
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
