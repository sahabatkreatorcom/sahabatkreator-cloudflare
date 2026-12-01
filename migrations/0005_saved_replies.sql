-- 0005 — saved replies (snippets)
--
-- Canned answers agents reuse every day. `shortcut` is what you type after "/"
-- in the composer; `use_count` feeds the "most used" ordering.

CREATE TABLE IF NOT EXISTS saved_replies (
  id         TEXT PRIMARY KEY,
  tenant_id  TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  title      TEXT NOT NULL,
  body       TEXT NOT NULL,
  shortcut   TEXT,
  tags       TEXT NOT NULL DEFAULT '[]',
  use_count  INTEGER NOT NULL DEFAULT 0,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_saved_replies_tenant ON saved_replies(tenant_id, use_count DESC);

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
