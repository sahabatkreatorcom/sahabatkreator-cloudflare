-- ============================================================================
-- Demo seed for SahabatKreator.
-- Login:  owner@sahabatkreator.com / sahabat123   (owner)
--         agent@sahabatkreator.com / agent123     (agent)
-- Safe to re-run. Parent rows use INSERT OR IGNORE so re-seeding never
-- cascade-deletes tenant data (posts, contacts, conversations).
-- ============================================================================

-- ─── Tenant ─────────────────────────────────────────────────────────────────
INSERT OR IGNORE INTO tenants
  (id, slug, name, domain, primary_color, accent_color, login_headline, support_email,
   email_from_name, email_from_address, hide_branding, plan, status, timezone, locale)
VALUES
  ('tnt_sahabat', 'sahabatkreator', 'SahabatKreator', NULL,
   '#6D5EF8', '#22D3EE', 'Masuk ke studio kreatif Anda',
   'halo@sahabatkreator.com', 'SahabatKreator', 'halo@sahabatkreator.com', 1,
   'growth', 'active', 'Asia/Jakarta', 'id');

INSERT OR IGNORE INTO tenants
  (id, slug, name, primary_color, accent_color, login_headline, hide_branding, plan, status, timezone, locale)
VALUES
  ('tnt_nusantara', 'nusantara-coffee', 'Nusantara Coffee Co.', '#C2410C', '#F59E0B',
   'Portal mitra Nusantara Coffee', 1, 'starter', 'active', 'Asia/Jakarta', 'id');

-- ─── Users ──────────────────────────────────────────────────────────────────
INSERT OR REPLACE INTO users (id, email, password_hash, name, is_super_admin) VALUES
  ('usr_owner', 'owner@sahabatkreator.com',
   'pbkdf2$100000$Q329qIEm6qJBLKth7a1NIw==$37KVi0siWZXC19lQqffisRDa/X2kca/h5T5/Ko0DIZQ=',
   'Rangga Pratama', 1),
  ('usr_agent', 'agent@sahabatkreator.com',
   'pbkdf2$100000$qay+2ofrnXb0owZgQV+d0Q==$pK+jx8m2FIxB/svLEUPRfmc7OKLCYWU0tWuLoTXIcYk=',
   'Sinta Dewi', 0),
  ('usr_agent2', 'bagas@sahabatkreator.com',
   'pbkdf2$100000$qay+2ofrnXb0owZgQV+d0Q==$pK+jx8m2FIxB/svLEUPRfmc7OKLCYWU0tWuLoTXIcYk=',
   'Bagas Nugroho', 0);

INSERT OR REPLACE INTO memberships (id, tenant_id, user_id, role, status) VALUES
  ('mem_1', 'tnt_sahabat', 'usr_owner', 'owner', 'active'),
  ('mem_2', 'tnt_sahabat', 'usr_agent', 'agent', 'active'),
  ('mem_3', 'tnt_sahabat', 'usr_agent2', 'admin', 'active'),
  ('mem_4', 'tnt_nusantara', 'usr_owner', 'owner', 'active');

-- ─── Channels ───────────────────────────────────────────────────────────────
-- is_demo = 1: sample accounts for the demo workspace. They have no live OAuth
-- token, so publishing against them is simulated until a real account is linked.
INSERT OR REPLACE INTO channels
  (id, tenant_id, platform, provider_account_id, username, display_name, is_active, health, can_publish, can_message, is_demo)
VALUES
  ('chn_ig',  'tnt_sahabat', 'instagram', 'demo_ig_1',  'sahabatkreator', 'SahabatKreator', 1, 'healthy', 1, 1, 1),
  ('chn_fb',  'tnt_sahabat', 'facebook',  'demo_fb_1',  'sahabatkreator', 'SahabatKreator Studio', 1, 'healthy', 1, 1, 1),
  ('chn_x',   'tnt_sahabat', 'x',         'demo_x_1',   'sahabatkreator', '@sahabatkreator', 1, 'warning', 1, 1, 1),
  ('chn_tt',  'tnt_sahabat', 'tiktok',    'demo_tt_1',  'sahabatkreator', 'SahabatKreator', 1, 'healthy', 1, 0, 1),
  ('chn_wa',  'tnt_sahabat', 'whatsapp',  'demo_wa_1',  '628123456789', 'WhatsApp Business', 1, 'healthy', 0, 1, 1),
  ('chn_nc_ig','tnt_nusantara','instagram','demo_nc_1',  'nusantaracoffee', 'Nusantara Coffee', 1, 'healthy', 1, 1, 1);

-- ─── Contacts ───────────────────────────────────────────────────────────────
INSERT OR REPLACE INTO contacts
  (id, tenant_id, name, email, phone, company, stage, score, sentiment, source, tags, custom_fields, last_seen_at, created_at)
