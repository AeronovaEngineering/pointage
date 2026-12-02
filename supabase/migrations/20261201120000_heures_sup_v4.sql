-- ====================================================================
-- RATTRAPAGE
-- La base en ligne a reçu une ancienne ébauche de 20261124120000
-- (bilans avec heures_125 / heures_150, fonctions différentes). On met la
-- base au niveau de la version finale de ce fichier avant d'appliquer la v4.
-- Rien n'est supprimé : les anciennes colonnes restent, en facultatif.
-- ====================================================================

ALTER TABLE IF EXISTS public.bilans_heures_sup
    ADD COLUMN IF NOT EXISTS salaire_base NUMERIC(10,2) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS taux_journalier NUMERIC(10,3) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS taux_heure_sup NUMERIC(10,3) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS jours_comptes INT NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS jours_sortie_supposee INT NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS heures NUMERIC(8,2) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS montant_heures_sup NUMERIC(12,3) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS jours_repos_travailles INT NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS montant_repos NUMERIC(12,3) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS lignes_manuelles JSONB NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN IF NOT EXISTS montant_lignes NUMERIC(12,3) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS montant_total NUMERIC(12,3) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS nb_anomalies INT NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS details JSONB NOT NULL DEFAULT '{}'::jsonb,
    ADD COLUMN IF NOT EXISTS commentaire_admin TEXT,
    ADD COLUMN IF NOT EXISTS date_paiement DATE,
    ADD COLUMN IF NOT EXISTS genere_par UUID,
    ADD COLUMN IF NOT EXISTS genere_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    ADD COLUMN IF NOT EXISTS valide_par UUID,
    ADD COLUMN IF NOT EXISTS valide_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();

-- Ancienne version du bilan (heures_125 / heures_150, taux_horaire…) : ces
-- colonnes ne sont plus utilisées ; on les rend facultatives (aucune donnée
-- supprimée) pour que les nouveaux bilans puissent s'enregistrer.
DO $$
DECLARE c RECORD;
BEGIN
  FOR c IN
    SELECT column_name FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'bilans_heures_sup'
      AND is_nullable = 'NO'
      AND column_name NOT IN ('id','user_id','annee','statut','periode_debut','periode_fin',
        'salaire_base','taux_journalier','taux_heure_sup','jours_comptes','jours_sortie_supposee',
        'heures','montant_heures_sup','jours_repos_travailles','montant_repos','lignes_manuelles',
        'montant_lignes','montant_total','nb_anomalies','details','genere_at','created_at','updated_at',
        'minutes_net','report_minutes','heures_repos','jours_a_verifier')
  LOOP
    EXECUTE format('ALTER TABLE public.bilans_heures_sup ALTER COLUMN %I DROP NOT NULL', c.column_name);
  END LOOP;
END $$;

-- Fonctions dont la forme a changé depuis l'ébauche
DROP FUNCTION IF EXISTS public.heures_sup_detail(UUID, DATE, DATE);
DROP FUNCTION IF EXISTS public._heures_sup_detail(UUID, DATE, DATE);
DROP FUNCTION IF EXISTS public.calc_bilan_jour_v2(DATE, TIME, TIME, TIME, TIME, BOOLEAN);

