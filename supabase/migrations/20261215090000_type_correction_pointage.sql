-- Nouveau type de demande : correction de pointage (sortie / pause oubliées).
-- Fichier séparé : une valeur d'enum doit exister avant d'être utilisée.
ALTER TYPE public.demande_type ADD VALUE IF NOT EXISTS 'correction_pointage';
