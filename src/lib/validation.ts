/**
 * Shared server & client security validation helpers for auth & registration.
 */

const PRIVILEGED_POSITION_PATTERNS = [
  /\badmin\b/i,
  /\bdeveloper\b/i,
  /\bdev\b/i,
  /\bowner\b/i,
  /\bfounder\b/i,
  /\bpresident\b/i,
  /\bceo\b/i,
  /\bcto\b/i,
  /\bdirector\b/i,
  /\bdirektur\b/i,
  /\bhead\b/i,
  /\bmanager\b/i,
  /\bmodder\b/i,
  /\bpimpinan\b/i,
  /\bsuper\b/i,
  /\bketua\b/i,
];

export function isPrivilegedPositionName(name: string | null | undefined): boolean {
  if (!name) return false;
  return PRIVILEGED_POSITION_PATTERNS.some((pattern) => pattern.test(name));
}

const COMMON_WEAK_PASSWORDS = new Set([
  '12345678',
  '123456789',
  '1234567890',
  'password',
  'password1',
  'password123',
  'qwerty123',
  'qwertyui',
  'qwertyuiop',
  'asdfghjk',
  'asdfghjkl',
  'zxcvbnm1',
  'admin123',
  'admin1234',
  'abc12345',
  'abcd1234',
  'iloveyou',
  'welcome1',
  'letmein1',
  'football',
  'baseball',
  'sunshine',
  'princess',
  '00000000',
  '11111111',
  'aaaaaaaa',
  'indonesia',
  'rahasia1',
  'rahasia123',
]);

export function validatePasswordStrength(
  password: string,
  username?: string
): { valid: boolean; error?: string } {
  if (typeof password !== 'string') {
    return { valid: false, error: 'Password tidak valid.' };
  }

  const byteLen = Buffer.byteLength(password, 'utf8');
  if (password.length < 8 || byteLen > 72) {
    return {
      valid: false,
      error: 'Password harus terdiri dari minimal 8 karakter dan maksimal 72 byte.',
    };
  }

  // Reject single repeated character like "aaaaaaaa" or "11111111"
  if (/^(.)\1+$/.test(password)) {
    return {
      valid: false,
      error: 'Password terlalu lemah. Jangan gunakan satu karakter yang sama berulang.',
    };
  }

  const lower = password.toLowerCase();
  if (COMMON_WEAK_PASSWORDS.has(lower)) {
    return {
      valid: false,
      error: 'Password terlalu umum dan mudah ditebak. Gunakan kombinasi yang lebih kuat.',
    };
  }

  if (username && lower === username.trim().toLowerCase()) {
    return {
      valid: false,
      error: 'Password tidak boleh sama dengan username.',
    };
  }

  // Require at least 2 distinct character classes (lowercase, uppercase, digits, symbols)
  let classes = 0;
  if (/[a-z]/.test(password)) classes++;
  if (/[A-Z]/.test(password)) classes++;
  if (/[0-9]/.test(password)) classes++;
  if (/[^a-zA-Z0-9]/.test(password)) classes++;

  if (classes < 2) {
    return {
      valid: false,
      error: 'Password harus mengombinasikan minimal 2 jenis karakter (huruf besar/kecil, angka, atau simbol).',
    };
  }

  return { valid: true };
}

/**
 * Validates Steam Hex / SteamID formats used in FiveM & Steam:
 * - FiveM Hex: 1100001652d235b or steam:11000016319a719 (10-20 hex chars)
 * - Classic SteamID: STEAM_0:1:12345678
 * - SteamID64: 76561198000000000
 */
export function isValidSteamHex(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed.length < 10 || trimmed.length > 32) return false;
  return (
    /^(?:steam:)?[0-9a-fA-F]{10,20}$/.test(trimmed) ||
    /^STEAM_[0-5]:[01]:\d{1,12}$/.test(trimmed) ||
    /^7656119\d{10}$/.test(trimmed)
  );
}

export function isValidUsername(value: string): boolean {
  const trimmed = value.trim();
  return trimmed.length >= 3 && trimmed.length <= 32 && /^[a-zA-Z0-9._-]+$/.test(trimmed);
}

const RESERVED_USERNAMES = new Set([
  'admin',
  'administrator',
  'superadmin',
  'root',
  'owner',
  'founder',
  'developer',
  'dev',
  'mod',
  'moderator',
  'modder',
  'staff',
  'support',
  'helpdesk',
  'system',
  'sysadmin',
  'ase',
  'asegroup',
  'aserp',
  'aseroleplay',
  'official',
  'president',
  'ceo',
  'cto',
  'headadmin',
  'head',
  'manager',
  'api',
  'auth',
  'login',
  'register',
  'logout',
  'null',
  'undefined',
  'test',
  'guest',
  'bot',
  'webhook',
  'discord',
]);

export function isReservedUsername(value: string): boolean {
  const normalized = value.trim().toLowerCase().replace(/[._-]/g, '');
  return RESERVED_USERNAMES.has(normalized) || RESERVED_USERNAMES.has(value.trim().toLowerCase());
}
