-- =====================================================================
-- 1. Annuler une demande
--    * en attente : par l'employé, à tout moment
--    * congé approuvé : par l'employé tant qu'il n'a pas commencé (date de
--      début après aujourd'hui) ; par l'administration à tout moment.
--      Les jours décomptés sont rendus au solde de congés.
--    La demande reste dans l'historique avec le statut « annulée ».
-- 2. Pas de chevauchement : une demande de congé ou d'absence ne peut pas
--    recouvrir une autre demande en attente ou approuvée de la même
--    personne (deux demi-journées du même jour, matin + après-midi, restent
--    possibles).
-- =====================================================================

CREATE OR REPLACE FUNCTION public.annuler_demande(_demande_id UUID)
RETURNS SETOF public.demandes
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    d public.demandes;
    v_admin BOOLEAN := public.is_admin(auth.uid());
    v_today DATE := (now() AT TIME ZONE 'Africa/Tunis')::date;
BEGIN
    SELECT * INTO d FROM public.demandes WHERE id = _demande_id FOR UPDATE;
    IF d.id IS NULL THEN
        RAISE EXCEPTION 'Demande introuvable';
    END IF;
    IF NOT v_admin AND d.user_id IS DISTINCT FROM auth.uid() THEN
        RAISE EXCEPTION 'Vous ne pouvez annuler que vos propres demandes';
    END IF;

    IF d.statut::text = 'en_attente' THEN
        UPDATE public.demandes SET statut = 'annule', updated_at = now() WHERE id = d.id;

    ELSIF d.statut::text = 'approuve' THEN
        IF d.type::text NOT IN ('conge_annuel', 'absence_exceptionnelle') AND NOT v_admin THEN
            RAISE EXCEPTION 'Cette demande déjà approuvée ne peut être annulée que par l''administration';
        END IF;
        IF NOT v_admin AND d.date_debut <= v_today THEN
            RAISE EXCEPTION 'Ce congé a déjà commencé : adressez-vous à l''administration';
        END IF;

        UPDATE public.demandes SET statut = 'annule', updated_at = now() WHERE id = d.id;

        IF d.type::text = 'conge_annuel' AND COALESCE(d.jours_deduits, 0) > 0 THEN
            UPDATE public.solde_conges
            SET solde_actuel = solde_actuel + d.jours_deduits,
                historique = COALESCE(historique, '[]'::jsonb) || jsonb_build_object(
                    'date', now(),
                    'type', 'annulation',
                    'motif', 'Congé annulé : jours rendus',
                    'jours', d.jours_deduits,
                    'demande_id', d.id
                ),
                updated_at = now()
            WHERE user_id = d.user_id;
        END IF;

        IF d.demi_journee IS NOT NULL THEN
            PERFORM public._recalculer_jour(d.user_id, d.date_debut);
        END IF;
    ELSE
        RAISE EXCEPTION 'Cette demande est déjà refusée ou annulée';
    END IF;

    RETURN QUERY SELECT * FROM public.demandes WHERE id = d.id;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.annuler_demande(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.annuler_demande(UUID) TO authenticated;

-- Chevauchement ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.trg_demande_chevauchement()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE autre public.demandes;
BEGIN
    IF NEW.type::text NOT IN ('conge_annuel', 'absence_exceptionnelle') THEN
        RETURN NEW;
    END IF;
    SELECT * INTO autre
    FROM public.demandes o
    WHERE o.user_id = NEW.user_id
      AND o.id IS DISTINCT FROM NEW.id
      AND o.statut::text IN ('en_attente', 'approuve')
      AND o.type::text IN ('conge_annuel', 'absence_exceptionnelle')
      AND o.date_debut <= NEW.date_fin AND o.date_fin >= NEW.date_debut
      -- matin + après-midi du même jour : autorisé
      AND NOT (o.demi_journee IS NOT NULL AND NEW.demi_journee IS NOT NULL
               AND o.demi_journee <> NEW.demi_journee)
    LIMIT 1;
    IF autre.id IS NOT NULL THEN
        RAISE EXCEPTION 'Vous avez déjà une demande % du % au % (%)',
            CASE WHEN autre.type::text = 'conge_annuel' THEN 'de congé' ELSE 'd''absence' END,
            to_char(autre.date_debut, 'DD/MM/YYYY'), to_char(autre.date_fin, 'DD/MM/YYYY'),
            CASE WHEN autre.statut::text = 'approuve' THEN 'approuvée' ELSE 'en attente' END;
    END IF;
    RETURN NEW;
END;
$$;
-- « zz » : après trg_demandes_demi_journee, qui fixe la date de fin
DROP TRIGGER IF EXISTS trg_demandes_zz_chevauchement ON public.demandes;
CREATE TRIGGER trg_demandes_zz_chevauchement
    BEFORE INSERT OR UPDATE OF date_debut, date_fin, demi_journee, type ON public.demandes
    FOR EACH ROW EXECUTE FUNCTION public.trg_demande_chevauchement();
