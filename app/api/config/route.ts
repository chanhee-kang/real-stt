import { connection } from 'next/server';
import { readPublicConfig } from '@/lib/server/config';
import { json } from '@/lib/server/http';

export async function GET() {
  await connection();
  return json(readPublicConfig());
}
