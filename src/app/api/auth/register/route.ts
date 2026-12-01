import { NextResponse } from 'next/server';
import bcrypt from 'bcryptjs';
import { prisma } from '@/lib/db';
import { getClientIp } from '@/lib/device-parser';
import {
  isPrivilegedPositionName,
  isReservedUsername,
  isValidSteamHex,
  isValidUsername,
  validatePasswordStrength,
} from '@/lib/validation';

const MAX_REGISTER_BODY_BYTES = 8192; // 8 KB max request body
const REGISTER_WINDOW_MS = 30 * 60 * 1000; // 30 minutes
const MAX_REGISTER_ATTEMPTS_PER_IP = 3;
const registerAttempts = new Map<string, { count: number; resetAt: number }>();

export async function POST(request: Request) {
  try {
    const ip = getClientIp(request);
    const now = Date.now();
    const rateEntry = registerAttempts.get(ip);
    if (rateEntry && now <= rateEntry.resetAt && rateEntry.count >= MAX_REGISTER_ATTEMPTS_PER_IP) {
      return NextResponse.json(
        { error: 'Terlalu banyak permintaan registrasi. Silakan coba lagi beberapa saat kemudian.' },
        { status: 429 }
      );
    }

    // Reject oversized request payloads before parsing JSON
    const contentLength = Number(request.headers.get('content-length') || '0');
    if (contentLength > MAX_REGISTER_BODY_BYTES) {
      return NextResponse.json(
        { error: 'Ukuran permintaan terlalu besar.' },
        { status: 413 }
      );
    }

    const rawText = await request.text();
    if (Buffer.byteLength(rawText, 'utf8') > MAX_REGISTER_BODY_BYTES) {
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

    const { username, password, discord_name, position_id, ooc_name, steam_hex } = body;

    if (
      typeof username !== 'string' ||
      typeof password !== 'string' ||
      typeof discord_name !== 'string' ||
      typeof position_id !== 'string' ||
      typeof ooc_name !== 'string' ||
      typeof steam_hex !== 'string'
    ) {
      return NextResponse.json(
        { error: 'Seluruh kolom pendaftaran wajib diisi dengan format teks yang valid.' },
        { status: 400 }
      );
    }

    const cleanUsername = username.trim();
    const cleanDiscord = discord_name.trim();
    const cleanPositionId = position_id.trim();
    const cleanOoc = ooc_name.trim();
    const cleanSteamHex = steam_hex.trim();

    if (!cleanUsername || !password || !cleanDiscord || !cleanPositionId || !cleanOoc || !cleanSteamHex) {
      return NextResponse.json(
        { error: 'Seluruh kolom pendaftaran wajib diisi.' },
        { status: 400 }
      );
    }

    // Strict length and format validation (prevents storage bloat & garbage data)
    if (!isValidUsername(cleanUsername)) {
      return NextResponse.json(
        { error: 'Username harus 3–32 karakter (hanya huruf, angka, titik, garis bawah, atau strip).' },
        { status: 400 }
      );
    }

    if (cleanDiscord.length < 2 || cleanDiscord.length > 64) {
      return NextResponse.json(
        { error: 'Nama Discord harus terdiri dari 2 hingga 64 karakter.' },
        { status: 400 }
      );
    }

    if (cleanOoc.length < 2 || cleanOoc.length > 64) {
      return NextResponse.json(
        { error: 'Nama OOC harus terdiri dari 2 hingga 64 karakter.' },
        { status: 400 }
      );
    }

    if (cleanPositionId.length > 64) {
      return NextResponse.json(
        { error: 'Jabatan yang dipilih tidak valid.' },
        { status: 400 }
      );
    }

    if (!isValidSteamHex(cleanSteamHex)) {
      return NextResponse.json(
        { error: 'Format Steam Hex tidak valid. Contoh: 1100001xxxxxxxx, steam:1100001xxxxxxxx, atau STEAM_0:1:123456.' },
        { status: 400 }
      );
    }

    // Enforce strong password policy
    const passwordCheck = validatePasswordStrength(password, cleanUsername);
    if (!passwordCheck.valid) {
      return NextResponse.json(
        { error: passwordCheck.error },
        { status: 400 }
      );
    }

    // Block reserved system/brand usernames (owner, developer, admin, asegroup, ase, etc.)
    if (isReservedUsername(cleanUsername)) {
      return NextResponse.json(
        { error: 'Registrasi tidak dapat diproses. Periksa kembali data identitas Anda atau hubungi Admin.' },
        { status: 400 }
      );
    }

    // Optional invite code enforcement if REGISTRATION_INVITE_CODE is configured in env
    const requiredInviteCode = process.env.REGISTRATION_INVITE_CODE?.trim();
    if (requiredInviteCode && body.invite_code !== requiredInviteCode) {
      return NextResponse.json(
        { error: 'Kode undangan pendaftaran tidak valid atau diperlukan.' },
        { status: 403 }
      );
    }

    // Verify position exists, is active, and is NOT a privileged position
    const position = await prisma.position.findUnique({
      where: { id: cleanPositionId },
    });
    if (!position || !position.is_active || isPrivilegedPositionName(position.name)) {
      return NextResponse.json(
        { error: 'Jabatan yang dipilih tidak tersedia untuk pendaftaran mandiri. Silakan pilih jabatan anggota.' },
        { status: 400 }
      );
    }

    // Check uniqueness for Steam Hex and case-insensitive Username without revealing which field collided
    const [existingSteam, existingUsernameRows] = await Promise.all([
      prisma.user.findUnique({ where: { steam_hex: cleanSteamHex }, select: { id: true } }),
      prisma.$queryRaw<Array<{ id: string }>>`SELECT id FROM "User" WHERE LOWER(username) = ${cleanUsername.toLowerCase()} LIMIT 1`,
    ]);

    if (existingSteam || existingUsernameRows.length > 0) {
      return NextResponse.json(
        { error: 'Registrasi tidak dapat diproses. Periksa kembali data identitas Anda atau hubungi Admin.' },
        { status: 400 }
      );
    }

    const passwordHash = await bcrypt.hash(password, 10);

    await prisma.user.create({
      data: {
        username: cleanUsername,
        password_hash: passwordHash,
        discord_name: cleanDiscord,
        position_id: position.id,
        ooc_name: cleanOoc,
        steam_hex: cleanSteamHex,
        role: 'MEMBER',
        is_active: false, // Requires Admin Activation
      },
    });

    if (registerAttempts.size > 2000) {
      registerAttempts.forEach((val, k) => {
        if (now > val.resetAt) registerAttempts.delete(k);
      });
    }

    if (!rateEntry || now > rateEntry.resetAt) {
      registerAttempts.set(ip, { count: 1, resetAt: now + REGISTER_WINDOW_MS });
    } else {
      rateEntry.count += 1;
    }

    return NextResponse.json({
      success: true,
      message: 'Registrasi berhasil! Akun Anda membutuhkan persetujuan Admin sebelum dapat login.',
    });
  } catch (error: any) {
    console.error('Registration error:', error);
    return NextResponse.json(
      { error: 'Gagal melakukan registrasi akun. Silakan coba kembali.' },
      { status: 500 }
    );
  }
}
