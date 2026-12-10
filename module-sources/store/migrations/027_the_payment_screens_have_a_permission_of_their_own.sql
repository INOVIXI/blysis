-- The payment settings and the fee each method passes on move from
-- `store.manage` to `store.payments`, so an operator can hand somebody the
-- catalogue without the money settings.
--
-- Every role that could reach those screens before keeps them: it is given
-- the new permission beside the one it had. An operator who wants the split
-- takes `store.payments` off afterwards. Run once, as every module migration
-- is, so a permission taken off is not put back by the next update.
INSERT INTO "RolePermission" ("id", "roleId", "permission", "state")
SELECT gen_random_uuid()::text, rp."roleId", 'store.payments', 'ALLOW'
FROM "RolePermission" rp
WHERE rp.permission = 'store.manage' AND rp.state = 'ALLOW'
ON CONFLICT ("roleId", "permission") DO NOTHING;
