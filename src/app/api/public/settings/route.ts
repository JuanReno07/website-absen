import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { isPrivilegedPositionName } from '@/lib/validation';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export async function GET() {
  try {
    const [settings, allPositions] = await Promise.all([
      prisma.systemSettings.findFirst({
        where: { id: 'default' },
        select: {
          company_name: true,
          system_name: true,
          logo: true,
          primary_color: true,
          secondary_color: true,
          accent_color: true,
          theme_mode: true,
        },
      }),
      prisma.position.findMany({
        where: { is_active: true },
        select: { id: true, name: true },
        orderBy: { name: 'asc' },
      }),
    ]);

    // Exclude privileged positions from public self-registration dropdown
    const publicPositions = allPositions.filter((p) => !isPrivilegedPositionName(p.name));

    const defaultLogo = '/Logo/TRANSPARENT_ASERP_BLACK_SQUARE.png';
    const rawLogo = settings?.logo || defaultLogo;
    // Never embed huge base64 images inside JSON payload; serve via cacheable image endpoint
    const publicLogoUrl = rawLogo.startsWith('data:image/') ? '/api/public/logo' : rawLogo;

    return NextResponse.json(
      {
        company_name: settings?.company_name || 'ASE GROUP',
        system_name: settings?.system_name || 'ASE Duty Attendance System',
        logo: publicLogoUrl,
        primary_color: settings?.primary_color || '#DC2626',
        secondary_color: settings?.secondary_color || '#1E293B',
        accent_color: settings?.accent_color || '#EF4444',
        theme_mode: settings?.theme_mode || 'BRANDED',
        positions: publicPositions,
      },
      {
        headers: {
          'Cache-Control': 'no-store, max-age=0',
        },
      }
    );
  } catch (error) {
    console.error('Public settings fetch error:', error);
    return NextResponse.json({
      company_name: 'ASE GROUP',
      system_name: 'ASE Duty Attendance System',
      logo: '/Logo/TRANSPARENT_ASERP_BLACK_SQUARE.png',
      positions: [],
    });
  }
}