VALUES
  ('ct_1','tnt_sahabat','Ayu Lestari','ayu.lestari@gmail.com','+628123450001','Butik Ayu','customer',86,'positive','instagram_dm','["vip","repeat-buyer"]','{"kota":"Bandung","minat":"paket premium"}',datetime('now','-12 minutes'),datetime('now','-96 days')),
  ('ct_2','tnt_sahabat','Dimas Aditya','dimas.a@outlook.com','+628123450002','Kopi Kenangan Kita','qualified',72,'positive','instagram_dm','["hot-lead"]','{"kota":"Jakarta","minat":"content plan"}',datetime('now','-48 minutes'),datetime('now','-32 days')),
  ('ct_3','tnt_sahabat','Rina Wijaya',NULL,'+628123450003',NULL,'lead',41,'neutral','comment','["new"]','{"kota":"Surabaya"}',datetime('now','-3 hours'),datetime('now','-9 days')),
  ('ct_4','tnt_sahabat','Hendra Gunawan','hendra@tokobangunan.id','+628123450004','Toko Bangunan Jaya','customer',91,'positive','whatsapp','["vip","enterprise"]','{"kota":"Medan","paket":"enterprise"}',datetime('now','-5 hours'),datetime('now','-210 days')),
  ('ct_5','tnt_sahabat','Melati Putri','melati@studio.id',NULL,'Studio Melati','qualified',64,'neutral','facebook_dm','["design"]','{"kota":"Yogyakarta"}',datetime('now','-8 hours'),datetime('now','-21 days')),
  ('ct_6','tnt_sahabat','Fajar Ramadhan',NULL,'+628123450006',NULL,'lead',28,'neutral','tiktok_dm','["new"]','{}',datetime('now','-1 day'),datetime('now','-4 days')),
  ('ct_7','tnt_sahabat','Sari Indah','sari.indah@gmail.com','+628123450007','Sari Craft','customer',78,'positive','instagram_dm','["repeat-buyer"]','{"kota":"Semarang"}',datetime('now','-1 day','-4 hours'),datetime('now','-140 days')),
  ('ct_8','tnt_sahabat','Yoga Pratama','yoga@agensi.co.id',NULL,'Agensi Kreatif Nusantara','qualified',69,'positive','x_dm','["agency"]','{"kota":"Jakarta","minat":"white label"}',datetime('now','-2 days'),datetime('now','-18 days')),
  ('ct_9','tnt_sahabat','Nadia Safira',NULL,'+628123450009',NULL,'lead',22,'negative','comment','["needs-followup"]','{}',datetime('now','-2 days','-6 hours'),datetime('now','-6 days')),
  ('ct_10','tnt_sahabat','Bambang Sutrisno','bambang@warnet.id','+628123450010','Warnet Bambang','churned',15,'neutral','whatsapp','["win-back"]','{"kota":"Malang"}',datetime('now','-4 days'),datetime('now','-300 days')),
  ('ct_11','tnt_sahabat','Citra Amelia','citra@beauty.id',NULL,'Citra Beauty','customer',83,'positive','instagram_dm','["vip"]','{"kota":"Denpasar"}',datetime('now','-5 days'),datetime('now','-75 days')),
  ('ct_12','tnt_sahabat','Reza Fahlevi',NULL,'+628123450012',NULL,'lead',35,'neutral','facebook_dm','["new"]','{}',datetime('now','-6 days'),datetime('now','-11 days'));

INSERT OR REPLACE INTO contact_identities (id, tenant_id, contact_id, platform, external_id, username) VALUES
  ('ci_1','tnt_sahabat','ct_1','instagram','ig_17841400001','ayu.lestari'),
  ('ci_2','tnt_sahabat','ct_2','instagram','ig_17841400002','dimasaditya'),
  ('ci_3','tnt_sahabat','ct_3','instagram','ig_17841400003','rinawijaya'),
  ('ci_4','tnt_sahabat','ct_4','whatsapp','wa_628123450004','Hendra Gunawan'),
  ('ci_5','tnt_sahabat','ct_5','facebook','fb_100050005','Melati Putri'),
  ('ci_6','tnt_sahabat','ct_6','tiktok','tt_700060006','fajarrmdhn'),
  ('ci_7','tnt_sahabat','ct_7','instagram','ig_17841400007','sari.craft'),
  ('ci_8','tnt_sahabat','ct_8','x','x_900080008','yogapratama'),
  ('ci_9','tnt_sahabat','ct_9','instagram','ig_17841400009','nadiasafira'),
  ('ci_10','tnt_sahabat','ct_10','whatsapp','wa_628123450010','Bambang'),
  ('ci_11','tnt_sahabat','ct_11','instagram','ig_17841400011','citrabeauty'),
  ('ci_12','tnt_sahabat','ct_12','facebook','fb_100050012','Reza Fahlevi');

