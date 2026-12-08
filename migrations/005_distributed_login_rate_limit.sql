-- Shared PostgreSQL-backed login throttling for horizontally scaled/serverless instances.
CREATE TABLE IF NOT EXISTS public.login_rate_limits (
  rate_key TEXT PRIMARY KEY CHECK (length(rate_key) = 64),
  window_started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS login_rate_limits_updated_idx ON public.login_rate_limits (updated_at);

CREATE OR REPLACE FUNCTION public.app_consume_login_attempt(target_key text, window_seconds integer, max_attempts integer)
RETURNS TABLE (attempts integer, reset_at timestamptz, allowed boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF target_key !~ '^[a-f0-9]{64}$' OR window_seconds < 60 OR window_seconds > 86400
     OR max_attempts < 1 OR max_attempts > 100 THEN
    RAISE EXCEPTION 'invalid rate limit parameters' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
  INSERT INTO public.login_rate_limits AS current_limit
    (rate_key, window_started_at, attempts, updated_at)
  VALUES (target_key, NOW(), 1, NOW())
  ON CONFLICT (rate_key) DO UPDATE
    SET window_started_at = CASE
          WHEN current_limit.window_started_at <= NOW() - make_interval(secs => window_seconds) THEN NOW()
          ELSE current_limit.window_started_at END,
        attempts = CASE
          WHEN current_limit.window_started_at <= NOW() - make_interval(secs => window_seconds) THEN 1
          ELSE current_limit.attempts + 1 END,
        updated_at = NOW()
  RETURNING current_limit.attempts,
            current_limit.window_started_at + make_interval(secs => window_seconds),
            current_limit.attempts <= max_attempts;
END;
$$;

CREATE OR REPLACE FUNCTION public.app_clear_login_attempts(target_key text)
RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  DELETE FROM public.login_rate_limits WHERE rate_key = target_key
$$;
