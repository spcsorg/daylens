-- Odoo API keys are stored sealed (lib/odoo-key.ts), never in plain text. NOT VALID so older rows don't stop the migration;
-- db:migrate then seals them with ODOO_KEY_SECRET and validates the check (sealOdooKeys in lib/db/ops.ts).
ALTER TABLE odoo_connections ADD CONSTRAINT odoo_connections_api_key_sealed CHECK (api_key LIKE 'v1:%') NOT VALID;
