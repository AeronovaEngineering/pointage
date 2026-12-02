-- Migration : notifications V2 (catégories, appareils, préférences, envoi)
-- Date : 2026-11-26
--
-- 1. Chaque notification reçoit une catégorie (demande, réponse, prime, paie,
--    absence, autre), déduite du titre à l'insertion. Les liens cassés
--    '/employe/demandes' sont corrigés en '/mes-demandes'.
-- 2. appareils_notifications : téléphones / ordinateurs inscrits aux
--    notifications push (un par navigateur).
-- 3. preferences_notifications : pour chaque personne et chaque catégorie,
--    les canaux voulus (push, WhatsApp, SMS). Sans ligne : push oui, le reste non.
-- 4. Après chaque notification, la base appelle la fonction /api/notify du site
--    (si pg_net est activé et l'adresse renseignée) qui envoie push / WhatsApp / SMS.
--    Réglage : UPDATE parametres_notifications SET url = 'https://…/api/notify', secret = '…';

-- =============================================================
-- 1. Catégories
-- =============================================================
ALTER TABLE public.notifications ADD COLUMN IF NOT EXISTS categorie TEXT;

CREATE OR REPLACE FUNCTION public.categorie_notification(_titre TEXT, _lien TEXT)
RETURNS TEXT LANGUAGE sql IMMUTABLE
AS $$
    SELECT CASE
        WHEN _titre ILIKE 'Nouvelle demande%' OR _titre ILIKE 'Nouveau justificatif%' THEN 'demande'
        WHEN _titre ILIKE '%approuv%' OR _titre ILIKE '%refus%' OR _titre ILIKE 'Justificatif%' THEN 'reponse'
        WHEN _titre ILIKE '%prime%' THEN 'prime'
        WHEN _titre ILIKE '%fiche de paie%' OR _titre ILIKE '%bilan%' THEN 'paie'
        WHEN _titre ILIKE '%absen%' OR _titre ILIKE '%retard%' OR _titre ILIKE '%pointage%' THEN 'presence'
        ELSE 'autre'
    END
$$;

CREATE OR REPLACE FUNCTION public.trg_notification_normaliser()
RETURNS trigger LANGUAGE plpgsql
AS $$
BEGIN
    IF NEW.lien IN ('/employe/demandes', '/employe/demandes/') THEN
        NEW.lien := '/mes-demandes';
    END IF;
    IF NEW.categorie IS NULL THEN
        NEW.categorie := public.categorie_notification(NEW.titre, NEW.lien);
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_notifications_normaliser ON public.notifications;
CREATE TRIGGER trg_notifications_normaliser BEFORE INSERT ON public.notifications
    FOR EACH ROW EXECUTE FUNCTION public.trg_notification_normaliser();

UPDATE public.notifications SET lien = '/mes-demandes' WHERE lien IN ('/employe/demandes', '/employe/demandes/');
UPDATE public.notifications SET categorie = public.categorie_notification(titre, lien) WHERE categorie IS NULL;

-- =============================================================
-- 2. Appareils inscrits aux notifications push
-- =============================================================
CREATE TABLE IF NOT EXISTS public.appareils_notifications (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    endpoint TEXT NOT NULL UNIQUE,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    libelle TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    dernier_envoi TIMESTAMPTZ
);
ALTER TABLE public.appareils_notifications ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.appareils_notifications TO authenticated;
GRANT ALL ON public.appareils_notifications TO service_role;
DROP POLICY IF EXISTS "appareils_own" ON public.appareils_notifications;
CREATE POLICY "appareils_own" ON public.appareils_notifications FOR ALL TO authenticated
    USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());

-- =============================================================
-- 3. Préférences par catégorie
-- =============================================================
CREATE TABLE IF NOT EXISTS public.preferences_notifications (
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    categorie TEXT NOT NULL,
    push BOOLEAN NOT NULL DEFAULT true,
    whatsapp BOOLEAN NOT NULL DEFAULT false,
    sms BOOLEAN NOT NULL DEFAULT false,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, categorie)
);
ALTER TABLE public.preferences_notifications ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.preferences_notifications TO authenticated;
GRANT ALL ON public.preferences_notifications TO service_role;
DROP POLICY IF EXISTS "preferences_own" ON public.preferences_notifications;
CREATE POLICY "preferences_own" ON public.preferences_notifications FOR ALL TO authenticated
    USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());

-- =============================================================
-- 4. Envoi : appel de /api/notify après chaque notification
-- =============================================================
CREATE TABLE IF NOT EXISTS public.parametres_notifications (
    id INT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    url TEXT,
    secret TEXT
);
INSERT INTO public.parametres_notifications (id) VALUES (1) ON CONFLICT DO NOTHING;
ALTER TABLE public.parametres_notifications ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.parametres_notifications FROM anon, authenticated;
GRANT ALL ON public.parametres_notifications TO service_role;

CREATE OR REPLACE FUNCTION public.trg_notification_envoyer()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    p public.parametres_notifications;
BEGIN
    SELECT * INTO p FROM public.parametres_notifications WHERE id = 1;
    IF p.url IS NULL OR p.url = '' THEN
        RETURN NEW;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_net') THEN
        RETURN NEW;
    END IF;
    -- Appel asynchrone : n'allonge pas la transaction et n'échoue jamais l'insertion
    BEGIN
        EXECUTE 'SELECT net.http_post(url := $1, body := $2, headers := $3)'
        USING p.url,
              jsonb_build_object('notification_id', NEW.id),
              jsonb_build_object('Content-Type', 'application/json', 'x-notify-secret', COALESCE(p.secret, ''));
    EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'Envoi notification % : %', NEW.id, SQLERRM;
    END;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_notifications_envoyer ON public.notifications;
CREATE TRIGGER trg_notifications_envoyer AFTER INSERT ON public.notifications
    FOR EACH ROW EXECUTE FUNCTION public.trg_notification_envoyer();
