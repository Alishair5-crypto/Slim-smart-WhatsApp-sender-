-- Least-privilege database role for tenant-authenticated application deployments.
-- Provision slimsmart_runtime with Neon create_postgres_role(access=read_write),
-- then apply this script on the isolated/staging branch. Do not point production
-- at the role until its own migration and verification gates have passed.
--
-- The runtime role must NOT own tenant tables and must have BYPASSRLS=false.
DO $$
DECLARE runtime_role RECORD;
BEGIN
  SELECT rolcanlogin, rolbypassrls INTO runtime_role
    FROM pg_roles WHERE rolname = 'slimsmart_runtime';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'slimsmart_runtime must be provisioned before applying this migration';
  END IF;
  IF runtime_role.rolcanlogin IS DISTINCT FROM TRUE OR runtime_role.rolbypassrls IS DISTINCT FROM FALSE THEN
    RAISE EXCEPTION 'slimsmart_runtime must LOGIN and must have BYPASSRLS=false';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname IN ('contacts','message_templates','messages',
        'organization_memberships','organization_settings',
        'organization_subscriptions','payment_submissions')
      AND c.relowner = (SELECT oid FROM pg_roles WHERE rolname='slimsmart_runtime')
  ) THEN
    RAISE EXCEPTION 'slimsmart_runtime must not own tenant tables';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname IN ('contacts','message_templates','messages',
        'organization_memberships','organization_settings',
        'organization_subscriptions','payment_submissions')
      AND c.relrowsecurity = FALSE
  ) THEN
    RAISE EXCEPTION 'All tenant-owned tables must have row-level security enabled';
  END IF;
END $$;

REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM slimsmart_runtime;
REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public FROM slimsmart_runtime;

GRANT USAGE ON SCHEMA public TO slimsmart_runtime;

-- Tenant-scoped data access. RLS policies filter every row by the transaction
-- local app.organization_id and app.user_id set by withOrganizationTransaction.
GRANT SELECT, INSERT, UPDATE, DELETE
  ON public.contacts, public.message_templates, public.messages,
     public.organization_memberships, public.organization_settings
  TO slimsmart_runtime;

GRANT SELECT ON public.organization_subscriptions TO slimsmart_runtime;
GRANT SELECT, INSERT ON public.payment_submissions TO slimsmart_runtime;

-- Login/session and user-management queries need only these identity columns.
-- Password hashes are read only by the SECURITY DEFINER login lookup function.
GRANT SELECT (id, name, username, active) ON public.app_users TO slimsmart_runtime;
GRANT INSERT ON public.app_users TO slimsmart_runtime;
GRANT UPDATE (active) ON public.app_users TO slimsmart_runtime;

-- Platform payment and distributed login operations are exposed through the
-- SECURITY DEFINER functions, not direct table access from the runtime role.
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO slimsmart_runtime;
