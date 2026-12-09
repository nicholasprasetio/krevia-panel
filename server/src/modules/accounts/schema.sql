-- accounts module: the tables (accounts, packages, ip_addresses) live in core/schema.sql.
-- Only additive, idempotent indexes for the admin lists are created here.
CREATE INDEX IF NOT EXISTS idx_accounts_package ON accounts(package_id);
CREATE INDEX IF NOT EXISTS idx_accounts_status ON accounts(status);
CREATE INDEX IF NOT EXISTS idx_accounts_created ON accounts(created_at);
CREATE INDEX IF NOT EXISTS idx_packages_owner ON packages(owner_id);
