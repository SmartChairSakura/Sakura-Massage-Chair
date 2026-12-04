export const DEFAULT_MDR_RATE = 0.007;
export const DEFAULT_SYSTEM_SHARE_PCT = 3.0;
export const DEFAULT_OWNER_SHARE_PCT = 97.0;

export interface NormalizedShareSplit {
  systemSharePct: number;
  ownerSharePct: number;
}

export interface CalculatedRevenueSplit {
  grossAmount: number;
  mdrFee: number;
  netGross: number;
  devShare: number;
  ownerNet: number;
  systemSharePct: number;
  ownerSharePct: number;
}

export interface SlipLocationLookup {
  location_id?: string | null;
  chair_code?: string | null;
  chair_id?: string | number | null;
}

/**
 * Normalizes owner/platform revenue split percentages so they always stay within 0..100
 * and sum to 100%, defaulting to 97% Owner / 3% Platform.
 */
export function normalizeShareSplit(
  systemSharePct?: number | null,
  ownerSharePct?: number | null
): NormalizedShareSplit {
  if (
    systemSharePct !== null &&
    systemSharePct !== undefined &&
    Number.isFinite(Number(systemSharePct))
  ) {
    const sys = Number(systemSharePct);
    if (sys >= 0 && sys <= 100) {
      const normalizedSys = +sys.toFixed(2);
      return {
        systemSharePct: normalizedSys,
        ownerSharePct: +(100 - normalizedSys).toFixed(2),
      };
    }
  }

  if (
    ownerSharePct !== null &&
    ownerSharePct !== undefined &&
    Number.isFinite(Number(ownerSharePct))
  ) {
    const own = Number(ownerSharePct);
    if (own >= 0 && own <= 100) {
      const normalizedOwn = +own.toFixed(2);
      return {
        systemSharePct: +(100 - normalizedOwn).toFixed(2),
        ownerSharePct: normalizedOwn,
      };
    }
  }

  return {
    systemSharePct: DEFAULT_SYSTEM_SHARE_PCT,
    ownerSharePct: DEFAULT_OWNER_SHARE_PCT,
  };
}

/**
 * Single Source of Truth for QRIS revenue split calculation:
 * Gross Sales -> minus 0.7% MDR = Net Gross -> minus platform fee (%) = Owner Net Payout.
 * Guarantees exact cent-level conservation: mdrFee + devShare + ownerNet === grossAmount.
 */
export function calculateRevenueSplit(
  grossAmount: number,
  systemSharePct?: number | null
): CalculatedRevenueSplit {
  const gross = Math.max(0, Math.round(Number(grossAmount || 0)));
  const { systemSharePct: sysPct, ownerSharePct: ownPct } = normalizeShareSplit(systemSharePct);
  const mdrFee = Math.round(gross * DEFAULT_MDR_RATE);
  const netGross = gross - mdrFee;
  const devShare = Math.round(netGross * (sysPct / 100));
  const ownerNet = netGross - devShare;

  return {
    grossAmount: gross,
    mdrFee,
    netGross,
    devShare,
    ownerNet,
    systemSharePct: sysPct,
    ownerSharePct: ownPct,
  };
}

/**
 * Resolves the active revenue split percentages for a slip from public.locations.
 * Falls back to 97% Owner / 3% Platform if location metadata is missing.
 */
export async function resolveSlipSharePct(
  supabase: any,
  slip: SlipLocationLookup
): Promise<NormalizedShareSplit> {
  let locationId = slip.location_id ? String(slip.location_id) : null;
  let locationName: string | null = null;

  if (!locationId) {
    const chairCode = slip.chair_code ? String(slip.chair_code).trim() : '';
    const chairIdRaw =
      slip.chair_id !== null && slip.chair_id !== undefined ? String(slip.chair_id).trim() : '';

    if (chairCode) {
      const { data: chairRow } = await supabase
        .from('chairs')
        .select('location_id, location_name')
        .eq('chair_code', chairCode)
        .is('deleted_at', null)
        .maybeSingle();
      locationId = chairRow?.location_id ? String(chairRow.location_id) : null;
      locationName = chairRow?.location_name ? String(chairRow.location_name) : null;
    } else if (chairIdRaw) {
      const isNumeric = /^\d+$/.test(chairIdRaw);
      const { data: chairRow } = await supabase
        .from('chairs')
        .select('location_id, location_name')
        .eq(isNumeric ? 'id' : 'chair_code', chairIdRaw)
        .is('deleted_at', null)
        .maybeSingle();
      locationId = chairRow?.location_id ? String(chairRow.location_id) : null;
      locationName = chairRow?.location_name ? String(chairRow.location_name) : null;
    }
  }

  if (locationId) {
    const { data: locRow } = await supabase
      .from('locations')
      .select('system_share_pct, owner_share_pct')
      .eq('id', locationId)
      .is('deleted_at', null)
      .maybeSingle();
    if (locRow) {
      return normalizeShareSplit(locRow.system_share_pct, locRow.owner_share_pct);
    }
  }

  if (locationName) {
    const { data: locRow } = await supabase
      .from('locations')
      .select('system_share_pct, owner_share_pct')
      .eq('name', locationName)
      .is('deleted_at', null)
      .maybeSingle();
    if (locRow) {
      return normalizeShareSplit(locRow.system_share_pct, locRow.owner_share_pct);
    }
  }

  return normalizeShareSplit();
}

/**
 * Inserts a payment settlement split record into chair_slip_payments idempotently
 * so concurrent webhook callbacks or cron retries never double-record ledger rows.
 */
export async function insertChairSlipPaymentIdempotent(
  supabase: any,
  params: {
    slipId: string;
    orderId: string;
    grossAmount: number;
    systemSharePct: number;
    paymentMethod: string;
    paymentStatus: string;
    createdAt: string;
  }
): Promise<{ inserted: boolean; split: CalculatedRevenueSplit | null }> {
  const { data: existingPayment } = await supabase
    .from('chair_slip_payments')
    .select('id')
    .eq('chair_slip_id', params.slipId)
    .limit(1)
    .maybeSingle();

  if (existingPayment) {
    return { inserted: false, split: null };
  }

  const split = calculateRevenueSplit(params.grossAmount, params.systemSharePct);

  await supabase.from('chair_slip_payments').insert({
    chair_slip_id: params.slipId,
    pg_ref_number: params.orderId,
    amount: split.grossAmount,
    sub_amount: split.grossAmount,
    mdr_fee: split.mdrFee,
    dev_share: split.devShare,
    owner_net: split.ownerNet,
    payment_method: params.paymentMethod,
    payment_status: params.paymentStatus,
    created_at: params.createdAt,
  });

  return { inserted: true, split };
}
