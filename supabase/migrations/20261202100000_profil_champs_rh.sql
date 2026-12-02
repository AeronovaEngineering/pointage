-- =====================================================================
-- Profil : champs RH réservés à l'administrateur.
-- Une fois le profil complété (premier formulaire à la connexion), un
-- employé ne peut plus modifier lui-même : prénom, nom, poste,
-- département, responsable, type de contrat, politique horaire.
-- Il garde la main sur : téléphone, adresse, date de naissance, photo,
-- contacts d'urgence, etc.
-- (Les champs déjà protégés — salaire, dates de contrat… — restent protégés.)
-- =====================================================================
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
    -- Après le premier formulaire : identité et poste gérés par l'administration
    IF COALESCE((v_old ->> 'profil_completed')::boolean, false) THEN
        FOREACH k IN ARRAY ARRAY[
            'prenom', 'nom', 'poste', 'departement', 'manager', 'type_contrat', 'politique_horaire'
        ] LOOP
            IF v_new ? k AND (v_new -> k) IS DISTINCT FROM (v_old -> k) THEN
                RAISE EXCEPTION 'Le champ "%" est géré par l''administration', k
                    USING ERRCODE = '42501';
            END IF;
        END LOOP;
    END IF;
    RETURN NEW;
END;
$$;
