import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { checkMidtransTransactionStatus } from '@/lib/midtrans';
import { verifyOptionalSecret } from '@/lib/security';
import { resolveSlipSharePct, insertChairSlipPaymentIdempotent } from '@/lib/revenue';

/**
 * GET /api/cron/reconcile
 * Automated Reconciliation Cron Job (Runs every 5 minutes via Vercel Cron or cron-job.org)
 * Catches stuck pending transactions and queries Midtrans Status API
 * Follows /security-and-hardening & /observability-and-instrumentation
 */
export async function GET(req: NextRequest) {
  if (
    !verifyOptionalSecret(
      req.headers.get('x-cron-secret') || req.headers.get('authorization'),
      process.env.CRON_SECRET
    )
  ) {
    return NextResponse.json({ error: 'Unauthorized cron request' }, { status: 401 });
  }

  const startTime = Date.now();
  const serverKey = process.env.MIDTRANS_SERVER_KEY || '';

  try {
    const twoMinutesAgo = new Date(Date.now() - 2 * 60 * 1000).toISOString();
    const fourMinutesAgo = new Date(Date.now() - 4 * 60 * 1000).toISOString();
    const nowIso = new Date().toISOString();

    // 1. Auto-expire pending QRIS transactions older than 4 mins (3 min QRIS expiry + 1 min buffer)
    let autoExpiredCount = 0;
    try {
      const { data: expiredSlips } = await supabaseServer
        .from('chair_slips')
        .update({ status: 'expired', updated_at: nowIso })
        .eq('status', 'pending')
        .lt('created_at', fourMinutesAgo)
        .select('id');

      autoExpiredCount += (expiredSlips || []).length;
    } catch (e: any) {
      console.warn('[Cron Reconcile] Auto-expire note:', e?.message);
    }

    // 2. Fetch pending transactions between 2 and 4 mins old for status verification
    const { data: pendingSlips } = await supabaseServer
      .from('chair_slips')
      .select('*')
      .eq('status', 'pending')
      .lt('created_at', twoMinutesAgo)
      .gt('created_at', fourMinutesAgo)
      .limit(20);

    const itemsToReconcile = (pendingSlips || []).map((s) => ({
      id: s.id,
      orderId: s.chair_slip_number,
      chairId: s.chair_id,
      chair_code: s.chair_code,
      chair_id: s.chair_id,
      location_id: s.location_id,
      amount: Number(s.amount || 0),
      pulseCount: s.pulse_count,
    }));

    let recoveredCount = 0;
    let expiredCount = 0;

    if (serverKey && itemsToReconcile.length > 0) {
      for (const item of itemsToReconcile) {
        const result = await checkMidtransTransactionStatus(item.orderId, serverKey);

        if (result.success && result.data) {
          const midtransStatus = String(result.data.transaction_status || '').toLowerCase();
          const fraudStatus = String(result.data.fraud_status || '').toLowerCase();
          const isSettled =
            midtransStatus === 'settlement' ||
            (midtransStatus === 'capture' && (!fraudStatus || fraudStatus === 'accept'));

          if (isSettled) {
            const mtGross = Number(result.data.gross_amount || 0);
            if (Math.round(mtGross) !== Math.round(item.amount)) {
              console.error('[Cron Reconcile] gross_amount mismatch; skipping recovery:', {
                orderId: item.orderId,
                midtransGrossAmount: mtGross,
                expectedAmount: item.amount,
              });
              continue;
            }

            await supabaseServer
              .from('chair_slips')
              .update({ status: 'paid', session_start_at: nowIso, updated_at: nowIso })
              .eq('id', item.id)
              .eq('status', 'pending');

            try {
              const { systemSharePct } = await resolveSlipSharePct(supabaseServer, item);
              await insertChairSlipPaymentIdempotent(supabaseServer, {
                slipId: item.id,
                orderId: item.orderId,
                grossAmount: item.amount,
                systemSharePct,
                paymentMethod: 'QRIS_MIDTRANS_CRON',
                paymentStatus: midtransStatus,
                createdAt: nowIso,
              });
            } catch (payErr: any) {
              console.warn('[Cron Reconcile] chair_slip_payments insert note:', payErr?.message);
            }

            // Broadcast pulse trigger to EDC Kiosk
            try {
              await supabaseServer.channel(`chair:${item.chairId}`).send({
                type: 'broadcast',
                event: 'trigger_pulse',
                payload: {
                  chair_slip_id: item.id,
                  chair_slip_number: item.orderId,
                  chair_id: item.chairId,
                  pulse_count: item.pulseCount || 5,
                  recovered_by_cron: true,
                },
              });
            } catch (bErr) {
              console.warn('[Cron Reconcile] Realtime broadcast error:', bErr);
            }

            recoveredCount++;
          } else if (['expire', 'cancel', 'deny'].includes(midtransStatus)) {
            await supabaseServer
              .from('chair_slips')
              .update({ status: 'expired', updated_at: nowIso })
              .eq('id', item.id);

            expiredCount++;
          }
        }
      }
    }

    // 3. Auto-complete abandoned session_inprocess slips whose duration + 1 min buffer has elapsed
    let autoCompletedSessions = 0;
    try {
      const { data: stuckInprocess } = await supabaseServer
        .from('chair_slips')
        .select('*')
        .eq('status', 'session_inprocess')
        .limit(20);

      if (stuckInprocess && stuckInprocess.length > 0) {
        for (const slip of stuckInprocess) {
          const durationMins = Number(slip.duration_in_minutes || 8);
          const startMs = new Date(slip.session_start_at || slip.created_at || Date.now()).getTime();
          const expectedEndMs = startMs + durationMins * 60 * 1000;

          // If expected end time + 60s grace buffer has passed, finalize to 'done'
          if (Date.now() > expectedEndMs + 60 * 1000) {
            const calculatedEndIso = new Date(expectedEndMs).toISOString();
            await supabaseServer
              .from('chair_slips')
              .update({
                status: 'done',
                session_start_at: slip.session_start_at || new Date(startMs).toISOString(),
                session_end_at: calculatedEndIso,
                updated_at: nowIso,
              })
              .eq('id', slip.id);

            autoCompletedSessions++;
          }
        }
      }
    } catch (inprocessErr: any) {
      console.warn('[Cron Reconcile] session_inprocess auto-complete note:', inprocessErr?.message);
    }

    // 4. Auto-heal any slips with status = 'done' and session_end_at IS NULL
    let healedNullEndCount = 0;
    try {
      const { data: nullEndSlips } = await supabaseServer
        .from('chair_slips')
        .select('*')
        .eq('status', 'done')
        .is('session_end_at', null)
        .limit(30);

      if (nullEndSlips && nullEndSlips.length > 0) {
        for (const slip of nullEndSlips) {
          const durationMins = Number(slip.duration_in_minutes || 8);
          const startMs = new Date(slip.session_start_at || slip.created_at || Date.now()).getTime();
          const endIso = new Date(startMs + durationMins * 60 * 1000).toISOString();
          const startIso = slip.session_start_at || new Date(startMs).toISOString();

          await supabaseServer
            .from('chair_slips')
            .update({
              session_start_at: startIso,
              session_end_at: endIso,
              updated_at: nowIso,
            })
            .eq('id', slip.id);

          healedNullEndCount++;
        }
      }
    } catch (healErr: any) {
      console.warn('[Cron Reconcile] session_end_at auto-heal note:', healErr?.message);
    }

    console.info('[Cron Reconcile] Completed run:', {
      checkedCount: itemsToReconcile.length,
      recoveredCount,
      expiredCount,
      autoExpiredCount,
      autoCompletedSessions,
      healedNullEndCount,
      durationMs: Date.now() - startTime,
    });

    return NextResponse.json({
      success: true,
      telemetry: {
        checkedCount: itemsToReconcile.length,
        recoveredCount,
        expiredCount,
        autoExpiredCount,
        autoCompletedSessions,
        healedNullEndCount,
        durationMs: Date.now() - startTime,
      },
    });
  } catch (err: any) {
    console.error('[Cron Reconcile] Error:', err);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}