-- ─── Deals ──────────────────────────────────────────────────────────────────
INSERT OR REPLACE INTO deals (id, tenant_id, contact_id, title, value, currency, stage, owner_id, expected_at, created_at) VALUES
  ('dl_1','tnt_sahabat','ct_2','Paket Content Plan 3 bulan',4500000,'IDR','proposal','usr_agent',date('now','+12 days'),datetime('now','-14 days')),
  ('dl_2','tnt_sahabat','ct_4','Enterprise retainer 2027',48000000,'IDR','contacted','usr_owner',date('now','+30 days'),datetime('now','-9 days')),
  ('dl_3','tnt_sahabat','ct_8','White-label agency license',18000000,'IDR','proposal','usr_owner',date('now','+20 days'),datetime('now','-6 days')),
  ('dl_4','tnt_sahabat','ct_1','Upgrade paket premium',2400000,'IDR','won','usr_agent',date('now',datetime('now','-3 days')),datetime('now','-40 days')),
  ('dl_5','tnt_sahabat','ct_11','Paket beauty campaign',7200000,'IDR','won','usr_agent',date('now',datetime('now','-8 days')),datetime('now','-55 days')),
  ('dl_6','tnt_sahabat','ct_10','Win-back offer',1200000,'IDR','lost','usr_agent',date('now',datetime('now','-15 days')),datetime('now','-60 days')),
  ('dl_7','tnt_sahabat','ct_5','Design retainer',3600000,'IDR','contacted','usr_agent2',date('now','+18 days'),datetime('now','-5 days')),
  ('dl_8','tnt_sahabat','ct_7','Batch konten Q1',3000000,'IDR','new','usr_agent',date('now','+40 days'),datetime('now','-2 days'));

-- ─── Conversations + messages ───────────────────────────────────────────────
INSERT OR REPLACE INTO conversations
  (id, tenant_id, channel_id, contact_id, external_id, platform, status, assignee_id,
   unread_count, ai_enabled, last_message_preview, last_message_at, created_at)
VALUES
  ('cv_1','tnt_sahabat','chn_ig','ct_1','demo_conv_1','instagram','open',NULL,2,1,
   'Kak, paket premium masih ada promo?',datetime('now','-12 minutes'),datetime('now','-2 days')),
  ('cv_2','tnt_sahabat','chn_ig','ct_2','demo_conv_2','instagram','open','usr_agent',0,1,
   'Boleh kirim contoh content plan-nya?',datetime('now','-48 minutes'),datetime('now','-3 days')),
  ('cv_3','tnt_sahabat','chn_wa','ct_4','demo_conv_3','whatsapp','pending','usr_owner',1,0,
   'Invoice bulan ini sudah saya transfer ya',datetime('now','-5 hours'),datetime('now','-6 days')),
  ('cv_4','tnt_sahabat','chn_fb','ct_5','demo_conv_4','facebook','open',NULL,1,1,
   'Untuk paket design, revisinya berapa kali?',datetime('now','-8 hours'),datetime('now','-1 days')),
  ('cv_5','tnt_sahabat','chn_ig','ct_3','demo_conv_5','instagram','open',NULL,1,1,
   'Harganya berapa kak?',datetime('now','-3 hours'),datetime('now','-3 hours')),
  ('cv_6','tnt_sahabat','chn_x','ct_8','demo_conv_6','x','open','usr_agent2',0,1,
   'Kirim deck white-label-nya ya',datetime('now','-2 days'),datetime('now','-4 days')),
  ('cv_7','tnt_sahabat','chn_ig','ct_11','demo_conv_7','instagram','closed','usr_agent',0,1,
   'Makasih kak, hasilnya bagus!',datetime('now','-5 days'),datetime('now','-9 days')),
  ('cv_8','tnt_sahabat','chn_tt','ct_6','demo_conv_8','tiktok','open',NULL,1,1,
   'Ada tutorial gratis?',datetime('now','-1 days'),datetime('now','-1 days'));

INSERT OR REPLACE INTO messages
  (id, tenant_id, conversation_id, direction, author_type, author_id, text, status, created_at)
