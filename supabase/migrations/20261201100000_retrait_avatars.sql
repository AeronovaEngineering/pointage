-- =============================================================
-- Retrait de la fonctionnalité « avatars » (abandonnée).
-- Sans effet si la migration des avatars n'a jamais été appliquée.
-- Date : 2026-12-01
-- =============================================================
DROP TABLE IF EXISTS public.avatars_profil CASCADE;
DROP FUNCTION IF EXISTS public.trg_avatars_profil_controle();

DROP POLICY IF EXISTS "avatars3d_lecture" ON storage.objects;
DROP POLICY IF EXISTS "avatars3d_depot" ON storage.objects;
DROP POLICY IF EXISTS "avatars3d_maj" ON storage.objects;
DROP POLICY IF EXISTS "avatars3d_suppr" ON storage.objects;

-- Le dossier de stockage « avatars-3d » : supprimé s'il est vide.
-- S'il contient des fichiers, videz-le puis supprimez-le depuis
-- Supabase → Storage (la suppression directe en SQL est bloquée).
DO $$
BEGIN
    DELETE FROM storage.buckets b
    WHERE b.id = 'avatars-3d'
      AND NOT EXISTS (SELECT 1 FROM storage.objects o WHERE o.bucket_id = 'avatars-3d');
EXCEPTION WHEN OTHERS THEN
    RAISE NOTICE 'Dossier avatars-3d non supprimé (%). À faire dans Supabase → Storage.', SQLERRM;
END $$;
