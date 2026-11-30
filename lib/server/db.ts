import { readFileSync } from 'fs';
import { join } from 'path';
import { Pool, type PoolClient, type QueryResultRow } from 'pg';
import { HttpError } from '@/lib/server/http';

const globalState = globalThis as typeof globalThis & {
  liveTranslatorPool?: Pool;
  liveTranslatorSchema?: Promise<void>;
};

function requireDatabaseUrl(): string {
  const connectionString = process.env.DATABASE_URL?.trim();
  if (!connectionString) {
    throw new HttpError(503, 'DATABASE_URL이 설정되지 않았습니다.', 'not_configured');
  }
  return connectionString;
}

export function getPool(): Pool {
  const connectionString = requireDatabaseUrl();
  if (!globalState.liveTranslatorPool) {
    globalState.liveTranslatorPool = new Pool({ connectionString, max: 10 });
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