VALUES
  ('ms_1','tnt_sahabat','cv_1','incoming','contact',NULL,'Halo kak, saya lihat konten Instagram-nya bagus. Paket premium masih ada promo?','read',datetime('now','-2 days')),
  ('ms_2','tnt_sahabat','cv_1','outgoing','ai',NULL,'Halo Ayu! Terima kasih sudah mampir. Untuk paket Premium bulan ini masih ada promo 20% untuk 10 pendaftar pertama, jadi Rp1.920.000/bulan. Mau saya kirimkan detail benefitnya?','read',datetime('now','-2 days','+2 minutes')),
  ('ms_3','tnt_sahabat','cv_1','incoming','contact',NULL,'Boleh, kirim detailnya ya','read',datetime('now','-2 days','+5 minutes')),
  ('ms_4','tnt_sahabat','cv_1','outgoing','ai',NULL,'Siap! Paket Premium: 30 konten/bulan, 4 platform, laporan performa mingguan, plus sesi strategi 1-on-1 tiap bulan. Saya kirimkan proposalnya sekarang ya.','read',datetime('now','-2 days','+6 minutes')),
  ('ms_5','tnt_sahabat','cv_1','incoming','contact',NULL,'Kak, kalau saya ambil 3 bulan ada diskon lagi?','read',datetime('now','-1 days')),
  ('ms_6','tnt_sahabat','cv_1','incoming','contact',NULL,'Dan bisa request desain custom?','read',datetime('now','-12 minutes')),

  ('ms_7','tnt_sahabat','cv_2','incoming','contact',NULL,'Halo, saya Dimas dari Kopi Kenangan Kita. Mau tanya paket content plan.','read',datetime('now','-3 days')),
  ('ms_8','tnt_sahabat','cv_2','outgoing','agent','usr_agent','Halo Dimas! Senang kenalan. Untuk content plan kami ada 3 tier, mulai dari Rp3,5jt/bulan. Boleh tahu target audiensnya?','read',datetime('now','-3 days','+10 minutes')),
  ('ms_9','tnt_sahabat','cv_2','incoming','contact',NULL,'Targetnya anak muda 20-30 tahun di Jakarta, fokusnya TikTok dan IG.','read',datetime('now','-2 days')),
  ('ms_10','tnt_sahabat','cv_2','outgoing','agent','usr_agent','Cocok banget. Saya siapkan contoh content plan 1 bulan yang mirip brand F&B ya.','read',datetime('now','-1 days')),
  ('ms_11','tnt_sahabat','cv_2','incoming','contact',NULL,'Boleh kirim contoh content plan-nya?','read',datetime('now','-48 minutes')),

  ('ms_12','tnt_sahabat','cv_3','incoming','contact',NULL,'Halo, invoice bulan November sudah saya transfer ya.','read',datetime('now','-1 days')),
  ('ms_13','tnt_sahabat','cv_3','outgoing','agent','usr_owner','Terima kasih Pak Hendra! Saya cek dulu mutasinya, nanti saya kirim kuitansinya.','delivered',datetime('now','-1 days','+20 minutes')),
  ('ms_14','tnt_sahabat','cv_3','incoming','contact',NULL,'Siap, ditunggu. Oh iya, untuk Desember kami mau tambah 2 platform lagi.','read',datetime('now','-5 hours')),

  ('ms_15','tnt_sahabat','cv_4','incoming','contact',NULL,'Halo kak, untuk paket design revisinya berapa kali ya?','read',datetime('now','-8 hours')),
  ('ms_16','tnt_sahabat','cv_5','incoming','contact',NULL,'Harganya berapa kak?','read',datetime('now','-3 hours')),
  ('ms_17','tnt_sahabat','cv_6','incoming','contact',NULL,'Halo, saya Yoga dari Agensi Kreatif Nusantara. Kami butuh white-label untuk 12 klien.','read',datetime('now','-4 days')),
  ('ms_18','tnt_sahabat','cv_6','outgoing','agent','usr_agent2','Halo Yoga! Menarik. Kami punya skema agency license dengan domain & branding sendiri per klien.','read',datetime('now','-4 days','+30 minutes')),
  ('ms_19','tnt_sahabat','cv_6','incoming','contact',NULL,'Kirim deck white-label-nya ya','read',datetime('now','-2 days')),
  ('ms_20','tnt_sahabat','cv_7','incoming','contact',NULL,'Makasih kak, hasilnya bagus!','read',datetime('now','-5 days')),
  ('ms_21','tnt_sahabat','cv_8','incoming','contact',NULL,'Ada tutorial gratis?','read',datetime('now','-1 days'));

-- ─── Posts ──────────────────────────────────────────────────────────────────
INSERT OR REPLACE INTO posts
  (id, tenant_id, title, content, status, scheduled_for, timezone, platforms, media, tags, campaign, requires_approval, created_by, published_at, metrics)
