-- Controlled staging tenant provisioning and subscription-derived entitlements.
-- Additive migration: no DROP, TRUNCATE, or production assumptions.
-- Passwords are hashed by the application (scrypt) before reaching PostgreSQL.

CREATE TABLE IF NOT EXISTS public.organization_entitlements (
  organization_id UUID PRIMARY KEY REFERENCES public.organizations(id) ON DELETE CASCADE,
  plan TEXT NOT NULL CHECK (plan IN ('FREE','PRO','BUSINESS')),
  daily_message_limit INTEGER,
  max_active_users INTEGER NOT NULL,
  features JSONB NOT NULL DEFAULT '{}'::jsonb,
  active BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (daily_message_limit IS NULL OR daily_message_limit >= 0),
  CHECK (max_active_users >= 1)
);

ALTER TABLE public.organization_settings FORCE ROW LEVEL SECURITY;
ALTER TABLE public.organization_subscriptions FORCE ROW LEVEL SECURITY;
ALTER TABLE public.organization_memberships FORCE ROW LEVEL SECURITY;
ALTER TABLE public.contacts FORCE ROW LEVEL SECURITY;
ALTER TABLE public.message_templates FORCE ROW LEVEL SECURITY;
ALTER TABLE public.messages FORCE ROW LEVEL SECURITY;
ALTER TABLE public.payment_submissions FORCE ROW LEVEL SECURITY;

ALTER TABLE public.organization_entitlements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.organization_entitlements FORCE ROW LEVEL SECURITY;

DO $policy$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname='public' AND tablename='organization_entitlements'
      AND policyname='organization_entitlements_isolation'
  ) THEN
    CREATE POLICY organization_entitlements_isolation
      ON public.organization_entitlements
      USING (organization_id = public.app_current_org_id()
        AND public.app_is_org_member(organization_id))
      WITH CHECK (organization_id = public.app_current_org_id()
        AND public.app_is_org_member(organization_id));
  END IF;
END
$policy$;

CREATE OR REPLACE FUNCTION public.app_sync_entitlement_from_subscription()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  normalized_plan TEXT := UPPER(COALESCE(NEW.plan, 'FREE'));
  message_limit INTEGER;
  user_limit INTEGER;
  enabled_features JSONB;
  entitlement_active BOOLEAN;
BEGIN
  IF normalized_plan NOT IN ('FREE','PRO','BUSINESS') THEN
    RAISE EXCEPTION 'unsupported subscription plan' USING ERRCODE='22023';
  END IF;

  message_limit := CASE normalized_plan
    WHEN 'FREE' THEN 50
    WHEN 'PRO' THEN 800
    WHEN 'BUSINESS' THEN NULL
  END;
  user_limit := CASE normalized_plan
    WHEN 'BUSINESS' THEN 3
    ELSE 1
  END;
  enabled_features := CASE normalized_plan
    WHEN 'FREE' THEN '{"analytics":false,"team_members":false}'::jsonb
    WHEN 'PRO' THEN '{"analytics":true,"team_members":false}'::jsonb
    WHEN 'BUSINESS' THEN '{"analytics":true,"team_members":true}'::jsonb
  END;
  entitlement_active := NEW.status IN ('trial','active')
    AND (NEW.expires_at IS NULL OR NEW.expires_at > NOW());

  INSERT INTO public.organization_entitlements
    (organization_id, plan, daily_message_limit, max_active_users, features, active, updated_at)
  VALUES
    (NEW.organization_id, normalized_plan, message_limit, user_limit,
     enabled_features, entitlement_active, NOW())
  ON CONFLICT (organization_id) DO UPDATE
    SET plan=EXCLUDED.plan,
        daily_message_limit=EXCLUDED.daily_message_limit,
        max_active_users=EXCLUDED.max_active_users,
        features=EXCLUDED.features,
        active=EXCLUDED.active,
        updated_at=NOW();

  RETURN NEW;
END
$function$;

CREATE OR REPLACE TRIGGER organization_subscription_entitlement_sync
AFTER INSERT OR UPDATE OF plan, status, trial_started_at, expires_at
ON public.organization_subscriptions
FOR EACH ROW
EXECUTE FUNCTION public.app_sync_entitlement_from_subscription();

