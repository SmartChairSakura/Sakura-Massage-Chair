# Runbook Migrasi ke Hostinger KVM 2 (Full Self-Hosted)

> **Target Infrastruktur:** 1× Hostinger **KVM 2** (2 vCPU, 8 GB RAM, 100 GB NVMe, Ubuntu 24.04 LTS, Datacenter **Indonesia / Singapore**)  
> **Arsitektur:** Next.js 14 Standalone (`Docker` / `Coolify`) + Self-Hosted Supabase (`Docker`) + Cloudflare DNS & R2 Backup  
> **Kebijakan Transisi:** Aplikasi tetap 100% kompatibel berjalan di Vercel sampai hari-H DNS & firmware cutover selesai.

---

## 1. Persiapan Domain & Server Awal

1. **Siapkan 2 Subdomain di Cloudflare DNS (Proxy / SSL Full Strict):**
   - `app.<domainanda>` → IP Public Hostinger KVM 2 (untuk Web Backoffice, Kiosk, Midtrans Webhook, dan API IoT)
   - `db.<domainanda>` → IP Public Hostinger KVM 2 (untuk Kong API Gateway / PostgREST polling cepat ESP32)
2. **Hardening OS Dasar KVM 2:**
   ```bash
   sudo apt update && sudo apt upgrade -y
   sudo ufw allow OpenSSH
   sudo ufw allow 80/tcp
   sudo ufw allow 443/tcp
   sudo ufw --force enable
   # Tambah 2 GB swap sebagai safety buffer saat npm run build
   sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile
   ```

---

## 2. Deploy Self-Hosted Supabase di KVM 2

Anda bisa menggunakan **Coolify** (template 1-klik **Supabase**) atau **Official Supabase Self-Hosting (`docker-compose.yml`)**:

1. **Optimasi RAM Penting untuk KVM 2 (8 GB RAM):**
   - Nonaktifkan container `analytics` / `logflare` / `vector` jika tidak dibutuhkan untuk memangkas penggunaan RAM ~1,2 GB, sehingga sisa RAM lega untuk PostgreSQL + Next.js.
2. **Catat Kredensial Baru yang Di-generate di `.env` Supabase Self-Hosted:**
   - `ANON_KEY`
   - `SERVICE_ROLE_KEY`
   - `POSTGRES_PASSWORD`
3. **Pastikan Storage Bucket `firmware` Terbuat (Public):**
   - Untuk menyimpan file `.bin` Cloud OTA ESP32.

---

## 3. Migrasi Database dari Supabase Cloud ke KVM 2 PostgreSQL

1. **Export Schema & Data dari Supabase Cloud:**
   ```bash
   pg_dump "<SUPABASE_CLOUD_DIRECT_DB_URL>" --no-owner --no-privileges -f sakura_cloud_dump.sql
   ```
2. **Restore ke Container PostgreSQL KVM 2:**
   ```bash
   docker exec -i supabase-db psql -U postgres -d postgres < sakura_cloud_dump.sql
   ```
3. **Jalankan Migration Terbaru (`97% Owner / 3% Platform`):**
   ```bash
   docker exec -i supabase-db psql -U postgres -d postgres < supabase/migrations/13_update_default_revenue_share_3pct.sql
   ```
   *(Catatan: Migration 13 hanya mengubah default tabel `locations` & cabang yang masih `95/5`, dan membiarkan data historis `chair_slip_payments` tetap immutable.)*

---

## 4. Deploy Next.js Standalone (`sakura-web`)

