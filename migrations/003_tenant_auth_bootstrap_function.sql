-- Bootstrap-only login lookup for databases with membership RLS enabled.
-- This function intentionally reads a maximum of two memberships so the
-- application can reject ambiguous multi-workspace usernames.
CREATE OR REPLACE FUNCTION app_find_login_memberships(target_username text)
RETURNS TABLE (
  id text,
  name text,
  username text,
  password_hash text,
  active boolean,
  organization_id uuid,
  organization_name text,
  role text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT u.id, u.name, u.username, u.password_hash, u.active,
         o.id AS organization_id, o.name AS organization_name, m.role
    FROM public.app_users u
    JOIN public.organization_memberships m ON m.user_id = u.id
    JOIN public.organizations o ON o.id = m.organization_id
   WHERE LOWER(u.username) = LOWER(target_username)
     AND u.active = TRUE
   ORDER BY m.created_at ASC
   LIMIT 2
$$;
