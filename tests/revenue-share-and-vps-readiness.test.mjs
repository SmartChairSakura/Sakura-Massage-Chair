import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const WEB_ROOT = path.resolve(process.cwd());

function readFile(relativePath) {
  return fs.readFileSync(path.join(WEB_ROOT, relativePath), 'utf8');
}

async function importTsModule(relativePath) {
  const tsCode = readFile(relativePath);
  const jsOutput = ts.transpileModule(tsCode, {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
  const dataUrl = `data:text/javascript;base64,${Buffer.from(jsOutput, 'utf8').toString('base64')}`;
  return import(dataUrl);
}

const revenue = await importTsModule('src/lib/revenue.ts');

test('Revenue Share Engine (97% Owner / 3% Platform) — Pure Math & Edge Cases', async (t) => {
  await t.test('normalizeShareSplit defaults to 97% Owner / 3% Platform and clamps invalid values', () => {
    assert.deepEqual(revenue.normalizeShareSplit(), { systemSharePct: 3, ownerSharePct: 97 });
    assert.deepEqual(revenue.normalizeShareSplit(null, null), { systemSharePct: 3, ownerSharePct: 97 });
    assert.deepEqual(revenue.normalizeShareSplit(undefined, 95), { systemSharePct: 5, ownerSharePct: 95 });
    assert.deepEqual(revenue.normalizeShareSplit(-5, undefined), { systemSharePct: 3, ownerSharePct: 97 });
    assert.deepEqual(revenue.normalizeShareSplit(120, undefined), { systemSharePct: 3, ownerSharePct: 97 });
    assert.deepEqual(revenue.normalizeShareSplit(0, 100), { systemSharePct: 0, ownerSharePct: 100 });
    assert.deepEqual(revenue.normalizeShareSplit(3, 97), { systemSharePct: 3, ownerSharePct: 97 });
  });

  await t.test('calculateRevenueSplit preserves mdrFee + devShare + ownerNet === grossAmount across 0%, 3%, 5%, 10% and all 15 packages', () => {
    const grossList = [5000, 10000, 15000, 20000, 25000, 30000, 35000, 40000, 45000, 50000, 55000, 60000, 65000, 70000, 75000];
    const pctRates = [0, 3, 5, 10];

    for (const rate of pctRates) {
      for (const gross of grossList) {
        const res = revenue.calculateRevenueSplit(gross, rate);
        assert.equal(res.grossAmount, gross);
        assert.equal(
          res.mdrFee + res.devShare + res.ownerNet,
          gross,
          `Exact cent conservation failed for gross=${gross}, rate=${rate}%`
        );
        assert.equal(res.netGross, gross - res.mdrFee);
        assert.equal(res.systemSharePct, rate);
        assert.equal(res.ownerSharePct, +(100 - rate).toFixed(2));
      }
    }

    // Specific check for Rp 10.000 at 3% after 0.7% MDR:
    // mdr = 70, netGross = 9930, devShare = round(297.9) = 298, ownerNet = 9632
    const sample = revenue.calculateRevenueSplit(10000, 3);
    assert.deepEqual(sample, {
      grossAmount: 10000,
      mdrFee: 70,
      netGross: 9930,
      devShare: 298,
      ownerNet: 9632,
      systemSharePct: 3,
      ownerSharePct: 97,
    });

    // Guard negative / NaN / zero amounts safely
    assert.deepEqual(revenue.calculateRevenueSplit(-100, 3), {
      grossAmount: 0,
      mdrFee: 0,
      netGross: 0,
      devShare: 0,
      ownerNet: 0,
      systemSharePct: 3,
      ownerSharePct: 97,
    });
    assert.equal(revenue.calculateRevenueSplit(Number.NaN, 3).grossAmount, 0);
  });

  await t.test('resolveSlipSharePct resolves custom location share and insertChairSlipPaymentIdempotent prevents duplicates', async () => {
    const insertedRows = [];
    const existingRows = [];

    const mockSupabase = {
      from(table) {
        let eqFilter = {};
        return {
          select() { return this; },
          eq(col, val) { eqFilter[col] = val; return this; },
          is() { return this; },
          limit() { return this; },
          async maybeSingle() {
            if (table === 'locations' && eqFilter.id === 'loc-3pct') {
              return { data: { system_share_pct: 3, owner_share_pct: 97 }, error: null };
            }
            if (table === 'locations' && eqFilter.id === 'loc-custom-4') {
              return { data: { system_share_pct: 4, owner_share_pct: 96 }, error: null };
            }
            if (table === 'chair_slip_payments') {
              const found = existingRows.find((r) => r.chair_slip_id === eqFilter.chair_slip_id) || null;
              return { data: found, error: null };
            }
            return { data: null, error: null };
          },
          async insert(payload) {
            insertedRows.push(payload);
            existingRows.push({ id: `pay-${insertedRows.length}`, chair_slip_id: payload.chair_slip_id });
            return { error: null };
          },
        };
      },
    };

    const customSplit = await revenue.resolveSlipSharePct(mockSupabase, { location_id: 'loc-custom-4' });
    assert.deepEqual(customSplit, { systemSharePct: 4, ownerSharePct: 96 });

    const firstInsert = await revenue.insertChairSlipPaymentIdempotent(mockSupabase, {
      slipId: 'slip-1',
      orderId: 'TRX-1',
      grossAmount: 10000,
      systemSharePct: 3,
      paymentMethod: 'QRIS_MIDTRANS',
      paymentStatus: 'settlement',
      createdAt: '2026-12-04T08:00:00.000Z',
    });
    assert.equal(firstInsert.inserted, true);
    assert.equal(firstInsert.split.devShare, 298);
    assert.equal(firstInsert.split.ownerNet, 9632);

    // Second insert for the same slip must be skipped idempotently
    const secondInsert = await revenue.insertChairSlipPaymentIdempotent(mockSupabase, {
      slipId: 'slip-1',
      orderId: 'TRX-1',
      grossAmount: 10000,
      systemSharePct: 3,
      paymentMethod: 'QRIS_MIDTRANS',
      paymentStatus: 'settlement',
      createdAt: '2026-12-04T08:00:05.000Z',
    });
    assert.equal(secondInsert.inserted, false);
    assert.equal(insertedRows.length, 1);
  });
});

test('Revenue Share Dynamic Wiring & SUPER_ADMIN RBAC Lock Invariants', async (t) => {
  await t.test('Zero hardcoded 0.05 platform fee multiplier remains in settlement or tickets routes/UI', () => {
    const files = [
      'src/app/api/payment/callback/route.ts',
      'src/app/api/webhooks/payment/route.ts',
      'src/app/api/admin/tickets/route.ts',
      'src/app/admin/tickets/page.tsx',
    ];
    for (const rel of files) {
      const content = readFile(rel);
      assert.doesNotMatch(
        content,
        /\*\s*0\.05\b/,
        `${rel} must not contain hardcoded * 0.05 platform fee multiplier`
      );
    }

    assert.match(readFile('src/app/api/payment/callback/route.ts'), /resolveSlipSharePct/);
    assert.match(readFile('src/app/api/payment/callback/route.ts'), /insertChairSlipPaymentIdempotent/);
    assert.match(readFile('src/app/api/webhooks/payment/route.ts'), /resolveSlipSharePct/);
    assert.match(readFile('src/app/api/cron/reconcile/route.ts'), /insertChairSlipPaymentIdempotent/);
    assert.match(readFile('src/app/api/cron/reconcile/route.ts'), /gross_amount mismatch/);
  });

  await t.test('Location Revenue Share edits are strictly locked to SUPER_ADMIN in API & UI while keeping default 97/3', () => {
    const locPost = readFile('src/app/api/admin/locations/route.ts');
    const locPatch = readFile('src/app/api/admin/locations/[id]/route.ts');
    const locPage = readFile('src/app/admin/locations/page.tsx');
    const mig13 = readFile('supabase/migrations/13_update_default_revenue_share_3pct.sql');

    assert.match(locPost, /Only SUPER_ADMIN can customize revenue share percentages/);
    assert.match(locPatch, /Only SUPER_ADMIN can modify revenue share percentages/);
    assert.match(locPage, /canEditRevenueShare\s*=\s*currentUserRole\s*===\s*'SUPER_ADMIN'/);
    assert.match(locPage, /Super Admin only/);
    assert.match(mig13, /owner_share_pct SET DEFAULT 97\.00/);
    assert.match(mig13, /system_share_pct SET DEFAULT 3\.00/);
  });
});

test('Phase 2 & 3 Production Hardening & Hostinger KVM 2 Packaging Invariants', async (t) => {
  await t.test('create-qris fails closed in Midtrans production mode and does not leak midtrans_debug', () => {
    const createQris = readFile('src/app/api/payments/create-qris/route.ts');
    assert.doesNotMatch(createQris, /midtrans_debug/);
    assert.doesNotMatch(createQris, /serverKeyPrefix/);
    assert.match(createQris, /if\s*\(isProduction && !serverKey\)/);
    assert.match(createQris, /else if\s*\(isProduction\)/);
  });

  await t.test('STRICT_ENV_CHECKS guards secrets and firmware upload rewrites SUPABASE_INTERNAL_URL to public URL', () => {
    assert.match(readFile('src/lib/supabase-server.ts'), /STRICT_ENV_CHECKS === 'true'/);
    assert.match(readFile('src/lib/supabase-server.ts'), /SUPABASE_INTERNAL_URL/);
    assert.match(readFile('src/lib/supabase-server.ts'), /export function getPublicSupabaseUrl/);
    assert.match(readFile('src/lib/jwt-edge.ts'), /STRICT_ENV_CHECKS === 'true'/);
    assert.match(readFile('src/app/api/admin/chairs/firmware/upload/route.ts'), /getPublicSupabaseUrl/);
  });

  await t.test('KVM 2 Docker, standalone Next config, healthcheck, operational scripts & handover docs exist', () => {
    const nextCfg = readFile('next.config.mjs');
    assert.match(nextCfg, /BUILD_STANDALONE === 'true'/);
    assert.match(nextCfg, /\/api\/:path\*/);

    assert.match(readFile('src/app/api/health/route.ts'), /status:\s*'ok'/);
    assert.match(readFile('Dockerfile'), /BUILD_STANDALONE=true/);
    assert.match(readFile('Dockerfile'), /server\.js/);
    assert.match(readFile('.dockerignore'), /smart_chair_esp32/);
    assert.match(readFile('docker-compose.vps.yml'), /STRICT_ENV_CHECKS:\s*"true"/);
    assert.match(readFile('scripts/vps/cron-reconcile.sh'), /\/api\/cron\/reconcile/);
    assert.match(readFile('scripts/vps/backup-supabase-r2.sh'), /pg_dump/);
    assert.match(readFile('docs/HOSTINGER_KVM2_MIGRATION_RUNBOOK.md'), /Hostinger/);
    assert.match(readFile('docs/specs/esp32-v2.3.0-kvm2-handover.md'), /v2\.3\.0/);
  });
});
