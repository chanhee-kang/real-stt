import { z } from 'zod';
import { accessCredentialsMatch, openAccessSession, openSession } from '@/lib/server/auth';
import { errorResponse, HttpError, json, readJson } from '@/lib/server/http';

const bodySchema = z.object({
  email: z.string().trim().min(1).max(320),
  password: z.string().max(200).optional().default(''),
});

const emailSchema = z.string().trim().email().max(320);

export async function POST(request: Request) {
  try {
    const body = await readJson(request, bodySchema);
    const email = body.email.trim().toLowerCase();
    if (email === 'test') {
      if (!accessCredentialsMatch(email, body.password)) {
        throw new HttpError(401, '이메일 또는 비밀번호가 올바르지 않습니다.', 'unauthorized');
      }
      await openAccessSession();
      return json({ email });
    }
    const parsed = emailSchema.safeParse(email);
    if (!parsed.success) throw new HttpError(400, '이메일 형식이 올바르지 않습니다.', 'bad_request');
    await openSession(parsed.data.toLowerCase());
    return json({ email: parsed.data.toLowerCase() });
  } catch (error) {
    return errorResponse(error);
  }
}