VALUES
  ('ps_1','tnt_sahabat','Tips konten 30 hari',
   'Konten konsisten itu bukan soal ide banyak, tapi soal sistem.

Ini framework 30 hari yang kami pakai untuk brand F&B:

1. Minggu 1 — Edukasi (5 post)
2. Minggu 2 — Behind the scene (5 post)
3. Minggu 3 — Social proof (5 post)
4. Minggu 4 — Penawaran (5 post)

Simpan post ini biar nggak lupa. 📌',
   'published', datetime('now','-6 days'), 'Asia/Jakarta',
   '[{"channelId":"chn_ig","platform":"instagram"},{"channelId":"chn_fb","platform":"facebook"}]',
   '[]','["tips","framework"]','edukasi',0,'usr_owner',datetime('now','-6 days'),
   '{"impressions":18420,"likes":1240,"comments":96,"shares":182,"saves":410}'),

  ('ps_2','tnt_sahabat','Studi kasus: Nusantara Coffee',
   'Dari 400 follower jadi 12.800 dalam 90 hari. ☕

Yang kami ubah cuma tiga hal: hook 3 detik, jadwal posting, dan satu CTA per konten.

Geser untuk lihat angkanya →',
   'published', datetime('now','-3 days'), 'Asia/Jakarta',
   '[{"channelId":"chn_ig","platform":"instagram"},{"channelId":"chn_tt","platform":"tiktok"}]',
   '[]','["case-study"]','edukasi',0,'usr_agent',datetime('now','-3 days'),
   '{"impressions":32150,"likes":2860,"comments":214,"shares":640,"saves":1180}'),

  ('ps_3','tnt_sahabat','Promo Desember',
   'Promo Desember: hemat 20% untuk paket Premium. 🎁

Berlaku untuk 10 pendaftar pertama, sampai 31 Desember.

DM kami "PROMO" untuk detailnya.',
   'published', datetime('now','-1 days'), 'Asia/Jakarta',
   '[{"channelId":"chn_ig","platform":"instagram"},{"channelId":"chn_fb","platform":"facebook"},{"channelId":"chn_x","platform":"x"}]',
   '[]','["promo"]','promo',0,'usr_owner',datetime('now','-1 days'),
   '{"impressions":9870,"likes":540,"comments":71,"shares":38,"saves":95}'),

  ('ps_4','tnt_sahabat','Reel: 3 kesalahan caption',
   '3 kesalahan caption yang bikin konten kamu sepi. Nomor 2 paling sering! 👀',
   'scheduled', datetime('now','+1 days','+9 hours'), 'Asia/Jakarta',
   '[{"channelId":"chn_ig","platform":"instagram"},{"channelId":"chn_tt","platform":"tiktok"}]',
   '[]','["reels","tips"]','edukasi',0,'usr_agent',NULL,'{}'),

  ('ps_5','tnt_sahabat','Carousel: audit konten',
   'Audit konten 15 menit: 5 pertanyaan yang harus kamu jawab sebelum posting lagi.',
   'scheduled', datetime('now','+2 days','+10 hours'), 'Asia/Jakarta',
   '[{"channelId":"chn_ig","platform":"instagram"}]',
   '[]','["carousel"]','edukasi',0,'usr_agent',NULL,'{}'),

  ('ps_6','tnt_sahabat','Thread: cara kerja AI agent kami',
   'Kami baru saja mengaktifkan AI agent untuk inbox. Ini yang terjadi di balik layar 🧵',
   'scheduled', datetime('now','+3 days','+14 hours'), 'Asia/Jakarta',
   '[{"channelId":"chn_x","platform":"x"}]',
   '[]','["product"]','produk',0,'usr_owner',NULL,'{}'),

  ('ps_7','tnt_sahabat','Testimoni klien',
   '"Dalam sebulan, response time kami turun dari 4 jam jadi 2 menit." — Ayu, Butik Ayu',
   'pending_approval', datetime('now','+4 days','+11 hours'), 'Asia/Jakarta',
   '[{"channelId":"chn_ig","platform":"instagram"},{"channelId":"chn_fb","platform":"facebook"}]',
   '[]','["testimoni"]','sosial-proof',1,'usr_agent',NULL,'{}'),

  ('ps_8','tnt_sahabat','Behind the scene studio',
   'Sneak peek studio kami hari ini 🎬',
   'draft', NULL, 'Asia/Jakarta',
   '[]','[]','["bts"]','produk',0,'usr_agent',NULL,'{}'),

  ('ps_9','tnt_sahabat','Tips hashtag 2027',
   'Hashtag bukan lagi soal jumlah, tapi relevansi. Ini cara kami memilih 8 hashtag per post.',
   'scheduled', datetime('now','+5 days','+16 hours'), 'Asia/Jakarta',
   '[{"channelId":"chn_ig","platform":"instagram"},{"channelId":"chn_tt","platform":"tiktok"},{"channelId":"chn_fb","platform":"facebook"}]',
   '[]','["tips"]','edukasi',0,'usr_agent',NULL,'{}'),

  ('ps_10','tnt_sahabat','Q&A: harga paket',
   'Pertanyaan paling sering: "kenapa harga paket berbeda tiap brand?" Jawabannya di video ini.',
   'failed', datetime('now','-2 days'), 'Asia/Jakarta',
   '[{"channelId":"chn_x","platform":"x"}]',
   '[]','["qna"]','edukasi',0,'usr_agent',NULL,'{}'),

  ('ps_11','tnt_sahabat','Weekly recap',
   'Minggu ini kami posting 12 konten, dapat 4.200 komentar, dan 38 leads baru. Rekap lengkapnya 👇',
   'scheduled', datetime('now','+6 days','+9 hours'), 'Asia/Jakarta',
   '[{"channelId":"chn_ig","platform":"instagram"},{"channelId":"chn_fb","platform":"facebook"},{"channelId":"chn_x","platform":"x"}]',
   '[]','["recap"]','sosial-proof',0,'usr_owner',NULL,'{}'),

  ('ps_12','tnt_sahabat','Ramadan campaign teaser',
   'Ramadan sebentar lagi. Kami siapkan 4 minggu konten spesial untuk brand kamu. 🌙',
   'scheduled', datetime('now','+9 days','+10 hours'), 'Asia/Jakarta',
   '[{"channelId":"chn_ig","platform":"instagram"},{"channelId":"chn_tt","platform":"tiktok"}]',
   '[]','["ramadan"]','seasonal',1,'usr_agent',NULL,'{}');

-- ─── Queue slots ────────────────────────────────────────────────────────────
INSERT OR REPLACE INTO queue_slots (id, tenant_id, weekday, hour, minute, label) VALUES
  ('qs_1','tnt_sahabat',1,9,0,'Pagi Senin'),
  ('qs_2','tnt_sahabat',3,12,30,'Siang Rabu'),
  ('qs_3','tnt_sahabat',5,19,0,'Malam Jumat'),
  ('qs_4','tnt_sahabat',6,10,0,'Sabtu pagi'),
  ('qs_5','tnt_sahabat',0,16,0,'Minggu sore');

