import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { getAdminSession } from '@/lib/auth-server';
import { resolveScopedLocationId, sanitizePostgrestValue } from '@/lib/security';
import { getWibDateRange, mapStatusFilter } from '@/lib/date-utils';
import {
  calculateRevenueSplit,
  DEFAULT_OWNER_SHARE_PCT,
  DEFAULT_SYSTEM_SHARE_PCT,
  normalizeShareSplit,
} from '@/lib/revenue';

export const dynamic = 'force-dynamic';
export const revalidate = 0;
export const fetchCache = 'force-no-store';

const NO_CACHE_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
  Pragma: 'no-cache',
  Expires: '0',
};

// Helper to apply common filter predicates to chair_slips queries
function applyTicketFilters(
  baseQuery: any,
  params: {
    locationId?: string | null;
    chairCodes?: string[];
    statusList?: string[] | null;
    startIso?: string | null;
    endIso?: string | null;
    search?: string | null;
    searchBy?: string;
    dateColumn?: 'created_at' | 'updated_at';
  }
) {
  let q = baseQuery;
  const {
    locationId,
    chairCodes,
    statusList,
    startIso,
    endIso,
    search,
    searchBy,
    dateColumn = 'created_at',
  } = params;

  if (locationId && locationId !== 'ALL') {
    if (chairCodes && chairCodes.length > 0) {
      q = q.or(`location_id.eq.${locationId},chair_code.in.(${chairCodes.join(',')}),chair_id.in.(${chairCodes.join(',')})`);
    } else {
      q = q.eq('location_id', locationId);
    }
  }

  if (statusList && statusList.length > 0) {
    q = q.in('status', statusList);
  }

  if (startIso) {
    q = q.gte(dateColumn, startIso);
  }
  if (endIso) {
    q = q.lte(dateColumn, endIso);
  }

  if (search && search.trim()) {
    const cleanSearch = search.trim();
    if (searchBy === 'TICKET_NUMBER') {
      q = q.ilike('chair_slip_number', `%${cleanSearch}%`);
    } else if (searchBy === 'CHAIR_CODE') {
      q = q.or(`chair_code.ilike.%${cleanSearch}%,chair_id.ilike.%${cleanSearch}%`);
    } else {
      q = q.or(
        `chair_slip_number.ilike.%${cleanSearch}%,chair_code.ilike.%${cleanSearch}%,chair_id.ilike.%${cleanSearch}%`
      );
    }
  }

  return q;
}

