-- Prime de repas (carte Pluxee) : 100 DT par mois et par employé.
-- Affichée sur la fiche de paie comme ligne séparée, payée sur la carte :
-- elle n'entre PAS dans le net à payer (virement / espèces).

ALTER TABLE public.parametres_bureau
  ADD COLUMN IF NOT EXISTS prime_repas_mensuelle NUMERIC(10,3) NOT NULL DEFAULT 100;

ALTER TABLE public.fiches_paie
  ADD COLUMN IF NOT EXISTS prime_repas NUMERIC(10,3) NOT NULL DEFAULT 0;

-- Chaque nouvelle fiche reçoit le montant en vigueur (sauf comptes admin).
CREATE OR REPLACE FUNCTION public.trg_fiche_prime_repas()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF COALESCE(NEW.prime_repas, 0) = 0 AND NOT public.is_admin(NEW.user_id) THEN
    SELECT COALESCE(prime_repas_mensuelle, 100) INTO NEW.prime_repas
    FROM public.parametres_bureau WHERE id = 1;
    NEW.prime_repas := COALESCE(NEW.prime_repas, 100);
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_fiches_paie_prime_repas ON public.fiches_paie;
CREATE TRIGGER trg_fiches_paie_prime_repas
  BEFORE INSERT ON public.fiches_paie
  FOR EACH ROW EXECUTE FUNCTION public.trg_fiche_prime_repas();

-- Fiches encore en brouillon (tous mois) : on ajoute la prime.
-- Les fiches validées ne sont pas modifiées.
UPDATE public.fiches_paie f
SET prime_repas = COALESCE((SELECT prime_repas_mensuelle FROM public.parametres_bureau WHERE id = 1), 100)
WHERE f.statut = 'brouillon'
  AND COALESCE(f.prime_repas, 0) = 0
  AND NOT public.is_admin(f.user_id);
