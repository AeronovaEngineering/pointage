-- =====================================================================
-- Retard : le statut « retard » (et donc le nombre de retards) ne compte
-- qu'à partir de 08:30:01 (début de journée + tolérance).
-- Les minutes de retard restent comptées depuis 08:00 (inchangé), et le
-- solde d'heures sup. n'est pas touché.
-- =====================================================================

ALTER TABLE public.parametres_bureau
    ADD COLUMN IF NOT EXISTS tolerance_retard_minutes INT NOT NULL DEFAULT 30;

CREATE OR REPLACE FUNCTION public.trg_statut_retard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    v_debut TIME;
    v_tol INT;
BEGIN
    IF NEW.statut::text NOT IN ('present', 'retard') OR NEW.heure_pointage IS NULL THEN
        RETURN NEW;
    END IF;
    -- Samedi, dimanche, férié : jamais en retard
    IF extract(isodow FROM NEW.date) IN (6, 7)
       OR EXISTS (SELECT 1 FROM public.jours_feries f WHERE f.date = NEW.date) THEN
        NEW.statut := 'present'::public.pointage_statut;
        RETURN NEW;
    END IF;
    SELECT h.heure_debut INTO v_debut FROM public.horaire_du_jour(NEW.date) h;
    SELECT tolerance_retard_minutes INTO v_tol FROM public.parametres_bureau WHERE id = 1;
    v_debut := COALESCE(v_debut, TIME '08:00');
    v_tol := COALESCE(v_tol, 30);
    NEW.statut := CASE
        WHEN NEW.heure_pointage > v_debut + make_interval(mins => v_tol) THEN 'retard'
        ELSE 'present'
    END::public.pointage_statut;
    RETURN NEW;
END;
$$;

-- « zz » : passe après trg_pointages_recalcul (ordre alphabétique des triggers)
DROP TRIGGER IF EXISTS trg_zz_statut_retard ON public.pointages;
CREATE TRIGGER trg_zz_statut_retard
    BEFORE INSERT OR UPDATE ON public.pointages
    FOR EACH ROW EXECUTE FUNCTION public.trg_statut_retard();

-- Tous les pointages existants : statut recalculé avec la tolérance
-- (aucune heure modifiée, aucun solde modifié).
-- (le trigger ci-dessus recalcule le statut de chaque ligne mise à jour)
UPDATE public.pointages
SET statut = statut
WHERE statut::text IN ('present', 'retard')
  AND heure_pointage IS NOT NULL;
