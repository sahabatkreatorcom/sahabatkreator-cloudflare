-- Revoke platform-operator rights from the seeded demo account.
--
-- Why this exists: `seeds/0001_demo.sql` creates `usr_owner` with
-- `is_super_admin = 1` and the well-known password `sahabat123`. If the seed was
-- ever applied to a production database, anyone reading this repository knows a
-- super-admin credential for the whole platform.
--
-- Run this AFTER you have created your own operator account:
--
--   npx wrangler d1 execute sahabatkreator --remote --file=./scripts/revoke-demo-admin.sql
--
-- Then rotate the demo password from Settings → Keamanan (or delete the account).

-- 1. Show what will be affected.
SELECT id, email, is_super_admin, created_at
FROM users
WHERE email IN ('owner@sahabatkreator.com', 'agent@sahabatkreator.com', 'bagas@sahabatkreator.com');

-- 2. Drop operator rights. Accounts stay usable as ordinary workspace members.
UPDATE users
SET is_super_admin = 0
WHERE id = 'usr_owner';

-- 3. Kill any live sessions for the demo accounts so a stolen cookie stops working.
DELETE FROM sessions
WHERE user_id IN (SELECT id FROM users WHERE email LIKE '%@sahabatkreator.com');
