import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';

export const dynamic = 'force-dynamic';

const DEFAULT_LOGO_PATH = '/Logo/TRANSPARENT_ASERP_BLACK_SQUARE.png';
const ALLOWED_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

export async function GET(request: Request) {
  try {
    const settings = await prisma.systemSettings.findFirst({
      where: { id: 'default' },
      select: { logo: true },
    });

    const logo = settings?.logo || DEFAULT_LOGO_PATH;

    if (logo.startsWith('data:image/')) {
      const match = logo.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
      if (match && ALLOWED_IMAGE_MIMES.has(match[1].toLowerCase())) {
        const mimeType = match[1].toLowerCase();
        const buffer = Buffer.from(match[2], 'base64');
        return new NextResponse(new Uint8Array(buffer), {
          status: 200,
          headers: {
            'Content-Type': mimeType,
            'Cache-Control': 'public, max-age=3600, stale-while-revalidate=86400',
            'X-Content-Type-Options': 'nosniff',
          },
        });
      }
    }

    const redirectTarget = logo.startsWith('/') ? logo : DEFAULT_LOGO_PATH;
    return NextResponse.redirect(new URL(redirectTarget, request.url));
  } catch (error) {
    console.error('Public logo fetch error:', error);
    return NextResponse.redirect(new URL(DEFAULT_LOGO_PATH, request.url));
  }
}
