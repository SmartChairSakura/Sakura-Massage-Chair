# Implementation Plan: Dynamic Revenue Share (97% / 3%), Production Hardening & Hostinger KVM 2 Readiness

## 1. Overview
Menindaklanjuti kesepakatan negosiasi komersial (**Development Fee Rp 16 Juta + Platform Fee QRIS 3% / Owner 97%**) dan persiapan migrasi infrastruktur menuju **Hostinger KVM 2 (Full Self-Hosted)**, rencana kerja dibagi ke dalam **4 Phase**:

1. **Phase 1 — Dynamic Revenue Share Engine (97% / 3%) & RBAC Guard:**
   - Menjadikan setting Revenue Share di **Location Setting** (`/admin/locations`) sebagai *Single Source of Truth* yang dibaca oleh seluruh endpoint settlement (`/api/payment/callback`, `/api/webhooks/payment`, `/api/cron/reconcile`) dan laporan (`/api/admin/dashboard`, `/api/admin/tickets`).
   - Memperbarui default sistem baru dari `95% / 5%` menjadi **`97% Owner / 3% Platform`** (rumus `Gross -> -0.7% MDR = Net Gross -> 97% Owner / 3% Platform`), menjaga baris transaksi historis `chair_slip_payments` tetap *immutable*.
   - Mengunci mutasi `owner_share_pct`, `system_share_pct`, dan `income_breakdown` di API & UI khusus `SUPER_ADMIN` (`MANAGEMENT` read-only).
2. **Phase 2 — Production Payment Fail-Closed & Env Hardening:**
   - Menutup fallback QRIS palsu (`fallbackEmvcoString`) & kebocoran `midtrans_debug` pada `/api/payments/create-qris` saat `MIDTRANS_IS_PRODUCTION=true`.
   - Menambahkan guard `STRICT_ENV_CHECKS=true` agar fallback literal `SUPABASE_SERVICE_ROLE_KEY` & `JWT_SECRET` langsung fail-fast di VPS KVM 2, sekaligus tetap *backward-compatible* di Vercel selama masa transisi.
   - Menambahkan validasi `gross_amount` pada `/api/cron/reconcile` dan membuat `SMTP_HOST`/`SMTP_PORT`/`SMTP_SECURE` dapat dikonfigurasi untuk VPS.
3. **Phase 3 — Hostinger KVM 2 Full Self-Hosted Packaging:**
   - Menambahkan `BUILD_STANDALONE=true` (`output: 'standalone'`), memindahkan header anti-cache `/api/:path*` ke `next.config.mjs`, menambah endpoint `GET /api/health`, `Dockerfile`, `.dockerignore`, dan `docker-compose.vps.yml`.
   - Memisahkan `SUPABASE_INTERNAL_URL` vs `NEXT_PUBLIC_SUPABASE_URL` agar URL download OTA `.bin` selalu publik HTTPS bagi ESP32.
   - Menyediakan skrip operasional VPS (`scripts/vps/cron-reconcile.sh`, `scripts/vps/backup-supabase-r2.sh`) dan runbook migrasi (`docs/HOSTINGER_KVM2_MIGRATION_RUNBOOK.md`).
4. **Phase 4 — Handover Spesifikasi Firmware ESP32 `v2.3.0`:**
   - Menyusun spesifikasi kontrak teknis untuk tim Dev IoT (`docs/specs/esp32-v2.3.0-kvm2-handover.md`) tanpa mengubah file produksi `.ino` `v2.2.0-ota` yang berjalan saat ini.

---

## 2. Dependency Graph & Execution Checkpoints

```mermaid
flowchart TD
  P1["Phase 1: src/lib/revenue.ts + Dynamic 3% Settlement & Reporting + RBAC Lock + Migration 13"] --> C1["Checkpoint 1: Unit Tests Financial & RBAC Pass"]
  C1 --> P2["Phase 2: Production Fail-Closed QRIS + STRICT_ENV_CHECKS + Reconcile Amount Check"]
  P2 --> C2["Checkpoint 2: Security Audit Tests Pass"]
  C2 --> P3["Phase 3: Standalone Next.js + Dockerfile + Compose + Healthcheck + Scripts + Docs"]
  P3 --> P4["Phase 4: Spec Handover ESP32 v2.3.0 untuk Tim IoT"]
  P4 --> C3["Checkpoint 3: Full TZ=UTC Tests + Standard Build + Standalone Build Pass"]
```

---

## 3. Risks & Mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| Role `MANAGEMENT` mengubah `system_share_pct` ke `0%` via UI/API | Kehilangan fee 3% secara sepihak | Tolak mutasi share split di `/api/admin/locations` & `/api/admin/locations/[id]` dengan HTTP `403` jika `role !== 'SUPER_ADMIN'`, dan disable field di UI. |
| Mengubah data ledger historis `chair_slip_payments` | Laporan settlement periode lalu berubah | Jaga seluruh baris existing `chair_slip_payments` immutable; hanya transaksi baru & default lokasi (`Migration 13`) yang memakai `97% / 3%`. |
| Fallback QRIS palsu muncul ke user saat Midtrans production down | Pelanggan gagal scan / uang tidak masuk | Saat `MIDTRANS_IS_PRODUCTION=true`, `/api/payments/create-qris` fail-closed dengan HTTP `502/503`. |
| URL OTA binary mengarah ke `http://kong:8000` di Docker KVM 2 | ESP32 gagal download OTA | Gunakan `SUPABASE_INTERNAL_URL` khusus koneksi internal server dan `getPublicSupabaseUrl()` untuk rewrite URL publik binary `.bin`. |
| Memutus kompatibilitas Vercel sebelum hari-H cutover KVM 2 | Deployment Vercel terganggu sebelum migrasi | Mode ketat (`STRICT_ENV_CHECKS=true`, `BUILD_STANDALONE=true`, `SUPABASE_INTERNAL_URL`) bersifat opt-in untuk VPS Docker build/runtime. |
