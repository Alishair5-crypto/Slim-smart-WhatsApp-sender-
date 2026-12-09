-- Platform-admin payment workflow. Additive; does not alter legacy app_state.
CREATE TABLE IF NOT EXISTS public.platform_admins (
  user_id TEXT PRIMARY KEY REFERENCES public.app_users(id) ON DELETE CASCADE,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.payment_decisions (
  id BIGSERIAL PRIMARY KEY,
  payment_id TEXT NOT NULL REFERENCES public.payment_submissions(id) ON DELETE CASCADE,
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  actor_user_id TEXT NOT NULL REFERENCES public.app_users(id),
  decision TEXT NOT NULL CHECK (decision IN ('approved','rejected')),
  amount_pkr NUMERIC(12,2) NOT NULL,
  plan TEXT NOT NULL,
  reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS payment_decisions_org_created_idx
  ON public.payment_decisions (organization_id, created_at DESC);
CREATE INDEX IF NOT EXISTS payment_submissions_status_created_idx
  ON public.payment_submissions (status, created_at);

CREATE OR REPLACE FUNCTION public.app_platform_list_pending_payments(actor_id text)
RETURNS TABLE (
  payment_id text, organization_id uuid, organization_name text,
  submitted_by text, submitter_name text, plan text, amount_pkr numeric,
  has_screenshot boolean, created_at timestamptz
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF actor_id IS DISTINCT FROM NULLIF(current_setting('app.user_id', true), '')
     OR NOT EXISTS (SELECT 1 FROM public.platform_admins pa WHERE pa.user_id = actor_id AND pa.enabled) THEN
    RAISE EXCEPTION 'platform admin required' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
    SELECT p.id, p.organization_id, o.name, p.user_id, u.name,
           p.plan, p.amount_pkr, p.screenshot_data IS NOT NULL, p.created_at
      FROM public.payment_submissions p
      JOIN public.organizations o ON o.id = p.organization_id
      LEFT JOIN public.app_users u ON u.id = p.user_id
     WHERE p.status = 'pending'
     ORDER BY p.created_at ASC
     LIMIT 250;
END;
$$;

CREATE OR REPLACE FUNCTION public.app_platform_decide_payment(
  actor_id text, target_payment_id text, decision_value text, reason_value text DEFAULT NULL
)
RETURNS TABLE (payment_id text, status text, organization_id uuid, plan text, amount_pkr numeric, decided_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  payment_row public.payment_submissions%ROWTYPE;
  decision_time timestamptz := NOW();
BEGIN
  IF actor_id IS DISTINCT FROM NULLIF(current_setting('app.user_id', true), '')
     OR NOT EXISTS (SELECT 1 FROM public.platform_admins pa WHERE pa.user_id = actor_id AND pa.enabled) THEN
    RAISE EXCEPTION 'platform admin required' USING ERRCODE = '42501';
  END IF;
  IF decision_value NOT IN ('approved','rejected') THEN
    RAISE EXCEPTION 'invalid payment decision' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO payment_row
    FROM public.payment_submissions
   WHERE id = target_payment_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'payment not found' USING ERRCODE = 'P0002';
  END IF;
  IF payment_row.status <> 'pending' THEN
    RAISE EXCEPTION 'payment is not pending' USING ERRCODE = '55000';
  END IF;
  IF decision_value = 'approved' AND payment_row.screenshot_data IS NULL THEN
    RAISE EXCEPTION 'payment proof is required' USING ERRCODE = '22023';
  END IF;
  IF decision_value = 'rejected' AND NULLIF(BTRIM(COALESCE(reason_value,'')), '') IS NULL THEN
    RAISE EXCEPTION 'rejection reason is required' USING ERRCODE = '22023';
  END IF;
  IF decision_value = 'approved' AND payment_row.user_id = actor_id THEN
    RAISE EXCEPTION 'self approval is prohibited' USING ERRCODE = '42501';
  END IF;

  UPDATE public.payment_submissions
     SET status = decision_value, approved_at = CASE WHEN decision_value = 'approved' THEN decision_time ELSE NULL END
   WHERE id = target_payment_id;

  IF decision_value = 'approved' THEN
    INSERT INTO public.organization_subscriptions
      (organization_id, plan, status, trial_started_at, activated_at, expires_at, updated_at)
    VALUES
      (payment_row.organization_id, payment_row.plan, 'active', NULL, decision_time,
       decision_time + INTERVAL '30 days', decision_time)
    ON CONFLICT ON CONSTRAINT organization_subscriptions_pkey DO UPDATE
      SET plan = EXCLUDED.plan, status = 'active', activated_at = EXCLUDED.activated_at,
          expires_at = EXCLUDED.expires_at, updated_at = EXCLUDED.updated_at;
  END IF;

  INSERT INTO public.payment_decisions
    (payment_id, organization_id, actor_user_id, decision, amount_pkr, plan, reason, created_at)
  VALUES
    (payment_row.id, payment_row.organization_id, actor_id, decision_value,
     payment_row.amount_pkr, payment_row.plan, NULLIF(LEFT(COALESCE(reason_value,''),500),''),
     decision_time);

  RETURN QUERY SELECT payment_row.id, decision_value, payment_row.organization_id,
                      payment_row.plan, payment_row.amount_pkr, decision_time;
END;
$$;

CREATE OR REPLACE FUNCTION public.app_platform_payment_audit(actor_id text, target_payment_id text)
RETURNS TABLE (
  decision text, amount_pkr numeric, plan text, reason text,
  actor_user_id text, actor_name text, created_at timestamptz
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF actor_id IS DISTINCT FROM NULLIF(current_setting('app.user_id', true), '')
     OR NOT EXISTS (SELECT 1 FROM public.platform_admins pa WHERE pa.user_id = actor_id AND pa.enabled) THEN
    RAISE EXCEPTION 'platform admin required' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
    SELECT d.decision, d.amount_pkr, d.plan, d.reason, d.actor_user_id, u.name, d.created_at
      FROM public.payment_decisions d
      JOIN public.app_users u ON u.id = d.actor_user_id
     WHERE d.payment_id = target_payment_id
     ORDER BY d.created_at DESC;
END;
$$;

CREATE OR REPLACE FUNCTION public.app_platform_payment_screenshot(actor_id text, target_payment_id text)
RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE screenshot text;
BEGIN
  IF actor_id IS DISTINCT FROM NULLIF(current_setting('app.user_id', true), '')
     OR NOT EXISTS (SELECT 1 FROM public.platform_admins pa WHERE pa.user_id = actor_id AND pa.enabled) THEN
    RAISE EXCEPTION 'platform admin required' USING ERRCODE = '42501';
  END IF;
  SELECT p.screenshot_data INTO screenshot
    FROM public.payment_submissions p
   WHERE p.id = target_payment_id;
  RETURN screenshot;
END;
$$;
