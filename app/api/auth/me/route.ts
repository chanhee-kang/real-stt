import { requireUser } from '@/lib/server/auth';
import { errorResponse, json } from '@/lib/server/http';

export async function GET() {
  try {
    const user = await requireUser();
    return json({ email: user.email });
  } catch (error) {
    return errorResponse(error);
  }
}
