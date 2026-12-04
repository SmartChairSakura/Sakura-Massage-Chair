# Handover Spesifikasi Firmware ESP32 `v2.3.0` (20 Kursi Produksi & Migrasi KVM 2)

> **Status:** Dokumen Kontrak untuk Tim Dev IoT  
> **Target Base Firmware:** [`smart_chair_esp32/smart_chair_esp32_v2/smart_chair_esp32_v2.ino`](file:///home/rifpamks/Documents/Smart%20Kursi%20Pijat/smart-kursi-pijat-web/smart_chair_esp32/smart_chair_esp32_v2/smart_chair_esp32_v2.ino) (`v2.2.0-ota` tetap dipertahankan utuh untuk kompatibilitas demo)  
> **Tujuan:** Mempersiapkan firmware `v2.3.0` sebelum pemasangan massal 20 unit kursi komersial & cutover Hostinger KVM 2 dengan **zero `service_role` secret leak** di dalam flash ESP32.

---

## 1. Perubahan Konfigurasi Wajib di `v2.3.0`

| Konstanta di `.ino` | Nilai Lama (`v2.2.0-ota`) | Nilai Baru (`v2.3.0`) | Keterangan |
| :--- | :--- | :--- | :--- |
| `FIRMWARE_VERSION` | `"2.2.0-ota"` | `"2.3.0"` | SemVer strictly lebih tinggi agar lolos guard upload Cloud OTA. |
| `BASE_API_URL` | `"https://sakura-massage-chair.vercel.app"` | `"https://app.<domainanda>"` | Custom domain sendiri supaya migrasi Vercel → KVM 2 cukup lewat perubahan DNS tanpa re-flash unit di lapangan. |
| `SUPABASE_REST_URL` | `"https://ndhlvkqswysexrdurlrk.supabase.co/rest/v1/chair_slips"` | `"https://db.<domainanda>/rest/v1/chair_slips"` | Mengarah ke endpoint REST PostgreSQL (Cloud atau KVM 2 Self-Hosted). |
| `SUPABASE_CHAIRS_URL` | `"https://ndhlvkqswysexrdurlrk.supabase.co/rest/v1/chairs"` | `"https://db.<domainanda>/rest/v1/chairs"` | Polling jadwal OTA & status unit. |
| `SUPABASE_KEY` | *`service_role` JWT* | **`NEXT_PUBLIC_SUPABASE_ANON_KEY`** | **WAJIB GANTI KE ANON KEY.** Migration 12 mengizinkan `anon` untuk `SELECT` read-only pada `chair_slips` & `chairs`. |
| `DEVICE_SECRET` *(Baru)* | *(Tidak ada)* | `"<IOT_DEVICE_SECRET>"` | Dikirim sebagai HTTP header `x-device-key` ke endpoint Next.js API. |

---

## 2. Kontrak Komunikasi & Penghentian Direct `PATCH` ke Supabase

Karena `SUPABASE_KEY` pada `v2.3.0` menggunakan **`ANON_KEY` (Read-Only)**:
1. **Polling Pembayaran (`1.2s` / `2.5s`) & Cek Schedule OTA (`15s`):**
   - Tetap menembak `GET SUPABASE_REST_URL` dan `GET SUPABASE_CHAIRS_URL` langsung menggunakan `ANON_KEY` agar latensi tetap ultra-cepat.
2. **Semua Operasi Tulis (Write/Mutation) WAJIB via Next.js API + Header `x-device-key`:**
   - Tambahkan `http.addHeader("x-device-key", DEVICE_SECRET);` pada 3 fungsi berikut:
     1. **`netSendHeartbeat()`** → `POST {BASE_API_URL}/api/heartbeat`
     2. **`netKirimAck()`** → `POST {BASE_API_URL}/api/admin/chairs/ack`  
        *(Hapus fallback `netKirimAckSupabaseDirect()` yang melakukan `PATCH` langsung ke Supabase, karena `ANON_KEY` ditolak RLS untuk operasi tulis.)*
     3. **`laporOtaStatus()`** → Ubah target dari `PATCH SUPABASE_CHAIRS_URL` menjadi `POST {BASE_API_URL}/api/admin/chairs/firmware/status` dengan payload:
        ```json
        {
          "chair_id": "SAKURA-GI-01",
          "ota_status": "DOWNLOADING | SUCCESS | FAILED",
          "firmware_version": "2.3.0"
        }
        ```

---

## 3. Penyelarasan Nominal Paket Produksi (`P1`–`P8`)

Server [`POST /api/payments/create-qris`](file:///home/rifpamks/Documents/Smart%20Kursi%20Pijat/smart-kursi-pijat-web/src/app/api/payments/create-qris/route.ts) sudah mengaktifkan `PRICE_PER_PULSE_IDR=1000` sehingga nominal dari ESP32 otomatis dikalikan Rp 1.000/pulsa. Meski begitu, pada rilis `v2.3.0`, tim IoT disarankan memperbarui argumen `nominal` di `loop()` agar Serial Log ESP32 selaras dengan harga komersial di layar TJC HMI:

| Tombol TJC | Durasi | Pulsa | Nominal (`v2.3.0`) |
| :---: | :---: | :---: | :---: |
| `P1` | 4 menit | 5 | `5000` |
| `P2` | 8 menit | 10 | `10000` |
| `P3` | 12 menit | 15 | `15000` |
| `P4` | 16 menit | 20 | `20000` |
| `P5` | 20 menit | 25 | `25000` |
| `P6` | 24 menit | 30 | `30000` |
| `P7` | 28 menit | 35 | `35000` |
| `P8` | 32 menit | 40 | `40000` |

---

## 4. Urutan Rollout Aman ke 20 Unit Kursi

1. Compile `v2.3.0` di Arduino IDE → **Sketch → Export Compiled Binary (`.bin`)**.
2. Uji pada **1 unit canary** via menu **Admin → Chair List → Deploy Firmware** (Upload validasi otomatis mengecek ukuran `<= 1.5 MB` dan ESP32 magic byte `0xE9`).
3. Setelah canary sukses melaporkan `firmware_version: 2.3.0` dan heartbeat/payment sukses end-to-end dengan `IOT_DEVICE_SECRET` aktif, lanjutkan **Staged / Full Rollout** ke sisa kursi.
4. Setelah **semua unit berada di `v2.3.0`**, aktifkan `IOT_DEVICE_SECRET` di server dan rotasi `SUPABASE_SERVICE_ROLE_KEY`.