-- ---------- version finale de 20261124120000 (rejouée, sans risque) ----------
-- Migration : heures supplémentaires, jours de repos travaillés et primes
--             payés en FIN D'ANNÉE (bilan annuel séparé, côté admin uniquement)
-- Date : 2026-11-26 (révisée)
--
-- La fiche de paie mensuelle déployée n'est PAS modifiée par cette migration.
--
-- Règles (validées avec la direction les 24 et 25/11/2026) :
--   * Comptage à partir du 2026-08-01 (parametres_bureau.date_debut_heures_sup).
--   * Horaire normal 08:00 → 17:00, pause de référence 60 min.
--     Horaires spéciaux (table horaires_speciaux) : séance unique d'août 2026
--     08:00 → 14:00 sans pause ; réutilisable (Ramadan, été…).
--   * Bilan du jour inchangé : arrivée ancrée sur 08:00 (avance +, retard −),
--     sortie ancrée sur 17:00 (14:00 en séance unique). Le retard est donc
--     déjà compté dans le bilan du jour : AUCUNE déduction supplémentaire.
--   * Heures déjà enregistrées (pointages.temps_supplementaire) : reprises
--     telles quelles, jamais recalculées. Seuls les nouveaux jours (ou un jour
--     corrigé par l'admin) sont calculés avec la formule ci-dessous.
--   * Sortie non pointée : sortie supposée à l'heure normale, pause ignorée.
--   * Pause pointée : la partie non prise compte en heures sup.
--   * Pause non pointée : considérée comme prise, sauf si l'admin marque
--     le jour « pause non prise » (pointages.pause_non_prise) → + pause de réf.
--   * Arrondi des nouveaux jours : jusqu'à 20 min → 0, sinon quart d'heure le
--     plus proche (21–22 → ¼ h, 23–37 → ½ h, 38–52 → ¾ h, 53+ → 1 h). Jour négatif → 0.
--   * Paiement : 125 % pour toutes les heures (pas de palier à 50 %).
--     Taux = profiles.taux_heure_sup s'il est renseigné, sinon
--     salaire ÷ 30 ÷ heures par jour × 1,25.
--   * Le bilan annuel inclut aussi les week-ends / fériés travaillés
--     (payés double : 2 × salaire ÷ 30 chacun, réglable) et des lignes manuelles (ex. prime de
--     fin d'année). Les primes déjà enregistrées (déjà versées) ne sont PAS ajoutées.
--   * Conversions heures sup. → congé / prime supprimées.
--   * Tout est réservé à l'admin (rien de nouveau côté employé).

-- =============================================================
-- 1. Paramètres et colonnes
-- =============================================================
ALTER TABLE public.parametres_bureau
    ADD COLUMN IF NOT EXISTS date_debut_heures_sup DATE NOT NULL DEFAULT DATE '2026-08-01',
    ADD COLUMN IF NOT EXISTS heure_debut_journee TIME NOT NULL DEFAULT TIME '08:00',
    ADD COLUMN IF NOT EXISTS heure_fin_journee TIME NOT NULL DEFAULT TIME '17:00',
    ADD COLUMN IF NOT EXISTS pause_minutes INT NOT NULL DEFAULT 60,
    ADD COLUMN IF NOT EXISTS majoration_heures_sup NUMERIC(4,2) NOT NULL DEFAULT 1.25,
    -- Samedi / dimanche / férié travaillé : nombre de journées payées par jour (2 = double)
    ADD COLUMN IF NOT EXISTS coefficient_jour_repos NUMERIC(4,2) NOT NULL DEFAULT 2;

-- Taux d'une heure sup. propre à une personne (DT / heure). Vide = calcul
-- automatique : salaire ÷ 30 ÷ heures par jour × majoration (125 %).
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS taux_heure_sup NUMERIC(10,3);

-- Pause réellement non prise, marquée par l'admin quand elle n'est pas pointée
ALTER TABLE public.pointages
    ADD COLUMN IF NOT EXISTS pause_non_prise BOOLEAN NOT NULL DEFAULT false;

-- =============================================================
-- 2. Horaires spéciaux (séance unique, Ramadan, …)
-- =============================================================
CREATE TABLE IF NOT EXISTS public.horaires_speciaux (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    libelle TEXT NOT NULL,
    date_debut DATE NOT NULL,
    date_fin DATE NOT NULL,
    heure_debut TIME NOT NULL,
    heure_fin TIME NOT NULL,
    pause_minutes INT NOT NULL DEFAULT 0 CHECK (pause_minutes >= 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK (date_fin >= date_debut),
    CHECK (heure_fin > heure_debut)
);
ALTER TABLE public.horaires_speciaux ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.horaires_speciaux TO authenticated;
GRANT ALL ON public.horaires_speciaux TO service_role;
DROP POLICY IF EXISTS "horaires_speciaux_select" ON public.horaires_speciaux;
CREATE POLICY "horaires_speciaux_select" ON public.horaires_speciaux
    FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS "horaires_speciaux_admin" ON public.horaires_speciaux;
CREATE POLICY "horaires_speciaux_admin" ON public.horaires_speciaux
    FOR ALL TO authenticated USING (public.is_admin(auth.uid())) WITH CHECK (public.is_admin(auth.uid()));

INSERT INTO public.horaires_speciaux (libelle, date_debut, date_fin, heure_debut, heure_fin, pause_minutes)
SELECT 'Séance unique août 2026', DATE '2026-08-01', DATE '2026-08-31', TIME '08:00', TIME '14:00', 0
WHERE NOT EXISTS (SELECT 1 FROM public.horaires_speciaux WHERE date_debut = DATE '2026-08-01');

-- Horaire applicable à une date (le plus récent horaire spécial gagne)
CREATE OR REPLACE FUNCTION public.horaire_du_jour(_jour DATE)
RETURNS TABLE (heure_debut TIME, heure_fin TIME, pause_minutes INT, libelle TEXT)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
    SELECT x.hd, x.hf, x.pm, x.lib FROM (
        SELECT h.heure_debut AS hd, h.heure_fin AS hf, h.pause_minutes AS pm, h.libelle AS lib, 0 AS prio, h.created_at
        FROM public.horaires_speciaux h
        WHERE _jour BETWEEN h.date_debut AND h.date_fin
        UNION ALL
        SELECT p.heure_debut_journee, p.heure_fin_journee, p.pause_minutes, 'Horaire normal', 1, NULL
        FROM public.parametres_bureau p WHERE p.id = 1
        UNION ALL
        SELECT TIME '08:00', TIME '17:00', 60, 'Horaire normal', 2, NULL
    ) x
    ORDER BY x.prio, x.created_at DESC NULLS LAST
    LIMIT 1
$$;

REVOKE EXECUTE ON FUNCTION public.horaire_du_jour(DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.horaire_du_jour(DATE) TO authenticated;

-- Différence signée a - b en minutes (troncature comme l'ancien calcul)
CREATE OR REPLACE FUNCTION public.minutes_entre(_a TIME, _b TIME)
RETURNS INT LANGUAGE sql IMMUTABLE
AS $$ SELECT (EXTRACT(EPOCH FROM (_a - _b))::int / 60) $$;

-- =============================================================
-- 3a. Arrondi des minutes (règle validée le 26/11/2026)
--     Minutes au-delà des heures pleines : jusqu'à 20 → 0, sinon le quart
--     d'heure le plus proche : 21–22 → ¼ h, 23–37 → ½ h, 38–52 → ¾ h, 53+ → 1 h.
--     Journée négative → 0. (L'ancienne calc_temps_sup_depuis_bilan reste
--     inchangée pour les heures déjà enregistrées.)
-- =============================================================
CREATE OR REPLACE FUNCTION public.calc_temps_sup_v2(_bilan INT)
RETURNS NUMERIC LANGUAGE sql IMMUTABLE
AS $$
    SELECT CASE
        WHEN _bilan IS NULL OR _bilan <= 0 THEN 0
        ELSE (_bilan / 60)
             + CASE
                 WHEN _bilan % 60 <= 20 THEN 0
                 WHEN _bilan % 60 <= 22 THEN 0.25
                 WHEN _bilan % 60 <= 37 THEN 0.5
                 WHEN _bilan % 60 <= 52 THEN 0.75
                 ELSE 1
               END
    END::numeric
$$;

-- =============================================================
-- 3. Calcul journalier (une seule formule pour tout le système)
-- =============================================================
DROP FUNCTION IF EXISTS public.calc_bilan_jour_v2(DATE, TIME, TIME, TIME, TIME);
CREATE OR REPLACE FUNCTION public.calc_bilan_jour_v2(
    _jour DATE, _arrivee TIME, _debut_pause TIME, _fin_pause TIME, _sortie TIME,
    _pause_non_prise BOOLEAN DEFAULT false
)
RETURNS INT
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    h RECORD;
    v_arr INT;
    v_dep INT;
    v_pause INT := 0;
BEGIN
    IF _arrivee IS NULL THEN
        RETURN NULL;
    END IF;

    SELECT * INTO h FROM public.horaire_du_jour(_jour);

    -- Arrivée ancrée sur le début de journée : + si en avance, − si en retard
    v_arr := public.minutes_entre(h.heure_debut, _arrivee);

    -- Sortie non pointée : sortie supposée à l'heure normale, pause ignorée
    IF _sortie IS NULL THEN
        RETURN v_arr;
    END IF;

    v_dep := public.minutes_entre(_sortie, h.heure_fin);

    IF _debut_pause IS NOT NULL AND _fin_pause IS NOT NULL AND _fin_pause >= _debut_pause THEN
        v_pause := h.pause_minutes - public.minutes_entre(_fin_pause, _debut_pause);
    ELSIF _debut_pause IS NULL AND _fin_pause IS NULL AND COALESCE(_pause_non_prise, false) THEN
        v_pause := h.pause_minutes;  -- marquée « non prise » par l'admin
    END IF;
    -- Pause non pointée (non marquée) ou incomplète : considérée comme prise (0)

    RETURN v_arr + v_dep + v_pause;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.calc_bilan_jour_v2(DATE, TIME, TIME, TIME, TIME, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.calc_bilan_jour_v2(DATE, TIME, TIME, TIME, TIME, BOOLEAN) TO authenticated;

-- Le trigger existant utilise désormais la nouvelle formule
CREATE OR REPLACE FUNCTION public.trg_recalcul_pointage()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER SET search_path = public
AS $$
BEGIN
    IF NEW.heure_sortie IS NULL THEN
        RETURN NEW;
    END IF;

    IF TG_OP = 'UPDATE'
       AND NEW.date              IS NOT DISTINCT FROM OLD.date
       AND NEW.heure_pointage    IS NOT DISTINCT FROM OLD.heure_pointage
       AND NEW.heure_debut_pause IS NOT DISTINCT FROM OLD.heure_debut_pause
       AND NEW.heure_fin_pause   IS NOT DISTINCT FROM OLD.heure_fin_pause
       AND NEW.heure_sortie      IS NOT DISTINCT FROM OLD.heure_sortie
       AND NEW.pause_non_prise   IS NOT DISTINCT FROM OLD.pause_non_prise THEN
        RETURN NEW;
    END IF;

    NEW.bilan_jour_minutes := public.calc_bilan_jour_v2(
        NEW.date, NEW.heure_pointage, NEW.heure_debut_pause, NEW.heure_fin_pause, NEW.heure_sortie, NEW.pause_non_prise
    );
    NEW.temps_supplementaire := public.calc_temps_sup_v2(NEW.bilan_jour_minutes);
    RETURN NEW;
END;
$$;

-- recalculer_pointages : même signature, nouvelle formule
CREATE OR REPLACE FUNCTION public.recalculer_pointages(
    _user_id uuid DEFAULT NULL,
    _depuis date DEFAULT NULL,
    _jusqua date DEFAULT NULL,
    _appliquer boolean DEFAULT false
)
RETURNS TABLE (
    employe text, jour date, heure_arrivee time, debut_pause time, fin_pause time,
    heure_sortie time, bilan_avant integer, bilan_apres integer,
    temps_sup_avant numeric, temps_sup_apres numeric, applique boolean
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    IF auth.uid() IS NOT NULL AND NOT public.is_admin(auth.uid()) THEN
        RAISE EXCEPTION 'Accès admin requis';
    END IF;

    RETURN QUERY
    WITH calc AS (
        SELECT p.id, p.user_id AS uid, p.date AS d,
               p.heure_pointage AS h_arr, p.heure_debut_pause AS h_dp,
               p.heure_fin_pause AS h_fp, p.heure_sortie AS h_sortie,
               p.bilan_jour_minutes AS old_bilan, p.temps_supplementaire AS old_sup,
               public.calc_bilan_jour_v2(p.date, p.heure_pointage, p.heure_debut_pause,
                                         p.heure_fin_pause, p.heure_sortie, p.pause_non_prise) AS new_bilan
        FROM public.pointages p
        WHERE p.heure_sortie IS NOT NULL
          AND (_user_id IS NULL OR p.user_id = _user_id)
          AND (_depuis  IS NULL OR p.date >= _depuis)
          AND (_jusqua  IS NULL OR p.date <= _jusqua)
    ),
    calc2 AS (
        SELECT c.*, public.calc_temps_sup_v2(c.new_bilan) AS new_sup FROM calc c
    ),
    diff AS (
        SELECT * FROM calc2 c
        WHERE c.old_bilan IS DISTINCT FROM c.new_bilan OR c.old_sup IS DISTINCT FROM c.new_sup
    ),
    upd AS (
        UPDATE public.pointages p
        SET bilan_jour_minutes = d.new_bilan, temps_supplementaire = d.new_sup
        FROM diff d
        WHERE _appliquer AND p.id = d.id
        RETURNING p.id
    )
    SELECT trim(coalesce(pr.prenom, '') || ' ' || coalesce(pr.nom, '')),
           d.d, d.h_arr, d.h_dp, d.h_fp, d.h_sortie,
           d.old_bilan, d.new_bilan, d.old_sup, d.new_sup, _appliquer
    FROM diff d
    LEFT JOIN public.profiles pr ON pr.id = d.uid
    ORDER BY 1, 2;
END;
$$;

-- L'admin marque / démarque une pause non pointée comme « non prise »
CREATE OR REPLACE FUNCTION public.definir_pause_non_prise(_pointage_id UUID, _non_prise BOOLEAN)
RETURNS public.pointages
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE v_row public.pointages;
BEGIN
    IF NOT public.is_admin(auth.uid()) THEN RAISE EXCEPTION 'Accès admin requis'; END IF;
    UPDATE public.pointages SET pause_non_prise = COALESCE(_non_prise, false)
    WHERE id = _pointage_id
    RETURNING * INTO v_row;
    IF v_row.id IS NULL THEN RAISE EXCEPTION 'Pointage introuvable'; END IF;
    RETURN v_row;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.definir_pause_non_prise(UUID, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.definir_pause_non_prise(UUID, BOOLEAN) TO authenticated;

-- =============================================================
-- 4. Détail jour par jour (calculé depuis les heures brutes)
-- =============================================================
DROP FUNCTION IF EXISTS public._heures_sup_detail(UUID, DATE, DATE);
CREATE OR REPLACE FUNCTION public._heures_sup_detail(_user_id UUID, _debut DATE, _fin DATE)
RETURNS TABLE (
    pointage_id UUID, jour DATE, semaine DATE, statut TEXT,
    arrivee TIME, debut_pause TIME, fin_pause TIME, sortie TIME,
    sortie_supposee BOOLEAN, pause_non_pointee BOOLEAN, pause_non_prise BOOLEAN,
    jour_repos BOOLEAN, horaire TEXT,
    bilan_minutes INT, heures_sup NUMERIC,
    retard_minutes INT
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
    WITH base AS (
        SELECT p.id, p.date, date_trunc('week', p.date)::date AS sem, p.statut::text AS st,
               p.heure_pointage, p.heure_debut_pause, p.heure_fin_pause, p.heure_sortie,
               p.pause_non_prise AS pnp,
               (EXTRACT(DOW FROM p.date) IN (0, 6) OR public.estJourFerie_sql(p.date)) AS repos,
               (SELECT h.libelle FROM public.horaire_du_jour(p.date) h) AS lib,
               CASE WHEN p.statut = 'retard' THEN COALESCE(p.retard_minutes, 0) ELSE 0 END AS ret,
               -- Heures déjà enregistrées : reprises telles quelles.
               -- Sortie non pointée : calculées avec sortie supposée à l'heure normale.
               CASE WHEN p.heure_sortie IS NOT NULL AND p.bilan_jour_minutes IS NOT NULL
                    THEN p.bilan_jour_minutes
                    ELSE public.calc_bilan_jour_v2(p.date, p.heure_pointage, p.heure_debut_pause,
                                                   p.heure_fin_pause, p.heure_sortie, p.pause_non_prise)
               END AS bilan,
               CASE WHEN p.heure_sortie IS NOT NULL THEN p.temps_supplementaire END AS hs_stocke
        FROM public.pointages p
        WHERE p.user_id = _user_id
          AND p.date BETWEEN _debut AND _fin
          AND p.heure_pointage IS NOT NULL
          AND p.statut IN ('present', 'retard')
          -- La journée en cours n'est comptée qu'une fois terminée
          AND (p.heure_sortie IS NOT NULL OR p.date < (now() AT TIME ZONE 'Africa/Tunis')::date)
    ),
    hs AS (
        SELECT b.*, COALESCE(b.hs_stocke, public.calc_temps_sup_v2(b.bilan)) AS h FROM base b
    )
    SELECT c.id, c.date, c.sem, c.st,
           c.heure_pointage, c.heure_debut_pause, c.heure_fin_pause, c.heure_sortie,
           (c.heure_sortie IS NULL),
           (c.heure_sortie IS NOT NULL AND c.heure_debut_pause IS NULL AND c.heure_fin_pause IS NULL),
           c.pnp, c.repos, c.lib, c.bilan, c.h,
           c.ret
    FROM hs c
    ORDER BY c.date
$$;
REVOKE EXECUTE ON FUNCTION public._heures_sup_detail(UUID, DATE, DATE) FROM PUBLIC, anon, authenticated;

DROP FUNCTION IF EXISTS public.heures_sup_detail(UUID, DATE, DATE);
CREATE OR REPLACE FUNCTION public.heures_sup_detail(_user_id UUID, _debut DATE, _fin DATE)
RETURNS TABLE (
    pointage_id UUID, jour DATE, semaine DATE, statut TEXT,
    arrivee TIME, debut_pause TIME, fin_pause TIME, sortie TIME,
    sortie_supposee BOOLEAN, pause_non_pointee BOOLEAN, pause_non_prise BOOLEAN,
    jour_repos BOOLEAN, horaire TEXT,
    bilan_minutes INT, heures_sup NUMERIC,
    retard_minutes INT
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
BEGIN
    IF NOT public.is_admin(auth.uid()) THEN
        RAISE EXCEPTION 'Accès admin requis';
    END IF;
    RETURN QUERY SELECT * FROM public._heures_sup_detail(_user_id, _debut, _fin);
END;
$$;
REVOKE EXECUTE ON FUNCTION public.heures_sup_detail(UUID, DATE, DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.heures_sup_detail(UUID, DATE, DATE) TO authenticated;

-- =============================================================
-- 5. Vérification des pointages (à lancer AVANT de compter)
-- =============================================================
DROP FUNCTION IF EXISTS public._verifier_pointages(DATE, DATE, UUID);
CREATE OR REPLACE FUNCTION public._verifier_pointages(_debut DATE, _fin DATE, _user_id UUID DEFAULT NULL)
RETURNS TABLE (user_id UUID, employe TEXT, jour DATE, gravite TEXT, code TEXT, message TEXT, pointage_id UUID)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    v_today DATE := (now() AT TIME ZONE 'Africa/Tunis')::date;
BEGIN

    RETURN QUERY
    WITH emp AS (
        SELECT pr.id, trim(coalesce(pr.prenom,'') || ' ' || coalesce(pr.nom,'')) AS nom,
               pr.date_embauche, pr.actif
        FROM public.profiles pr
        WHERE NOT public.is_admin(pr.id)
          AND (_user_id IS NULL OR pr.id = _user_id)
    ),
    pt AS (
        SELECT p.*, e.nom, e.date_embauche, h.heure_debut AS h_deb, h.heure_fin AS h_fin,
               h.pause_minutes AS h_pause, h.libelle AS h_lib
        FROM public.pointages p
        JOIN emp e ON e.id = p.user_id
        CROSS JOIN LATERAL public.horaire_du_jour(p.date) h
        WHERE p.date BETWEEN _debut AND LEAST(_fin, v_today)
    ),
    anomalies (a_uid, a_nom, a_jour, a_grav, a_code, a_msg, a_pid) AS (
        -- Erreurs : la journée ne peut pas être comptée correctement
        SELECT pt.user_id, pt.nom, pt.date, 'erreur', 'ARRIVEE_MANQUANTE',
               'Sortie ou pause pointée sans arrivée : journée non comptée.', pt.id
        FROM pt WHERE pt.heure_pointage IS NULL
          AND (pt.heure_sortie IS NOT NULL OR pt.heure_debut_pause IS NOT NULL)
        UNION ALL
        SELECT pt.user_id, pt.nom, pt.date, 'erreur', 'SORTIE_AVANT_ARRIVEE',
               'Sortie (' || to_char(pt.heure_sortie,'HH24:MI') || ') avant l''arrivée (' || to_char(pt.heure_pointage,'HH24:MI') || ').', pt.id
        FROM pt WHERE pt.heure_sortie IS NOT NULL AND pt.heure_pointage IS NOT NULL AND pt.heure_sortie < pt.heure_pointage
        UNION ALL
        SELECT pt.user_id, pt.nom, pt.date, 'erreur', 'PAUSE_INVERSEE',
               'Fin de pause avant le début de pause : pause normale supposée.', pt.id
        FROM pt WHERE pt.heure_debut_pause IS NOT NULL AND pt.heure_fin_pause IS NOT NULL AND pt.heure_fin_pause < pt.heure_debut_pause
        UNION ALL
        SELECT pt.user_id, pt.nom, pt.date, 'erreur', 'STATUT_SANS_HEURE',
               'Statut "' || pt.statut || '" mais aucune heure d''arrivée.', pt.id
        FROM pt WHERE pt.statut IN ('present','retard') AND pt.heure_pointage IS NULL AND pt.heure_sortie IS NULL
        -- Avertissements : comptés avec une hypothèse, à vérifier
        UNION ALL
        SELECT pt.user_id, pt.nom, pt.date, 'avertissement', 'SORTIE_MANQUANTE',
               'Sortie non pointée : sortie supposée à ' || to_char(pt.h_fin,'HH24:MI') || ', pause ignorée.', pt.id
        FROM pt WHERE pt.heure_pointage IS NOT NULL AND pt.heure_sortie IS NULL AND pt.date < v_today
          AND pt.statut IN ('present','retard')
        UNION ALL
        SELECT pt.user_id, pt.nom, pt.date, 'avertissement', 'PAUSE_INCOMPLETE',
               'Un seul pointage de pause : pause normale supposée.', pt.id
        FROM pt WHERE (pt.heure_debut_pause IS NULL) <> (pt.heure_fin_pause IS NULL)
        UNION ALL
        SELECT pt.user_id, pt.nom, pt.date, 'avertissement', 'PAUSE_HORS_JOURNEE',
               'Pause pointée en dehors des heures d''arrivée / sortie.', pt.id
        FROM pt WHERE pt.heure_debut_pause IS NOT NULL AND pt.heure_pointage IS NOT NULL
          AND (pt.heure_debut_pause < pt.heure_pointage
               OR (pt.heure_sortie IS NOT NULL AND pt.heure_fin_pause IS NOT NULL AND pt.heure_fin_pause > pt.heure_sortie))
        UNION ALL
        SELECT pt.user_id, pt.nom, pt.date, 'avertissement', 'JOURNEE_LONGUE',
               'Journée de ' || round(EXTRACT(EPOCH FROM (pt.heure_sortie - pt.heure_pointage))/3600.0, 1) || ' h : à confirmer.', pt.id
        FROM pt WHERE pt.heure_sortie IS NOT NULL AND pt.heure_pointage IS NOT NULL
          AND pt.heure_sortie - pt.heure_pointage > interval '13 hours'
        UNION ALL
        SELECT pt.user_id, pt.nom, pt.date, 'avertissement', 'HEURE_INHABITUELLE',
               'Heure inhabituelle (arrivée ' || coalesce(to_char(pt.heure_pointage,'HH24:MI'),'—') || ', sortie ' || coalesce(to_char(pt.heure_sortie,'HH24:MI'),'—') || ').', pt.id
        FROM pt WHERE pt.heure_pointage < TIME '05:00' OR pt.heure_sortie > TIME '22:00'
        UNION ALL
        SELECT pt.user_id, pt.nom, pt.date, 'avertissement', 'POINTAGE_PENDANT_CONGE',
               'Pointage un jour de congé approuvé.', pt.id
        FROM pt WHERE pt.heure_pointage IS NOT NULL AND EXISTS (
            SELECT 1 FROM public.demandes d WHERE d.user_id = pt.user_id AND d.type = 'conge_annuel'
              AND d.statut = 'approuve' AND pt.date BETWEEN d.date_debut AND d.date_fin)
        UNION ALL
        SELECT pt.user_id, pt.nom, pt.date, 'avertissement', 'AVANT_EMBAUCHE',
               'Pointage avant la date d''embauche (' || to_char(pt.date_embauche,'DD/MM/YYYY') || ').', pt.id
        FROM pt WHERE pt.date_embauche IS NOT NULL AND pt.date < pt.date_embauche
        UNION ALL
        SELECT pt.user_id, pt.nom, pt.date, 'avertissement', 'STATUT_INCOHERENT',
               'Statut "' || pt.statut || '" mais une arrivée est pointée.', pt.id
        FROM pt WHERE pt.statut IN ('absent','absent_justifie','conge') AND pt.heure_pointage IS NOT NULL
        -- Infos : comptées, pour information
        UNION ALL
        SELECT pt.user_id, pt.nom, pt.date, 'info', 'PAUSE_NON_POINTEE',
               'Pause non pointée : comptée comme prise. Marquez « pause non prise » si elle n''a pas été prise.', pt.id
        FROM pt WHERE pt.h_pause > 0 AND pt.heure_sortie IS NOT NULL AND pt.heure_pointage IS NOT NULL
          AND pt.heure_debut_pause IS NULL AND pt.heure_fin_pause IS NULL AND NOT pt.pause_non_prise
        UNION ALL
        SELECT pt.user_id, pt.nom, pt.date, 'info', 'PAUSE_NON_PRISE',
               'Pause marquée non prise par l''admin (+' || pt.h_pause || ' min).', pt.id
        FROM pt WHERE pt.h_pause > 0 AND pt.heure_sortie IS NOT NULL
          AND pt.heure_debut_pause IS NULL AND pt.heure_fin_pause IS NULL AND pt.pause_non_prise
        UNION ALL
        SELECT pt.user_id, pt.nom, pt.date, 'info', 'PAUSE_LONGUE',
               'Pause de ' || public.minutes_entre(pt.heure_fin_pause, pt.heure_debut_pause) || ' min (référence ' || pt.h_pause || ' min).', pt.id
        FROM pt WHERE pt.heure_debut_pause IS NOT NULL AND pt.heure_fin_pause >= pt.heure_debut_pause
          AND public.minutes_entre(pt.heure_fin_pause, pt.heure_debut_pause) > GREATEST(pt.h_pause * 2, 90)
        UNION ALL
        SELECT pt.user_id, pt.nom, pt.date, 'info', 'JOUR_REPOS_TRAVAILLE',
               'Travail un week-end ou jour férié (payé dans le bilan annuel).', pt.id
        FROM pt WHERE pt.heure_pointage IS NOT NULL
          AND (EXTRACT(DOW FROM pt.date) IN (0,6) OR public.estJourFerie_sql(pt.date))
        UNION ALL
        -- Jours ouvrés sans aucune ligne de pointage ni congé
        SELECT e.id, e.nom, g.d::date, 'info', 'JOUR_SANS_POINTAGE',
               'Aucun pointage ce jour ouvré (absence ?).', NULL::uuid
        FROM emp e
        CROSS JOIN generate_series(_debut, LEAST(_fin, v_today - 1), interval '1 day') g(d)
        WHERE e.actif
          AND public.estJourOuvre_sql(g.d::date)
          AND (e.date_embauche IS NULL OR g.d::date >= e.date_embauche)
          AND NOT EXISTS (SELECT 1 FROM public.pointages p WHERE p.user_id = e.id AND p.date = g.d::date)
          AND NOT EXISTS (SELECT 1 FROM public.demandes d WHERE d.user_id = e.id AND d.statut = 'approuve'
                            AND d.type = 'conge_annuel' AND g.d::date BETWEEN d.date_debut AND d.date_fin)
    )
    SELECT a.a_uid, a.a_nom, a.a_jour, a.a_grav, a.a_code, a.a_msg, a.a_pid FROM anomalies a
    ORDER BY CASE a.a_grav WHEN 'erreur' THEN 0 WHEN 'avertissement' THEN 1 ELSE 2 END, a.a_nom, a.a_jour;
END;
$$;
REVOKE EXECUTE ON FUNCTION public._verifier_pointages(DATE, DATE, UUID) FROM PUBLIC, anon, authenticated;

DROP FUNCTION IF EXISTS public.verifier_pointages(DATE, DATE, UUID);
CREATE OR REPLACE FUNCTION public.verifier_pointages(_debut DATE, _fin DATE, _user_id UUID DEFAULT NULL)
RETURNS TABLE (user_id UUID, employe TEXT, jour DATE, gravite TEXT, code TEXT, message TEXT, pointage_id UUID)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
BEGIN
    IF NOT public.is_admin(auth.uid()) THEN
        RAISE EXCEPTION 'Accès admin requis';
    END IF;
    RETURN QUERY SELECT * FROM public._verifier_pointages(_debut, _fin, _user_id);
END;
$$;
REVOKE EXECUTE ON FUNCTION public.verifier_pointages(DATE, DATE, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.verifier_pointages(DATE, DATE, UUID) TO authenticated;

-- =============================================================
-- 6. Calcul annuel (aperçu, n'écrit rien)
--    Heures : somme des journées (déjà arrondies, jamais négatives).
--    Paiement : heures × taux heure sup. Taux = profiles.taux_heure_sup s'il
--    est renseigné, sinon salaire ÷ 30 ÷ heures/jour × majoration (125 %).
--    + week-ends / fériés travaillés, payés double (2 × salaire ÷ 30, réglable).
--    Les primes enregistrées (déjà versées) ne sont PAS ajoutées.
-- =============================================================
CREATE OR REPLACE FUNCTION public._calculer_heures_sup_annuelles(_user_id UUID, _annee INT)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    v_today DATE := (now() AT TIME ZONE 'Africa/Tunis')::date;
    p RECORD;
    v_salaire NUMERIC;
    v_embauche DATE;
    v_override NUMERIC;
    v_debut DATE;
    v_fin DATE;
    v_hpj NUMERIC;
    v_maj NUMERIC;
    v_coef_repos NUMERIC;
    v_taux_j NUMERIC;
    v_taux_hs NUMERIC;
    v_heures NUMERIC := 0;
    v_jours INT := 0;
    v_supposes INT := 0;
    v_repos INT := 0;
    v_mois JSONB := '[]'::jsonb;
    v_deja_fiches NUMERIC := 0;
    v_anomalies INT := 0;
BEGIN
    SELECT * INTO p FROM public.parametres_bureau WHERE id = 1;
    SELECT salaire_base, date_embauche, taux_heure_sup INTO v_salaire, v_embauche, v_override
    FROM public.profiles WHERE id = _user_id;
    v_salaire := COALESCE(v_salaire, 0);

    v_debut := GREATEST(make_date(_annee, 1, 1), COALESCE(p.date_debut_heures_sup, DATE '2026-08-01'),
                        COALESCE(v_embauche, DATE '1900-01-01'));
    v_fin := LEAST(make_date(_annee, 12, 31), v_today);

    v_hpj := COALESCE(p.heures_par_jour, 8);
    v_maj := COALESCE(p.majoration_heures_sup, 1.25);
    v_coef_repos := COALESCE(p.coefficient_jour_repos, 2);
    v_taux_j := ROUND(v_salaire / 30, 3);
    v_taux_hs := COALESCE(v_override,
                          CASE WHEN v_hpj > 0 THEN ROUND(v_taux_j / v_hpj * v_maj, 3) ELSE 0 END);

    IF v_fin >= v_debut THEN
        SELECT COALESCE(jsonb_agg(jsonb_build_object(
                   'mois', m.mois, 'jours', m.jours, 'heures', m.heures, 'cumul', m.cumul,
                   'retard_minutes', m.retard, 'sorties_supposees', m.supposes, 'jours_repos', m.repos)
                   ORDER BY m.mois), '[]'::jsonb),
               COALESCE(SUM(m.heures), 0), COALESCE(SUM(m.jours), 0),
               COALESCE(SUM(m.supposes), 0), COALESCE(SUM(m.repos), 0)
        INTO v_mois, v_heures, v_jours, v_supposes, v_repos
        FROM (
            SELECT mo.mois,
                   COUNT(d.jour)::int AS jours,
                   COALESCE(SUM(d.heures_sup), 0) AS heures,
                   SUM(COALESCE(SUM(d.heures_sup), 0)) OVER (ORDER BY mo.mois) AS cumul,
                   COALESCE(SUM(d.retard_minutes), 0)::int AS retard,
                   COUNT(d.jour) FILTER (WHERE d.sortie_supposee)::int AS supposes,
                   COUNT(d.jour) FILTER (WHERE d.jour_repos)::int AS repos
            FROM generate_series(date_trunc('month', v_debut), date_trunc('month', v_fin), interval '1 month') mo(mois)
            LEFT JOIN public._heures_sup_detail(_user_id, v_debut, v_fin) d
                   ON date_trunc('month', d.jour) = mo.mois
            GROUP BY mo.mois
        ) m;

        -- Contrôle : montants d'heures sup. / repos déjà sur des fiches validées
        SELECT COALESCE(SUM((l->>'montant')::numeric), 0) INTO v_deja_fiches
        FROM public.fiches_paie f, jsonb_array_elements(f.details) l
        WHERE f.user_id = _user_id AND f.statut = 'validee'
          AND f.mois BETWEEN date_trunc('month', v_debut)::date AND v_fin
          AND (lower(l->>'label') LIKE '%heure%sup%' OR lower(l->>'label') LIKE '%repos travaill%');

        SELECT COUNT(*) INTO v_anomalies
        FROM public._verifier_pointages(v_debut, v_fin, _user_id) a
        WHERE a.gravite IN ('erreur', 'avertissement');
    END IF;

    RETURN jsonb_build_object(
        'user_id', _user_id,
        'annee', _annee,
        'periode_debut', v_debut,
        'periode_fin', v_fin,
        'salaire_base', v_salaire,
        'taux_journalier', v_taux_j,
        'taux_heure_sup', v_taux_hs,
        'taux_personnalise', v_override IS NOT NULL,
        'majoration', v_maj,
        'coefficient_repos', v_coef_repos,
        'jours_comptes', v_jours,
        'jours_sortie_supposee', v_supposes,
        'heures', ROUND(v_heures, 2),
        'montant_heures_sup', ROUND(v_heures * v_taux_hs, 3),
        'jours_repos_travailles', v_repos,
        'montant_repos', ROUND(v_repos * v_taux_j * v_coef_repos, 3),
        'montant_calcule', ROUND(v_heures * v_taux_hs + v_repos * v_taux_j * v_coef_repos, 3),
        'montant_deja_paye_fiches', ROUND(v_deja_fiches, 3),
        'nb_anomalies', v_anomalies,
        'par_mois', v_mois
    );
END;
$$;
REVOKE EXECUTE ON FUNCTION public._calculer_heures_sup_annuelles(UUID, INT) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.calculer_heures_sup_annuelles(_user_id UUID, _annee INT)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
BEGIN
    IF NOT public.is_admin(auth.uid()) THEN
        RAISE EXCEPTION 'Accès admin requis';
    END IF;
    RETURN public._calculer_heures_sup_annuelles(_user_id, _annee);
END;
$$;
REVOKE EXECUTE ON FUNCTION public.calculer_heures_sup_annuelles(UUID, INT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.calculer_heures_sup_annuelles(UUID, INT) TO authenticated;

-- get_solde_heures_sup : désormais = heures nettes cumulées de l'année en cours (admin)
CREATE OR REPLACE FUNCTION public.get_solde_heures_sup(_user_id UUID)
RETURNS NUMERIC
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
BEGIN
    IF NOT public.is_admin(auth.uid()) THEN
        RAISE EXCEPTION 'Accès admin requis';
    END IF;
    RETURN (public._calculer_heures_sup_annuelles(_user_id,
        EXTRACT(YEAR FROM (now() AT TIME ZONE 'Africa/Tunis'))::int) ->> 'heures')::numeric;
END;
$$;

-- =============================================================
-- 7. Bilans annuels (document de paiement séparé, admin uniquement)
-- =============================================================
CREATE TABLE IF NOT EXISTS public.bilans_heures_sup (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    annee INT NOT NULL,
    statut TEXT NOT NULL DEFAULT 'brouillon' CHECK (statut IN ('brouillon', 'validee')),
    periode_debut DATE NOT NULL,
    periode_fin DATE NOT NULL,
    salaire_base NUMERIC(10,2) NOT NULL DEFAULT 0,
    taux_journalier NUMERIC(10,3) NOT NULL DEFAULT 0,
    taux_heure_sup NUMERIC(10,3) NOT NULL DEFAULT 0,
    jours_comptes INT NOT NULL DEFAULT 0,
    jours_sortie_supposee INT NOT NULL DEFAULT 0,
    heures NUMERIC(8,2) NOT NULL DEFAULT 0,
    montant_heures_sup NUMERIC(12,3) NOT NULL DEFAULT 0,
    jours_repos_travailles INT NOT NULL DEFAULT 0,
    montant_repos NUMERIC(12,3) NOT NULL DEFAULT 0,
    -- Lignes ajoutées à la main par l'admin : [{"libelle": "...", "montant": 120}]
    lignes_manuelles JSONB NOT NULL DEFAULT '[]'::jsonb,
    montant_lignes NUMERIC(12,3) NOT NULL DEFAULT 0,
    montant_total NUMERIC(12,3) NOT NULL DEFAULT 0,
    nb_anomalies INT NOT NULL DEFAULT 0,
    details JSONB NOT NULL DEFAULT '{}'::jsonb,
    commentaire_admin TEXT,
    date_paiement DATE,
    genere_par UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    genere_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    valide_par UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    valide_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (user_id, annee)
);
ALTER TABLE public.bilans_heures_sup ENABLE ROW LEVEL SECURITY;
GRANT SELECT, UPDATE ON public.bilans_heures_sup TO authenticated;
GRANT ALL ON public.bilans_heures_sup TO service_role;
DROP POLICY IF EXISTS "bilans_hs_select" ON public.bilans_heures_sup;
DROP POLICY IF EXISTS "bilans_hs_admin_select" ON public.bilans_heures_sup;
CREATE POLICY "bilans_hs_admin_select" ON public.bilans_heures_sup FOR SELECT TO authenticated
    USING (public.is_admin(auth.uid()));
DROP POLICY IF EXISTS "bilans_hs_admin_update" ON public.bilans_heures_sup;
CREATE POLICY "bilans_hs_admin_update" ON public.bilans_heures_sup FOR UPDATE TO authenticated
    USING (public.is_admin(auth.uid())) WITH CHECK (public.is_admin(auth.uid()));
DROP TRIGGER IF EXISTS trg_bilans_hs_updated ON public.bilans_heures_sup;
CREATE TRIGGER trg_bilans_hs_updated BEFORE UPDATE ON public.bilans_heures_sup
    FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- Récapitulatif mensuel (une ligne par personne et par mois), tenu à jour
-- à chaque génération de bilan : pratique pour les rapports et exports.
CREATE TABLE IF NOT EXISTS public.heures_sup_mensuelles (
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    mois DATE NOT NULL,
    jours INT NOT NULL DEFAULT 0,
    heures NUMERIC(8,2) NOT NULL DEFAULT 0,
    jours_repos INT NOT NULL DEFAULT 0,
    sorties_supposees INT NOT NULL DEFAULT 0,
    retard_minutes INT NOT NULL DEFAULT 0,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, mois)
);
ALTER TABLE public.heures_sup_mensuelles ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON public.heures_sup_mensuelles TO authenticated;
GRANT ALL ON public.heures_sup_mensuelles TO service_role;
DROP POLICY IF EXISTS "hs_mensuelles_admin" ON public.heures_sup_mensuelles;
CREATE POLICY "hs_mensuelles_admin" ON public.heures_sup_mensuelles FOR SELECT TO authenticated
    USING (public.is_admin(auth.uid()));

CREATE OR REPLACE FUNCTION public._generer_bilan_heures_sup(_user_id UUID, _annee INT, _par UUID)
RETURNS public.bilans_heures_sup
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    c JSONB;
    v_row public.bilans_heures_sup;
BEGIN
    SELECT * INTO v_row FROM public.bilans_heures_sup WHERE user_id = _user_id AND annee = _annee;
    IF v_row.id IS NOT NULL AND v_row.statut = 'validee' THEN
        RETURN v_row; -- jamais modifié une fois validé
    END IF;

    c := public._calculer_heures_sup_annuelles(_user_id, _annee);

    INSERT INTO public.bilans_heures_sup AS b (
        user_id, annee, periode_debut, periode_fin, salaire_base, taux_journalier, taux_heure_sup,
        jours_comptes, jours_sortie_supposee, heures, montant_heures_sup,
        jours_repos_travailles, montant_repos, montant_total,
        nb_anomalies, details, genere_par, genere_at
    ) VALUES (
        _user_id, _annee, (c->>'periode_debut')::date, (c->>'periode_fin')::date,
        (c->>'salaire_base')::numeric, (c->>'taux_journalier')::numeric, (c->>'taux_heure_sup')::numeric,
        (c->>'jours_comptes')::int, (c->>'jours_sortie_supposee')::int,
        (c->>'heures')::numeric, (c->>'montant_heures_sup')::numeric,
        (c->>'jours_repos_travailles')::int, (c->>'montant_repos')::numeric,
        (c->>'montant_calcule')::numeric,
        (c->>'nb_anomalies')::int,
        jsonb_build_object('par_mois', c->'par_mois', 'majoration', c->'majoration',
                           'coefficient_repos', c->'coefficient_repos',
                           'taux_personnalise', c->'taux_personnalise',
                           'montant_deja_paye_fiches', c->'montant_deja_paye_fiches'),
        _par, now()
    )
    ON CONFLICT (user_id, annee) DO UPDATE SET
        periode_debut = EXCLUDED.periode_debut, periode_fin = EXCLUDED.periode_fin,
        salaire_base = EXCLUDED.salaire_base, taux_journalier = EXCLUDED.taux_journalier,
        taux_heure_sup = EXCLUDED.taux_heure_sup,
        jours_comptes = EXCLUDED.jours_comptes, jours_sortie_supposee = EXCLUDED.jours_sortie_supposee,
        heures = EXCLUDED.heures, montant_heures_sup = EXCLUDED.montant_heures_sup,
        jours_repos_travailles = EXCLUDED.jours_repos_travailles, montant_repos = EXCLUDED.montant_repos,
        -- les lignes manuelles sont conservées et restent dans le total
        montant_total = EXCLUDED.montant_total + b.montant_lignes,
        nb_anomalies = EXCLUDED.nb_anomalies,
        details = EXCLUDED.details, genere_par = EXCLUDED.genere_par, genere_at = now()
    WHERE b.statut = 'brouillon'
    RETURNING * INTO v_row;

    -- Récapitulatif mensuel
    INSERT INTO public.heures_sup_mensuelles AS h (user_id, mois, jours, heures, jours_repos, sorties_supposees, retard_minutes, updated_at)
    SELECT _user_id, (m->>'mois')::date, (m->>'jours')::int, (m->>'heures')::numeric,
           (m->>'jours_repos')::int, (m->>'sorties_supposees')::int, (m->>'retard_minutes')::int, now()
    FROM jsonb_array_elements(c->'par_mois') m
    ON CONFLICT (user_id, mois) DO UPDATE SET
        jours = EXCLUDED.jours, heures = EXCLUDED.heures, jours_repos = EXCLUDED.jours_repos,
        sorties_supposees = EXCLUDED.sorties_supposees, retard_minutes = EXCLUDED.retard_minutes,
        updated_at = now();

    RETURN v_row;
END;
$$;
REVOKE EXECUTE ON FUNCTION public._generer_bilan_heures_sup(UUID, INT, UUID) FROM PUBLIC, anon, authenticated;

-- Lignes manuelles (ex. « Prime de fin d'année ») sur un bilan brouillon
CREATE OR REPLACE FUNCTION public.definir_lignes_bilan(_bilan_id UUID, _lignes JSONB)
RETURNS public.bilans_heures_sup
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    v_row public.bilans_heures_sup;
    v_somme NUMERIC;
BEGIN
    IF NOT public.is_admin(auth.uid()) THEN RAISE EXCEPTION 'Accès admin requis'; END IF;
    IF jsonb_typeof(COALESCE(_lignes, '[]'::jsonb)) <> 'array' THEN RAISE EXCEPTION 'Format de lignes invalide'; END IF;
    SELECT COALESCE(SUM((l->>'montant')::numeric), 0) INTO v_somme FROM jsonb_array_elements(COALESCE(_lignes, '[]'::jsonb)) l;
    UPDATE public.bilans_heures_sup
    SET lignes_manuelles = COALESCE(_lignes, '[]'::jsonb),
        montant_lignes = ROUND(v_somme, 3),
        montant_total = ROUND(montant_heures_sup + montant_repos + v_somme, 3)
    WHERE id = _bilan_id AND statut = 'brouillon'
    RETURNING * INTO v_row;
    IF v_row.id IS NULL THEN RAISE EXCEPTION 'Bilan introuvable ou déjà validé'; END IF;
    RETURN v_row;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.definir_lignes_bilan(UUID, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.definir_lignes_bilan(UUID, JSONB) TO authenticated;

CREATE OR REPLACE FUNCTION public.generer_bilan_heures_sup(_user_id UUID, _annee INT)
RETURNS public.bilans_heures_sup
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE v_row public.bilans_heures_sup;
BEGIN
    IF NOT public.is_admin(auth.uid()) THEN RAISE EXCEPTION 'Accès admin requis'; END IF;
    SELECT * INTO v_row FROM public.bilans_heures_sup WHERE user_id = _user_id AND annee = _annee;
    IF v_row.statut = 'validee' THEN
        RAISE EXCEPTION 'Ce bilan est déjà validé. Dévalidez-le d''abord pour le recalculer.';
    END IF;
    RETURN public._generer_bilan_heures_sup(_user_id, _annee, auth.uid());
END;
$$;
REVOKE EXECUTE ON FUNCTION public.generer_bilan_heures_sup(UUID, INT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.generer_bilan_heures_sup(UUID, INT) TO authenticated;

-- Génère / rafraîchit les brouillons de tous les employés (non admins)
CREATE OR REPLACE FUNCTION public._generer_bilans_heures_sup_annee(_annee INT, _par UUID)
RETURNS SETOF public.bilans_heures_sup
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE r RECORD;
BEGIN
    FOR r IN
        SELECT pr.id FROM public.profiles pr
        WHERE NOT public.is_admin(pr.id)
          AND (pr.actif OR EXISTS (SELECT 1 FROM public.pointages p
                                   WHERE p.user_id = pr.id AND EXTRACT(YEAR FROM p.date) = _annee))
    LOOP
        RETURN NEXT public._generer_bilan_heures_sup(r.id, _annee, _par);
    END LOOP;
END;
$$;
REVOKE EXECUTE ON FUNCTION public._generer_bilans_heures_sup_annee(INT, UUID) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.generer_bilans_heures_sup_annee(_annee INT)
RETURNS SETOF public.bilans_heures_sup
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
    IF NOT public.is_admin(auth.uid()) THEN RAISE EXCEPTION 'Accès admin requis'; END IF;
    RETURN QUERY SELECT * FROM public._generer_bilans_heures_sup_annee(_annee, auth.uid());
END;
$$;
REVOKE EXECUTE ON FUNCTION public.generer_bilans_heures_sup_annee(INT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.generer_bilans_heures_sup_annee(INT) TO authenticated;

-- Validation : aucune notification envoyée à l'employé (choix de la direction)
CREATE OR REPLACE FUNCTION public.valider_bilan_heures_sup(_bilan_id UUID)
RETURNS public.bilans_heures_sup
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE v_row public.bilans_heures_sup;
BEGIN
    IF NOT public.is_admin(auth.uid()) THEN RAISE EXCEPTION 'Accès admin requis'; END IF;
    UPDATE public.bilans_heures_sup
    SET statut = 'validee', valide_par = auth.uid(), valide_at = now()
    WHERE id = _bilan_id AND statut = 'brouillon'
    RETURNING * INTO v_row;
    IF v_row.id IS NULL THEN RAISE EXCEPTION 'Bilan introuvable ou déjà validé'; END IF;
    RETURN v_row;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.valider_bilan_heures_sup(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.valider_bilan_heures_sup(UUID) TO authenticated;

CREATE OR REPLACE FUNCTION public.devalider_bilan_heures_sup(_bilan_id UUID)
RETURNS public.bilans_heures_sup
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE v_row public.bilans_heures_sup;
BEGIN
    IF NOT public.is_admin(auth.uid()) THEN RAISE EXCEPTION 'Accès admin requis'; END IF;
    UPDATE public.bilans_heures_sup
    SET statut = 'brouillon', valide_par = NULL, valide_at = NULL
    WHERE id = _bilan_id
    RETURNING * INTO v_row;
    IF v_row.id IS NULL THEN RAISE EXCEPTION 'Bilan introuvable'; END IF;
    RETURN v_row;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.devalider_bilan_heures_sup(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.devalider_bilan_heures_sup(UUID) TO authenticated;

-- =============================================================
-- 8. Suppression des conversions heures sup. → congé / prime
--    (la table conversions_heures_sup est gardée pour l'historique)
-- =============================================================
CREATE OR REPLACE FUNCTION public.convertir_heures_sup(
    _user_id UUID, _heures NUMERIC, _type TEXT, _commentaire TEXT DEFAULT NULL
)
RETURNS public.conversions_heures_sup
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
    RAISE EXCEPTION 'Les conversions d''heures supplémentaires sont supprimées : les heures sont payées en fin d''année.';
END;
$$;
REVOKE EXECUTE ON FUNCTION public.convertir_heures_sup(UUID, NUMERIC, TEXT, TEXT) FROM PUBLIC, anon, authenticated;

-- =============================================================
-- 9. Job nocturne : régénère les brouillons de bilans de l'année en cours
--    (avec le nombre d'anomalies à jour). Les bilans validés ne bougent pas.
-- =============================================================
CREATE OR REPLACE FUNCTION public.rafraichir_heures_sup_nuit()
RETURNS INT
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    v_annee INT := EXTRACT(YEAR FROM (now() AT TIME ZONE 'Africa/Tunis'))::int;
    v_n INT;
BEGIN
    -- Les heures déjà enregistrées ne sont jamais recalculées : on rafraîchit
    -- seulement les brouillons de bilans (les bilans validés ne bougent pas).
    SELECT COUNT(*) INTO v_n FROM public._generer_bilans_heures_sup_annee(v_annee, NULL);
    RETURN v_n;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.rafraichir_heures_sup_nuit() FROM PUBLIC, anon, authenticated;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
        PERFORM cron.unschedule('rafraichir-heures-sup')
        WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'rafraichir-heures-sup');
        -- 01:30 UTC = 02:30 Tunis
        PERFORM cron.schedule('rafraichir-heures-sup', '30 1 * * *', 'SELECT public.rafraichir_heures_sup_nuit();');
    END IF;
END;
$$;


ALTER TABLE public.heures_sup_mensuelles
    ADD COLUMN IF NOT EXISTS jours INT NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS heures NUMERIC(8,2) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS jours_repos INT NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS sorties_supposees INT NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS retard_minutes INT NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();
-- ==================== fin du rattrapage ====================

-- =============================================================
-- Heures supplémentaires v4 (règles validées avec la direction, 1er déc. 2026)
--
--   * Comptage à la minute. Journée normale 08:00–17:00 avec 60 min de pause
--     (8 h dues) ; août 2026 en séance unique 08:00–14:00 sans pause (6 h).
--   * Bilan du jour = minutes travaillées − minutes dues : chaque minute en
--     plus compte, chaque minute en moins est retirée. Un jour négatif (retard)
--     est déduit du solde d'heures sup (le solde peut baisser).
--   * Pause non pointée = pause NON prise (rien n'est retiré). L'admin peut
--     déclarer « pause prise » au cas par cas.
--   * Sortie : si rien n'est pointé jusqu'à 22:00 (sortie automatique à
--     22:00:00 pile, ou aucune sortie), elle compte à 17:00 (14:00 en séance
--     unique). Une sortie réellement pointée compte telle quelle, même tard.
--   * Samedi / dimanche / férié : hors solde ; chaque jour travaillé est payé
--     double (2 × salaire ÷ 30).
--   * Solde négatif en fin d'année : reporté sur l'année suivante.
--   * Arrivées après 09:00 : seulement pour le contrôle ponctuel
--     (comparer_heures_sup / arrivees_apres_9h), pas dans le calcul permanent.
--   * Retard : dès 08:01, compté à partir de 08:00.
--   * Paiement : heures sup × taux horaire × 1,25 (ou taux fixé par personne).
--
-- Recalcul complet depuis le 1er août 2026. Les anciennes valeurs sont
-- sauvegardées dans « sauvegarde_pointages_v3 » pour comparaison.
-- =============================================================

-- 0. Réglages et colonnes ---------------------------------------------------
ALTER TABLE public.parametres_bureau
    ADD COLUMN IF NOT EXISTS heure_sortie_auto TIME NOT NULL DEFAULT '22:00';

ALTER TABLE public.pointages
    ADD COLUMN IF NOT EXISTS pause_prise_declaree BOOLEAN NOT NULL DEFAULT false;

-- Nettoyage d'un brouillon antérieur de cette migration (sans effet sinon)
DROP FUNCTION IF EXISTS public.decider_arrivee(UUID, TEXT);
DROP FUNCTION IF EXISTS public.calc_journee_v4(DATE, TIME, TIME, TIME, TIME, BOOLEAN, TEXT);
ALTER TABLE public.pointages DROP COLUMN IF EXISTS decision_arrivee;
ALTER TABLE public.parametres_bureau DROP COLUMN IF EXISTS heure_limite_verification;

-- Minute du jour (les secondes sont ignorées)
CREATE OR REPLACE FUNCTION public.minute_du_jour(_t TIME)
RETURNS INT LANGUAGE sql IMMUTABLE
AS $$ SELECT (EXTRACT(HOUR FROM _t)::int * 60 + EXTRACT(MINUTE FROM _t)::int) $$;

-- Durée signée en « +01:21 » / « −00:35 »
CREATE OR REPLACE FUNCTION public.hhmm_signe(_min INT)
RETURNS TEXT LANGUAGE sql IMMUTABLE
AS $$ SELECT CASE WHEN _min IS NULL THEN NULL ELSE
    (CASE WHEN _min < 0 THEN '−' WHEN _min > 0 THEN '+' ELSE '' END)
    || lpad((abs(_min) / 60)::text, 2, '0') || ':' || lpad((abs(_min) % 60)::text, 2, '0') END $$;

-- 1. Calcul d'une journée ---------------------------------------------------
CREATE OR REPLACE FUNCTION public.calc_journee_v4(
    _jour DATE, _arrivee TIME, _debut_pause TIME, _fin_pause TIME, _sortie TIME,
    _pause_declaree BOOLEAN DEFAULT false
)
RETURNS TABLE (
    bilan_minutes INT,        -- solde du jour (NULL si hors solde ou à vérifier)
    minutes_travaillees INT,
    minutes_dues INT,
    pause_minutes INT,
    pause_source TEXT,        -- pointee | incomplete | declaree | non_prise | sans
    sortie_supposee BOOLEAN,
    a_verifier BOOLEAN,
    motif_verification TEXT,
    jour_repos BOOLEAN,
    retard_minutes INT
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    h RECORD;
    v_auto TIME;
    v_repos BOOLEAN;
    a INT; s INT; deb INT; fin INT;
    v_pause INT; v_src TEXT;
    v_sup BOOLEAN := false;
    v_verif BOOLEAN := false;
    v_motif TEXT;
    v_trav INT; v_du INT; v_ret INT := 0;
BEGIN
    SELECT * INTO h FROM public.horaire_du_jour(_jour);
    SELECT p.heure_sortie_auto INTO v_auto FROM public.parametres_bureau p WHERE p.id = 1;
    v_auto := COALESCE(v_auto, TIME '22:00');
    v_repos := EXTRACT(DOW FROM _jour) IN (0, 6) OR public.estJourFerie_sql(_jour);
    deb := public.minute_du_jour(h.heure_debut);
    fin := public.minute_du_jour(h.heure_fin);

    IF _arrivee IS NULL THEN
        RETURN QUERY SELECT NULL::int, NULL::int, NULL::int, NULL::int, NULL::text, false, true,
                            'Arrivée non pointée'::text, v_repos, 0;
        RETURN;
    END IF;
    a := public.minute_du_jour(_arrivee);
    IF NOT v_repos THEN v_ret := GREATEST(0, a - deb); END IF;

    -- Sortie : rien pointé jusqu'à 22:00 (sortie automatique à 22:00:00 pile,
    -- ou aucune sortie) => heure de fin normale. Une sortie pointée compte.
    IF _sortie IS NULL OR _sortie = v_auto THEN
        IF v_repos THEN
            v_verif := true; v_motif := 'Sortie non pointée un jour de repos';
            s := NULL;
        ELSE
            s := fin; v_sup := true;
        END IF;
    ELSE
        s := public.minute_du_jour(_sortie);
    END IF;

    -- Pause
    IF _debut_pause IS NOT NULL AND _fin_pause IS NOT NULL
       AND public.minute_du_jour(_fin_pause) >= public.minute_du_jour(_debut_pause) THEN
        v_pause := public.minute_du_jour(_fin_pause) - public.minute_du_jour(_debut_pause);
        v_src := 'pointee';
    ELSIF _debut_pause IS NOT NULL OR _fin_pause IS NOT NULL THEN
        v_pause := h.pause_minutes; v_src := 'incomplete';
    ELSIF COALESCE(_pause_declaree, false) THEN
        v_pause := h.pause_minutes; v_src := 'declaree';
    ELSE
        v_pause := 0; v_src := CASE WHEN h.pause_minutes > 0 THEN 'non_prise' ELSE 'sans' END;
    END IF;

    v_du := CASE WHEN v_repos THEN 0 ELSE (fin - deb) - h.pause_minutes END;
    IF s IS NULL THEN
        v_trav := NULL;
    ELSE
        v_trav := s - a - v_pause;
        IF v_trav < 0 THEN
            v_verif := true; v_motif := 'Sortie avant l''arrivée'; v_trav := NULL;
        END IF;
    END IF;

    RETURN QUERY SELECT
        CASE WHEN v_repos OR v_verif OR v_trav IS NULL THEN NULL ELSE v_trav - v_du END,
        v_trav, v_du, v_pause, v_src, v_sup, v_verif, v_motif, v_repos, v_ret;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.calc_journee_v4(DATE, TIME, TIME, TIME, TIME, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.calc_journee_v4(DATE, TIME, TIME, TIME, TIME, BOOLEAN) TO authenticated;

-- 2. Pointage : retard dès 08:01 (compté depuis 08:00) -----------------------
--    Le reste du pointage est inchangé ; le calcul de la journée est fait par
--    le trigger ci-dessous.
CREATE OR REPLACE FUNCTION public.pointer_action(
    _action text,
    _lat double precision DEFAULT NULL,
    _lng double precision DEFAULT NULL,
    _taches text DEFAULT NULL
)
RETURNS public.pointages
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_user uuid := auth.uid();
    v_now timestamptz := now();
    v_date date := (v_now AT TIME ZONE 'Africa/Tunis')::date;
    v_time time := (v_now AT TIME ZONE 'Africa/Tunis')::time;
    v_row public.pointages;
    v_statut public.pointage_statut;
    v_retard int;
    v_bureau public.parametres_bureau;
    v_distance double precision;
    v_en_conge boolean;
    v_debut time;
BEGIN
    IF v_user IS NULL THEN
        RAISE EXCEPTION 'Non authentifié';
    END IF;

    SELECT EXISTS (
        SELECT 1 FROM public.demandes
        WHERE user_id = v_user AND statut = 'approuve'
            AND type = 'conge_annuel'
            AND date_debut <= v_date AND date_fin >= v_date
    ) INTO v_en_conge;
    IF v_en_conge THEN
        RAISE EXCEPTION 'Vous êtes en congé aujourd''hui, le pointage est désactivé';
    END IF;

    SELECT * INTO v_row FROM public.pointages
    WHERE user_id = v_user AND date = v_date
    FOR UPDATE;

    CASE _action
        WHEN 'arrivee' THEN
            IF v_row.id IS NOT NULL AND v_row.heure_pointage IS NOT NULL THEN
                RAISE EXCEPTION 'Vous avez déjà pointé votre arrivée aujourd''hui';
            END IF;

            SELECT * INTO v_bureau FROM public.parametres_bureau WHERE id = 1;
            IF v_bureau.latitude IS NOT NULL AND v_bureau.longitude IS NOT NULL THEN
                IF _lat IS NULL OR _lng IS NULL THEN
                    RAISE EXCEPTION 'Localisation requise pour pointer votre arrivée. Autorisez l''accès à la position.';
                END IF;
                v_distance := public.distance_metres(_lat, _lng, v_bureau.latitude, v_bureau.longitude);
                IF v_distance > v_bureau.rayon_metres THEN
                    RAISE EXCEPTION 'Vous devez être au bureau pour pointer votre arrivée (à % m, autorisé % m)',
                        round(v_distance)::int, v_bureau.rayon_metres;
                END IF;
            END IF;

            -- Retard dès 08:01 (aucune tolérance), compté à partir de 08:00
            SELECT h.heure_debut INTO v_debut FROM public.horaire_du_jour(v_date) h;
            v_debut := COALESCE(v_debut, TIME '08:00');
            v_retard := GREATEST(0, public.minute_du_jour(v_time) - public.minute_du_jour(v_debut));
            IF v_retard > 0 AND NOT (EXTRACT(DOW FROM v_date) IN (0, 6) OR public.estJourFerie_sql(v_date)) THEN
                v_statut := 'retard'::public.pointage_statut;
            ELSE
                v_statut := 'present'::public.pointage_statut;
                v_retard := 0;
            END IF;

            IF v_row.id IS NULL THEN
                INSERT INTO public.pointages (user_id, date, heure_pointage, statut, retard_minutes, taches_realisees)
                VALUES (v_user, v_date, v_time, v_statut, v_retard, _taches)
                RETURNING * INTO v_row;
            ELSE
                UPDATE public.pointages
                SET heure_pointage = v_time,
                    statut = v_statut,
                    retard_minutes = v_retard,
                    taches_realisees = COALESCE(_taches, taches_realisees)
                WHERE id = v_row.id
                RETURNING * INTO v_row;
            END IF;

        WHEN 'pause_debut' THEN
            IF v_row.id IS NULL THEN
                RAISE EXCEPTION 'Pointez votre arrivée d''abord';
            END IF;
            UPDATE public.pointages SET heure_debut_pause = v_time
            WHERE id = v_row.id RETURNING * INTO v_row;

        WHEN 'pause_fin' THEN
            IF v_row.id IS NULL THEN
                RAISE EXCEPTION 'Aucun pointage aujourd''hui';
            END IF;
            UPDATE public.pointages SET heure_fin_pause = v_time
            WHERE id = v_row.id RETURNING * INTO v_row;

        WHEN 'sortie' THEN
            IF v_row.id IS NULL THEN
                RAISE EXCEPTION 'Aucun pointage aujourd''hui';
            END IF;
            SELECT * INTO v_bureau FROM public.parametres_bureau WHERE id = 1;
            IF v_bureau.latitude IS NOT NULL AND v_bureau.longitude IS NOT NULL THEN
                IF _lat IS NULL OR _lng IS NULL THEN
                    RAISE EXCEPTION 'Localisation requise pour pointer votre sortie. Autorisez l''accès à la position.';
                END IF;
                v_distance := public.distance_metres(_lat, _lng, v_bureau.latitude, v_bureau.longitude);
                IF v_distance > v_bureau.rayon_metres THEN
                    RAISE EXCEPTION 'Vous devez être au bureau pour pointer votre sortie (à % m, autorisé % m)',
                        round(v_distance)::int, v_bureau.rayon_metres;
                END IF;
            END IF;
            UPDATE public.pointages
            SET heure_sortie = v_time,
                taches_realisees = COALESCE(NULLIF(_taches, ''), taches_realisees)
            WHERE id = v_row.id
            RETURNING * INTO v_row;

        ELSE
            RAISE EXCEPTION 'Action inconnue: %', _action;
    END CASE;

    RETURN v_row;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.pointer_action(text, double precision, double precision, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pointer_action(text, double precision, double precision, text) TO authenticated;

-- 3. Trigger : valeurs enregistrées tenues à jour ---------------------------
--    bilan_jour_minutes = solde du jour (peut être négatif, NULL si hors solde)
--    temps_supplementaire = même valeur en heures (2 décimales)
CREATE OR REPLACE FUNCTION public.trg_recalcul_pointage()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER SET search_path = public
AS $$
DECLARE c RECORD;
BEGIN
    IF NEW.date < DATE '2026-08-01' OR NEW.heure_sortie IS NULL THEN
        RETURN NEW;
    END IF;
    IF TG_OP = 'UPDATE'
       AND NEW.date                 IS NOT DISTINCT FROM OLD.date
       AND NEW.heure_pointage       IS NOT DISTINCT FROM OLD.heure_pointage
       AND NEW.heure_debut_pause    IS NOT DISTINCT FROM OLD.heure_debut_pause
       AND NEW.heure_fin_pause      IS NOT DISTINCT FROM OLD.heure_fin_pause
       AND NEW.heure_sortie         IS NOT DISTINCT FROM OLD.heure_sortie
       AND NEW.pause_prise_declaree IS NOT DISTINCT FROM OLD.pause_prise_declaree THEN
        RETURN NEW;
    END IF;
    SELECT * INTO c FROM public.calc_journee_v4(NEW.date, NEW.heure_pointage, NEW.heure_debut_pause,
        NEW.heure_fin_pause, NEW.heure_sortie, NEW.pause_prise_declaree);
    NEW.bilan_jour_minutes := c.bilan_minutes;
    NEW.temps_supplementaire := COALESCE(ROUND(c.bilan_minutes / 60.0, 2), 0);
    -- Statut / retard recalculés si l'heure d'arrivée a été corrigée
    IF NEW.statut IN ('present', 'retard') AND NEW.heure_pointage IS NOT NULL THEN
        NEW.retard_minutes := c.retard_minutes;
        NEW.statut := CASE WHEN c.retard_minutes > 0 THEN 'retard' ELSE 'present' END::public.pointage_statut;
    END IF;
    RETURN NEW;
END;
$$;

-- 4. Pause déclarée prise par l'admin ---------------------------------------
CREATE OR REPLACE FUNCTION public.definir_pause_prise(_pointage_id UUID, _prise BOOLEAN)
RETURNS public.pointages
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE v_row public.pointages;
BEGIN
    IF NOT public.is_admin(auth.uid()) THEN RAISE EXCEPTION 'Accès admin requis'; END IF;
    UPDATE public.pointages SET pause_prise_declaree = COALESCE(_prise, false)
    WHERE id = _pointage_id RETURNING * INTO v_row;
    IF v_row.id IS NULL THEN RAISE EXCEPTION 'Pointage introuvable'; END IF;
    RETURN v_row;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.definir_pause_prise(UUID, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.definir_pause_prise(UUID, BOOLEAN) TO authenticated;

-- L'ancienne règle « pause non prise » n'a plus d'effet
DROP FUNCTION IF EXISTS public.definir_pause_non_prise(UUID, BOOLEAN);

-- 5. Détail jour par jour (toujours recalculé depuis les heures pointées) ----
DROP FUNCTION IF EXISTS public.heures_sup_detail(UUID, DATE, DATE);
DROP FUNCTION IF EXISTS public._heures_sup_detail(UUID, DATE, DATE);
CREATE OR REPLACE FUNCTION public._heures_sup_detail(_user_id UUID, _debut DATE, _fin DATE)
RETURNS TABLE (
    pointage_id UUID, jour DATE, semaine DATE, statut TEXT,
    arrivee TIME, debut_pause TIME, fin_pause TIME, sortie TIME,
    sortie_supposee BOOLEAN, pause_minutes INT, pause_source TEXT,
    jour_repos BOOLEAN, a_verifier BOOLEAN, motif_verification TEXT, arrivee_apres_9h BOOLEAN,
    horaire TEXT, minutes_dues INT, minutes_travaillees INT,
    bilan_minutes INT, minutes_repos INT, retard_minutes INT
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
    SELECT p.id, p.date, date_trunc('week', p.date)::date, p.statut::text,
           p.heure_pointage, p.heure_debut_pause, p.heure_fin_pause, p.heure_sortie,
           c.sortie_supposee, c.pause_minutes, c.pause_source,
           c.jour_repos, c.a_verifier, c.motif_verification,
           (NOT c.jour_repos AND p.heure_pointage >= TIME '09:01'),
           h.libelle, c.minutes_dues, c.minutes_travaillees,
           c.bilan_minutes,
           CASE WHEN c.jour_repos AND NOT c.a_verifier THEN c.minutes_travaillees END,
           c.retard_minutes
    FROM public.pointages p
    CROSS JOIN LATERAL public.calc_journee_v4(p.date, p.heure_pointage, p.heure_debut_pause,
        p.heure_fin_pause, p.heure_sortie, p.pause_prise_declaree) c
    CROSS JOIN LATERAL public.horaire_du_jour(p.date) h
    WHERE p.user_id = _user_id
      AND p.date BETWEEN _debut AND _fin
      AND p.heure_pointage IS NOT NULL
      AND p.statut IN ('present', 'retard')
      -- La journée en cours n'est comptée qu'une fois terminée
      AND (p.heure_sortie IS NOT NULL OR p.date < (now() AT TIME ZONE 'Africa/Tunis')::date)
    ORDER BY p.date
$$;
REVOKE EXECUTE ON FUNCTION public._heures_sup_detail(UUID, DATE, DATE) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.heures_sup_detail(_user_id UUID, _debut DATE, _fin DATE)
RETURNS TABLE (
    pointage_id UUID, jour DATE, semaine DATE, statut TEXT,
    arrivee TIME, debut_pause TIME, fin_pause TIME, sortie TIME,
    sortie_supposee BOOLEAN, pause_minutes INT, pause_source TEXT,
    jour_repos BOOLEAN, a_verifier BOOLEAN, motif_verification TEXT, arrivee_apres_9h BOOLEAN,
    horaire TEXT, minutes_dues INT, minutes_travaillees INT,
    bilan_minutes INT, minutes_repos INT, retard_minutes INT
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
BEGIN
    IF NOT public.is_admin(auth.uid()) THEN
        RAISE EXCEPTION 'Accès admin requis';
    END IF;
    RETURN QUERY SELECT * FROM public._heures_sup_detail(_user_id, _debut, _fin);
END;
$$;
REVOKE EXECUTE ON FUNCTION public.heures_sup_detail(UUID, DATE, DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.heures_sup_detail(UUID, DATE, DATE) TO authenticated;

-- 6. Calcul annuel ----------------------------------------------------------
--    Solde = somme des bilans des jours ouvrés (négatifs compris)
--            + solde négatif reporté de l'année précédente.
--    Payé : max(0, solde) × (taux horaire × 1,25) (ou taux fixé par personne).
--    Samedi / dimanche / férié travaillé : 2 × salaire ÷ 30 par jour.
ALTER TABLE public.bilans_heures_sup
    ADD COLUMN IF NOT EXISTS minutes_net INT NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS report_minutes INT NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS heures_repos NUMERIC(8,2) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS jours_a_verifier INT NOT NULL DEFAULT 0;
ALTER TABLE public.heures_sup_mensuelles
    ADD COLUMN IF NOT EXISTS minutes_net INT NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS minutes_repos INT NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS jours_a_verifier INT NOT NULL DEFAULT 0;

CREATE OR REPLACE FUNCTION public._calculer_heures_sup_annuelles(_user_id UUID, _annee INT)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    v_today DATE := (now() AT TIME ZONE 'Africa/Tunis')::date;
    p RECORD;
    v_salaire NUMERIC; v_embauche DATE; v_override NUMERIC;
    v_debut DATE; v_fin DATE;
    v_hpj NUMERIC; v_maj NUMERIC; v_coef NUMERIC;
    v_taux_j NUMERIC; v_taux_h NUMERIC; v_taux_hs NUMERIC;
    v_net INT := 0; v_repos_min INT := 0; v_jours INT := 0; v_jours_repos INT := 0;
    v_supposes INT := 0; v_verif INT := 0; v_retard INT := 0;
    v_mois JSONB := '[]'::jsonb;
    v_deja NUMERIC := 0; v_anomalies INT := 0;
    v_payees NUMERIC;
    v_report INT := 0;
    v_premiere INT;
BEGIN
    SELECT * INTO p FROM public.parametres_bureau WHERE id = 1;
    SELECT salaire_base, date_embauche, taux_heure_sup INTO v_salaire, v_embauche, v_override
    FROM public.profiles WHERE id = _user_id;
    v_salaire := COALESCE(v_salaire, 0);
    v_debut := GREATEST(make_date(_annee, 1, 1), COALESCE(p.date_debut_heures_sup, DATE '2026-08-01'),
                        COALESCE(v_embauche, DATE '1900-01-01'));
    v_fin := LEAST(make_date(_annee, 12, 31), v_today);
    v_hpj := COALESCE(NULLIF(p.heures_par_jour, 0), 8);
    v_maj := COALESCE(p.majoration_heures_sup, 1.25);
    v_coef := COALESCE(p.coefficient_jour_repos, 2);
    v_taux_j := ROUND(v_salaire / 30, 3);
    v_taux_h := ROUND(v_taux_j / v_hpj, 3);
    v_taux_hs := COALESCE(v_override, ROUND(v_taux_j / v_hpj * v_maj, 3));

    IF v_fin >= v_debut THEN
        SELECT COALESCE(jsonb_agg(jsonb_build_object(
                   'mois', m.mois, 'jours', m.jours, 'minutes_net', m.net,
                   'heures', ROUND(m.net / 60.0, 2), 'cumul_minutes', m.cumul,
                   'cumul', ROUND(m.cumul / 60.0, 2),
                   'minutes_repos', m.repos_min, 'jours_repos', m.jours_repos,
                   'jours_a_verifier', m.verif, 'retard_minutes', m.retard,
                   'sorties_supposees', m.supposes) ORDER BY m.mois), '[]'::jsonb),
               COALESCE(SUM(m.net), 0), COALESCE(SUM(m.repos_min), 0), COALESCE(SUM(m.jours), 0),
               COALESCE(SUM(m.jours_repos), 0), COALESCE(SUM(m.supposes), 0), COALESCE(SUM(m.verif), 0),
               COALESCE(SUM(m.retard), 0)
        INTO v_mois, v_net, v_repos_min, v_jours, v_jours_repos, v_supposes, v_verif, v_retard
        FROM (
            SELECT mo.mois,
                   COUNT(d.jour) FILTER (WHERE NOT d.jour_repos AND NOT d.a_verifier)::int AS jours,
                   COALESCE(SUM(d.bilan_minutes), 0)::int AS net,
                   SUM(COALESCE(SUM(d.bilan_minutes), 0)) OVER (ORDER BY mo.mois)::int AS cumul,
                   COALESCE(SUM(d.minutes_repos), 0)::int AS repos_min,
                   COUNT(d.jour) FILTER (WHERE d.jour_repos AND d.minutes_repos IS NOT NULL)::int AS jours_repos,
                   COUNT(d.jour) FILTER (WHERE d.a_verifier)::int AS verif,
                   COALESCE(SUM(d.retard_minutes), 0)::int AS retard,
                   COUNT(d.jour) FILTER (WHERE d.sortie_supposee)::int AS supposes
            FROM generate_series(date_trunc('month', v_debut), date_trunc('month', v_fin), interval '1 month') mo(mois)
            LEFT JOIN public._heures_sup_detail(_user_id, v_debut, v_fin) d
                   ON date_trunc('month', d.jour) = mo.mois
            GROUP BY mo.mois
        ) m;

        SELECT COALESCE(SUM((l->>'montant')::numeric), 0) INTO v_deja
        FROM public.fiches_paie f, jsonb_array_elements(f.details) l
        WHERE f.user_id = _user_id AND f.statut = 'validee'
          AND f.mois BETWEEN date_trunc('month', v_debut)::date AND v_fin
          AND (lower(l->>'label') LIKE '%heure%sup%' OR lower(l->>'label') LIKE '%repos travaill%');

        SELECT COUNT(*) INTO v_anomalies
        FROM public._verifier_pointages(v_debut, v_fin, _user_id) a
        WHERE a.gravite IN ('erreur', 'avertissement');
    END IF;

    -- Solde négatif de l'année précédente : reporté
    v_premiere := EXTRACT(YEAR FROM COALESCE(p.date_debut_heures_sup, DATE '2026-08-01'))::int;
    IF _annee > v_premiere THEN
        v_report := LEAST(0, (public._calculer_heures_sup_annuelles(_user_id, _annee - 1) ->> 'minutes_total')::int);
    END IF;
    v_payees := GREATEST(v_net + v_report, 0) / 60.0;
    RETURN jsonb_build_object(
        'user_id', _user_id, 'annee', _annee,
        'periode_debut', v_debut, 'periode_fin', v_fin,
        'salaire_base', v_salaire, 'taux_journalier', v_taux_j, 'taux_horaire', v_taux_h,
        'taux_heure_sup', v_taux_hs, 'taux_personnalise', v_override IS NOT NULL,
        'majoration', v_maj, 'coefficient_repos', v_coef,
        'jours_comptes', v_jours, 'jours_sortie_supposee', v_supposes,
        'jours_a_verifier', v_verif, 'retard_minutes', v_retard,
        'minutes_net', v_net,
        'report_minutes', v_report,
        'minutes_total', v_net + v_report,
        'heures', ROUND((v_net + v_report) / 60.0, 2),
        'heures_payees', ROUND(v_payees, 2),
        'montant_heures_sup', ROUND(v_payees * v_taux_hs, 3),
        'jours_repos_travailles', v_jours_repos,
        'minutes_repos', v_repos_min,
        'heures_repos', ROUND(v_repos_min / 60.0, 2),
        'montant_repos', ROUND(v_jours_repos * v_taux_j * v_coef, 3),
        'montant_calcule', ROUND(v_payees * v_taux_hs + v_jours_repos * v_taux_j * v_coef, 3),
        'montant_deja_paye_fiches', ROUND(v_deja, 3),
        'nb_anomalies', v_anomalies,
        'par_mois', v_mois
    );
END;
$$;
REVOKE EXECUTE ON FUNCTION public._calculer_heures_sup_annuelles(UUID, INT) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public._generer_bilan_heures_sup(_user_id UUID, _annee INT, _par UUID)
RETURNS public.bilans_heures_sup
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    c JSONB;
    v_row public.bilans_heures_sup;
BEGIN
    SELECT * INTO v_row FROM public.bilans_heures_sup WHERE user_id = _user_id AND annee = _annee;
    IF v_row.id IS NOT NULL AND v_row.statut = 'validee' THEN
        RETURN v_row; -- jamais modifié une fois validé
    END IF;
    c := public._calculer_heures_sup_annuelles(_user_id, _annee);

    INSERT INTO public.bilans_heures_sup AS b (
        user_id, annee, periode_debut, periode_fin, salaire_base, taux_journalier, taux_heure_sup,
        jours_comptes, jours_sortie_supposee, heures, minutes_net, report_minutes, montant_heures_sup,
        jours_repos_travailles, heures_repos, montant_repos, montant_total, jours_a_verifier,
        nb_anomalies, details, genere_par, genere_at
    ) VALUES (
        _user_id, _annee, (c->>'periode_debut')::date, (c->>'periode_fin')::date,
        (c->>'salaire_base')::numeric, (c->>'taux_journalier')::numeric, (c->>'taux_heure_sup')::numeric,
        (c->>'jours_comptes')::int, (c->>'jours_sortie_supposee')::int,
        (c->>'heures')::numeric, (c->>'minutes_net')::int, (c->>'report_minutes')::int, (c->>'montant_heures_sup')::numeric,
        (c->>'jours_repos_travailles')::int, (c->>'heures_repos')::numeric, (c->>'montant_repos')::numeric,
        (c->>'montant_calcule')::numeric, (c->>'jours_a_verifier')::int,
        (c->>'nb_anomalies')::int,
        jsonb_build_object('par_mois', c->'par_mois', 'majoration', c->'majoration',
                           'coefficient_repos', c->'coefficient_repos',
                           'taux_horaire', c->'taux_horaire',
                           'heures_payees', c->'heures_payees',
                           'minutes_repos', c->'minutes_repos',
                           'retard_minutes', c->'retard_minutes',
                           'taux_personnalise', c->'taux_personnalise',
                           'montant_deja_paye_fiches', c->'montant_deja_paye_fiches'),
        _par, now()
    )
    ON CONFLICT (user_id, annee) DO UPDATE SET
        periode_debut = EXCLUDED.periode_debut, periode_fin = EXCLUDED.periode_fin,
        salaire_base = EXCLUDED.salaire_base, taux_journalier = EXCLUDED.taux_journalier,
        taux_heure_sup = EXCLUDED.taux_heure_sup,
        jours_comptes = EXCLUDED.jours_comptes, jours_sortie_supposee = EXCLUDED.jours_sortie_supposee,
        heures = EXCLUDED.heures, minutes_net = EXCLUDED.minutes_net, report_minutes = EXCLUDED.report_minutes,
        montant_heures_sup = EXCLUDED.montant_heures_sup,
        jours_repos_travailles = EXCLUDED.jours_repos_travailles, heures_repos = EXCLUDED.heures_repos,
        montant_repos = EXCLUDED.montant_repos,
        montant_total = EXCLUDED.montant_total + b.montant_lignes,
        jours_a_verifier = EXCLUDED.jours_a_verifier,
        nb_anomalies = EXCLUDED.nb_anomalies,
        details = EXCLUDED.details, genere_par = EXCLUDED.genere_par, genere_at = now()
    WHERE b.statut = 'brouillon'
    RETURNING * INTO v_row;

    INSERT INTO public.heures_sup_mensuelles AS h
        (user_id, mois, jours, heures, minutes_net, jours_repos, minutes_repos, jours_a_verifier,
         sorties_supposees, retard_minutes, updated_at)
    SELECT _user_id, (m->>'mois')::date, (m->>'jours')::int, (m->>'heures')::numeric, (m->>'minutes_net')::int,
           (m->>'jours_repos')::int, (m->>'minutes_repos')::int, (m->>'jours_a_verifier')::int,
           (m->>'sorties_supposees')::int, (m->>'retard_minutes')::int, now()
    FROM jsonb_array_elements(c->'par_mois') m
    ON CONFLICT (user_id, mois) DO UPDATE SET
        jours = EXCLUDED.jours, heures = EXCLUDED.heures, minutes_net = EXCLUDED.minutes_net,
        jours_repos = EXCLUDED.jours_repos, minutes_repos = EXCLUDED.minutes_repos,
        jours_a_verifier = EXCLUDED.jours_a_verifier,
        sorties_supposees = EXCLUDED.sorties_supposees, retard_minutes = EXCLUDED.retard_minutes,
        updated_at = now();

    RETURN v_row;
END;
$$;
REVOKE EXECUTE ON FUNCTION public._generer_bilan_heures_sup(UUID, INT, UUID) FROM PUBLIC, anon, authenticated;

-- Employés qui pointent (l'admin ne pointe pas : exclu)
CREATE OR REPLACE FUNCTION public._generer_bilans_heures_sup_annee(_annee INT, _par UUID)
RETURNS SETOF public.bilans_heures_sup
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE r RECORD;
BEGIN
    FOR r IN
        SELECT pr.id FROM public.profiles pr
        WHERE NOT public.is_admin(pr.id)
          AND EXISTS (SELECT 1 FROM public.pointages p
                      WHERE p.user_id = pr.id AND EXTRACT(YEAR FROM p.date) = _annee
                        AND p.heure_pointage IS NOT NULL)
    LOOP
        RETURN NEXT public._generer_bilan_heures_sup(r.id, _annee, _par);
    END LOOP;
END;
$$;
REVOKE EXECUTE ON FUNCTION public._generer_bilans_heures_sup_annee(INT, UUID) FROM PUBLIC, anon, authenticated;

-- 7. Vérification des pointages (règles v4) ---------------------------------
DROP FUNCTION IF EXISTS public._verifier_pointages(DATE, DATE, UUID);
CREATE OR REPLACE FUNCTION public._verifier_pointages(_debut DATE, _fin DATE, _user_id UUID DEFAULT NULL)
RETURNS TABLE (user_id UUID, employe TEXT, jour DATE, gravite TEXT, code TEXT, message TEXT, pointage_id UUID)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    v_today DATE := (now() AT TIME ZONE 'Africa/Tunis')::date;
    v_auto TIME;
BEGIN
    SELECT COALESCE(heure_sortie_auto, TIME '22:00') INTO v_auto FROM public.parametres_bureau WHERE id = 1;
    v_auto := COALESCE(v_auto, TIME '22:00');
    RETURN QUERY
    WITH emp AS (
        SELECT pr.id, trim(coalesce(pr.prenom,'') || ' ' || coalesce(pr.nom,'')) AS nom,
               pr.date_embauche, pr.actif
        FROM public.profiles pr
        WHERE (_user_id IS NULL OR pr.id = _user_id)
          AND NOT public.is_admin(pr.id)
    ),
    pt AS (
        SELECT p.*, e.nom, e.date_embauche, h.heure_debut AS h_deb, h.heure_fin AS h_fin,
               h.pause_minutes AS h_pause,
               (EXTRACT(DOW FROM p.date) IN (0,6) OR public.estJourFerie_sql(p.date)) AS repos
        FROM public.pointages p
        JOIN emp e ON e.id = p.user_id
        CROSS JOIN LATERAL public.horaire_du_jour(p.date) h
        WHERE p.date BETWEEN _debut AND LEAST(_fin, v_today)
    ),
    anomalies (a_uid, a_nom, a_jour, a_grav, a_code, a_msg, a_pid) AS (
        SELECT pt.user_id, pt.nom, pt.date, 'erreur', 'ARRIVEE_MANQUANTE',
               'Sortie ou pause pointée sans arrivée : journée non comptée.', pt.id
        FROM pt WHERE pt.heure_pointage IS NULL
          AND (pt.heure_sortie IS NOT NULL OR pt.heure_debut_pause IS NOT NULL)
        UNION ALL
        SELECT pt.user_id, pt.nom, pt.date, 'erreur', 'SORTIE_AVANT_ARRIVEE',
               'Sortie (' || to_char(pt.heure_sortie,'HH24:MI') || ') avant l''arrivée (' || to_char(pt.heure_pointage,'HH24:MI') || ') : journée non comptée.', pt.id
        FROM pt WHERE pt.heure_sortie IS NOT NULL AND pt.heure_pointage IS NOT NULL AND pt.heure_sortie < pt.heure_pointage
        UNION ALL
        SELECT pt.user_id, pt.nom, pt.date, 'erreur', 'PAUSE_INVERSEE',
               'Fin de pause avant le début de pause : pause normale supposée.', pt.id
        FROM pt WHERE pt.heure_debut_pause IS NOT NULL AND pt.heure_fin_pause IS NOT NULL AND pt.heure_fin_pause < pt.heure_debut_pause
        UNION ALL
        SELECT pt.user_id, pt.nom, pt.date, 'erreur', 'STATUT_SANS_HEURE',
               'Statut "' || pt.statut || '" mais aucune heure d''arrivée.', pt.id
        FROM pt WHERE pt.statut IN ('present','retard') AND pt.heure_pointage IS NULL AND pt.heure_sortie IS NULL
        UNION ALL
        SELECT pt.user_id, pt.nom, pt.date, 'avertissement', 'SORTIE_MANQUANTE',
               CASE WHEN pt.repos THEN 'Sortie non pointée un jour de repos : heures non comptées.'
                    ELSE 'Aucune sortie pointée avant 22:00 : sortie comptée à ' || to_char(pt.h_fin,'HH24:MI') || '.' END, pt.id
        FROM pt WHERE pt.heure_pointage IS NOT NULL AND pt.date < v_today AND pt.statut IN ('present','retard')
          AND (pt.heure_sortie IS NULL OR pt.heure_sortie = v_auto)
        UNION ALL
        SELECT pt.user_id, pt.nom, pt.date, 'avertissement', 'PAUSE_INCOMPLETE',
               'Un seul pointage de pause : pause normale supposée.', pt.id
        FROM pt WHERE (pt.heure_debut_pause IS NULL) <> (pt.heure_fin_pause IS NULL)
        UNION ALL
        SELECT pt.user_id, pt.nom, pt.date, 'avertissement', 'PAUSE_HORS_JOURNEE',
               'Pause pointée en dehors des heures d''arrivée / sortie.', pt.id
        FROM pt WHERE pt.heure_debut_pause IS NOT NULL AND pt.heure_pointage IS NOT NULL
          AND (pt.heure_debut_pause < pt.heure_pointage
               OR (pt.heure_sortie IS NOT NULL AND pt.heure_fin_pause IS NOT NULL AND pt.heure_fin_pause > pt.heure_sortie))
        UNION ALL
        SELECT pt.user_id, pt.nom, pt.date, 'avertissement', 'JOURNEE_LONGUE',
               'Journée de ' || round(EXTRACT(EPOCH FROM (pt.heure_sortie - pt.heure_pointage))/3600.0, 1) || ' h : à confirmer.', pt.id
        FROM pt WHERE pt.heure_sortie IS NOT NULL AND pt.heure_pointage IS NOT NULL
          AND pt.heure_sortie <> v_auto
          AND pt.heure_sortie - pt.heure_pointage > interval '13 hours'
        UNION ALL
        SELECT pt.user_id, pt.nom, pt.date, 'avertissement', 'POINTAGE_PENDANT_CONGE',
               'Pointage un jour de congé approuvé.', pt.id
        FROM pt WHERE pt.heure_pointage IS NOT NULL AND EXISTS (
            SELECT 1 FROM public.demandes d WHERE d.user_id = pt.user_id AND d.type = 'conge_annuel'
              AND d.statut = 'approuve' AND pt.date BETWEEN d.date_debut AND d.date_fin)
        UNION ALL
        SELECT pt.user_id, pt.nom, pt.date, 'avertissement', 'AVANT_EMBAUCHE',
               'Pointage avant la date d''embauche (' || to_char(pt.date_embauche,'DD/MM/YYYY') || ').', pt.id
        FROM pt WHERE pt.date_embauche IS NOT NULL AND pt.date < pt.date_embauche
        UNION ALL
        SELECT pt.user_id, pt.nom, pt.date, 'avertissement', 'STATUT_INCOHERENT',
               'Statut "' || pt.statut || '" mais une arrivée est pointée.', pt.id
        FROM pt WHERE pt.statut IN ('absent','absent_justifie','conge') AND pt.heure_pointage IS NOT NULL
        -- Infos
        UNION ALL
        SELECT pt.user_id, pt.nom, pt.date, 'info', 'PAUSE_NON_POINTEE',
               'Pause non pointée : comptée comme non prise (+' || pt.h_pause || ' min). Déclarez « pause prise » si elle a été prise.', pt.id
        FROM pt WHERE NOT pt.repos AND pt.h_pause > 0 AND pt.heure_pointage IS NOT NULL
          AND pt.heure_debut_pause IS NULL AND pt.heure_fin_pause IS NULL AND NOT pt.pause_prise_declaree
          AND pt.date < v_today
        UNION ALL
        SELECT pt.user_id, pt.nom, pt.date, 'info', 'PAUSE_DECLAREE',
               'Pause déclarée prise par l''admin (−' || pt.h_pause || ' min).', pt.id
        FROM pt WHERE pt.h_pause > 0 AND pt.heure_debut_pause IS NULL AND pt.heure_fin_pause IS NULL AND pt.pause_prise_declaree
        UNION ALL
        SELECT pt.user_id, pt.nom, pt.date, 'info', 'JOUR_REPOS_TRAVAILLE',
               'Travail un samedi, dimanche ou jour férié : hors solde, journée payée double.', pt.id
        FROM pt WHERE pt.heure_pointage IS NOT NULL AND pt.repos
        UNION ALL
        SELECT e.id, e.nom, g.d::date, 'info', 'JOUR_SANS_POINTAGE',
               'Aucun pointage ce jour ouvré (absence ?).', NULL::uuid
        FROM emp e
        CROSS JOIN generate_series(_debut, LEAST(_fin, v_today - 1), interval '1 day') g(d)
        WHERE e.actif
          AND public.estJourOuvre_sql(g.d::date)
          AND (e.date_embauche IS NULL OR g.d::date >= e.date_embauche)
          AND NOT EXISTS (SELECT 1 FROM public.pointages p WHERE p.user_id = e.id AND p.date = g.d::date)
          AND NOT EXISTS (SELECT 1 FROM public.demandes d WHERE d.user_id = e.id AND d.statut = 'approuve'
                            AND d.type = 'conge_annuel' AND g.d::date BETWEEN d.date_debut AND d.date_fin)
    )
    SELECT a.a_uid, a.a_nom, a.a_jour, a.a_grav, a.a_code, a.a_msg, a.a_pid FROM anomalies a
    ORDER BY CASE a.a_grav WHEN 'erreur' THEN 0 WHEN 'avertissement' THEN 1 ELSE 2 END, a.a_nom, a.a_jour;
END;
$$;
REVOKE EXECUTE ON FUNCTION public._verifier_pointages(DATE, DATE, UUID) FROM PUBLIC, anon, authenticated;

-- 8. Recalcul complet depuis le 1er août 2026, avec sauvegarde --------------
CREATE TABLE IF NOT EXISTS public.sauvegarde_pointages_v3 (
    pointage_id UUID PRIMARY KEY,
    user_id UUID NOT NULL,
    date DATE NOT NULL,
    statut TEXT,
    retard_minutes INT,
    bilan_jour_minutes INT,
    temps_supplementaire NUMERIC,
    sauvegarde_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE public.sauvegarde_pointages_v3 ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON public.sauvegarde_pointages_v3 TO authenticated;
GRANT ALL ON public.sauvegarde_pointages_v3 TO service_role;
DROP POLICY IF EXISTS "sauvegarde_v3_admin" ON public.sauvegarde_pointages_v3;
CREATE POLICY "sauvegarde_v3_admin" ON public.sauvegarde_pointages_v3 FOR SELECT TO authenticated
    USING (public.is_admin(auth.uid()));

-- Une seule sauvegarde : relancer la migration ne l'écrase pas
INSERT INTO public.sauvegarde_pointages_v3 (pointage_id, user_id, date, statut, retard_minutes, bilan_jour_minutes, temps_supplementaire)
SELECT p.id, p.user_id, p.date, p.statut::text, p.retard_minutes, p.bilan_jour_minutes, p.temps_supplementaire
FROM public.pointages p
WHERE p.date >= DATE '2026-08-01'
ON CONFLICT (pointage_id) DO NOTHING;

-- Recalcul : retard dès 08:01 + solde du jour à la minute
UPDATE public.pointages p
SET retard_minutes = CASE WHEN p.statut IN ('present','retard') THEN c.retard_minutes ELSE p.retard_minutes END,
    statut = CASE WHEN p.statut IN ('present','retard')
                  THEN (CASE WHEN c.retard_minutes > 0 THEN 'retard' ELSE 'present' END)::public.pointage_statut
                  ELSE p.statut END,
    bilan_jour_minutes = c.bilan_minutes,
    temps_supplementaire = COALESCE(ROUND(c.bilan_minutes / 60.0, 2), 0)
FROM public.pointages p2
CROSS JOIN LATERAL public.calc_journee_v4(p2.date, p2.heure_pointage, p2.heure_debut_pause,
    p2.heure_fin_pause, p2.heure_sortie, p2.pause_prise_declaree) c
WHERE p.id = p2.id
  AND p.date >= DATE '2026-08-01'
  AND p.heure_pointage IS NOT NULL
  AND p.date < (now() AT TIME ZONE 'Africa/Tunis')::date;

-- 9. Contrôle ponctuel : ancien / nouveau calcul, par personne et par mois --
--    « nouveau_solde » compte tous les jours ; « solde_sans_9h » met de côté les
--    journées où l'arrivée est après 09:00 (démarche administrative possible),
--    listées par arrivees_apres_9h() pour vérification.
DROP FUNCTION IF EXISTS public.comparer_heures_sup(DATE);
CREATE OR REPLACE FUNCTION public.comparer_heures_sup(_depuis DATE DEFAULT DATE '2026-08-01')
RETURNS TABLE (
    employe TEXT, mois DATE,
    ancien_heures_sup NUMERIC,     -- somme de l'ancien temps_supplementaire (arrondis, jours négatifs à 0)
    nouveau_minutes INT,           -- nouveau solde du mois (minutes), tous les jours
    nouveau_solde_hhmm TEXT,
    sans_9h_minutes INT,           -- même solde sans les arrivées après 09:00
    sans_9h_hhmm TEXT,
    jours_apres_9h INT,
    jours_repos INT                -- samedis / dimanches / fériés travaillés (payés double)
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
BEGIN
    IF auth.uid() IS NOT NULL AND NOT public.is_admin(auth.uid()) THEN
        RAISE EXCEPTION 'Accès admin requis';
    END IF;
    RETURN QUERY
    WITH gens AS (
        SELECT DISTINCT p.user_id FROM public.pointages p
        WHERE p.date >= _depuis AND p.heure_pointage IS NOT NULL AND NOT public.is_admin(p.user_id)
    ),
    nouveau AS (
        SELECT g.user_id, date_trunc('month', d.jour)::date AS m,
               COALESCE(SUM(d.bilan_minutes), 0)::int AS net,
               COALESCE(SUM(d.bilan_minutes) FILTER (WHERE NOT d.arrivee_apres_9h), 0)::int AS net9,
               COUNT(*) FILTER (WHERE d.arrivee_apres_9h)::int AS n9,
               COUNT(*) FILTER (WHERE d.jour_repos AND d.minutes_repos IS NOT NULL)::int AS repos
        FROM gens g
        CROSS JOIN LATERAL public._heures_sup_detail(g.user_id, _depuis, (now() AT TIME ZONE 'Africa/Tunis')::date) d
        GROUP BY 1, 2
    ),
    ancien AS (
        SELECT s.user_id, date_trunc('month', s.date)::date AS m, SUM(s.temps_supplementaire) AS hs
        FROM public.sauvegarde_pointages_v3 s
        WHERE s.date >= _depuis AND NOT public.is_admin(s.user_id)
        GROUP BY 1, 2
    )
    SELECT trim(coalesce(pr.prenom,'') || ' ' || coalesce(pr.nom,'')),
           COALESCE(n.m, a.m),
           ROUND(COALESCE(a.hs, 0), 2),
           COALESCE(n.net, 0), public.hhmm_signe(COALESCE(n.net, 0)),
           COALESCE(n.net9, 0), public.hhmm_signe(COALESCE(n.net9, 0)),
           COALESCE(n.n9, 0), COALESCE(n.repos, 0)
    FROM nouveau n
    FULL JOIN ancien a ON a.user_id = n.user_id AND a.m = n.m
    JOIN public.profiles pr ON pr.id = COALESCE(n.user_id, a.user_id)
    ORDER BY 1, 2;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.comparer_heures_sup(DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.comparer_heures_sup(DATE) TO authenticated;

-- Liste des journées avec arrivée après 09:00, à vérifier une par une
CREATE OR REPLACE FUNCTION public.arrivees_apres_9h(_depuis DATE DEFAULT DATE '2026-08-01')
RETURNS TABLE (employe TEXT, jour DATE, arrivee TEXT, sortie TEXT, bilan_minutes INT, bilan_hhmm TEXT, pointage_id UUID)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
BEGIN
    IF auth.uid() IS NOT NULL AND NOT public.is_admin(auth.uid()) THEN
        RAISE EXCEPTION 'Accès admin requis';
    END IF;
    RETURN QUERY
    SELECT trim(coalesce(pr.prenom,'') || ' ' || coalesce(pr.nom,'')), d.jour,
           to_char(d.arrivee, 'HH24:MI'),
           CASE WHEN d.sortie_supposee THEN 'non pointée' ELSE to_char(d.sortie, 'HH24:MI') END,
           d.bilan_minutes, public.hhmm_signe(d.bilan_minutes), d.pointage_id
    FROM public.profiles pr
    CROSS JOIN LATERAL public._heures_sup_detail(pr.id, _depuis, (now() AT TIME ZONE 'Africa/Tunis')::date) d
    WHERE NOT public.is_admin(pr.id) AND d.arrivee_apres_9h
    ORDER BY 1, 2;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.arrivees_apres_9h(DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.arrivees_apres_9h(DATE) TO authenticated;

-- Rafraîchir les brouillons de bilans avec les nouvelles règles
SELECT COUNT(*) FROM public._generer_bilans_heures_sup_annee(2026, NULL);