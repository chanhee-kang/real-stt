import { Pool, type QueryResultRow } from 'pg';
import { HttpError } from '@/lib/server/http';

const globalPool = globalThis as unknown as { liveTranslatorPool?: Pool };

export function getPool(): Pool {
  const connectionString = process.env.DATABASE_URL?.trim();
  if (!connectionString) {
    throw new HttpError(503, 'DATABASE_URL이 설정되지 않았습니다.', 'not_configured');
  }
  if (!globalPool.liveTranslatorPool) {
    globalPool.liveTranslatorPool = new Pool({ connectionString, max: 10 });
  }
  return globalPool.liveTranslatorPool;
}

export async function query<T extends QueryResultRow>(text: string, params: unknown[] = []): Promise<T[]> {
  const result = await getPool().query<T>(text, params);
  return result.rows;
}

export async function withTransaction<T>(run: (client: import('pg').PoolClient) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const value = await run(client);
    await client.query('COMMIT');
    return value;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