CREATE OR REPLACE FUNCTION public.bootstrap_tenant(
  org_name TEXT,
  owner_username TEXT,
  owner_password_hash TEXT,
  plan_name TEXT
)
RETURNS TABLE (
  organization_id UUID,
  organization_name TEXT,
  organization_slug TEXT,
  owner_user_id TEXT,
  username TEXT,
  subscription_plan TEXT,
  subscription_status TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  clean_org_name TEXT := regexp_replace(btrim(COALESCE(org_name,'')), '[[:space:]]+', ' ', 'g');
  clean_username TEXT := lower(btrim(COALESCE(owner_username,'')));
  clean_plan TEXT := upper(btrim(COALESCE(plan_name,'')));
  new_org_id UUID := gen_random_uuid();
  new_user_id TEXT := 'u-' || gen_random_uuid()::text;
  new_slug TEXT;
  new_status TEXT;
BEGIN
  IF length(clean_org_name) < 2 OR length(clean_org_name) > 100 THEN
    RAISE EXCEPTION 'organization name must be 2 to 100 characters' USING ERRCODE='22023';
  END IF;
  IF clean_username !~ '^[a-z0-9._-]{3,40}$' THEN
    RAISE EXCEPTION 'invalid owner username' USING ERRCODE='22023';
  END IF;
  IF COALESCE(owner_password_hash,'') !~ '^[a-f0-9]{32}:[a-f0-9]{128}$' THEN
    RAISE EXCEPTION 'owner password must be an application-generated scrypt hash' USING ERRCODE='22023';
  END IF;
  IF clean_plan NOT IN ('FREE','PRO','BUSINESS') THEN
    RAISE EXCEPTION 'unsupported subscription plan' USING ERRCODE='22023';
  END IF;

  new_slug := left(regexp_replace(lower(clean_org_name), '[^a-z0-9]+', '-', 'g'), 40)
    || '-' || substr(replace(gen_random_uuid()::text,'-',''),1,8);
  new_status := CASE WHEN clean_plan='FREE' THEN 'trial' ELSE 'pending_payment' END;

  INSERT INTO public.organizations (id, name, slug)
  VALUES (new_org_id, clean_org_name, new_slug);

  INSERT INTO public.app_users (id, name, username, password_hash, active)
  VALUES (new_user_id, clean_username, clean_username, owner_password_hash, TRUE);

  INSERT INTO public.organization_memberships (organization_id, user_id, role)
  VALUES (new_org_id, new_user_id, 'owner');

  INSERT INTO public.organization_settings (organization_id, settings)
  VALUES (new_org_id, jsonb_build_object(
    'businessName', clean_org_name,
    'whatsappNumber', '',
    'defaultMessage', 'Assalam-o-Alaikum {{name}}!',
    'autoReplyEnabled', FALSE,
    'referralCode', 'SLIM' || upper(substr(replace(gen_random_uuid()::text,'-',''),1,8)),
    'referralCount', 0
  ));

  INSERT INTO public.organization_subscriptions
    (organization_id, plan, status, trial_started_at)
  VALUES (
    new_org_id, clean_plan, new_status,
    CASE WHEN clean_plan='FREE' THEN NOW() ELSE NULL END
  );

  RETURN QUERY
    SELECT new_org_id, clean_org_name, new_slug, new_user_id,
           clean_username, clean_plan, new_status;
END
$function$;

CREATE OR REPLACE FUNCTION public.bootstrap_platform_admin(
  admin_username TEXT,
  admin_password_hash TEXT
)
RETURNS TABLE (
  organization_id UUID,
  organization_name TEXT,
  owner_user_id TEXT,
  username TEXT,
  role TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  boot RECORD;
BEGIN
  IF (SELECT COUNT(*) FROM public.platform_admins WHERE enabled=TRUE) >= 5 THEN
    RAISE EXCEPTION 'staging platform-admin limit reached' USING ERRCODE='23505';
  END IF;

  SELECT * INTO boot
    FROM public.bootstrap_tenant(
      'Slim Smart Platform Operations',
      admin_username,
      admin_password_hash,
      'FREE'
    );

  INSERT INTO public.platform_admins (user_id, enabled)
  VALUES (boot.owner_user_id, TRUE);

  RETURN QUERY SELECT boot.organization_id, boot.organization_name,
                      boot.owner_user_id, boot.username, 'owner'::TEXT;
END
$function$;

ALTER FUNCTION public.app_sync_entitlement_from_subscription() OWNER TO slimsmart_app;
ALTER FUNCTION public.bootstrap_tenant(TEXT,TEXT,TEXT,TEXT) OWNER TO slimsmart_app;
ALTER FUNCTION public.bootstrap_platform_admin(TEXT,TEXT) OWNER TO slimsmart_app;

REVOKE ALL ON FUNCTION public.bootstrap_tenant(TEXT,TEXT,TEXT,TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.bootstrap_platform_admin(TEXT,TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.bootstrap_tenant(TEXT,TEXT,TEXT,TEXT) TO slimsmart_runtime;
GRANT EXECUTE ON FUNCTION public.bootstrap_platform_admin(TEXT,TEXT) TO slimsmart_runtime;
GRANT SELECT ON public.organization_entitlements TO slimsmart_runtime;

-- Backfill derived entitlements for subscriptions that predate this migration.
UPDATE public.organization_subscriptions SET status=status;

INSERT INTO public.schema_migrations(version)
VALUES ('007_tenant_provisioning_entitlements')
ON CONFLICT (version) DO NOTHING;