1. Siapkan file `.env.vps` di VPS (berdasarkan [`.env.example`](file:///home/rifpamks/Documents/Smart%20Kursi%20Pijat/smart-kursi-pijat-web/.env.example)):
   ```env
   NEXT_PUBLIC_SUPABASE_URL=https://db.<domainanda>
   # Gunakan internal Docker network jika dalam 1 host; firmware upload otomatis me-rewrite ke NEXT_PUBLIC_SUPABASE_URL
   SUPABASE_INTERNAL_URL=http://kong:8000
   NEXT_PUBLIC_SUPABASE_ANON_KEY=<ANON_KEY_SELF_HOSTED>
   SUPABASE_SERVICE_ROLE_KEY=<SERVICE_ROLE_KEY_SELF_HOSTED>

   JWT_SECRET=<random-32-byte-hex>
   STRICT_ENV_CHECKS=true
   BUILD_STANDALONE=true

   PRICE_PER_PULSE_IDR=1000
   MIN_PRICE_PER_PULSE_IDR=1000
   IOT_DEVICE_SECRET=<random-device-secret>
   CRON_SECRET=<random-cron-secret>

   MIDTRANS_SERVER_KEY=<MIDTRANS_PROD_SERVER_KEY>
   MIDTRANS_CLIENT_KEY=<MIDTRANS_PROD_CLIENT_KEY>
   MIDTRANS_MERCHANT_ID=<MIDTRANS_MERCHANT_ID>
   MIDTRANS_IS_PRODUCTION=true

   NEXT_PUBLIC_APP_URL=https://app.<domainanda>
   SMTP_HOST=smtp.gmail.com
   SMTP_PORT=465
   SMTP_SECURE=true
   SMTP_USER=<email@gmail.com>
   SMTP_PASS=<16-digit-app-password>
   ```
2. **Build & Jalankan Container:**
   ```bash
   docker compose -f docker-compose.vps.yml up -d --build
   ```
3. **Verifikasi Healthcheck Endpoint:**
   ```bash
   curl -i http://127.0.0.1:3000/api/health
   # Ekspektasi: HTTP 200 {"status":"ok","db":"connected",...}
   ```
4. **Pastikan Port `465`/`587` SMTP Gmail Terbuka:**
   - Uji fitur Forgot Password Admin agar email OTP terkirim dari IP Hostinger KVM 2.

---

## 5. Setup Cron Reconcile & Backup Harian Offsite

1. **Install `rclone`** dan konfigurasi remote Cloudflare R2 bernama `r2` (`bucket: sakura-backups`).
2. Tambahkan ke `sudo crontab -e`:
   ```cron
   # Rekonsiliasi Midtrans stuck/expired setiap 2 menit
   */2 * * * * APP_URL=http://127.0.0.1:3000 CRON_SECRET=<CRON_SECRET> /opt/sakura/scripts/vps/cron-reconcile.sh >> /var/log/sakura-reconcile.log 2>&1

   # Backup harian PostgreSQL jam 03:15 WIB (20:15 UTC) ke disk lokal + Cloudflare R2
   15 20 * * * BACKUP_DIR=/opt/sakura/backups DB_CONTAINER=supabase-db RCLONE_REMOTE=r2:sakura-backups /opt/sakura/scripts/vps/backup-supabase-r2.sh >> /var/log/sakura-backup.log 2>&1
   ```

---

## 6. Cutover Midtrans & Rollout Firmware ESP32 `v2.3.0`

1. Di **Midtrans Production Dashboard → Settings → Configuration**, ubah **Payment Notification URL** ke:
   `https://app.<domainanda>/api/payment/callback`
2. Ikuti spesifikasi [`docs/specs/esp32-v2.3.0-kvm2-handover.md`](file:///home/rifpamks/Documents/Smart%20Kursi%20Pijat/smart-kursi-pijat-web/docs/specs/esp32-v2.3.0-kvm2-handover.md) untuk rilis Cloud OTA Firmware `v2.3.0` ke seluruh 20 unit kursi pijat.
3. **Rollback Plan (Jika Ada Kendala Saat Cutover):**
   - Kembalikan DNS `app.<domainanda>` ke target Vercel & Notification URL Midtrans ke Vercel hingga root-cause di KVM 2 teratasi.
