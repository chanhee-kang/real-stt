import { z } from 'zod';
import { openSession } from '@/lib/server/auth';
import { errorResponse, json, readJson } from '@/lib/server/http';

const bodySchema = z.object({
  email: z.string().trim().email().max(320),
});

export async function POST(request: Request) {
  try {
    const body = await readJson(request, bodySchema);
    const email = body.email.toLowerCase();
    await openSession(email);
    return json({ email });
  } catch (error) {
    return errorResponse(error);
  }
}
