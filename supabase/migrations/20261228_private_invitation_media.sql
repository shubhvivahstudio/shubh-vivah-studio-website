-- Make customer-uploaded invitation media private.
-- Existing bucket has been audited: no objects are currently stored in it,
-- and none of the six saved invitations contains a URL into this bucket.
UPDATE storage.buckets
SET public = false
WHERE id = 'svs-invitation-media';

-- Customers may create signed previews only for files in their own user folder.
DROP POLICY IF EXISTS "SVS users read own invitation media" ON storage.objects;
CREATE POLICY "SVS users read own invitation media"
  ON storage.objects
  FOR SELECT
  TO authenticated
  USING (
    bucket_id = 'svs-invitation-media'
    AND (storage.foldername(name))[1] = (SELECT auth.uid())::text
  );
