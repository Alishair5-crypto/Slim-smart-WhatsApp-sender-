-- Enable database-enforced tenant isolation.
-- Every application query against tenant tables must run inside withOrganizationTransaction().
CREATE OR REPLACE FUNCTION app_current_org_id() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT NULLIF(current_setting('app.organization_id', true), '')::uuid
$$;

CREATE OR REPLACE FUNCTION app_is_org_member(target_org uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.organization_memberships m
    WHERE m.organization_id = target_org
      AND m.user_id = NULLIF(current_setting('app.user_id', true), '')
  )
$$;

ALTER TABLE organization_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE organization_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE organization_memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE contacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE message_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_submissions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS organization_settings_isolation ON organization_settings;
CREATE POLICY organization_settings_isolation ON organization_settings
  USING (organization_id = app_current_org_id() AND app_is_org_member(organization_id))
  WITH CHECK (organization_id = app_current_org_id() AND app_is_org_member(organization_id));

DROP POLICY IF EXISTS organization_subscriptions_isolation ON organization_subscriptions;
CREATE POLICY organization_subscriptions_isolation ON organization_subscriptions
  USING (organization_id = app_current_org_id() AND app_is_org_member(organization_id))
  WITH CHECK (organization_id = app_current_org_id() AND app_is_org_member(organization_id));

DROP POLICY IF EXISTS organization_memberships_isolation ON organization_memberships;
CREATE POLICY organization_memberships_isolation ON organization_memberships
  USING (organization_id = app_current_org_id() AND app_is_org_member(organization_id))
  WITH CHECK (organization_id = app_current_org_id() AND app_is_org_member(organization_id));

DROP POLICY IF EXISTS contacts_isolation ON contacts;
CREATE POLICY contacts_isolation ON contacts
  USING (organization_id = app_current_org_id() AND app_is_org_member(organization_id))
  WITH CHECK (organization_id = app_current_org_id() AND app_is_org_member(organization_id));

DROP POLICY IF EXISTS message_templates_isolation ON message_templates;
CREATE POLICY message_templates_isolation ON message_templates
  USING (organization_id = app_current_org_id() AND app_is_org_member(organization_id))
  WITH CHECK (organization_id = app_current_org_id() AND app_is_org_member(organization_id));

DROP POLICY IF EXISTS messages_isolation ON messages;
CREATE POLICY messages_isolation ON messages
  USING (organization_id = app_current_org_id() AND app_is_org_member(organization_id))
  WITH CHECK (organization_id = app_current_org_id() AND app_is_org_member(organization_id));

DROP POLICY IF EXISTS payment_submissions_isolation ON payment_submissions;
CREATE POLICY payment_submissions_isolation ON payment_submissions
  USING (organization_id = app_current_org_id() AND app_is_org_member(organization_id))
  WITH CHECK (organization_id = app_current_org_id() AND app_is_org_member(organization_id));
