-- BILL-001: plans, which plan an organization is on, and its invoices. Used
-- only while BILLING_ENABLED is on. No card, bank or mobile money detail is
-- stored: a payment is made elsewhere and recorded by its reference. Expand-only.
CREATE TABLE IF NOT EXISTS billing_plans (
  id uuid PRIMARY KEY,
  name text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 80),
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  amount_minor bigint NOT NULL CHECK (amount_minor BETWEEN 0 AND 100000000000),
  period text NOT NULL CHECK (period IN ('month', 'year')),
  included_people integer CHECK (included_people BETWEEN 1 AND 1000000),
  created_by uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  retired_at timestamptz
);
CREATE TABLE IF NOT EXISTS organization_plans (
  organization_id uuid PRIMARY KEY REFERENCES organizations(id) ON DELETE RESTRICT,
  plan_id uuid REFERENCES billing_plans(id) ON DELETE RESTRICT,
  changed_by uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  changed_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS organization_invoices (
  id uuid PRIMARY KEY,
  number integer NOT NULL UNIQUE CHECK (number >= 1),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  organization_name text NOT NULL,
  plan_id uuid NOT NULL REFERENCES billing_plans(id) ON DELETE RESTRICT,
  plan_name text NOT NULL,
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  period_start date NOT NULL,
  period_end date NOT NULL CHECK (period_end > period_start),
  issued_by uuid NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  issued_at timestamptz NOT NULL DEFAULT now(),
  due_on date NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'paid', 'cancelled')),
  settled_by uuid REFERENCES persons(id) ON DELETE RESTRICT,
  settled_at timestamptz,
  payment_reference text CHECK (payment_reference ~ '^[A-Za-z0-9._:/-]{4,120}$'),
  CHECK ((status = 'open') = (settled_at IS NULL)),
  CHECK (status <> 'paid' OR payment_reference IS NOT NULL)
);
-- One invoice for one period; a cancelled one may be replaced.
CREATE UNIQUE INDEX IF NOT EXISTS organization_invoices_period ON organization_invoices (organization_id, period_start) WHERE status <> 'cancelled';

-- A price that was offered and an invoice that was sent never change afterwards.
CREATE OR REPLACE FUNCTION keep_billing_records() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Billing records are kept'; END IF;
  IF TG_TABLE_NAME = 'billing_plans' THEN
    IF OLD.retired_at IS NOT NULL OR to_jsonb(NEW) - 'retired_at' <> to_jsonb(OLD) - 'retired_at' THEN RAISE EXCEPTION 'A plan does not change; add a new one'; END IF;
  ELSIF OLD.status <> 'open' OR to_jsonb(NEW) - ARRAY['status', 'settled_by', 'settled_at', 'payment_reference']
      <> to_jsonb(OLD) - ARRAY['status', 'settled_by', 'settled_at', 'payment_reference'] THEN
    RAISE EXCEPTION 'An invoice does not change after it is sent';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS billing_plans_keep ON billing_plans;
CREATE TRIGGER billing_plans_keep BEFORE UPDATE OR DELETE ON billing_plans FOR EACH ROW EXECUTE FUNCTION keep_billing_records();
DROP TRIGGER IF EXISTS organization_invoices_keep ON organization_invoices;
CREATE TRIGGER organization_invoices_keep BEFORE UPDATE OR DELETE ON organization_invoices FOR EACH ROW EXECUTE FUNCTION keep_billing_records();

-- SEC-008: the same wall between companies as in migration 089.
DO $$
DECLARE target text;
BEGIN
  FOREACH target IN ARRAY ARRAY['organization_plans', 'organization_invoices'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', target);
    IF NOT EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = target::regclass AND polname = 'one_organization_at_a_time') THEN
      EXECUTE format($policy$CREATE POLICY one_organization_at_a_time ON %I
        USING ((SELECT nullif(current_setting('accesslobby.organization_id', true), '')) IS NULL
          OR organization_id = (SELECT nullif(current_setting('accesslobby.organization_id', true), ''))::uuid)$policy$, target);
    END IF;
  END LOOP;
END $$;

INSERT INTO schema_migrations(version) VALUES ('091_billing') ON CONFLICT (version) DO NOTHING;
