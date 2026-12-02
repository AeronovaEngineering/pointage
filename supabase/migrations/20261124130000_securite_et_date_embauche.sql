-- Migration : correctifs de sécurité + date d'embauche dans la fiche de paie
-- Date : 2026-11-25
--
-- 1. Fiche de paie : la fonction DÉPLOYÉE generer_fiche_paie n'est PAS remplacée.
--    On corrige seulement, sur place, le comptage des absences avant la date
--    d'embauche (si le code attendu est trouvé ; sinon rien n'est modifié et
--    un message NOTICE l'indique).
-- 2. Sécurité (failles exploitables avec la clé publique + un compte employé) :
--    a) un employé pouvait modifier son propre salaire_base, date_embauche,
--       actif… via l'API (la policy UPDATE de profiles ne filtrait pas les colonnes) ;
--    b) un employé pouvait INSÉRER directement des pointages (n'importe quelle
--       date / heure, sans GPS) → fausses heures sup. ;
--    c) un employé pouvait créer une demande de congé directement "approuve".

-- =============================================================
-- 1. Absences avant la date d'embauche (patch sur place)
-- =============================================================
DO $$
DECLARE
    v_def TEXT;
    v_old TEXT := 'IF v_jour <= v_today THEN';
    v_new TEXT := 'IF v_jour <= v_today AND (v_date_embauche IS NULL OR v_jour >= v_date_embauche) THEN';
    v_oid OID;
BEGIN
    SELECT p.oid INTO v_oid FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'generer_fiche_paie' LIMIT 1;
    IF v_oid IS NULL THEN
        RAISE NOTICE 'generer_fiche_paie introuvable : rien modifié';
        RETURN;
    END IF;
    v_def := pg_get_functiondef(v_oid);
    IF position(v_new IN v_def) > 0 THEN
        RAISE NOTICE 'Date d''embauche : déjà corrigé';
    ELSIF (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) = 1
          AND position('v_date_embauche' IN v_def) > 0 THEN
        EXECUTE replace(v_def, v_old, v_new);
        RAISE NOTICE 'Date d''embauche : correctif appliqué à generer_fiche_paie';
    ELSE
        RAISE NOTICE 'Date d''embauche : code attendu non trouvé, generer_fiche_paie NON modifiée';
    END IF;
END;
$$;

-- =============================================================
-- 2a. Colonnes de profil réservées à l'admin
-- =============================================================
CREATE OR REPLACE FUNCTION public.trg_proteger_profil()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    k TEXT;
    v_old JSONB := to_jsonb(OLD);
    v_new JSONB := to_jsonb(NEW);
BEGIN
    -- service_role / postgres (auth.uid() NULL) et admins : pas de restriction
    IF auth.uid() IS NULL OR public.is_admin(auth.uid()) THEN
        RETURN NEW;
    END IF;
    FOREACH k IN ARRAY ARRAY[
        'id', 'email', 'salaire_base', 'date_embauche', 'date_fin_contrat', 'actif',
        'periode_essai', 'heures_jour', 'heures_semaine', 'heures_sup_mois',
        'heures_sup_total', 'jours_repos', 'taux_heure_sup'
    ] LOOP
        IF v_new ? k AND (v_new -> k) IS DISTINCT FROM (v_old -> k) THEN
            RAISE EXCEPTION 'Modification non autorisée du champ "%" (réservé à l''administrateur)', k
                USING ERRCODE = '42501';
        END IF;
    END LOOP;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_profiles_proteger ON public.profiles;
CREATE TRIGGER trg_profiles_proteger BEFORE UPDATE ON public.profiles
    FOR EACH ROW EXECUTE FUNCTION public.trg_proteger_profil();

-- WITH CHECK explicite : une ligne modifiée doit rester la sienne
DROP POLICY IF EXISTS "profiles_update_own_or_admin" ON public.profiles;
CREATE POLICY "profiles_update_own_or_admin" ON public.profiles FOR UPDATE TO authenticated
    USING (id = auth.uid() OR public.is_admin(auth.uid()))
    WITH CHECK (id = auth.uid() OR public.is_admin(auth.uid()));

-- =============================================================
-- 2b. Pointages : uniquement via pointer_action() (SECURITY DEFINER)
--     Le front n'insère jamais directement dans pointages.
-- =============================================================
DROP POLICY IF EXISTS "pointages_insert_own" ON public.pointages;
DROP POLICY IF EXISTS "pointages_admin_insert" ON public.pointages;
CREATE POLICY "pointages_admin_insert" ON public.pointages FOR INSERT TO authenticated
    WITH CHECK (public.is_admin(auth.uid()));

-- =============================================================
-- 2c. Demandes : un employé crée toujours une demande "en_attente"
-- =============================================================
CREATE OR REPLACE FUNCTION public.trg_demande_insert_securise()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
    IF auth.uid() IS NOT NULL AND NOT public.is_admin(auth.uid()) THEN
        NEW.statut := 'en_attente';
        NEW.commentaire_admin := NULL;
        NEW.jours_deduits := 0;
        IF NEW.date_fin < NEW.date_debut THEN
            RAISE EXCEPTION 'La date de fin doit être après la date de début';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_demandes_insert_securise ON public.demandes;
CREATE TRIGGER trg_demandes_insert_securise BEFORE INSERT ON public.demandes
    FOR EACH ROW EXECUTE FUNCTION public.trg_demande_insert_securise();
