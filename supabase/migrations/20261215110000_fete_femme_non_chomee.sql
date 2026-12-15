-- =====================================================================
-- 13 août (Fête de la Femme) : non chômée chez Aeronova — journée normale
-- de travail (repos = non payé). Elle était comptée comme férié en 2026
-- parce que la ligne 2027 était « récurrente » (même jour chaque année).
--  * les jours fériés 2027 ne sont plus récurrents (dates fixées par année)
--  * le 13 août est retiré de la liste
--  * bilans 2026 recalculés
-- =====================================================================
UPDATE public.jours_feries SET recurrent = false
WHERE date BETWEEN DATE '2027-01-01' AND DATE '2027-12-31';

DELETE FROM public.jours_feries
WHERE to_char(date, 'MM-DD') = '08-13' AND libelle ILIKE '%femme%';

SELECT COUNT(*) FROM public._generer_bilans_heures_sup_annee(2026, NULL);
