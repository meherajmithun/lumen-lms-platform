import { cookies } from 'next/headers';
import { getCurrentUser } from '@/lib/auth';
import { TOKEN_COOKIE_NAME } from '@/lib/session-token';

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (user?.role !== 'content_manager') return new Response(null, { status: 403 });
  const token = (await cookies()).get(TOKEN_COOKIE_NAME)?.value;
  if (!token) return new Response(null, { status: 401 });
  const { id } = await params;
  const base = process.env.STRAPI_URL ?? 'http://localhost:1337';
  const response = await fetch(`${base}/api/enrollment-applications/${encodeURIComponent(id)}/proof`, {
    headers: { Authorization: `Bearer ${token}` },
    cache: 'no-store',
  });
  if (!response.ok || !response.body) return new Response(null, { status: response.status });
  return new Response(response.body, {
    headers: {
      'Content-Type': response.headers.get('Content-Type') ?? 'application/octet-stream',
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
