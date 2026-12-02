# SahabatKreator

**Agentic chat CRM + social content scheduler.** Multi-tenant, white-label, running entirely on Cloudflare.

SahabatKreator menggabungkan tiga hal yang biasanya terpisah: **inbox sosial** (DM & komentar),
**CRM** (kontak, pipeline, deal), dan **penjadwalan konten** — dengan **agen AI** yang bisa
membalas, menandai lead, membuat deal, dan mengeskalasi ke manusia.

Tidak ada agregator pihak ketiga. Aplikasi memanggil API platform (Meta, WhatsApp, X, TikTok,
LinkedIn) secara langsung, dan mengekspos API-nya sendiri di `/api/v1`.

---

## Daftar isi

- [Fitur](#fitur)
- [Arsitektur](#arsitektur)
- [Struktur proyek](#struktur-proyek)
- [Menjalankan lokal](#menjalankan-lokal)
- [Deploy ke Cloudflare](#deploy-ke-cloudflare)
- [Menyiapkan aplikasi platform](#menyiapkan-aplikasi-platform)
- [Multi-tenant & white label](#multi-tenant--white-label)
- [Agen AI](#agen-ai)
- [Provider AI (OpenAI-compatible)](#provider-ai-openai-compatible)
- [Flow builder](#flow-builder)
- [Balasan tersimpan](#balasan-tersimpan)
- [PWA & mode offline](#pwa--mode-offline)
- [Admin platform](#admin-platform)
- [Kuota & pembatasan paket](#kuota--pembatasan-paket)
- [Jembatan platform (bridge sementara)](#jembatan-platform-bridge-sementara)
- [API publik](#api-publik)
- [Keamanan](#keamanan)
- [Batasan yang diketahui](#batasan-yang-diketahui)

---

## Fitur

**Inbox**
- Satu inbox untuk Instagram DM, Facebook Messenger, WhatsApp, dan X DM
- Realtime via WebSocket (Durable Object), dengan polling sebagai fallback
- Catatan internal, penugasan, status percakapan, human takeover
- Ringkasan percakapan dan saran balasan dari AI
- **Balasan tersimpan (snippet)**: ketik `/harga` di composer untuk menyisipkan,
  atau buka picker untuk cari/buat/ubah/hapus. Urut berdasarkan frekuensi pakai

**CRM**
- Kontak dengan identitas lintas platform, tag, skor, sentimen
- Pipeline kanban: lead → qualified → customer → churned
- Deal dengan nilai dan tahap

**Konten**
- Kalender bulanan, composer multi-channel
- Draft → approval → terjadwal → terbit (dengan status per platform)
- Publisher asinkron lewat Queue, pemulihan otomatis untuk post yang macet
- Media upload ke R2, URL publik untuk diambil platform

**Agen AI**
- Tool calling: cari knowledge, baca/perbarui kontak, tambah tag, ubah tahap, buat deal,
  jadwalkan konten, eskalasi
- Ambang keyakinan → eskalasi otomatis
- Knowledge base dengan pencarian FTS5 + fallback LIKE
- Playground untuk menguji tanpa mengirim pesan

**Flow builder**
- Editor grafis (drag & drop, sambung antar node) dengan 11 jenis node:
  trigger, kirim pesan, AI reply, kondisi, delay, tag, assign agen, update deal, webhook,
  **gerbang persetujuan**, end
- **Human-in-the-loop**: node *approval* memarkir run sampai agen menyetujui. Antreannya
  terlihat di toolbar (`Approvals (n)`); setujui → flow lanjut, tolak → run ditutup
  dengan `error = rejected`
- **Enam jenis pemicu**:
  - `inbound_message` — DM/komentar masuk, opsional difilter platform & kata kunci
  - `keyword` — hanya jalan bila teks memuat salah satu kata kunci
  - `contact_created` — kontak baru (dari CRM maupun pengirim DM pertama kali)
  - `deal_stage_changed` — deal pindah tahap, opsional tahap tertentu saja
  - `no_reply_timeout` — percakapan diam N jam tanpa balasan (dijalankan cron)
  - `broadcast` — manual: daftarkan audiens, cron mengirim bertahap
- **Broadcast**: pilih segmen (tahap + tag), lihat jumlah kontak yang bisa dikirimi,
  lalu masukkan ke antrean. `flow_enrollments` dijaga unik per (flow, kontak) sehingga
  mendaftar ulang hanya menambah kontak baru, dan antrean bisa dibatalkan kapan saja.
- Kondisi bercabang `yes` / `no`, dievaluasi dari teks pesan, tag, atau tahap kontak
- **Delay tidak menahan Worker**: run diparkir (`status = waiting`, `next_run_at`) lalu
  dilanjutkan oleh cron tiap 5 menit
- Dry run (simulasi, tanpa mengirim) + "Run on a conversation" (benar-benar mengirim)
- Riwayat run per flow dan per langkah (`flow_steps`), budget `MAX_STEPS = 24` per run
- **Insight per node**: berapa run yang mencapai tiap node, berapa yang gagal, dan
  drop-off antar langkah — plus total run, tingkat selesai, durasi rata-rata, dan tren 14 hari
- Flow yang cocok **mengalahkan** auto-reply AI generik supaya tidak ada balasan ganda

**Antarmuka**
- Dwibahasa penuh **English / Indonesia**, default English, tersimpan di `localStorage`
  (`sk.lang`), tanpa string hardcode — semua teks lewat `t("namespace.key")`
- Navigasi dari **satu sumber kebenaran** (`web/lib/nav.ts`): sidebar desktop, bottom bar
  mobile, dan sheet "More" semuanya merender `NAV` yang sama
- Bottom nav mobile dengan badge unread, `env(safe-area-inset-bottom)`, inbox jadi dua
  layar (daftar ⇄ percakapan)
- Format angka/tanggal mengikuti locale: `1,2 jt` / `1.2M`, `12 Des 2026` / `Dec 12, 2026`

**Platform**
- Multi-tenant: isolasi data per `tenant_id` di setiap query
- White label: domain, logo, warna, judul login, sembunyikan branding
- Peran: owner / admin / agent / viewer
- API key untuk integrasi eksternal
- Audit log
- PWA: bisa dipasang (manifest + service worker), halaman offline bermerek, prompt install
  di dalam aplikasi
- Admin platform: konsol lintas tenant (`/admin`) untuk paket, status, trial, dan KPI platform,
  digerbangi flag `is_super_admin` — bukan peran tenant
- Kuota paket ditegakkan di seat, channel, dan kontak (HTTP 402 + pesan yang bisa ditindaklanjuti)
- **Jembatan platform**: OAuth + publishing lewat layanan `sahabatkreator.com` sementara
  aplikasi platform sendiri masih menunggu approval. Token tetap di bridge, workspace hanya
  menyimpan referensi akun; Instagram Page, Facebook Page, Threads, TikTok, YouTube,
  Pinterest, LinkedIn, Bluesky, dan Google Business tersedia lewat jalur ini

---

## Arsitektur

```
                    ┌──────────────────────────────────────────┐
   Browser  ───────▶│  Worker (Hono)                           │
   (React SPA)      │  ├─ /api/*        REST + session cookie  │
                    │  ├─ /api/v1/*     API publik (Bearer key)│
                    │  ├─ /webhooks/*   ingest platform        │
                    │  ├─ /m/*          media publik (R2)      │
                    │  └─ /api/realtime WebSocket → DO         │
                    └───────┬──────────┬──────────┬────────────┘
                            │          │          │
              ┌─────────────▼──┐  ┌────▼─────┐  ┌─▼──────────────┐
              │ D1 (SQLite)    │  │ R2       │  │ Queues         │
              │ tenants, CRM,  │  │ media    │  │ webhook, agent,│
              │ inbox, posts   │  │          │  │ publish        │
              └────────────────┘  └──────────┘  └─┬──────────────┘
                                                   │
              ┌────────────────┐  ┌────────────┐  │
              │ Durable Object │  │ Workers AI │◀─┘
              │ realtime inbox │  │ llama-3.3  │
              └────────────────┘  └────────────┘
                            │
                            ▼
        Meta Graph · WhatsApp Cloud · X API v2 · TikTok · LinkedIn
```

**Alur pesan masuk:** webhook (verifikasi HMAC) → simpan `webhook_events` → balas 200 dalam
milidetik → Queue → normalisasi ke kontak/percakapan/pesan → broadcast ke DO → jika AI aktif,
`agent_reply` dijalankan → balasan dikirim lewat API platform.

**Alur publikasi:** cron 5 menit mencari post jatuh tempo → Queue → `publishPost` → per platform
`publishToChannel` → status `published` / `partial` / `failed` + hasil per platform.

### Cache

Tidak ada binding KV. Cache memakai **Cache API** (`caches.default`, lihat `src/lib/cache.ts`) —
per-colo, gratis, tanpa binding dan tanpa izin token tambahan.

| Yang di-cache | TTL | Invalidasi |
|---|---|---|
| `/m/*` (media R2) | immutable | tidak perlu — key memakai id upload yang tidak pernah ditulis ulang |
| `GET /api/auth/branding` | 300 s | purge saat `PATCH /api/settings` atau `PATCH /api/admin/tenants/:id` |
| `GET /api/auth/workspaces` | 120 s | purge bersama branding |

Media di atas 5 MB (video) sengaja di-stream langsung dari R2 tanpa masuk cache: `cache.put()`
butuh body ter-buffer, dan menampung 25 MB di memori Worker per colo bukan pertukaran yang sehat.

**Yang sengaja tidak di-cache:** semua endpoint terautentikasi. Cache key-nya harus memuat identitas
user, dan menyajikan sesi, role, atau kuota yang basi adalah bug korektness — bukan trade-off
performa. D1 tetap sumber kebenaran untuk apa pun yang bisa diubah user.

**Batas purge:** Cache API bersifat **per-colo**. Purge setelah simpan settings hanya membersihkan
colo yang menangani request itu; colo lain bisa menyajikan branding lama sampai TTL (300 s) habis.
Untuk branding ini bisa diterima — perubahan logo telat beberapa menit, bukan data salah. Jangan
memakai pola yang sama untuk data yang sensitif terhadap staleness. Kalau nanti butuh purge global,
itu alasan sah untuk kembali ke KV dengan scope `Workers KV Storage`.

---

## Struktur proyek

```
sahabatkreator/
├── src/
│   ├── index.ts                 # entry: routing, cron, queue, error handler
│   ├── types.ts                 # Env bindings + tipe domain
│   ├── queue.ts                 # consumer: webhook, agent, publish, refresh token
│   ├── durable/inbox-room.ts    # WebSocket hub per tenant
│   ├── lib/
│   │   ├── auth.ts              # sesi, resolusi tenant, middleware peran
│   │   ├── crypto.ts            # PBKDF2, AES-GCM, HMAC, API key
│   │   ├── db.ts                # helper D1, paginasi, toIso, audit
│   │   ├── ai.ts                # agen + tool loop + content studio
│   │   ├── ai-provider.ts       # transport AI: Workers AI / OpenAI-compatible
│   │   ├── agentRunner.ts       # eksekusi satu turn agen end-to-end
│   │   ├── publisher.ts         # mesin status publikasi
│   │   ├── webhooks.ts          # normalisasi payload per platform
│   │   ├── flows/               # mesin flow, dipecah per tanggung jawab:
│   │   │   ├── index.ts         #   permukaan publik (re-export)
│   │   │   ├── types.ts         #   bentuk graph + helper murni (tanpa DB)
│   │   │   ├── send.ts          #   kirim satu pesan flow ke channel
│   │   │   ├── run.ts           #   siklus run: mulai, langkah demi langkah
│   │   │   ├── triggers.ts      #   pemicu + cron delay/follow-up
│   │   │   ├── broadcast.ts     #   audiens, pendaftaran, antrean kirim
│   │   │   ├── approvals.ts     #   gerbang persetujuan manusia
│   │   │   └── simulate.ts      #   dry run tombol "Test" (murni)
│   │   ├── integrations.ts      # kredensial Resend/Telegram (terenkripsi)
│   │   ├── email.ts             # kirim email via Resend + template
│   │   ├── alert.ts             # alert error ke Telegram, dengan dedupe
│   │   ├── limits.ts            # kuota paket: satu sumber, dipakai semua route
│   │   ├── realtime.ts          # fan-out ke Durable Object
│   │   ├── bridge.ts            # klien API bridge (accounts, posts, media)
│   │   ├── bridge-channels.ts   # import channel + routing publish via bridge
│   │   ├── social/
│   │       ├── index.ts         # registry provider + orkestrasi
│   │       ├── types.ts         # kontrak SocialProvider
│   │       ├── http.ts          # token, refresh, fetch helper
│   │       └── providers/       # meta, whatsapp, x, tiktok, linkedin
│   └── routes/                  # auth, dashboard, inbox, contacts, posts,
│                                # channels, bridge (callback OAuth publik),
│                                # agents, flows, savedReplies, settings,
│                                # admin, media, v1, webhooks
├── web/                         # React SPA (Vite)
│   ├── App.tsx                  # router, layout, auth, branding, bottom nav
│   ├── ui.tsx                   # design system + chart + ikon platform SVG
│   ├── lib/
│   │   ├── i18n-core.ts         # kamus en/id, t(), locale()  (tanpa React)
│   │   ├── i18n.tsx             # provider + hook useI18n()
│   │   ├── nav.ts               # SATU sumber kebenaran navigasi
│   │   └── format.ts            # angka/tanggal sadar-locale
│   ├── components/
│   │   ├── LanguageSwitch.tsx   # EN / ID, dipakai di topbar, sheet, login
│   │   ├── SavedReplies.tsx     # picker + CRUD snippet di composer
│   │   └── InstallPrompt.tsx    # kartu "Install app" (beforeinstallprompt / iOS)
│   ├── pages/                   # Login, Dashboard, Inbox, Contacts, Calendar,
│   │                            # Posts, Channels, Flows, Agent, Settings, Admin
│   ├── public/
│   │   ├── manifest.webmanifest # PWA manifest (standalone, ikon, shortcut)
│   │   ├── sw.js                # service worker: cache per strategi
│   │   ├── offline.html         # halaman fallback saat jaringan putus
│   │   └── icon-*.png           # ikon any + maskable, apple-touch-icon
│   └── styles.css               # token desain, tema per tenant
├── migrations/                  # SKEMA saja — tanpa data demo
│   ├── 0001_init.sql            # skema lengkap
│   ├── 0003_flows.sql           # tabel flow
│   ├── 0004_flow_triggers.sql   # indeks run + trigger step
│   ├── 0005_saved_replies.sql   # tabel snippet
│   ├── 0006_broadcast.sql       # antrean enrollment
│   ├── 0007_plans_admin.sql     # tabel plans (sumber limit) + indeks console
│   ├── 0008_bridge_channels.sql # kolom is_bridge + tabel bridge_pending
│   ├── 0009_ai_provider.sql     # tabel ai_provider_settings (transport AI)
│   ├── 0010_message_indexes.sql # index (tenant_id, created_at) untuk dashboard/inbox
│   └── 0011_audit_indexes.sql   # index audit_log untuk throttle login
├── seeds/
│   └── 0001_demo.sql            # data demo: tenant, user, flow, snippet
├── scripts/
│   ├── db-export.mjs            # backup D1 bertimestamp (npm run db:export)
│   └── revoke-demo-admin.sql    # cabut hak super admin akun demo
├── test/                        # vitest di runtime workerd
│   ├── tenant-isolation.test.ts # batas antar-tenant
│   ├── auth-hardening.test.ts   # ganti password + throttle login
│   └── quota.test.ts            # limit paket + helper paginasi
├── .github/workflows/           # ci.yml (verify) + deploy.yml (manual)
└── wrangler.jsonc
```

---

## Menjalankan lokal

Prasyarat: Node.js 18+, akun Cloudflare (untuk deploy).

```bash
npm install

# opsional: kredensial lokal (OAuth platform, secret dev)
cp .env.example .dev.vars

# skema + data demo ke D1 lokal
npm run db:local
npm run db:seed

npm run dev        # vite (5173) + wrangler dev (8787)
```

Buka <http://127.0.0.1:8787>.

Akun demo (hanya dari `seeds/0001_demo.sql`, untuk database lokal):

| Peran | Email | Password |
|---|---|---|
| Owner | `owner@sahabatkreator.com` | `sahabat123` |
| Agent | `agent@sahabatkreator.com` | `agent123` |

> **Jangan jalankan `db:seed:remote` di production.** Seed membuat akun dengan password yang
> tertulis di repo ini, dan `usr_owner` punya `is_super_admin = 1`. Kalau seed pernah masuk ke
> database nyata, jalankan `npm run db:revoke-demo:remote` lalu ganti password akun tersebut dari
> **Settings → Keamanan** (atau hapus akunnya).

> **Catatan:** Workers AI tidak tersedia di `wrangler dev --local`. Agen otomatis jatuh ke mode
> retrieval (menjawab dari knowledge base tanpa model). Untuk menguji model sungguhan, jalankan
> `wrangler dev --remote` atau deploy.

### Test

```bash
npm test           # sekali jalan
npm run test:watch # mode watch
```

Test berjalan di runtime Workers asli (`workerd`) lewat `@cloudflare/vitest-plugin`, memakai D1/R2/Queue
lokal, dan menerapkan migrasi + seed yang sama dengan production — jadi fixture-nya nyata, bukan mock.

Yang dijaga saat ini:

| File | Fokus |
|---|---|
| `test/tenant-isolation.test.ts` | resource tenant lain harus `404`/`403`, `x-tenant` asing ditolak, tenant suspended diblokir, cookie palsu ditolak |
| `test/quota.test.ts` | penambahan yang melewati limit paket ditolak; helper paginasi |

Isolasi tenant diuji lewat HTTP, bukan unit test, karena D1 tidak punya row-level security —
satu `WHERE tenant_id = ?` yang terlewat adalah kebocoran data, dan hanya request sungguhan yang
membuktikannya.

CI menjalankan `typecheck` → `build` → `test` pada setiap push dan pull request
(`.github/workflows/ci.yml`). Urutannya penting: Worker mem-bind `assets.directory: ./dist/web`,
jadi bundle harus ada sebelum test dijalankan.

---

## Deploy ke Cloudflare

### Status deploy saat ini

| Resource | Nama | ID / Catatan |
|---|---|---|
| Worker | `sahabatkreator` | https://sahabatkreator.my.id |
| D1 | `sahabatkreator` | `768e73ce-74a0-4ec4-a44f-ed9cfcc311d5` (APAC) |
| R2 | `sahabatkreator-media` | — |
| Queue | `sahabatkreator-jobs` + `sahabatkreator-dlq` | — |
| Durable Object | `InboxRoom` | satu instance per tenant |
| Cron | `*/5 * * * *` | publisher sweeper + resume flow yang tertahan di node delay |
| Cron | `0 3 * * *` | housekeeping harian: sesi & OAuth state kedaluwarsa, `webhook_events` >30 hari, refresh token channel |
| Custom domain | `sahabatkreator.my.id` | apex, DNS + sertifikat dikelola Cloudflare |

Secrets `ENCRYPTION_KEY`, `SESSION_SECRET`, `BRIDGE_API_KEY`, dan
`OPENAI_COMPATIBLE_API_KEY` sudah terpasang. Migrasi `0001`–`0012` sudah dijalankan. Provider AI
aktif saat ini adalah OpenRouter dengan model `meta-llama/llama-3.3-70b-instruct`; fallback Workers
AI tetap aktif.

> **Database production di-reset pada 2026-12-02.** Seluruh data bisnis dikosongkan (296 baris
> lintas 26 tabel); skema, `plans`, `ai_provider_settings`, dan `platform_integrations` dipertahankan.
> Seed demo tidak pernah dijalankan lagi ke production, jadi tidak ada akun dengan password yang
> tertulis di repo ini.
>
> Akun operator saat aktif: **`admin@sahabatkreator.my.id`** (`is_super_admin = 1`), workspace
> `sahabatkreator` dengan paket `internal` — paket harga 0 yang tidak pernah ditawarkan ke pelanggan,
> supaya workspace operator sendiri tidak terhitung sebagai MRR di konsol.
>
> Perintah operasional yang dipakai untuk ini:
>
> ```bash
> npm run db:reset -- --remote          # dry run: tampilkan jumlah baris per tabel
> npm run db:reset -- --remote --yes    # backup dulu, lalu kosongkan
> npm run user:password -- <email> --remote [--revoke-sessions]
> npm run user:promote -- <email> --remote [--demote]
> ```
>
> `db:reset` menolak jalan tanpa `--yes`, dan menolak menghapus kalau backup gagal dibuat.
> `user:promote --demote` menolak mencabut super admin terakhir kecuali diberi `--force`.
> Aplikasi belum mengirim email sampai integrasi Resend diisi (lihat bagian **Integrasi**), jadi
> selama itu pemulihan password tetap lewat `user:password`.

Versi terakhir yang terpasang memuat **flow builder**, **enam jenis pemicu flow**,
**broadcast bertahap**, **gerbang persetujuan**, **insight per node**, **balasan tersimpan**,
**switcher EN/ID**, **bottom nav mobile**, **provider AI OpenAI-compatible dari admin**, dan
**ikon platform SVG**. Kalau mengubah skema, jalankan migrasi yang sesuai sebelum deploy:

```bash
npm run db:flows:remote      # 0003_flows.sql
npm run db:triggers:remote   # 0004_flow_triggers.sql
npm run db:snippets:remote   # 0005_saved_replies.sql
npm run db:broadcast:remote  # 0006_broadcast.sql
npm run db:index:remote      # 0010_message_indexes.sql
npm run db:audit-index:remote # 0011_audit_indexes.sql
npx wrangler d1 execute sahabatkreator --remote --file=./migrations/0012_integrations.sql
npm run deploy
```

### 1. Buat resource

```bash
npx wrangler d1 create sahabatkreator
npx wrangler r2 bucket create sahabatkreator-media
npx wrangler queues create sahabatkreator-jobs
npx wrangler queues create sahabatkreator-dlq
```

Salin `database_id` hasil perintah pertama ke `wrangler.jsonc`.

> Tidak ada binding KV. Cache yang butuh konsistensi kuat memakai D1; KV sengaja dihilangkan
> supaya token API yang dipakai untuk deploy tidak perlu izin `Workers KV Storage`. Kebutuhan
> cache publik dilayani Cache API di dalam Worker — lihat bagian **Cache** pada Arsitektur.

### 2. Migrasi database

```bash
npm run db:remote
```

> **Jangan** menjalankan `npm run db:seed:remote` di production. Perintah itu memasang tenant demo,
> akun dengan password yang tertulis di repo, dan `is_super_admin = 1` untuk `usr_owner`. Seed hanya
> untuk database lokal.

### 3. Secrets

```bash
# wajib
npx wrangler secret put ENCRYPTION_KEY     # openssl rand -base64 32
npx wrangler secret put SESSION_SECRET

# channel existing / webhook (bukan untuk Direct OAuth — connect lewat bridge)
npx wrangler secret put META_APP_SECRET          # verifikasi signature webhook
npx wrangler secret put META_VERIFY_TOKEN        # challenge subscription webhook
npx wrangler secret put X_CLIENT_ID              # rotasi token channel lama
npx wrangler secret put X_CLIENT_SECRET          # signature webhook + rotasi token
npx wrangler secret put WHATSAPP_APP_SECRET
npx wrangler secret put WHATSAPP_VERIFY_TOKEN

# jembatan sementara (opsional, tapi dipakai production saat ini)
npx wrangler secret put BRIDGE_API_KEY     # sk_api_... dari sahabatkreator.com

# provider AI OpenAI-compatible (opsional)
npx wrangler secret put OPENAI_COMPATIBLE_API_KEY
```

`ENCRYPTION_KEY` tetap dipakai untuk token channel lama yang tersimpan di D1. **Jangan
dirotasi tanpa migrasi ulang token** — token lama tidak akan bisa didekripsi. Channel
bridge tidak menyimpan token lokal, jadi tidak terpengaruh rotasi ini.

### 4. Deploy

```bash
npm run deploy
```

### 5. Deploy lewat GitHub Actions

`.github/workflows/deploy.yml` menjalankan `typecheck` → `build` → `test` → `wrangler deploy`.
Pemicunya `workflow_dispatch` (manual) supaya satu merge tidak langsung menembak production;
buka komentar blok `push:` di file itu kalau ingin deploy otomatis setelah CI hijau di `main`.

Dua secret yang perlu disiapkan di repo (Settings → Secrets and variables → Actions):

| Secret | Isi |
|---|---|
| `CLOUDFLARE_API_TOKEN` | API token dengan scope di tabel bawah |
| `CLOUDFLARE_ACCOUNT_ID` | Account ID Cloudflare |

#### Scope API token yang dibutuhkan

Buat di **My Profile → API Tokens → Create Token → Custom token**, lalu beri izin berikut.

| Scope | Level | Dipakai untuk |
|---|---|---|
| Workers Scripts | Edit | `wrangler deploy`, `wrangler secret put`, migrasi Durable Object |
| D1 | Edit | `wrangler d1 create`, `d1 execute --remote` (migrasi) |
| Workers R2 Storage | Edit | `r2 bucket create`, objek media |
| Queues | Edit | membuat queue + dead-letter queue |
| Workers Routes | Edit | memasang Workers Custom Domain `sahabatkreator.my.id` |
| Zone | Read | membaca zone saat memasang custom domain |
| Account Settings | Read | `wrangler whoami` dan resolusi account |

Opsional:

| Scope | Level | Kapan perlu |
|---|---|---|
| Workers KV Storage | Edit | **hanya** kalau nanti kembali memakai KV untuk purge cache global. Saat ini tidak dipakai — lihat bagian [Cache](#cache) |
| Workers AI | Read | tidak wajib untuk binding `ai`; pemanggilan runtime memakai identitas Worker |
| Workers Scripts | Read | `wrangler tail` dan inspeksi deployment |

Token yang dipakai sekarang **tidak** punya `Workers KV Storage` — itu sebabnya binding KV dihapus
daripada memperluas izin token untuk sesuatu yang tidak terpakai.

### 6. Domain

Apex `sahabatkreator.my.id` sudah terpasang sebagai **Workers Custom Domain** lewat blok
`routes` di `wrangler.jsonc`:

```jsonc
"routes": [
  { "pattern": "sahabatkreator.my.id", "custom_domain": true }
]
```

Cloudflare membuat record DNS dan sertifikatnya otomatis saat deploy. Untuk domain lain,
ganti `pattern` dan `APP_URL`, lalu `npm run deploy` lagi. Subdomain tambahan (mis.
`app.domainbaru.com`) juga bisa ditambahkan sebagai entri `routes` baru.

> `APP_URL` dipakai untuk CORS dan URL callback OAuth. Kalau domain berubah, callback yang
> terdaftar di Meta/X/TikTok/LinkedIn juga harus diperbarui.

### 7. Cron

`wrangler.jsonc` mendefinisikan dua cron:

| Cron | Tugas |
|---|---|
| `*/5 * * * *` | menerbitkan post jatuh tempo, memulihkan post macet, resume flow tertahan, follow-up, drain antrean broadcast |
| `0 3 * * *` | housekeeping harian: hapus sesi & OAuth state kedaluwarsa, `webhook_events` >30 hari, lalu enqueue `refresh_tokens` per tenant |

`event.cron` menentukan cabang mana yang jalan, jadi ekspresi di sini **harus** sama persis dengan
`DAILY_CRON` di `src/index.ts`. Sebelumnya cabang housekeeping memakai fallback
`|| event.cron === "*/5 * * * *"` sehingga kondisinya selalu benar dan housekeeping berjalan
setiap 5 menit, bukan sekali sehari.

### 8. Backup & restore

```bash
npm run db:export      # menulis backups/sahabatkreator-YYYY-MM-DD_HH-MM-SS.sql
```

Export berisi data pelanggan asli: folder `backups/` sudah di-gitignore, jangan pernah di-commit.

**Restore** (hati-hati — ini menimpa data berjalan):

```bash
# 1. pastikan tidak ada deploy/cron yang menulis saat restore
npx wrangler d1 execute sahabatkreator --remote --file=backups/<file>.sql
```

Sebelum restore, cek dulu isi file (harus ada `CREATE TABLE` dan `INSERT`), dan pertimbangkan
Time Travel kalau masalahnya baru terjadi:

```bash
npx wrangler d1 time-travel info sahabatkreator
npx wrangler d1 time-travel restore sahabatkreator --timestamp=<unix-ts>
```

Time Travel menyimpan riwayat terbatas (30 hari pada paket berbayar), jadi ia penyelamat untuk
salah hapus yang baru terjadi — bukan pengganti backup terjadwal.

### 9. Migrasi: skema vs data

`migrations/` **hanya berisi skema**. Data demo ada di `seeds/`, dan dipisahkan dengan sengaja:
`wrangler d1 migrations apply` menerapkan seluruh isi `migrations/`, jadi kalau seed berada di sana
akun demo ikut masuk ke environment mana pun yang dimigrasi.

Kalau ingin pindah dari `d1 execute --file` ke pelacakan migrasi otomatis:

```bash
# 1. baseline: tandai migrasi yang SUDAH diterapkan pada database yang sudah ada
npx wrangler d1 execute sahabatkreator --remote --command \
  "CREATE TABLE IF NOT EXISTS d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL)"
# 2. daftarkan setiap file yang sudah jalan, lalu apply sisanya
npx wrangler d1 migrations apply sahabatkreator --remote
```

Langkah 1 penting: tanpa baseline, `apply` akan mencoba menjalankan `0001` lagi pada database yang
tabelnya sudah ada.

### 10. Integrasi: email (Resend) & alerting (Telegram)

Keduanya diatur dari **Konsol Admin → Integrasi**, bukan lewat `wrangler secret put`. Alasannya
operasional: mengganti API key Resend atau bot token Telegram tidak seharusnya menuntut redeploy,
dan kredensial yang menempel di secret Worker cenderung jadi kredensial bersama yang tidak pernah
di-rotasi.

Konsekuensinya kredensial tersimpan di D1, jadi:

- Disimpan **terenkripsi AES-GCM** (`platform_integrations.secret_enc`, kunci `ENCRYPTION_KEY`).
  Barisnya diawali `v1:` dan tidak pernah dikembalikan oleh API — UI hanya menerima bentuk tersamar.
- Menyimpan kredensial **ditolak** kalau `ENCRYPTION_KEY` belum dipasang. Tanpa itu `encryptSecret`
  akan jatuh ke jalur plaintext, dan kredensial platform tidak boleh disimpan apa adanya.
- Mengaktifkan integrasi yang belum lengkap ditolak (400), supaya tidak ada spanduk "tersimpan"
  yang diikuti kegagalan kirim diam-diam.

**Email — Resend.** Isi API key (diawali `re_`), alamat pengirim, dan nama pengirim. Domain pengirim
harus sudah diverifikasi di Resend. Tombol **Kirim tes** mengirim ke alamat pengirim yang tersimpan —
bukan ke isian formulir yang belum disimpan.

Selama integrasi ini mati, `POST /api/auth/forgot` menjawab `503 email_not_configured` dengan pesan
yang jelas. Itu satu-satunya jawaban yang berbeda menurut konfigurasi server, dan sengaja: jawaban
itu sama untuk semua alamat, jadi tidak bisa dipakai menebak email mana yang terdaftar.

**Alerting — Telegram.** Isi bot token dan chat ID (angka, negatif untuk grup, atau `@namakanal`).
Yang dikirim: error tak tertangani di `app.onError`, job antrean yang gagal, dan kegagalan di dalam
cron (`resume flow`, `follow-up`, `antrean broadcast`, atau crash cron itu sendiri). Langkah cron
yang dibungkus `try/catch` tetap melapor — kalau hanya `console.error`, kegagalannya tidak pernah
terlihat oleh siapa pun. Dua pengaman supaya chat tidak dibanjiri saat outage:

1. **Dedupe** — tanda tangan error yang sama dilaporkan maksimal sekali per 10 menit.
2. **Batas laju** — maksimal 20 pesan per 5 menit, apa pun isinya.

Keduanya memakai `audit_log` sebagai penghitung, sama seperti throttle login: tidak perlu storage
atau binding baru. Kalau alerting mati, semuanya menjadi no-op — Worker tidak pernah gagal karena
tidak bisa mengirim notifikasi.

### 11. Lupa password

`POST /api/auth/forgot` membuat token 32 byte, menyimpan **hash SHA-256**-nya (bukan tokennya),
berlaku 60 menit, dan menghapus token lama milik akun itu sehingga tautan di email sebelumnya mati.
`POST /api/auth/reset` memakai token sekali, mengganti password, **menghapus semua sesi** akun
tersebut, dan membatalkan token lain yang belum terpakai.

Balasannya selalu sama untuk email terdaftar maupun tidak, jadi endpoint ini tidak bisa dipakai
untuk memastikan apakah seseorang punya akun. Permintaan dibatasi 5 per 15 menit per IP.

---

## Menyiapkan aplikasi platform

### Meta (Instagram + Facebook + Threads)

1. Buat app di <https://developers.facebook.com> tipe *Business*.
2. Tambahkan produk **Facebook Login** dan **Webhooks**.
3. Redirect URI: `https://<domain>/api/connect/facebook/callback`
   dan `https://<domain>/api/connect/instagram/callback`.
4. Webhook URL: `https://<domain>/webhooks/meta`, verify token = `META_VERIFY_TOKEN`.
   Subscribe ke `messages`, `messaging_postbacks`, `comments`.
5. Izin yang diminta: `pages_show_list`, `pages_messaging`, `pages_manage_posts`,
   `instagram_basic`, `instagram_content_publish`, `instagram_manage_messages`.
6. Instagram harus akun **Business/Creator** yang tertaut ke sebuah Page.

### WhatsApp Cloud API

Tidak memakai OAuth. Di Meta Business Suite buat *System User* → permanent token, lalu di
SahabatKreator buka **Channel → WhatsApp → Hubungkan manual**, isi Phone Number ID + token.
Webhook: `https://<domain>/webhooks/whatsapp` (verify token sama).

### X (Twitter)

1. App di <https://developer.x.com> dengan **OAuth 2.0**.
2. Callback: `https://<domain>/api/connect/x/callback`
3. Scopes: `tweet.read tweet.write users.read dm.read dm.write offline.access`.
4. Webhook DM: `https://<domain>/webhooks/x` (Consumer Secret dipakai untuk signature & CRC).

### TikTok

1. App di <https://developers.tiktok.com>, aktifkan **Content Posting API**.
2. Callback: `https://<domain>/api/connect/tiktok/callback`
3. Video diambil lewat `PULL_FROM_URL`, jadi URL media harus publik (sudah otomatis via `/m/*`).

### LinkedIn

1. App di <https://developer.linkedin.com>, produk *Share on LinkedIn* + *Sign In with LinkedIn*.
2. Callback: `https://<domain>/api/connect/linkedin/callback`

---

## Multi-tenant & white label

Setiap baris data memiliki `tenant_id`, dan setiap route memverifikasi keanggotaan sebelum
menyentuh data. Resolusi tenant berurutan:

1. **Domain kustom** (`tenants.domain`) — untuk white label penuh
2. Path prefix `/t/:slug`
3. Header `X-Tenant`
4. Keanggotaan user yang sedang login
5. `DEFAULT_TENANT` dari environment

Branding per tenant (warna, logo, judul login, sembunyikan branding) disuntikkan sebagai CSS
variable `--tenant-primary` / `--tenant-accent`, jadi satu build melayani semua klien.

Membuat tenant baru: daftar lewat `/signup` (otomatis membuat tenant + agent default), atau
insert manual ke tabel `tenants` + `memberships`.

---

## Agen AI

Konfigurasi per tenant di **AI Agent**:

- **Persona** — instruksi sistem; sebutkan produk, gaya bahasa, dan batasan
- **Tool** — aktif/nonaktifkan per tool; setiap tool dibatasi pada tenant + percakapan
- **Ambang keyakinan** — jawaban di bawah ambang otomatis dieskalasi ke manusia
- **Kata kunci eskalasi** — mis. "manusia", "refund", "komplain"
- **Auto reply** — jika mati, agen hanya membuat draft saat diminta

Protokol model: JSON ketat (`{"tool":…,"args":…}` atau `{"reply":…,"confidence":…}`), maksimal
4 langkah tool per turn, dengan validasi sebelum eksekusi. Jika model tidak tersedia, agen
jatuh ke mode retrieval dan tetap menjawab dari knowledge base.

---

## Provider AI (OpenAI-compatible)

Transport AI dipilih sekali secara platform-wide dari **/admin → AI provider**, bukan per tenant.
Artinya agen, content studio, dan ringkasan percakapan memakai satu jalur yang sama, dan
pergantian provider tidak perlu deploy ulang.

- **Workers AI** — default awal / fallback, memakai `@cf/meta/llama-3.3-70b-instruct-fp8-fast`
- **OpenAI-compatible** — endpoint `/v1/chat/completions` milik provider mana pun (OpenAI,
  OpenRouter, Together, AI Gateway, atau proxy sendiri)

Konfigurasi production saat ini: base URL `https://openrouter.ai/api/v1`, model
`meta-llama/llama-3.3-70b-instruct`, header atribusi `HTTP-Referer` dan `X-OpenRouter-Title`,
timeout 60 detik, fallback Workers AI aktif. Model alternatif `openrouter/free` juga sudah diuji
dan bisa dipilih dari panel jika ingin memakai router gratis OpenRouter.

Yang disimpan di D1 hanyalah konfigurasi: provider, model, base URL, header tambahan, timeout,
fallback, dan status aktif. **API key tidak pernah disimpan di database atau dikirim ke browser** —
key dibaca dari Worker secret `OPENAI_COMPATIBLE_API_KEY` dan ditambahkan sebagai
`Authorization: Bearer …` di server. Header buatan operator tidak boleh menimpa `Authorization`.

Endpoint operator (semua butuh `is_super_admin`):

| Method | Path | Fungsi |
|---|---|---|
| `GET` | `/api/admin/ai-provider` | Konfigurasi aktif + status secret |
| `PATCH` | `/api/admin/ai-provider` | Simpan konfigurasi baru |
| `POST` | `/api/admin/ai-provider/test` | Uji koneksi tanpa fallback |

Tombol **Test connection** sengaja tidak memakai fallback, supaya kegagalan provider terlihat
jujur. Saat runtime, jika provider eksternal gagal dan **Fall back to Workers AI** aktif, permintaan
dilanjutkan ke Workers AI. Jika tombol **AI features enabled** dimatikan, semua pemanggil AI
langsung memakai jalur degradasi yang sudah ada (agent retrieval-only, template post, ringkasan
"model sedang sibuk") tanpa menghabiskan kuota.

Base URL boleh berupa origin, `/v1`, `/openai` (AI Gateway), atau URL lengkap
`/v1/chat/completions`; aplikasi menormalkannya dan menampilkan endpoint akhir di panel admin.
`http://` hanya diterima untuk `localhost` / `127.0.0.1`.

Ikon platform di seluruh aplikasi sekarang berupa **SVG vektor inline** dengan warna brand
masing-masing (bukan lagi kotak inisial), jadi tetap tajam di ukuran kecil maupun besar.

---

## Flow builder

Flow disimpan sebagai graf JSON yang kompatibel dengan reactflow:

```jsonc
{
  "nodes": [
    { "id": "n1", "type": "flowNode", "position": { "x": 60, "y": 200 },
      "data": { "kind": "trigger", "config": { "platforms": ["instagram", "whatsapp"] } } },
    { "id": "n3", "type": "flowNode", "position": { "x": 500, "y": 200 },
      "data": { "kind": "condition", "config": { "field": "message", "operator": "contains", "value": "harga" } } }
  ],
  "edges": [
    { "id": "e1", "source": "n1", "target": "n2" },
    { "id": "e2", "source": "n3", "target": "n4", "sourceHandle": "yes" },
    { "id": "e3", "source": "n3", "target": "n5", "sourceHandle": "no" }
  ]
}
```

`kind`: `trigger` · `message` · `ai_reply` · `condition` · `delay` · `tag` · `assign` ·
`deal` · `webhook` · `end`. Edge dari node `condition` wajib punya `sourceHandle` `yes`/`no`.

Endpoint (`/api/flows`, semua terautentikasi dan ter-scope tenant):

| Method | Path | Fungsi |
|---|---|---|
| GET | `/api/flows` | daftar flow + statistik run |
| POST | `/api/flows` | buat flow baru (graf awal: trigger → end) |
| GET | `/api/flows/:id` | detail flow + 20 run terakhir |
| PATCH | `/api/flows/:id` | ubah nama/deskripsi/graf |
| POST | `/api/flows/:id/status` | `draft` / `active` / `paused` (tolak `active` tanpa node trigger) |
| POST | `/api/flows/:id/test` | dry run, mengembalikan jejak langkah tanpa mengirim |
| POST | `/api/flows/:id/run` | jalankan sungguhan pada percakapan terakhir |
| GET | `/api/flows/:id/runs` | riwayat run |
| GET | `/api/flows/:id/analytics` | agregat per node (`entered`/`ok`/`skipped`/`failed`), total run, durasi rata-rata, seri 14 hari |
| POST | `/api/flows/:id/broadcast/preview` | hitung audiens (`total`, `reachable`) tanpa mendaftarkan |
| POST | `/api/flows/:id/broadcast` | daftarkan audiens ke antrean (idempoten) |
| GET | `/api/flows/:id/broadcast` | progres antrean + 20 enrollment terakhir |
| POST | `/api/flows/:id/broadcast/cancel` | batalkan yang masih `queued` |
| GET | `/api/flows/approvals` | run yang menunggu persetujuan |
| POST | `/api/flows/approvals/:runId` | `{ approve: true \| false }` |
| DELETE | `/api/flows/:id` | hapus flow + run-nya |

Eksekusi berjalan di consumer Queue **sebelum** auto-reply AI. Kalau sebuah flow menangani
pesan (`handled: true`), auto-reply AI dilewati sehingga pelanggan tidak menerima dua balasan.

`handled` berarti **"pelanggan sudah dibalas"**, bukan "ada flow yang jalan": nilainya baru `true`
kalau sebuah node `message` atau `ai_reply` benar-benar tereksekusi. Flow yang hanya menandai
kontak, memindahkan deal, atau menugaskan agen tidak mematikan balasan AI — dulu tidak begitu, dan
akibatnya pelanggan yang memicu flow keyword bisa tidak dibalas siapa pun.

`src/lib/flows/` dipecah per tanggung jawab (lihat struktur proyek) dan punya test sendiri di
`test/flows-engine.test.ts`: percabangan `yes`/`no`, penggabungan tag tanpa duplikat, run yang
parkir di `delay` lalu dilanjutkan cron, gerbang `approval`, dan isolasi tenant.

### Pemicu

`trigger_type` disimpan di tabel `flows`, konfigurasinya di `trigger_config`:

| Tipe | Kapan jalan | `trigger_config` |
|---|---|---|
| `inbound_message` | ada pesan masuk | `{ platforms: [], keywords: [] }` |
| `keyword` | pesan masuk memuat kata kunci | `{ platforms: [], keywords: ["harga"] }` |
| `contact_created` | kontak dibuat (CRM atau pengirim DM pertama) | `{}` |
| `deal_stage_changed` | tahap deal berubah | `{ stage: "won" }` atau `{ stage: "any" }` |
| `no_reply_timeout` | pesan masuk terakhir lebih tua dari N jam dan belum dibalas | `{ hours: 24 }` |
| `broadcast` | manual, sekali per kontak yang didaftarkan | `{ throttlePerMinute: 10 }` |

`no_reply_timeout` dijalankan oleh cron 5 menit (`runFollowUps`). Supaya tidak menembak dua
kali, engine melewati percakapan yang sudah punya run flow tersebut **setelah** pesan masuk
terakhir — jadi flow yang hanya menandai (tanpa membalas) tetap jalan sekali per pesan.

Pemicu `contact_created` dan `deal_stage_changed` tidak punya teks pesan; pakai node kondisi
pada `stage` atau `tag` untuk bercabang.

### Broadcast

Broadcast bukan mesin terpisah — hanya flow dengan `trigger_type = 'broadcast'` yang
dijalankan sekali untuk tiap kontak. `flow_enrollments` adalah antreannya:

- Audiens dipilih dari tahap kontak (default: semua kecuali `churned`) dan/atau tag.
  Kontak bertag `opt-out` **selalu** dilewati.
- Hanya kontak yang punya percakapan yang didaftarkan — tanpa percakapan tidak ada
  tujuan kirim, dan angka "bisa dikirimi" di UI mencerminkan itu.
- `UNIQUE (flow_id, contact_id)` + `INSERT OR IGNORE` membuat pendaftaran ulang aman;
  respons melaporkan jumlah yang **benar-benar** baru.
- Cron 5 menit menguras antrean maksimal 50 enrollment per tick, jadi audiens besar
  tidak menghabiskan budget subrequest satu invocation.
- Kalau flow dijeda atau dihapus di tengah pengiriman, sisa antrean ditandai `skipped`.

### Gerbang persetujuan

Node `approval` memarkir run dengan `status = 'waiting'` dan **`next_run_at = NULL`** —
itulah yang membedakannya dari delay, dan sebabnya sweeper cron tidak pernah
melanjutkannya sendiri. Hanya `POST /api/flows/approvals/:runId` yang bisa memindahkannya,
sehingga tidak mungkin ada pesan sensitif yang lolos tanpa persetujuan.

---

## Balasan tersimpan

Snippet per tenant, dipakai dari composer inbox. Mengetik `/kata` di akhir draft
membuka picker yang sudah terfilter; memilih snippet menggantikan token `/kata`
dengan isi pesan.

| Method | Path | Fungsi |
|---|---|---|
| GET | `/api/saved-replies?q=` | daftar snippet (urut `use_count`), filter opsional |
| POST | `/api/saved-replies` | buat snippet (`title`, `body`, `shortcut`) |
| PATCH | `/api/saved-replies/:id` | ubah; `shortcut` dijaga unik per tenant |
| POST | `/api/saved-replies/:id/use` | tambah counter pakai |
| DELETE | `/api/saved-replies/:id` | hapus |

---

## PWA & mode offline

Aplikasi bisa dipasang ke home screen (Android/desktop Chrome lewat `beforeinstallprompt`,
iOS Safari lewat Share → Add to Home Screen) dan tetap terbuka saat jaringan putus.

**Aset**

- `web/public/manifest.webmanifest` — `display: standalone`, `start_url`/`scope` `/`,
  ikon `any` + `maskable` 192/512, dua shortcut (`/inbox`, `/flows`).
- Ikon di `web/public/`: `icon-192.png`, `icon-512.png`, `icon-maskable-192.png`,
  `icon-maskable-512.png`, `apple-touch-icon.png`. Varian maskable memakai glyph lebih kecil
  agar tetap di dalam safe zone 80%.
- `web/public/offline.html` — halaman fallback bermerek (disajikan Cloudflare di `/offline`).

**Service worker** (`web/public/sw.js`, didaftarkan `main.tsx` hanya pada build produksi)

| Permintaan | Strategi |
|---|---|
| `/api/*`, `/webhooks/*`, `/t/*`, `/m/*`, `/health` | network only — tidak pernah di-cache |
| Navigasi | network-first → halaman offline |
| `/assets/*` (hash Vite) | cache-first |
| Ikon, manifest, favicon | stale-while-revalidate |

- Cache dipisah per generasi (`sk-shell-v1`, `sk-static-v1`); naikkan `VERSION` di `sw.js`
  untuk membatalkan semuanya. Cache generasi lain dihapus saat `activate`.
- Bucket cache-first dibatasi 80 entri agar aset ber-hash dari deploy lama tidak menumpuk;
  entri `PRECACHE` tidak pernah ikut dibuang.
- Saat offline, **halaman offline didahulukan** dari app shell: SPA ini belum punya lapisan
  data offline, jadi shell yang di-cache hanya akan boot lalu gagal di semua panggilan API.

**Install prompt** (`web/components/InstallPrompt.tsx`) — kartu di kiri bawah (di atas bottom
nav pada ponsel). Keputusan pengguna disimpan di `localStorage` (`sk.install.dismissed`),
dan kartu tidak muncul bila aplikasi sudah berjalan `standalone`.

---

## Admin platform

Konsol operator lintas tenant di `/admin`. Aksesnya **bukan** peran tenant: `requireRole()`
selalu terikat satu `tenant_id`, jadi setinggi apa pun peran di sebuah workspace, ia tidak
pernah memberi kekangan lintas tenant. Yang dipakai adalah flag akun `users.is_super_admin`
lewat middleware `requireSuperAdmin` (`src/lib/auth.ts`).

- Route `/admin` hanya muncul di sidebar kalau `user.is_super_admin` (`navFor()` menyaring
  item bertanda `superAdminOnly`). URL langsung oleh non-operator dialihkan ke Overview.
- `/api/admin/*` menolak anonim (401) dan menolak akun tanpa flag (403) — termasuk owner tenant.

| Method | Path | Fungsi |
|---|---|---|
| GET | `/api/admin/overview` | KPI: jumlah tenant per status/paket, user aktif 30 hari, pesan 30 hari, MRR, trial yang berakhir < 7 hari |
| GET | `/api/admin/plans` | daftar paket + limit |
| GET | `/api/admin/tenants?q=&status=&plan=` | daftar tenant + hitungan anggota/kontak/channel/pesan 30 hari |
| GET | `/api/admin/tenants/:id` | detail tenant + daftar anggota |
| PATCH | `/api/admin/tenants/:id` | ubah `plan`, `status`, `trialEndsAt`, `name` |

**Paket** kini tinggal di tabel `plans` (migrasi `0007`), bukan lagi peta hardcode di
`routes/settings.ts`. `GET /api/settings` membaca limit dari tabel itu, jadi mengubah kuota
tidak perlu deploy.

Dua pengaman yang sengaja dipasang:

- **Tidak bisa menangguhkan workspace sendiri** (`409 cannot_suspend_own_workspace`). Suspensi
  menolak sesi di `requireAuth`, jadi operator akan mengunci dirinya sendiri keluar dari shell.
- **Login & `/me` menolak workspace tersuspensi** dengan pesan yang jelas. Sebelumnya login
  mengembalikan 200 tanpa workspace lalu memantul kembali ke form tanpa penjelasan, dan `/me`
  tetap 200 sehingga shell tampil normal padahal semua panggilan data 403.

Setiap perubahan menulis `audit_log` (`admin.tenant.update`, berisi `before`/`after`).

---

## Kuota & pembatasan paket

Limit dibaca dari tabel `plans` lewat satu modul, `src/lib/limits.ts`. Route tidak pernah
menghitung limit sendiri — mereka bertanya ke modul itu, sehingga mengubah angka di konsol
langsung berlaku tanpa deploy.

| Sumber daya | Dihitung dari | Ditegakkan di |
|---|---|---|
| `seats` | `memberships` aktif (+ undangan yang masih terbuka) | `POST /api/settings/invites`, `POST /api/auth/accept-invite` |
| `channels` | `channels` dengan `is_active = 1` | `upsertChannel()` (OAuth & koneksi manual), `upsertBridgeChannel()` (import/OAuth/asset picker bridge) |
| `contacts` | baris `contacts` | `POST /api/contacts`, `POST /api/v1/contacts` |

Saat kuota habis, route membalas **402** dengan payload yang bisa ditindaklanjuti:

```json
{
  "error": "limit_reached",
  "message": "Kuota kontak paket growth sudah penuh (25000/25000). Naikkan paket untuk menambah.",
  "resource": "contacts", "plan": "growth", "used": 25000, "limit": 25000
}
```

UI menampilkan `message` apa adanya sebagai toast, jadi tidak ada kegagalan senyap.

**Dua keputusan yang perlu diketahui:**

- **Menyambung ulang channel tidak dihitung.** Kuota channel hanya melihat akun yang benar-benar
  baru (`provider_account_id` belum pernah ada). Tanpa ini, tenant yang sudah di batas tidak bisa
  menyegarkan token channel lamanya. Pengecekan juga dilakukan **sebelum** panggilan ke platform,
  supaya tidak membuang satu request API untuk sesuatu yang akan ditolak.
- **Kontak dari pesan masuk tetap dibuat.** `resolveContact()` di `lib/webhooks.ts` sengaja
  melewati kuota: menolak pesan pelanggan yang masuk lebih buruk daripada sesaat melewati batas
  kontak. Jadi kuota kontak membatasi pembuatan **oleh pengguna** (manual & API publik), bukan
  percakapan yang datang sendiri.

Menurunkan paket **tidak menghapus data** — tenant hanya tidak bisa menambah lagi sampai
pemakaiannya turun di bawah batas.

---

## Jembatan platform (bridge sementara)

Sambil menunggu approval aplikasi platform sendiri, SahabatKreator bisa memakai
`https://sahabatkreator.com` sebagai jembatan OAuth + publishing. Kunci `sk_api_...`
disimpan sebagai secret Worker `BRIDGE_API_KEY`; tidak pernah dikirim ke browser.

**Prinsipnya:** token platform tetap di bridge. Tabel `channels` hanya menyimpan
`bridge_account_id` dan `is_bridge = 1`, tanpa access token lokal. Untuk channel bridge,
`publishToChannel()` tidak memanggil provider langsung — ia mengimpor media ke bridge,
membuat post group, lalu menyuruh bridge yang mempublish.

Platform yang tersedia: `instagram` (lewat Page), `instagram_standalone`, `facebook`,
`threads`, `tiktok`, `youtube`, `pinterest`, `linkedin`, `linkedin_org`, `bluesky`,
`google_business`. Dua varian Instagram/LinkedIn dipetakan ke satu platform lokal
(`instagram` / `linkedin`).

Alur di halaman **Channels** (bridge-first; tombol **Connect channel** di kanan atas membuka
picker 11 platform):

1. Pilih platform di picker → `POST /api/channels/bridge/connect/:platform`. Worker memanggil
   `/v1/accounts/{platform}/authorize` dengan redirect tetap
   `https://sahabatkreator.my.id/api/connect/bridge/callback`, lalu menyimpan `state` di
   `oauth_states` dengan prefix `bridge:`.
2. Callback publik → `GET /api/connect/bridge/callback`. Menukar `code` lewat
   `/v1/accounts/{platform}/connect`. Hasilnya either `accountId` atau `pendingId + assets`.
3. Jika ada `pendingId`, aset disimpan di `bridge_pending` selama 10 menit dan UI membuka
   picker. `GET /api/channels/bridge/pending/:pendingId` menampilkan aset;
   `POST /api/channels/bridge/select/:pendingId` memanggil `/select` lalu menyimpan akun
   hasilnya sebagai channel lokal. Aset Instagram tanpa `hasInstagram` tidak bisa dipilih.
4. Publishing memakai jalur yang sama dengan post biasa (composer, cron, queue, API publik).
   Media diimpor lewat `/v1/media/import`, lalu `/v1/posts` + `/v1/posts/{id}/publish`.

Semua jalur memakai penghitungan kuota channel yang sama. Menyambung ulang akun yang sudah
ada tidak memakan slot baru. Callback yang gagal mengalihkan ke
`/channels?connect=error&reason=...`; state yang tidak dikenal/kedaluwarsa ditolak.

> **Direct OAuth sudah dihapus.** Tidak ada route connect/callback/manual langsung, katalog
> provider, atau secrets app OAuth di Worker. Adapter di `src/lib/social/` kini hanya untuk
> channel existing/demo, inbox, dan verifikasi webhook.

> **Catatan operasional:** jalur ini untuk OAuth + publishing. Inbox/balasan pesan masih
> memakai webhook platform masing-masing, jadi tombol allow-replying hanya muncul untuk
> Instagram, Facebook, WhatsApp, dan X. Putuskan channel di aplikasi hanya menghapus
> referensi lokal — akun di bridge tetap ada. OpenAPI bridge yang tersedia saat ini masih
> belum mengekspos endpoint disconnect/delete; konfirmasi sudah disampaikan ke penyedia bridge
> dan implementasi akan menyusul setelah endpoint resminya tersedia. Tidak ada lagi tombol
> **Import accounts**; akun masuk otomatis lewat callback OAuth. Kartu channel menampilkan
> short URL profil (mis. `ig.me/m/...`) beserta tombol salin bila platform memilikinya. Spasi
> pada nama akun dibuang sebelum diagrupkan jadi handle, jadi URL tidak berisi `%20`. Avatar
> kartu sengaja memakai ikon SVG platform, bukan foto profil — meskipun payload akun bridge
> menyertakan `avatarUrl`.

---

## API publik

Autentikasi: `Authorization: Bearer sk_live_...` (buat di **Pengaturan → API**).

| Method | Endpoint | Scope |
|---|---|---|
| GET | `/api/v1/me` | read |
| GET | `/api/v1/channels` | read |
| GET | `/api/v1/contacts` | read |
| POST | `/api/v1/contacts` | write |
| GET | `/api/v1/conversations` | read |
| GET | `/api/v1/conversations/:id/messages` | read |
| POST | `/api/v1/conversations/:id/messages` | write |
| GET | `/api/v1/posts` | read |
| POST | `/api/v1/posts` | write |
| POST | `/api/v1/posts/:id/publish` | write |

Contoh:

```bash
curl -X POST https://sahabatkreator.my.id/api/v1/posts \
  -H "Authorization: Bearer sk_live_..." \
  -H "Content-Type: application/json" \
  -d '{
    "content": "Halo dunia",
    "platforms": [{"platform": "instagram"}],
    "scheduledFor": "2027-01-01T09:00:00Z"
  }'
```

---

## Keamanan

- Password: PBKDF2-SHA256, 100.000 iterasi, salt acak per user
- Ganti password mandiri (`POST /api/settings/password`): wajib password lama, minimal 8 karakter,
  dan **mencabut semua sesi lain** — sesi yang dipakai mengganti tetap hidup
- Throttle login: 5 kegagalan per email atau 20 per IP dalam 15 menit → `429` + `Retry-After`.
  Dihitung dari `audit_log` (`action = 'login.failed'`), dicek sebelum hashing supaya percobaan
  berulang tidak membakar CPU
- Sesi: cookie `HttpOnly` + `SameSite=Lax`, token di-hash SHA-256 di database
- Token OAuth platform: AES-GCM dengan `ENCRYPTION_KEY`
- Webhook: HMAC-SHA256 diverifikasi **sebelum** parsing, perbandingan constant-time
- API key: hanya hash yang disimpan, prefix untuk identifikasi
- Idempotensi pesan masuk: `external_id` unik per tenant
- Audit log untuk aksi sensitif (login, perubahan anggota, channel, konten)
- Isolasi tenant diuji lewat HTTP di `test/tenant-isolation.test.ts` dan dijaga CI

### Token & kredensial di mesin developer

`token.txt` (berisi `CLOUDFLARE_TOKEN` dan `sk_api_...`) sudah masuk `.gitignore`, tapi tetap
plaintext di disk. Kalau file itu pernah tersalin ke chat, screenshot, atau mesin lain, anggap
bocor dan **rotasi**:

1. Cloudflare → My Profile → API Tokens → Roll/regenerate token, lalu simpan ke password manager.
2. `npx wrangler secret put BRIDGE_API_KEY` dengan key baru dari dashboard sahabatkreator.com.
3. Hapus `token.txt` dari disk; pakai environment variable sesi (`export CLOUDFLARE_API_TOKEN=...`)
   atau secret store OS, bukan file di folder proyek.

---

## Batasan yang diketahui

- **Media ke X** belum didukung (butuh OAuth 1.0a untuk upload) — post teks saja
- **LinkedIn media** belum didukung (perlu register upload)
- **WhatsApp** hanya teks; template message di luar jendela 24 jam belum diimplementasi
- **YouTube & Pinterest** belum ada provider langsung; keduanya tersedia lewat
  [bridge sementara](#jembatan-platform-bridge-sementara)
- **Approval email** belum dikirim — approval dilakukan di aplikasi
- Rate limit platform belum di-backoff per akun (baru per job)
- **Flow broadcast**: throttle mengikuti cron (maks. 50 kontak / 5 menit), belum per-detik;
  belum ada penjadwalan "kirim nanti jam 9" untuk broadcast
- **Approval**: notifikasi ke agen masih di dalam aplikasi (belum email/push)
- **Flow delay & follow-up**: resolusi mengikuti cron, jadi delay 1 menit bisa baru jalan
  ~5 menit kemudian
- **Flow builder di ponsel**: graf ditampilkan zoom-to-fit (teks kecil) — cubit untuk memperbesar
- **i18n**: kamus `en`/`id` masih digabung di `i18n-core.ts`; belum ada lazy-load per bahasa
- **PWA**: service worker hanya meng-cache shell + aset — belum ada cache data/API offline,
  jadi saat putus jaringan aplikasi menampilkan halaman offline, bukan percakapan lama;
  Web Push belum ada
- **Kuota kontak tidak berlaku untuk pesan masuk**: kontak yang lahir dari percakapan tetap
  dibuat walau tenant sudah di batas, agar pesan pelanggan tidak hilang — lihat
  [Kuota & pembatasan paket](#kuota--pembatasan-paket)
- **Tombol tidak dinonaktifkan lebih awal**: pada kuota penuh, tombol "New contact"/"Invite"
  tetap bisa ditekan dan penolakan muncul sebagai toast 402, bukan sebagai state tombol
- **Admin platform**: konsol berjalan di dalam shell aplikasi, jadi operator tetap butuh
  keanggotaan di minimal satu workspace agar `/admin` bisa dirender; belum ada impersonate
  ("masuk sebagai tenant")
- **Secret AI**: API key OpenAI-compatible belum bisa diisi/dirotasi dari UI — harus lewat
  `wrangler secret put OPENAI_COMPATIBLE_API_KEY` (disengaja agar key tidak pernah masuk D1).
  Secret production sudah terpasang; rotasi tetap lewat CLI.
- **Bridge sementara**: tidak dipakai untuk inbox/balasan pesan, hanya OAuth + publishing.
  Asset picker kedaluwarsa setelah 10 menit, dan akun yang perlu reconnect harus disambung
  ulang dari bridge (statusnya ditarik saat import). OpenAPI bridge saat ini **tidak punya**
  endpoint DELETE/disconnect account, jadi menghapus channel di aplikasi hanya menghapus
  referensi lokal — akun tetap ada di layanan bridge sampai diputus dari sana.

---

## Lisensi

MIT.
