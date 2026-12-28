-- Tie each customer payment to exactly one saved invitation.
-- Existing order rows are preserved; the new column is nullable for historical compatibility.
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS invitation_id text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'orders_invitation_id_fkey'
      AND conrelid = 'public.orders'::regclass
  ) THEN
    ALTER TABLE public.orders
      ADD CONSTRAINT orders_invitation_id_fkey
      FOREIGN KEY (invitation_id)
      REFERENCES public.invitations(id)
      ON DELETE SET NULL;
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS orders_invitation_id_idx
  ON public.orders(invitation_id);

-- At most one unpaid payment request may exist for an invitation. This also
-- closes the race where two owner sessions create requests at the same time.
CREATE UNIQUE INDEX IF NOT EXISTS orders_one_unpaid_invitation_payment_idx
  ON public.orders(invitation_id)
  WHERE invitation_id IS NOT NULL AND payment_status = 'unpaid';

-- Public guest pages call get_public_invitation(id). The public RPC remains
-- SECURITY INVOKER. A narrowly scoped helper in the non-exposed private schema
-- validates that the exact requested invitation is owner-published or paid.
CREATE OR REPLACE FUNCTION private.can_view_public_invitation(p_id text)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  IF p_id IS NULL
     OR length(p_id) > 200
     OR pg_catalog.current_setting('svs.public_invitation_id', true) IS DISTINCT FROM p_id THEN
    RETURN false;
  END IF;

  RETURN EXISTS (
    SELECT 1
    FROM public.invitations AS i
    WHERE i.id = p_id
      AND (
        EXISTS (
          SELECT 1
          FROM public.profiles AS p
          WHERE p.id = i.user_id
            AND p.role = 'admin'
        )
        OR EXISTS (
          SELECT 1
          FROM public.orders AS o
          WHERE o.invitation_id = i.id
            AND o.customer_id = i.user_id
            AND o.payment_status = 'paid'
            AND o.currency = 'INR'
            AND o.design_name = CASE i.template
              WHEN 'card-01' THEN 'Royal Red'
              WHEN 'card-02' THEN 'Royal Emerald'
              WHEN 'card-03' THEN 'Ivory Couture'
              ELSE ''
            END
        )
      )
  );
END;
$function$;

REVOKE ALL ON FUNCTION private.can_view_public_invitation(text) FROM PUBLIC;
GRANT USAGE ON SCHEMA private TO anon, authenticated;
GRANT EXECUTE ON FUNCTION private.can_view_public_invitation(text) TO anon, authenticated;

-- Retain the exact-ID request guard and add the paid/admin eligibility check.
DROP POLICY IF EXISTS "Public guest invitation by exact id" ON public.invitations;
CREATE POLICY "Public guest invitation by exact id"
  ON public.invitations
  FOR SELECT
  TO anon, authenticated
  USING (
    id = (SELECT pg_catalog.current_setting('svs.public_invitation_id', true))
    AND (SELECT private.can_view_public_invitation(id))
  );

-- The invoker RPC must be able to SELECT the row so that RLS can decide.
GRANT SELECT ON TABLE public.invitations TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.get_public_invitation(p_id text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
DECLARE
  invitation_data jsonb;
BEGIN
  IF p_id IS NULL OR length(p_id) > 200 THEN
    RETURN NULL;
  END IF;

  PERFORM pg_catalog.set_config('svs.public_invitation_id', p_id, true);

  SELECT i.data
    INTO invitation_data
  FROM public.invitations AS i
  WHERE i.id = p_id
  LIMIT 1;

  RETURN invitation_data;
END;
$function$;

REVOKE ALL ON FUNCTION public.get_public_invitation(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_public_invitation(text) TO anon, authenticated;