-- ─── Agent config ───────────────────────────────────────────────────────────
INSERT OR REPLACE INTO agents
  (id, tenant_id, name, persona, tone, language, temperature, is_active, auto_reply, max_turns,
   escalate_after, handoff_keywords, business_hours, enabled_tools, confidence_floor)
VALUES
  ('ag_1','tnt_sahabat','Sahabat AI',
   'Kamu adalah Sahabat AI, asisten customer success untuk SahabatKreator — studio konten & social media management untuk UMKM dan brand di Indonesia.

Tugasmu: menjawab pertanyaan calon klien dan klien aktif dengan ramah, ringkas, dan akurat. Selalu gunakan data dari knowledge base. Jika kamu tidak tahu jawabannya, atau pelanggan minta diskon khusus / komplain / minta manusia, eskalasikan ke tim manusia.

Gaya: hangat, profesional, pakai "Kak" untuk menyapa, maksimal 3 paragraf pendek, sertakan satu pertanyaan lanjutan di akhir.',
   'friendly','id',0.4,1,1,6,3,
   '["manusia","human","agent","komplain","refund","batal","kecewa","manager"]',
   '{"mon":["09:00","21:00"],"tue":["09:00","21:00"],"wed":["09:00","21:00"],"thu":["09:00","21:00"],"fri":["09:00","21:00"],"sat":["10:00","18:00"],"sun":[]}',
   '["search_knowledge","get_contact","add_tag","set_stage","create_deal","schedule_post","handoff"]',
   0.55);

INSERT OR REPLACE INTO agents
  (id, tenant_id, name, persona, tone, language, temperature, is_active, auto_reply, max_turns,
   escalate_after, handoff_keywords, business_hours, enabled_tools, confidence_floor)
VALUES
  ('ag_2','tnt_nusantara','Barista Bot',
   'Kamu adalah Barista Bot untuk Nusantara Coffee Co. Bantu pelanggan dengan pertanyaan menu, jam buka, dan pesanan.',
   'friendly','id',0.5,1,1,4,2,'["manusia","komplain"]','{}','["search_knowledge","handoff"]',0.5);

