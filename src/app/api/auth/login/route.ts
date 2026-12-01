import { NextResponse } from 'next/server';
import bcrypt from 'bcryptjs';
import { prisma } from '@/lib/db';
import { signJwt, COOKIE_NAME } from '@/lib/auth';
import { getClientIp, parseUserAgent } from '@/lib/device-parser';

const MAX_LOGIN_BODY_BYTES = 4096; // 4 KB max request body
const BACKOFF_WINDOW_MS = 10 * 60 * 1000; // Decay window for failure counter
const BACKOFF_SCHEDULE_SEC = [0, 0, 0, 0, 5, 15, 30, 60, 120]; // Progressive backoff (max 2 min, never 10 min hard lock)
const DUMMY_BCRYPT_HASH = '$2a$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy';

interface AttemptRecord {
  count: number;
  blockedUntil: number;
  expiresAt: number;
}

const loginAttempts = new Map<string, AttemptRecord>();

function checkRateLimit(key: string): { allowed: boolean; retryAfterSec: number } {
  const now = Date.now();
  const entry = loginAttempts.get(key);
  if (!entry || now > entry.expiresAt) {
    if (entry) loginAttempts.delete(key);
    return { allowed: true, retryAfterSec: 0 };
  }
  if (now < entry.blockedUntil) {
    return {
      allowed: false,
      retryAfterSec: Math.max(1, Math.ceil((entry.blockedUntil - now) / 1000)),
    };
  }
  return { allowed: true, retryAfterSec: 0 };
}

function recordFailedAttempt(key: string) {
  const now = Date.now();
  if (loginAttempts.size > 2000) {
    loginAttempts.forEach((val, k) => {
      if (now > val.expiresAt) loginAttempts.delete(k);
    });
  }

  const entry = loginAttempts.get(key);
  const nextCount = !entry || now > entry.expiresAt ? 1 : entry.count + 1;
  const delaySec =
    BACKOFF_SCHEDULE_SEC[Math.min(nextCount - 1, BACKOFF_SCHEDULE_SEC.length - 1)];

  loginAttempts.set(key, {
    count: nextCount,
    blockedUntil: delaySec > 0 ? now + delaySec * 1000 : 0,
    expiresAt: now + BACKOFF_WINDOW_MS,
  });
}

export async function POST(request: Request) {
  try {
    // Reject oversized payloads before parsing JSON
    const contentLength = Number(request.headers.get('content-length') || '0');
    if (contentLength > MAX_LOGIN_BODY_BYTES) {
      return NextResponse.json(
        { error: 'Ukuran permintaan terlalu besar.' },
        { status: 413 }
      );
    }

    const rawText = await request.text();
    if (Buffer.byteLength(rawText, 'utf8') > MAX_LOGIN_BODY_BYTES) {
      return NextResponse.json(
        { error: 'Ukuran permintaan terlalu besar.' },
        { status: 413 }
      );
    }

    let body: any;
    try {
      body = JSON.parse(rawText);
    } catch {
      return NextResponse.json(
        { error: 'Format permintaan tidak valid.' },
        { status: 400 }
      );
    }

    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return NextResponse.json(
        { error: 'Format permintaan tidak valid.' },
        { status: 400 }
      );
    }

    const { username, password } = body;

    if (!username || !password || typeof username !== 'string' || typeof password !== 'string') {
      return NextResponse.json(
        { error: 'Username dan Password wajib diisi.' },
        { status: 400 }
      );
    }

    const normalizedUsername = username.trim();
    if (
      normalizedUsername.length === 0 ||
      normalizedUsername.length > 50 ||
      Buffer.byteLength(password, 'utf8') > 72
    ) {
      // Run dummy bcrypt so invalid-length rejections do not leak timing
      await bcrypt.compare(password.slice(0, 72), DUMMY_BCRYPT_HASH);
      return NextResponse.json(
        { error: 'Username atau password yang Anda masukkan salah.' },
        { status: 401 }
      );
    }

    const ipAddress = getClientIp(request);
    // Scoped strictly to (IP + username) with progressive backoff so another IP cannot DoS a user
    const rateKey = `${ipAddress}:${normalizedUsername.toLowerCase()}`;

    const rateStatus = checkRateLimit(rateKey);
    if (!rateStatus.allowed) {
      return NextResponse.json(
        {
          error: `Terlalu banyak percobaan login gagal. Silakan coba lagi dalam ${rateStatus.retryAfterSec} detik.`,
        },
        {
          status: 429,
          headers: {
            'Retry-After': String(rateStatus.retryAfterSec),
          },
        }
      );
    }

    // Query ONLY the User row (no relation include) so existing vs non-existing users
    // execute the exact same single DB round-trip before bcrypt.compare.
    const user = await prisma.user.findUnique({
      where: { username: normalizedUsername },
    });

    const isPasswordValid = await bcrypt.compare(
      password,
      user ? user.password_hash : DUMMY_BCRYPT_HASH
    );

    if (!user || !isPasswordValid) {
      recordFailedAttempt(rateKey);
      return NextResponse.json(
        { error: 'Username atau password yang Anda masukkan salah.' },
        { status: 401 }
      );
    }

    if (!user.is_active) {
      return NextResponse.json(
        { error: 'Akun Anda belum aktif atau dinonaktifkan oleh Admin. Silakan hubungi pengurus.' },
        { status: 403 }
      );
    }

    loginAttempts.delete(rateKey);

    // Fetch position only after authentication succeeds
    const position = user.position_id
      ? await prisma.position.findUnique({
          where: { id: user.position_id },
          select: { name: true },
        })
      : null;

    // Extract User Agent Device Info
    const userAgentStr = request.headers.get('user-agent') || '';
    const parsedDevice = parseUserAgent(userAgentStr);
    const tokenId = `sess_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;

    // Create UserSession record
    await prisma.userSession.create({
      data: {
        user_id: user.id,
        token_id: tokenId,
        ip_address: ipAddress,
        device_type: parsedDevice.deviceType,
        browser_name: parsedDevice.browserName,
        os_name: parsedDevice.osName,
        user_agent: userAgentStr.slice(0, 500),
        is_active: true,
      },
    });

    // Update last login
    await prisma.user.update({
      where: { id: user.id },
      data: { last_login_at: new Date() },
    });

    const token = signJwt({
      id: user.id,
      username: user.username,
      role: user.role,
      discord_name: user.discord_name,
      ooc_name: user.ooc_name,
      steam_hex: user.steam_hex,
      position_id: user.position_id,
      session_version: user.session_version ?? 1,
      token_id: tokenId,
    });

    const response = NextResponse.json({
      success: true,
      message: 'Login berhasil.',
      user: {
        id: user.id,
        username: user.username,
        role: user.role,
        discord_name: user.discord_name,
        ooc_name: user.ooc_name,
        steam_hex: user.steam_hex,
        position_name: position?.name || 'Anggota',
      },
    });

    response.cookies.set(COOKIE_NAME, token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/',
      maxAge: 7 * 24 * 60 * 60, // 7 days
    });

    return response;
  } catch (error: any) {
    console.error('Login error:', error);
    return NextResponse.json(
      { error: 'Terjadi kesalahan pada server saat login.' },
      { status: 500 }
    );
  }
}
