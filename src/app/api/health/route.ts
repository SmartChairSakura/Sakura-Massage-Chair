import { NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

const NO_CACHE_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
  Pragma: 'no-cache',
  Expires: '0',
};

/**
 * GET /api/health
 * Lightweight Docker / Reverse-Proxy healthcheck endpoint.
 * Verifies Next.js server readiness and PostgreSQL/PostgREST connectivity.
 */
export async function GET() {
  try {
    const { error } = await supabaseServer
      .from('locations')
      .select('id')
      .limit(1);

    if (error) {
      return NextResponse.json(
        {
          status: 'degraded',
          db: 'error',
          error: error.message,
          uptime_seconds: Math.round(process.uptime()),
          timestamp: new Date().toISOString(),
        },
        { status: 503, headers: NO_CACHE_HEADERS }
      );
    }

    return NextResponse.json(
      {
        status: 'ok',
        db: 'connected',
        uptime_seconds: Math.round(process.uptime()),
        timestamp: new Date().toISOString(),
      },
      { status: 200, headers: NO_CACHE_HEADERS }
    );
  } catch (err: any) {
    return NextResponse.json(
      {
        status: 'degraded',
        db: 'error',
        error: err?.message || 'Healthcheck failed',
        uptime_seconds: Math.round(process.uptime()),
        timestamp: new Date().toISOString(),
      },
      { status: 503, headers: NO_CACHE_HEADERS }
    );
  }
}