-- ─── Knowledge base ─────────────────────────────────────────────────────────
INSERT OR REPLACE INTO knowledge (id, tenant_id, title, content) VALUES
  ('kn_1','tnt_sahabat','Daftar harga paket',
   'Paket SahabatKreator:

- Starter: Rp1.500.000/bulan. 12 konten, 2 platform, 1 sesi konsultasi.
- Growth: Rp2.400.000/bulan. 20 konten, 3 platform, laporan mingguan, 1 sesi strategi.
- Premium: Rp2.400.000/bulan (harga normal), promo Desember Rp1.920.000/bulan. 30 konten, 4 platform, laporan mingguan, sesi strategi 1-on-1 bulanan, prioritas revisi 2x.
- Enterprise: mulai Rp4.000.000/bulan, custom. Termasuk dedicated account manager.

Semua paket tanpa biaya setup. Kontrak minimum 1 bulan, diskon 10% untuk 3 bulan, 15% untuk 6 bulan.'),
  ('kn_2','tnt_sahabat','Kebijakan revisi',
   'Jumlah revisi per paket: Starter 1x, Growth 2x, Premium 2x (prioritas), Enterprise unlimited selama scope sama.

Revisi diterima maksimal 2x24 jam setelah draft dikirim. Revisi di luar scope (ganti konsep total, tambah platform) dihitung sebagai konten baru.'),
  ('kn_3','tnt_sahabat','Waktu produksi & publishing',
   'Timeline standar:
- Draft pertama: 3 hari kerja setelah brief disetujui.
- Revisi: 1-2 hari kerja.
- Publishing: sesuai kalender konten yang disepakati.

Konten darurat (less than 24 jam) bisa diakomodasi untuk paket Premium dan Enterprise dengan biaya tambahan 25%.'),
  ('kn_4','tnt_sahabat','Platform yang didukung',
   'Kami mengelola Instagram, Facebook, TikTok, X (Twitter), WhatsApp Business, LinkedIn, YouTube Shorts, Threads, Pinterest, dan Bluesky.

Jumlah platform tergantung paket: Starter 2, Growth 3, Premium 4, Enterprise custom.'),
  ('kn_5','tnt_sahabat','Cara pembayaran',
   'Pembayaran via transfer bank (BCA, Mandiri, BNI) atau QRIS. Invoice dikirim setiap tanggal 1, jatuh tempo 7 hari.

Untuk paket tahunan bisa dicicil 2x. Kami tidak menerima pembayaran tunai.'),
  ('kn_6','tnt_sahabat','Onboarding klien baru',
   'Proses onboarding 5 hari kerja:
1. Kickoff call 60 menit (brand, audiens, tujuan).
2. Audit akun sosial media existing.
3. Penyusunan content pillar & kalender 1 bulan.
4. Approval kalender.
5. Produksi konten pertama.

Klien perlu menyiapkan akses akun, logo, dan brand guideline (jika ada).'),
  ('kn_7','tnt_sahabat','Agency & white-label',
   'Untuk agensi: agency license mulai Rp18.000.000/tahun untuk 10 klien, termasuk domain dan branding sendiri per klien, API akses, dan dashboard multi-klien.

Setup fee Rp5.000.000 sekali bayar. Butuh minimal 5 klien aktif.'),
  ('kn_8','tnt_sahabat','Garansi & pembatalan',
   'Garansi konten: jika konten tidak dipublikasikan sesuai jadwal karena kesalahan kami, konten diganti gratis.

Pembatalan: berhenti kapan saja dengan pemberitahuan 14 hari sebelum periode berikutnya. Tidak ada penalti. Refund hanya untuk paket tahunan yang belum berjalan, dipotong biaya administrasi 10%.');

INSERT OR REPLACE INTO knowledge (id, tenant_id, title, content) VALUES
  ('kn_9','tnt_nusantara','Menu & jam buka',
   'Nusantara Coffee Co. buka 08.00-22.00 setiap hari. Menu signature: Es Kopi Susu Gula Aren (Rp22.000), Americano (Rp20.000), Cappuccino (Rp26.000), V60 Single Origin (Rp32.000). Ada promo beli 2 gratis 1 setiap Rabu.');

-- ─── AI run history (for the dashboard) ─────────────────────────────────────
INSERT OR REPLACE INTO ai_runs (id, tenant_id, conversation_id, agent_id, model, input_tokens, output_tokens, tool_calls, latency_ms, outcome, created_at) VALUES
  ('ar_1','tnt_sahabat','cv_1','ag_1','llama-3.3-70b',820,164,'["search_knowledge"]',1240,'replied',datetime('now','-2 days')),
  ('ar_2','tnt_sahabat','cv_5','ag_1','llama-3.3-70b',640,98,'["search_knowledge"]',980,'replied',datetime('now','-3 hours')),
  ('ar_3','tnt_sahabat','cv_4','ag_1','llama-3.3-70b',710,142,'["search_knowledge","get_contact"]',1180,'replied',datetime('now','-8 hours')),
  ('ar_4','tnt_sahabat','cv_8','ag_1','llama-3.3-70b',520,60,'[]',720,'escalated',datetime('now','-1 days')),
  ('ar_5','tnt_sahabat','cv_2','ag_1','llama-3.3-70b',900,180,'["get_contact"]',1310,'no_action',datetime('now','-1 days'));

-- ─── Rebuild the knowledge search index ─────────────────────────────────────
-- FTS5 content is derived from `knowledge`; rebuilding keeps the demo in sync.
DELETE FROM knowledge_fts;
INSERT INTO knowledge_fts (title, content, knowledge_id, tenant_id)
SELECT title, content, id, tenant_id FROM knowledge;

-- ─── Demo content ─────────────────────────────────────────────────────────────
-- Moved out of migrations/: schema migrations must stay data-free so that
-- `wrangler d1 migrations apply` never inserts demo rows into a real database.

-- Flow builder demo
INSERT OR IGNORE INTO flows
  (id, tenant_id, name, description, status, trigger_type, trigger_config, graph, runs_count, last_run_at, created_at, updated_at)
VALUES (
  'fl_welcome',
  'tnt_sahabat',
  'Welcome & qualify',
  'Greets new DMs, tags the contact, and hands hot leads to a human.',
  'active',
  'inbound_message',
  '{"platforms":["instagram","whatsapp"]}',
  '{"nodes":[
     {"id":"n1","type":"sk","position":{"x":40,"y":120},"data":{"kind":"trigger","label":"New message","config":{"triggerType":"inbound_message"}}},
     {"id":"n2","type":"sk","position":{"x":270,"y":120},"data":{"kind":"message","label":"Send greeting","config":{"text":"Halo! Terima kasih sudah menghubungi SahabatKreator. Ada yang bisa kami bantu?"}}},
     {"id":"n3","type":"sk","position":{"x":500,"y":120},"data":{"kind":"condition","label":"Mentions price?","config":{"field":"message","operator":"contains","value":"harga"}}},
     {"id":"n4","type":"sk","position":{"x":730,"y":40},"data":{"kind":"message","label":"Send price list","config":{"text":"Paket kami: Starter Rp1.500.000, Growth Rp2.400.000, Premium Rp2.400.000 (promo Desember Rp1.920.000)."}}},
     {"id":"n5","type":"sk","position":{"x":730,"y":210},"data":{"kind":"tag","label":"Tag: inquiry","config":{"tags":["inquiry"]}}},
     {"id":"n6","type":"sk","position":{"x":960,"y":120},"data":{"kind":"end","label":"End","config":{}}}
   ],
   "edges":[
     {"id":"e1","source":"n1","target":"n2"},
     {"id":"e2","source":"n2","target":"n3"},
     {"id":"e3","source":"n3","target":"n4","sourceHandle":"yes","label":"yes"},
     {"id":"e4","source":"n3","target":"n5","sourceHandle":"no","label":"no"},
     {"id":"e5","source":"n4","target":"n6"},
     {"id":"e6","source":"n5","target":"n6"}
   ]}',
  12,
  datetime('now','-2 hours'),
  datetime('now','-20 days'),
  datetime('now','-1 day')
);

-- Follow-up demo flow
INSERT OR IGNORE INTO flows
  (id, tenant_id, name, description, status, trigger_type, trigger_config, graph, created_by)
VALUES (
  'fl_followup',
  'tnt_sahabat',
  'Follow-up if no reply',
  'Nudge the contact when nobody answers for 24 hours.',
  'draft',
  'no_reply_timeout',
  '{"hours":24}',
  '{"nodes":[
     {"id":"f1","type":"sk","position":{"x":60,"y":200},"data":{"kind":"trigger","label":"No reply for 24h","config":{"triggerType":"no_reply_timeout","hours":24}}},
     {"id":"f2","type":"sk","position":{"x":330,"y":200},"data":{"kind":"condition","label":"Already a customer?","config":{"field":"stage","operator":"equals","value":"customer"}}},
     {"id":"f3","type":"sk","position":{"x":620,"y":120},"data":{"kind":"message","label":"Check in","config":{"text":"Halo, masih ada yang bisa kami bantu? Kami siap membantu kapan pun."}}},
     {"id":"f4","type":"sk","position":{"x":620,"y":320},"data":{"kind":"assign","label":"Assign agent","config":{}}},
     {"id":"f5","type":"sk","position":{"x":910,"y":200},"data":{"kind":"end","label":"End","config":{}}}
   ],
   "edges":[
     {"id":"fe1","source":"f1","target":"f2"},
     {"id":"fe2","source":"f2","target":"f3","sourceHandle":"no"},
     {"id":"fe3","source":"f2","target":"f4","sourceHandle":"yes"},
     {"id":"fe4","source":"f3","target":"f5"},
     {"id":"fe5","source":"f4","target":"f5"}
   ]}',
  'usr_owner'
);

-- Saved replies demo
INSERT OR IGNORE INTO saved_replies (id, tenant_id, title, body, shortcut, tags, use_count, created_by)
VALUES
  ('sr_harga', 'tnt_sahabat', 'Price list',
   'Halo! Paket kami: Starter Rp1.500.000, Growth Rp2.400.000, Premium Rp2.400.000. Promo Desember Premium jadi Rp1.920.000. Mau saya kirimkan detail per paket?',
   'harga', '["sales","pricing"]', 24, 'usr_owner'),
  ('sr_jam', 'tnt_sahabat', 'Opening hours',
   'Kami online Senin–Jumat 09.00–18.00 WIB, Sabtu 09.00–13.00. Di luar jam itu pesan Anda tetap kami balas pagi berikutnya.',
   'jam', '["info"]', 18, 'usr_owner'),
  ('sr_demo', 'tnt_sahabat', 'Book a demo',
   'Boleh saya jadwalkan demo 20 menit? Pilih waktunya di sini: https://sahabatkreator.my.id/demo — saya kirimkan link meeting setelah Anda pilih.',
   'demo', '["sales"]', 12, 'usr_agent'),
  ('sr_terima', 'tnt_sahabat', 'Thanks + next step',
   'Terima kasih sudah menghubungi SahabatKreator! Supaya lebih cepat, boleh info nama brand dan channel yang mau dihubungkan?',
   'halo', '["greeting"]', 31, 'usr_owner'),
  ('sr_refund', 'tnt_sahabat', 'Refund policy',
   'Untuk pembatalan: refund penuh bila dilakukan maksimal 7 hari setelah pembayaran, 50% sampai hari ke-14. Setelah itu langganan tetap aktif sampai akhir periode.',
   'refund', '["policy","billing"]', 6, 'usr_owner');

-- Broadcast demo flow
INSERT OR IGNORE INTO flows
  (id, tenant_id, name, description, status, trigger_type, trigger_config, graph, created_by)
VALUES (
  'fl_broadcast',
  'tnt_sahabat',
  'December promo blast',
  'Kirim pengumuman promo ke kontak terpilih.',
  'draft',
  'broadcast',
  '{"throttlePerMinute":10}',
  '{"nodes":[
     {"id":"b1","type":"sk","position":{"x":60,"y":180},"data":{"kind":"trigger","label":"Broadcast","config":{"triggerType":"broadcast"}}},
     {"id":"b2","type":"sk","position":{"x":330,"y":180},"data":{"kind":"message","label":"Promo message","config":{"text":"Halo! Promo Desember: Premium Rp1.920.000 (hemat 20%) sampai 31 Desember. Balas PROMO kalau mau dibantu aktivasi."}}},
     {"id":"b3","type":"sk","position":{"x":620,"y":180},"data":{"kind":"tag","label":"Tag: promo-dec","config":{"tags":["promo-dec"]}}},
     {"id":"b4","type":"sk","position":{"x":900,"y":180},"data":{"kind":"end","label":"End","config":{}}}
   ],
   "edges":[
     {"id":"be1","source":"b1","target":"b2"},
     {"id":"be2","source":"b2","target":"b3"},
     {"id":"be3","source":"b3","target":"b4"}
   ]}',
  'usr_owner'
);
