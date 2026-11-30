import { closeSession } from '@/lib/server/auth';
import { errorResponse } from '@/lib/server/http';

export async function POST() {
  try {
    await closeSession();
    return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    return errorResponse(error);
  }
}
