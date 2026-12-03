-- =====================================================================
-- Annulation d'un congé / d'une absence approuvé(e) :
--   * pas encore commencé  → annulé, tous les jours rendus
--   * en cours             → arrêté à hier : seuls les jours restants
--                            (aujourd'hui compris) sont rendus ; les jours
--                            déjà pris restent comptés
--   * terminé              → refusé (« ce congé a déjà été pris »)
-- Valable pour l'employé (ses propres demandes) et pour l'administration.
-- =====================================================================
CREATE OR REPLACE FUNCTION public.annuler_demande(_demande_id UUID)
RETURNS SETOF public.demandes
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    d public.demandes;
    v_admin BOOLEAN := public.is_admin(auth.uid());
    v_today DATE := (now() AT TIME ZONE 'Africa/Tunis')::date;
    v_rendu NUMERIC := 0;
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
        RETURN QUERY SELECT * FROM public.demandes WHERE id = d.id;
        RETURN;
    END IF;

    IF d.statut::text <> 'approuve' THEN
        RAISE EXCEPTION 'Cette demande est déjà refusée ou annulée';
    END IF;
    IF d.type::text NOT IN ('conge_annuel', 'absence_exceptionnelle') AND NOT v_admin THEN
        RAISE EXCEPTION 'Cette demande déjà approuvée ne peut être annulée que par l''administration';
    END IF;
    IF d.type::text IN ('conge_annuel', 'absence_exceptionnelle') AND d.date_fin < v_today THEN
        RAISE EXCEPTION 'Ce congé a déjà été pris : il ne peut plus être annulé';
    END IF;

    IF d.type::text IN ('conge_annuel', 'absence_exceptionnelle') AND d.date_debut < v_today THEN
        -- En cours : on arrête la période à hier
        IF d.type::text = 'conge_annuel' THEN
            v_rendu := LEAST(COALESCE(d.jours_deduits, 0), (d.date_fin - v_today) + 1);
        END IF;
        UPDATE public.demandes
        SET date_fin = v_today - 1,
            jours_deduits = GREATEST(COALESCE(jours_deduits, 0) - v_rendu, 0),
            commentaire_admin = trim(coalesce(commentaire_admin, '') || ' [Écourté le '
                || to_char(v_today, 'DD/MM/YYYY') || ', fin prévue le ' || to_char(d.date_fin, 'DD/MM/YYYY') || ']'),
            updated_at = now()
        WHERE id = d.id;
    ELSE
        -- Pas encore commencé (ou autre demande, par l'administration) : annulation complète
        IF d.type::text = 'conge_annuel' THEN
            v_rendu := COALESCE(d.jours_deduits, 0);
        END IF;
        UPDATE public.demandes SET statut = 'annule', updated_at = now() WHERE id = d.id;
        IF d.demi_journee IS NOT NULL THEN
            PERFORM public._recalculer_jour(d.user_id, d.date_debut);
        END IF;
    END IF;

    IF v_rendu > 0 THEN
        UPDATE public.solde_conges
        SET solde_actuel = solde_actuel + v_rendu,
            historique = COALESCE(historique, '[]'::jsonb) || jsonb_build_object(
                'date', now(),
                'type', 'annulation',
                'motif', CASE WHEN d.date_debut < v_today THEN 'Congé écourté : jours restants rendus'
                              ELSE 'Congé annulé : jours rendus' END,
                'jours', v_rendu,
                'demande_id', d.id
            ),
            updated_at = now()
        WHERE user_id = d.user_id;
    END IF;

    RETURN QUERY SELECT * FROM public.demandes WHERE id = d.id;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.annuler_demande(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.annuler_demande(UUID) TO authenticated;
