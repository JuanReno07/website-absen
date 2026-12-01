import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';

const COOKIE_NAME = 'ase_duty_session';
const FALLBACK_DEV_SECRET = 'ase_roleplay_emergency_kick_session_token_v4_purge_all_sessions';

function getEdgeJwtSecret(): string | null {
  const secret = process.env.JWT_SECRET;
  if (secret) return secret;
  if (process.env.NODE_ENV === 'production') {
    return null; // Fail closed in production if JWT_SECRET is missing
  }
  return FALLBACK_DEV_SECRET;
}

function base64UrlToUint8Array(base64Url: string): Uint8Array | null {
  try {
    const padded = base64Url.replace(/-/g, '+').replace(/_/g, '/');
    const padLen = (4 - (padded.length % 4)) % 4;
    const binary = atob(padded + '='.repeat(padLen));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

function decodeBase64UrlJson(segment: string): any | null {
  try {
    const bytes = base64UrlToUint8Array(segment);
    if (!bytes) return null;
    const text = new TextDecoder().decode(bytes);
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * Cryptographically verifies HS256 JWT signature, algorithm, expiration, and claims
 * in Edge Runtime using Web Crypto API (rejects alg:none, unsigned, or forged tokens).
 */
async function verifyJwtEdge(token: string): Promise<{ id: string; role: string } | null> {
  try {
    const parts = token.split('.');
    if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
      return null;
    }

    const [headerB64, payloadB64, sigB64] = parts;

    // 1. Strict algorithm whitelist: ONLY HS256 is accepted (blocks alg:none, RS256, etc.)
    const header = decodeBase64UrlJson(headerB64);
    if (!header || header.alg !== 'HS256') {
      return null;
    }

    // 2. Cryptographic HMAC-SHA256 signature verification
    const secret = getEdgeJwtSecret();
    if (!secret) {
      return null;
    }

    const sigBytes = base64UrlToUint8Array(sigB64);
    if (!sigBytes || sigBytes.length === 0) {
      return null;
    }

    const encoder = new TextEncoder();
    const key = await crypto.subtle.importKey(
      'raw',
      encoder.encode(secret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['verify']
    );

    const dataBytes = encoder.encode(`${headerB64}.${payloadB64}`);
    const isValidSig = await crypto.subtle.verify(
      'HMAC',
      key,
      sigBytes.buffer as ArrayBuffer,
      dataBytes.buffer as ArrayBuffer
    );

    if (!isValidSig) {
      return null;
    }

    // 3. Strict payload & mandatory expiration validation
    const payload = decodeBase64UrlJson(payloadB64);
    if (!payload || typeof payload !== 'object') {
      return null;
    }

    if (typeof payload.exp !== 'number' || Date.now() >= payload.exp * 1000) {
      return null;
    }

    if (typeof payload.id !== 'string' || payload.id.length === 0) {
      return null;
    }

    if (payload.role !== 'ADMIN' && payload.role !== 'MEMBER') {
      return null;
    }

    return { id: payload.id, role: payload.role };
  } catch {
    return null;
  }
}

function isSameOriginMutation(request: NextRequest): boolean {
  const method = request.method.toUpperCase();
  if (!['POST', 'PUT', 'DELETE', 'PATCH'].includes(method)) {
    return true;
  }

  const secFetchSite = request.headers.get('sec-fetch-site');
  if (secFetchSite && secFetchSite.toLowerCase() === 'cross-site') {
    return false;
  }

  const host = request.headers.get('x-forwarded-host') || request.headers.get('host');
  if (!host) {
    return false;
  }

  const allowedHosts = new Set<string>([host.toLowerCase()]);
  if (process.env.NEXT_PUBLIC_APP_URL) {
    try {
      allowedHosts.add(new URL(process.env.NEXT_PUBLIC_APP_URL).host.toLowerCase());
    } catch {
      // Ignore malformed env URL
    }
  }

  const originOrReferer = request.headers.get('origin') || request.headers.get('referer');
  if (!originOrReferer) {
    return false;
  }

  try {
    const sourceHost = new URL(originOrReferer).host.toLowerCase();
    return allowedHosts.has(sourceHost);
  } catch {
    return false;
  }
}

export async function middleware(request: NextRequest) {
  const token = request.cookies.get(COOKIE_NAME)?.value;
  const { pathname } = request.nextUrl;

  if (pathname.startsWith('/api/')) {
    if (!isSameOriginMutation(request)) {
      return NextResponse.json({ error: 'Invalid request origin (CSRF blocked).' }, { status: 403 });
    }
  }

  if (pathname.startsWith('/api/admin')) {
    if (!token) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    const verified = await verifyJwtEdge(token);
    if (!verified) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    if (verified.role !== 'ADMIN') {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }
    return NextResponse.next();
  }

  // Protected routes requiring authentication
  const protectedRoutes = [
    '/dashboard',
    '/duty-in',
    '/duty-out',
    '/history',
    '/leave',
    '/reports',
    '/daily-report',
    '/profile',
    '/admin',
  ];

  const isProtected = protectedRoutes.some(
    (route) => pathname === route || pathname.startsWith(`${route}/`)
  );

  if (isProtected) {
    const verified = token ? await verifyJwtEdge(token) : null;
    if (!token || !verified) {
      const loginUrl = new URL('/login', request.url);
      const res = NextResponse.redirect(loginUrl);
      if (token) {
        // Clear forged/invalid/expired cookie with consistent flags
        res.cookies.set(COOKIE_NAME, '', {
          httpOnly: true,
          secure: process.env.NODE_ENV === 'production',
          sameSite: 'lax',
          path: '/',
          maxAge: 0,
        });
      }
      return res;
    }

    if ((pathname === '/admin' || pathname.startsWith('/admin/')) && verified.role !== 'ADMIN') {
      const forbiddenUrl = new URL('/403', request.url);
      return NextResponse.redirect(forbiddenUrl);
    }
  }

  return NextResponse.next();
}

export const config = {
  matcher: [
    '/dashboard',
    '/dashboard/:path*',
    '/duty-in',
    '/duty-in/:path*',
    '/duty-out',
    '/duty-out/:path*',
    '/history',
    '/history/:path*',
    '/leave',
    '/leave/:path*',
    '/reports',
    '/reports/:path*',
    '/daily-report',
    '/daily-report/:path*',
    '/profile',
    '/profile/:path*',
    '/admin',
    '/admin/:path*',
    '/api/:path*',
    '/login',
    '/register',
  ],
};
