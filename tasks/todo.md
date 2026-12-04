# Task Breakdown & Checklist: Dynamic Revenue Share 3%, Production Hardening & Hostinger KVM 2 Readiness

## Phase 1: Dynamic Revenue Share Engine (97% / 3%) & RBAC Guard
- [x] **Task 1.1:** Buat Single Source of Truth helper [`src/lib/revenue.ts`](file:///home/rifpamks/Documents/Smart%20Kursi%20Pijat/smart-kursi-pijat-web/src/lib/revenue.ts) (`normalizeShareSplit`, `calculateRevenueSplit`, `resolveSlipSharePct`, `insertChairSlipPaymentIdempotent`) dengan default `97% Owner / 3% Platform`.
- [x] **Task 1.2:** Sambungkan `/api/payment/callback`, `/api/webhooks/payment`, dan `/api/cron/reconcile` agar membaca persentase lokasi dari DB dan mencatat split ke `chair_slip_payments` secara idempoten.
- [x] **Task 1.3:** Perbarui `/api/admin/tickets`, `/api/admin/dashboard`, UI `/admin/tickets`, UI `/admin/dashboard`, UI `/admin/locations`, serta `src/lib/chart-utils.ts` untuk fallback dinamis `97% / 3%` tanpa mengubah data ledger historis.
- [x] **Task 1.4:** Kunci mutasi Revenue Share (`owner_share_pct`, `system_share_pct`, `income_breakdown`) di `/api/admin/locations`, `/api/admin/locations/[id]`, dan UI `/admin/locations` khusus untuk `SUPER_ADMIN` (`MANAGEMENT` read-only).
- [x] **Task 1.5:** Buat SQL Migration [`supabase/migrations/13_update_default_revenue_share_3pct.sql`](file:///home/rifpamks/Documents/Smart%20Kursi%20Pijat/smart-kursi-pijat-web/supabase/migrations/13_update_default_revenue_share_3pct.sql) untuk mengubah default kolom & baris `locations` `95/5 -> 97/3` (tanpa menyentuh `chair_slip_payments`).

## Phase 2: Production Payment Fail-Closed & Env Hardening
- [x] **Task 2.1:** Hapus `midtrans_debug` leak dan silent mock QRIS fallback di `/api/payments/create-qris` saat `MIDTRANS_IS_PRODUCTION=true` (fail-closed `502`/`503`).
- [x] **Task 2.2:** Tambahkan validasi `gross_amount` pada recovery settlement di `/api/cron/reconcile`.
- [x] **Task 2.3:** Tambahkan opt-in `STRICT_ENV_CHECKS=true` di [`src/lib/supabase-server.ts`](file:///home/rifpamks/Documents/Smart%20Kursi%20Pijat/smart-kursi-pijat-web/src/lib/supabase-server.ts) & [`src/lib/jwt-edge.ts`](file:///home/rifpamks/Documents/Smart%20Kursi%20Pijat/smart-kursi-pijat-web/src/lib/jwt-edge.ts), pisahkan `SUPABASE_INTERNAL_URL` vs `NEXT_PUBLIC_SUPABASE_URL` di firmware upload, serta buat SMTP host/port configurable di `forgot-password`.

## Phase 3: Hostinger KVM 2 Full Self-Hosted Packaging
- [x] **Task 3.1:** Aktifkan `BUILD_STANDALONE=true` (`output: 'standalone'`) dan pindahkan header anti-cache `/api/:path*` ke `next.config.mjs`.
- [x] **Task 3.2:** Buat endpoint `GET /api/health`, `Dockerfile`, `.dockerignore`, `docker-compose.vps.yml`, dan update `.env.example`.
- [x] **Task 3.3:** Buat skrip operasional VPS (`scripts/vps/cron-reconcile.sh`, `scripts/vps/backup-supabase-r2.sh`) dan runbook migrasi (`docs/HOSTINGER_KVM2_MIGRATION_RUNBOOK.md`).

## Phase 4: Handover Spesifikasi Firmware ESP32 `v2.3.0` (Dokumen Kontrak)
- [x] **Task 4.1:** Susun spesifikasi handover [`docs/specs/esp32-v2.3.0-kvm2-handover.md`](file:///home/rifpamks/Documents/Smart%20Kursi%20Pijat/smart-kursi-pijat-web/docs/specs/esp32-v2.3.0-kvm2-handover.md) untuk tim Dev IoT (tanpa memodifikasi `.ino` `v2.2.0-ota`).

## Checkpoint Verification & Rollout Berikutnya
- [x] Jalankan `TZ=UTC node --test tests/*.test.mjs` (**136/136 pass**).
- [x] Jalankan `npm run build` dan `BUILD_STANDALONE=true npm run build` + `bash -n scripts/vps/*.sh` (**semua sukses**).
- [ ] **Manual Rollout #1:** Eksekusi SQL [`supabase/migrations/13_update_default_revenue_share_3pct.sql`](file:///home/rifpamks/Documents/Smart%20Kursi%20Pijat/smart-kursi-pijat-web/supabase/migrations/13_update_default_revenue_share_3pct.sql) di Supabase SQL Editor (Live saat ini, dan/atau PostgreSQL KVM 2 saat migrasi).
- [ ] **Manual Rollout #2:** Ikuti [`docs/HOSTINGER_KVM2_MIGRATION_RUNBOOK.md`](file:///home/rifpamks/Documents/Smart%20Kursi%20Pijat/smart-kursi-pijat-web/docs/HOSTINGER_KVM2_MIGRATION_RUNBOOK.md) untuk provisioning VPS KVM 2, Docker/Coolify, Cron & Offsite R2 Backup.
- [ ] **Manual Rollout #3:** Kirim [`docs/specs/esp32-v2.3.0-kvm2-handover.md`](file:///home/rifpamks/Documents/Smart%20Kursi%20Pijat/smart-kursi-pijat-web/docs/specs/esp32-v2.3.0-kvm2-handover.md) ke tim Dev IoT untuk rilis Cloud OTA Firmware `v2.3.0`.
