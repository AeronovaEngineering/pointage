-- Nouveau statut de demande : « annulée » (par l'employé ou l'administration).
-- Fichier séparé : une valeur d'enum doit exister avant d'être utilisée.
ALTER TYPE public.demande_statut ADD VALUE IF NOT EXISTS 'annule';
