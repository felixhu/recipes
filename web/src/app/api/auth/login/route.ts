import { NextRequest, NextResponse } from 'next/server';
import {
  SESSION_COOKIE,
  SESSION_COOKIE_OPTIONS,
  createSessionToken,
  verifyPassphrase,
} from '@/lib/auth';

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const passphrase = typeof body?.passphrase === 'string' ? body.passphrase : '';
    const ok = await verifyPassphrase(passphrase);
    if (!ok) {
      return NextResponse.json({ error: 'Incorrect passphrase.' }, { status: 401 });
    }
    const token = await createSessionToken();
    const isHttps =
      req.headers.get('x-forwarded-proto') === 'https' || req.nextUrl.protocol === 'https:';
    const res = NextResponse.json({ ok: true });
    res.cookies.set(SESSION_COOKIE, token, {
      ...SESSION_COOKIE_OPTIONS,
      secure: isHttps,
    });
    return res;
  } catch {
    return NextResponse.json({ error: 'Invalid request.' }, { status: 400 });
  }
}