// GET: Paginated & Filterable Ticket Transactions with WIB Precision
export async function GET(req: NextRequest) {
  try {
    const session = await getAdminSession(req);
    if (!session) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized', tickets: [] },
        { status: 401, headers: NO_CACHE_HEADERS }
      );
    }

    const { searchParams } = new URL(req.url);
    // Non-SUPER_ADMIN sessions are pinned to their own location (also applies to export=true)
    const locationId = resolveScopedLocationId(
      session,
      sanitizePostgrestValue(searchParams.get('location_id') || searchParams.get('locationId')) || null
    );
    const status = searchParams.get('status');
    const search = sanitizePostgrestValue(searchParams.get('search'));
    const searchBy = searchParams.get('search_by') || 'ALL';
    const dateFrom = searchParams.get('date_from');
    const dateTo = searchParams.get('date_to');
    const timeFrom = searchParams.get('time_from') || '00:00';
    const timeTo = searchParams.get('time_to') || '23:59';
    const range = searchParams.get('range');
    const dateType = searchParams.get('date_type') === 'settled_at' ? 'settled_at' : 'created_at';
    const dateColumn: 'created_at' | 'updated_at' = dateType === 'settled_at' ? 'updated_at' : 'created_at';
    const isExport = searchParams.get('export') === 'true';
    const page = Math.max(1, parseInt(searchParams.get('page') || '1', 10));
    const limit = Math.min(100, Math.max(1, parseInt(searchParams.get('limit') || '15', 10)));
    const offset = (page - 1) * limit;

    // 1. Resolve location chair codes (single DB query for both main & summary queries)
    let chairCodes: string[] = [];
    if (locationId && locationId !== 'ALL') {
      const { data: locObj } = await supabaseServer
        .from('locations')
        .select('id, name')
        .eq('id', locationId)
        .maybeSingle();

      const { data: locChairs } = await supabaseServer
        .from('chairs')
        .select('chair_code, id')
        .or(`location_id.eq.${locationId}${locObj?.name ? `,location_name.eq.${locObj.name}` : ''}`);

      chairCodes = (locChairs || []).map((c: any) => c.chair_code).filter(Boolean);
    }

    // 2. Parse status & date range filters
    const statusList = mapStatusFilter(status);
    const { startIso, endIso } = getWibDateRange(range, dateFrom, dateTo, timeFrom, timeTo);

    const filterParams = {
      locationId,
      chairCodes,
      statusList,
      startIso,
      endIso,
      search,
      searchBy,
      dateColumn,
    };

    // 3. Main query (unpaginated up to 10,000 rows if export=true, otherwise paginated)
    const baseQuery = supabaseServer
      .from('chair_slips')
      .select('*, chair_slip_payments(*)', { count: 'exact' })
      .order(dateColumn, { ascending: false });

    const query = isExport
      ? applyTicketFilters(baseQuery, filterParams).limit(10000)
      : applyTicketFilters(baseQuery, filterParams).range(offset, offset + limit - 1);

    const { data: tickets, count, error } = await query;

    if (error) {
      console.error('[API Tickets GET] DB Error:', error.message);
      return NextResponse.json(
        {
          success: false,
          error: error.message,
          tickets: [],
          pagination: { total: 0, page, limit, totalPages: 0 },
        },
        { status: 500, headers: NO_CACHE_HEADERS }
      );
    }

    const totalCount = count || 0;
    const totalPages = Math.ceil(totalCount / limit);

    // 4. Resolve location and chair metadata for clear display & per-location revenue split
    const [{ data: chairsList }, { data: locationsList }] = await Promise.all([
      supabaseServer.from('chairs').select('id, chair_code, location_name, location_id'),
      supabaseServer.from('locations').select('id, name, location_code, owner_share_pct, system_share_pct').is('deleted_at', null),
    ]);

    const locMap = new Map<string, { name: string; code: string; ownerSharePct: number; systemSharePct: number }>();
    const locNameMap = new Map<string, { id: string; name: string; code: string; ownerSharePct: number; systemSharePct: number }>();
    (locationsList || []).forEach((l: any) => {
      const split = normalizeShareSplit(l.system_share_pct, l.owner_share_pct);
      const entry = {
        name: l.name || '',
        code: l.location_code || '',
        ownerSharePct: split.ownerSharePct,
        systemSharePct: split.systemSharePct,
      };
      locMap.set(String(l.id), entry);
      if (l.name) {
        locNameMap.set(String(l.name), { id: String(l.id), ...entry });
      }
    });

    const chairMap = new Map<string, { locationId: string | null; locationName: string; locationCode: string; systemSharePct: number; ownerSharePct: number }>();
    (chairsList || []).forEach((c: any) => {
      const locInfo = (c.location_id ? locMap.get(String(c.location_id)) : null) || (c.location_name ? locNameMap.get(String(c.location_name)) : null);
      const chairEntry = {
        locationId: c.location_id ? String(c.location_id) : null,
        locationName: locInfo?.name || c.location_name || '',
        locationCode: locInfo?.code || '',
        systemSharePct: locInfo ? locInfo.systemSharePct : DEFAULT_SYSTEM_SHARE_PCT,
        ownerSharePct: locInfo ? locInfo.ownerSharePct : DEFAULT_OWNER_SHARE_PCT,
      };
      if (c.chair_code) {
        chairMap.set(String(c.chair_code).toUpperCase(), chairEntry);
      }
      if (c.id !== undefined && c.id !== null) {
        chairMap.set(String(c.id).toUpperCase(), chairEntry);
      }
    });

    const enrichedTickets = (tickets || []).map((tx: any) => {
      const codeKey = String(tx.chair_code || tx.chair_id || '').toUpperCase();
      const locFromChair = chairMap.get(codeKey);
      const locFromSlip = tx.location_id ? locMap.get(String(tx.location_id)) : null;

      const locationName = locFromChair?.locationName || locFromSlip?.name || tx.location_name || 'Grand Indonesia';
      const locationCode = locFromChair?.locationCode || locFromSlip?.code || tx.location_code || 'GI-01';
      const rowSystemSharePct = locFromSlip?.systemSharePct ?? locFromChair?.systemSharePct ?? DEFAULT_SYSTEM_SHARE_PCT;

      const isPaid = ['done', 'completed', 'paid', 'ongoing', 'session_inprocess'].includes(String(tx.status || '').toLowerCase());
      const grossSales = Number(tx.amount || 0);

      const payment = Array.isArray(tx.chair_slip_payments) && tx.chair_slip_payments.length > 0
        ? tx.chair_slip_payments[0]
        : null;

      const fallbackSplit = isPaid ? calculateRevenueSplit(grossSales, rowSystemSharePct) : null;
      const mdrFee = isPaid ? (payment?.mdr_fee != null ? Number(payment.mdr_fee) : fallbackSplit!.mdrFee) : 0;
      const netGross = isPaid ? (grossSales - mdrFee) : 0;
      const platformFee = isPaid ? (payment?.dev_share != null ? Number(payment.dev_share) : Math.round(netGross * (rowSystemSharePct / 100))) : 0;
      const netPayout = isPaid ? (payment?.owner_net != null ? Number(payment.owner_net) : (grossSales - mdrFee - platformFee)) : 0;
      const paymentStatus = payment?.payment_status || (isPaid ? 'SETTLEMENT' : String(tx.status || 'PENDING').toUpperCase());
      const pgRefNumber = payment?.pg_ref_number || tx.chair_slip_number || tx.id;

      return {
        ...tx,
        location_name: locationName,
        location_code: locationCode,
        gross_sales: grossSales,
        mdr_fee: mdrFee,
        platform_fee: platformFee,
        net_payout: netPayout,
        payment_status: paymentStatus,
        pg_ref_number: pgRefNumber,
      };
    });

    // 5. Compute accurate KPI summary metrics across ALL matching tickets by summing row-level values (Zero-Discrepancy)
    const summaryBaseQuery = supabaseServer
      .from('chair_slips')
      .select('amount, status, location_id, chair_code, chair_id, chair_slip_payments(mdr_fee, dev_share, owner_net)');
    const summaryQuery = applyTicketFilters(summaryBaseQuery, filterParams);

    const { data: allMatching } = await summaryQuery;

    let totalGrossSales = 0;
    let totalCompletedSessions = 0;
    let totalMdrFee = 0;
    let totalNetSales = 0;
    let totalPlatformFee = 0;
    let totalNetPayout = 0;

    (allMatching || []).forEach((t: any) => {
      const st = String(t.status || '').toLowerCase();
      if (['done', 'completed', 'paid', 'ongoing', 'session_inprocess'].includes(st)) {
        const gross = Number(t.amount || 0);
        const payment = Array.isArray(t.chair_slip_payments) && t.chair_slip_payments.length > 0
          ? t.chair_slip_payments[0]
          : null;

        const codeKey = String(t.chair_code || t.chair_id || '').toUpperCase();
        const locFromSlip = t.location_id ? locMap.get(String(t.location_id)) : null;
        const locFromChair = chairMap.get(codeKey);
        const rowSystemSharePct = locFromSlip?.systemSharePct ?? locFromChair?.systemSharePct ?? DEFAULT_SYSTEM_SHARE_PCT;
        const fallbackSplit = calculateRevenueSplit(gross, rowSystemSharePct);

        const rowMdr = payment?.mdr_fee != null ? Number(payment.mdr_fee) : fallbackSplit.mdrFee;
        const rowNetGross = gross - rowMdr;
        const rowPlatformFee = payment?.dev_share != null ? Number(payment.dev_share) : Math.round(rowNetGross * (rowSystemSharePct / 100));
        const rowNetPayout = payment?.owner_net != null ? Number(payment.owner_net) : (rowNetGross - rowPlatformFee);

        totalGrossSales += gross;
        totalCompletedSessions += 1;
        totalMdrFee += rowMdr;
        totalNetSales += rowNetGross;
        totalPlatformFee += rowPlatformFee;
        totalNetPayout += rowNetPayout;
      }
    });

    let summaryOwnerSharePct = DEFAULT_OWNER_SHARE_PCT;
    let summarySystemSharePct = DEFAULT_SYSTEM_SHARE_PCT;
    if (locationId && locationId !== 'ALL' && locMap.has(String(locationId))) {
      const selectedLocSplit = locMap.get(String(locationId))!;
      summaryOwnerSharePct = selectedLocSplit.ownerSharePct;
      summarySystemSharePct = selectedLocSplit.systemSharePct;
    } else if (totalNetSales > 0) {
      const effectiveSys = +((totalPlatformFee / totalNetSales) * 100).toFixed(1);
      summarySystemSharePct = effectiveSys;
      summaryOwnerSharePct = +(100 - effectiveSys).toFixed(1);
    } else if (locMap.size > 0) {
      const first = Array.from(locMap.values())[0];
      const allSame = Array.from(locMap.values()).every((l) => l.systemSharePct === first.systemSharePct);
      if (allSame) {
        summaryOwnerSharePct = first.ownerSharePct;
        summarySystemSharePct = first.systemSharePct;
      }
    }

    return NextResponse.json(
      {
        success: true,
        tickets: enrichedTickets,
        summary: {
          totalTickets: totalCount,
          completedSessions: totalCompletedSessions,
          grossSales: totalGrossSales,
          mdrFee: totalMdrFee,
          netSales: totalNetSales,
          platformFee: totalPlatformFee,
          netPayout: totalNetPayout,
          ownerSharePct: summaryOwnerSharePct,
          systemSharePct: summarySystemSharePct,
        },
        pagination: {
          total: totalCount,
          page,
          limit,
          totalPages,
        },
      },
      { headers: NO_CACHE_HEADERS }
    );
  } catch (err: any) {
    console.error('[API Tickets GET] Exception:', err);
    return NextResponse.json(
      { success: false, error: err.message, tickets: [] },
      { status: 500, headers: NO_CACHE_HEADERS }
    );
  }
}
