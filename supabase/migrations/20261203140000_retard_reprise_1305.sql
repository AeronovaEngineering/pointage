-- Matin en congé : l'arrivée de l'après-midi est « en retard » à partir de
-- 13:05:01 (tolérance 5 min). Les minutes de retard restent comptées depuis 13:00.
CREATE OR REPLACE FUNCTION public.trg_statut_retard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    v_debut TIME;
    v_tol INT;
    v_demi TEXT;
BEGIN
    IF NEW.statut::text NOT IN ('present', 'retard') OR NEW.heure_pointage IS NULL THEN
        RETURN NEW;
    END IF;
    IF extract(isodow FROM NEW.date) IN (6, 7)
       OR EXISTS (SELECT 1 FROM public.jours_feries f WHERE f.date = NEW.date) THEN
        NEW.statut := 'present'::public.pointage_statut;
        RETURN NEW;
    END IF;
    v_demi := public._demi_journee(NEW.user_id, NEW.date);
    IF v_demi IS NOT NULL THEN
        SELECT hd.debut INTO v_debut FROM public._horaire_demi(NEW.date, v_demi) hd;
        NEW.retard_minutes := GREATEST(0, floor(EXTRACT(EPOCH FROM (NEW.heure_pointage - v_debut)) / 60)::int);
    ELSE
        SELECT h.heure_debut INTO v_debut FROM public.horaire_du_jour(NEW.date) h;
    END IF;
    SELECT tolerance_retard_minutes INTO v_tol FROM public.parametres_bureau WHERE id = 1;
    v_debut := COALESCE(v_debut, TIME '08:00');
    v_tol := COALESCE(v_tol, 30);
    -- Reprise à 13:00 après un matin en congé : tolérance de 5 minutes
    IF v_demi = 'matin' THEN
        v_tol := 5;
    END IF;
    NEW.statut := CASE
        WHEN NEW.heure_pointage > v_debut + make_interval(mins => v_tol) THEN 'retard'
        ELSE 'present'
    END::public.pointage_statut;
    RETURN NEW;
END;
$$;

-- Journées déjà pointées avec un matin en congé : statut recalculé
UPDATE public.pointages p
SET statut = statut
WHERE p.heure_pointage IS NOT NULL
  AND p.statut::text IN ('present', 'retard')
  AND public._demi_journee(p.user_id, p.date) = 'matin';
