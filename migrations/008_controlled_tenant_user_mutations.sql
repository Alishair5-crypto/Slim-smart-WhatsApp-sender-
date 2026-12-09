-- Close direct runtime DML paths for tenant identity/membership and entitlement rows.
-- Tenant and team-user writes must pass through narrowly scoped SECURITY DEFINER functions.

CREATE OR REPLACE FUNCTION public.app_add_tenant_user(
  p_organization_id UUID,
  p_user_id TEXT,
  p_name TEXT,
  p_username TEXT,
  p_password_hash TEXT
)
RETURNS TABLE (id TEXT, name TEXT, username TEXT, role TEXT, active BOOLEAN)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  actor_id TEXT := NULLIF(current_setting('app.user_id', true), '');
  subscription_plan TEXT;
  subscription_status TEXT;
  subscription_expiry TIMESTAMPTZ;
  user_limit INTEGER;
  entitlement_active BOOLEAN;
  current_users INTEGER;
BEGIN
  IF public.app_current_org_id() IS DISTINCT FROM p_organization_id THEN
    RAISE EXCEPTION 'organization context mismatch' USING ERRCODE='42501';
  END IF;
  IF actor_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.organization_memberships m
    WHERE m.organization_id=p_organization_id AND m.user_id=actor_id AND m.role IN ('owner','admin')
  ) THEN
    RAISE EXCEPTION 'owner or admin membership required' USING ERRCODE='42501';
  END IF;
  IF COALESCE(p_name,'') = '' OR length(p_name) > 100
     OR COALESCE(p_username,'') !~ '^[a-z0-9._-]{3,40}$'
     OR COALESCE(p_password_hash,'') !~ '^[a-f0-9]{32}:[a-f0-9]{128}$' THEN
    RAISE EXCEPTION 'invalid tenant user data' USING ERRCODE='22023';
  END IF;

  SELECT s.plan, s.status, s.expires_at, e.max_active_users, e.active
    INTO subscription_plan, subscription_status, subscription_expiry, user_limit, entitlement_active
    FROM public.organization_subscriptions s
    JOIN public.organization_entitlements e ON e.organization_id=s.organization_id
   WHERE s.organization_id=p_organization_id
   FOR UPDATE OF s;

  IF NOT FOUND OR UPPER(COALESCE(subscription_plan,'')) <> 'BUSINESS'
     OR lower(COALESCE(subscription_status,'')) <> 'active'
     OR entitlement_active IS DISTINCT FROM TRUE
     OR (subscription_expiry IS NOT NULL AND subscription_expiry <= NOW()) THEN
    RAISE EXCEPTION 'PLAN_REQUIRES_BUSINESS' USING ERRCODE='P0001';
  END IF;

  SELECT COUNT(*)::INTEGER INTO current_users
    FROM public.organization_memberships m
    JOIN public.app_users u ON u.id=m.user_id
   WHERE m.organization_id=p_organization_id AND u.active=TRUE;

  IF user_limit IS NULL OR current_users >= user_limit THEN
    RAISE EXCEPTION 'USER_LIMIT_REACHED' USING ERRCODE='P0001';
  END IF;

  INSERT INTO public.app_users (id, name, username, password_hash, active)
  VALUES (p_user_id, p_name, p_username, p_password_hash, TRUE);

  INSERT INTO public.organization_memberships (organization_id, user_id, role)
  VALUES (p_organization_id, p_user_id, 'user');

  RETURN QUERY SELECT p_user_id, p_name, p_username, 'user'::TEXT, TRUE;
END
$function$;

CREATE OR REPLACE FUNCTION public.app_remove_tenant_user(
  p_organization_id UUID,
  p_target_user_id TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  actor_id TEXT := NULLIF(current_setting('app.user_id', true), '');
  removed_count INTEGER;
BEGIN
  IF public.app_current_org_id() IS DISTINCT FROM p_organization_id THEN
    RAISE EXCEPTION 'organization context mismatch' USING ERRCODE='42501';
  END IF;
  IF actor_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.organization_memberships
    WHERE organization_id=p_organization_id AND user_id=actor_id AND role IN ('owner','admin')
  ) THEN
    RAISE EXCEPTION 'owner or admin membership required' USING ERRCODE='42501';
  END IF;
  IF p_target_user_id = actor_id THEN
    RAISE EXCEPTION 'cannot remove the current user' USING ERRCODE='42501';
  END IF;

  DELETE FROM public.organization_memberships
   WHERE organization_id=p_organization_id
     AND user_id=p_target_user_id
     AND role='user';
  GET DIAGNOSTICS removed_count = ROW_COUNT;
  RETURN removed_count > 0;
END
$function$;

ALTER FUNCTION public.app_add_tenant_user(UUID,TEXT,TEXT,TEXT,TEXT) OWNER TO slimsmart_app;
ALTER FUNCTION public.app_remove_tenant_user(UUID,TEXT) OWNER TO slimsmart_app;

REVOKE ALL ON FUNCTION public.app_add_tenant_user(UUID,TEXT,TEXT,TEXT,TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.app_remove_tenant_user(UUID,TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_add_tenant_user(UUID,TEXT,TEXT,TEXT,TEXT) TO slimsmart_runtime;
GRANT EXECUTE ON FUNCTION public.app_remove_tenant_user(UUID,TEXT) TO slimsmart_runtime;

REVOKE INSERT, UPDATE, DELETE ON public.app_users FROM slimsmart_runtime;
REVOKE INSERT, UPDATE, DELETE ON public.organization_memberships FROM slimsmart_runtime;
REVOKE INSERT, DELETE ON public.organization_settings FROM slimsmart_runtime;
REVOKE INSERT, UPDATE, DELETE ON public.organization_entitlements FROM slimsmart_runtime;

INSERT INTO public.schema_migrations(version)
VALUES ('008_controlled_tenant_user_mutations')
ON CONFLICT (version) DO NOTHING;
