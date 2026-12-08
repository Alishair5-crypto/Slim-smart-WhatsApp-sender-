-- Add durable modification timestamps to tenant business records.
-- Additive only; backfill from existing creation timestamps where possible.
CREATE OR REPLACE FUNCTION public.app_touch_updated_at()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$;

ALTER TABLE public.app_users ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ;
ALTER TABLE public.contacts ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ;
ALTER TABLE public.message_templates ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ;
ALTER TABLE public.messages ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ;
ALTER TABLE public.payment_submissions ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ;

UPDATE public.app_users SET updated_at=COALESCE(updated_at,created_at,NOW()) WHERE updated_at IS NULL;
UPDATE public.contacts SET updated_at=COALESCE(updated_at,created_at,NOW()) WHERE updated_at IS NULL;
UPDATE public.message_templates SET updated_at=COALESCE(updated_at,created_at,NOW()) WHERE updated_at IS NULL;
UPDATE public.messages SET updated_at=COALESCE(updated_at,confirmed_at,created_at,NOW()) WHERE updated_at IS NULL;
UPDATE public.payment_submissions SET updated_at=COALESCE(updated_at,approved_at,created_at,NOW()) WHERE updated_at IS NULL;

ALTER TABLE public.app_users ALTER COLUMN updated_at SET DEFAULT NOW(), ALTER COLUMN updated_at SET NOT NULL;
ALTER TABLE public.contacts ALTER COLUMN updated_at SET DEFAULT NOW(), ALTER COLUMN updated_at SET NOT NULL;
ALTER TABLE public.message_templates ALTER COLUMN updated_at SET DEFAULT NOW(), ALTER COLUMN updated_at SET NOT NULL;
ALTER TABLE public.messages ALTER COLUMN updated_at SET DEFAULT NOW(), ALTER COLUMN updated_at SET NOT NULL;
ALTER TABLE public.payment_submissions ALTER COLUMN updated_at SET DEFAULT NOW(), ALTER COLUMN updated_at SET NOT NULL;

DROP TRIGGER IF EXISTS app_users_touch_updated_at ON public.app_users;
CREATE TRIGGER app_users_touch_updated_at BEFORE UPDATE ON public.app_users FOR EACH ROW EXECUTE FUNCTION public.app_touch_updated_at();
DROP TRIGGER IF EXISTS contacts_touch_updated_at ON public.contacts;
CREATE TRIGGER contacts_touch_updated_at BEFORE UPDATE ON public.contacts FOR EACH ROW EXECUTE FUNCTION public.app_touch_updated_at();
DROP TRIGGER IF EXISTS templates_touch_updated_at ON public.message_templates;
CREATE TRIGGER templates_touch_updated_at BEFORE UPDATE ON public.message_templates FOR EACH ROW EXECUTE FUNCTION public.app_touch_updated_at();
DROP TRIGGER IF EXISTS messages_touch_updated_at ON public.messages;
CREATE TRIGGER messages_touch_updated_at BEFORE UPDATE ON public.messages FOR EACH ROW EXECUTE FUNCTION public.app_touch_updated_at();
DROP TRIGGER IF EXISTS payments_touch_updated_at ON public.payment_submissions;
CREATE TRIGGER payments_touch_updated_at BEFORE UPDATE ON public.payment_submissions FOR EACH ROW EXECUTE FUNCTION public.app_touch_updated_at();
