-- =============================================================
-- Avatars 3D (créés avec Avaturn, intégré gratuitement dans « Mon avatar »)
--   avatars_profil : l'avatar de chaque personne (config JSON : chemin du
--   fichier .glb, identifiants Avaturn…), affiché ou non (choix de la
--   personne), et « autorise » que seul l'admin peut changer.
-- Date : 2026-11-26
-- =============================================================

CREATE TABLE IF NOT EXISTS public.avatars_profil (
    user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    config JSONB NOT NULL DEFAULT '{}'::jsonb,
    actif BOOLEAN NOT NULL DEFAULT true,       -- choix de la personne
    autorise BOOLEAN NOT NULL DEFAULT true,    -- décision de l'admin
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT avatars_profil_config_objet CHECK (jsonb_typeof(config) = 'object'),
    CONSTRAINT avatars_profil_config_taille CHECK (pg_column_size(config) < 4000)
);
ALTER TABLE public.avatars_profil ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE ON public.avatars_profil TO authenticated;
GRANT ALL ON public.avatars_profil TO service_role;

DROP POLICY IF EXISTS "avatars_profil_lecture" ON public.avatars_profil;
CREATE POLICY "avatars_profil_lecture" ON public.avatars_profil FOR SELECT TO authenticated
    USING (user_id = auth.uid() OR public.is_admin(auth.uid()));
DROP POLICY IF EXISTS "avatars_profil_ajout" ON public.avatars_profil;
CREATE POLICY "avatars_profil_ajout" ON public.avatars_profil FOR INSERT TO authenticated
    WITH CHECK (user_id = auth.uid() OR public.is_admin(auth.uid()));
DROP POLICY IF EXISTS "avatars_profil_maj" ON public.avatars_profil;
CREATE POLICY "avatars_profil_maj" ON public.avatars_profil FOR UPDATE TO authenticated
    USING (user_id = auth.uid() OR public.is_admin(auth.uid()))
    WITH CHECK (user_id = auth.uid() OR public.is_admin(auth.uid()));

-- Seul l'admin change « autorise » (une personne ne peut pas se réactiver).
CREATE OR REPLACE FUNCTION public.trg_avatars_profil_controle()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
    IF auth.uid() IS NOT NULL AND NOT public.is_admin(auth.uid()) THEN
        IF (TG_OP = 'INSERT' AND NEW.autorise IS DISTINCT FROM true)
           OR (TG_OP = 'UPDATE' AND NEW.autorise IS DISTINCT FROM OLD.autorise) THEN
            RAISE EXCEPTION 'Seul l''administrateur peut désactiver un avatar';
        END IF;
        IF TG_OP = 'UPDATE' AND NEW.user_id IS DISTINCT FROM OLD.user_id THEN
            RAISE EXCEPTION 'Modification non autorisée';
        END IF;
        -- La personne ne change que son style ; le fichier est posé par l'admin.
        IF (TG_OP = 'INSERT' AND (NEW.config - 'style') <> '{}'::jsonb)
           OR (TG_OP = 'UPDATE' AND (NEW.config - 'style') IS DISTINCT FROM (OLD.config - 'style')) THEN
            RAISE EXCEPTION 'Seul l''administrateur peut changer le fichier de l''avatar';
        END IF;
    END IF;
    NEW.updated_at := now();
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_avatars_profil_controle ON public.avatars_profil;
CREATE TRIGGER trg_avatars_profil_controle BEFORE INSERT OR UPDATE ON public.avatars_profil
    FOR EACH ROW EXECUTE FUNCTION public.trg_avatars_profil_controle();

-- Fichiers 3D des avatars (export Avaturn), privés : dossier = id de la personne.
-- Seul l'admin crée / remplace les avatars (avec l'accord des personnes) ;
-- chacun peut lire le sien, l'admin lit tout.
INSERT INTO storage.buckets (id, name, public)
VALUES ('avatars-3d', 'avatars-3d', false)
ON CONFLICT (id) DO NOTHING;

DROP POLICY IF EXISTS "avatars3d_lecture" ON storage.objects;
CREATE POLICY "avatars3d_lecture" ON storage.objects FOR SELECT TO authenticated
    USING (bucket_id = 'avatars-3d'
           AND (auth.uid()::text = (storage.foldername(name))[1] OR public.is_admin(auth.uid())));
DROP POLICY IF EXISTS "avatars3d_depot" ON storage.objects;
CREATE POLICY "avatars3d_depot" ON storage.objects FOR INSERT TO authenticated
    WITH CHECK (bucket_id = 'avatars-3d' AND public.is_admin(auth.uid())
                AND lower(name) LIKE '%.glb');
DROP POLICY IF EXISTS "avatars3d_maj" ON storage.objects;
CREATE POLICY "avatars3d_maj" ON storage.objects FOR UPDATE TO authenticated
    USING (bucket_id = 'avatars-3d' AND public.is_admin(auth.uid()));
DROP POLICY IF EXISTS "avatars3d_suppr" ON storage.objects;
CREATE POLICY "avatars3d_suppr" ON storage.objects FOR DELETE TO authenticated
    USING (bucket_id = 'avatars-3d' AND public.is_admin(auth.uid()));
