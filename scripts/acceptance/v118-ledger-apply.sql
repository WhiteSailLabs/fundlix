-- Isolated qualification only. No baselining: do not use this against a hosted database.
-- The fixture provides the exact SQL asset bytes and its own restricted runtime role.
\set ON_ERROR_STOP on
BEGIN;
-- Serialize checks/DDL/receipts in this database, including creation of the first receipt.
DO $$ BEGIN PERFORM pg_advisory_xact_lock(692,1); END $$;
CREATE SCHEMA IF NOT EXISTS qualification_migrations;
CREATE TABLE IF NOT EXISTS qualification_migrations.applied (
  id text PRIMARY KEY, digest bytea NOT NULL CHECK (octet_length(digest)=32), runtime_role oid NOT NULL, target_object oid NOT NULL
);

CREATE OR REPLACE FUNCTION pg_temp.apply_qualified_asset(requested text, asset bytea, target_role text)
RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $apply$
DECLARE
  -- Only add audited, single-transaction SQL assets, with a stable catalog anchor.
  supported constant jsonb := '{"daily-scheduled-grant":"open_etf_runtime.daily_scheduled_grant"}';
  anchor text := supported->>requested;
  expected bytea := sha256(asset);
  target oid := to_regrole(quote_ident(target_role))::oid;
  previous qualification_migrations.applied%ROWTYPE;
  body text[];
BEGIN
  IF anchor IS NULL OR EXISTS (SELECT 1 FROM qualification_migrations.applied WHERE NOT (supported ? id)) THEN
    RAISE EXCEPTION USING ERRCODE='P0692', MESSAGE='unknown migration receipt';
  END IF;
  SELECT * INTO previous FROM qualification_migrations.applied WHERE id=requested;
  IF FOUND THEN
    IF previous.digest <> expected THEN
      RAISE EXCEPTION USING ERRCODE='P0693', MESSAGE='migration digest changed';
    END IF;
    IF previous.runtime_role IS DISTINCT FROM target OR
       previous.target_object IS DISTINCT FROM to_regclass(anchor)::oid THEN
      RAISE EXCEPTION USING ERRCODE='P0694', MESSAGE='recorded migration target is missing or different';
    END IF;
    RETURN 'skipped';
  END IF;
  IF to_regclass(anchor) IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE='P0695', MESSAGE='existing unrecorded migration target';
  END IF;
  -- This one vetted psql dialect has a comment preamble, ON_ERROR_STOP, one
  -- BEGIN/COMMIT envelope, and a quoted role placeholder. Reject other frames.
  body := regexp_match(convert_from(asset,'UTF8'),
    $frame$^(?:--[^\n]*\n)*\\set ON_ERROR_STOP on\nBEGIN;\n(.+)\nCOMMIT;\n?\Z$frame$);
  IF body IS NULL OR body[1] ~ '(^|\n)[[:blank:]]*\\' THEN
    RAISE EXCEPTION USING ERRCODE='P0696', MESSAGE='unsupported migration envelope';
  END IF;
  -- SPI inside a function rejects nested transaction control; an accidental
  -- internal COMMIT cannot commit the DDL independently of the receipt.
  EXECUTE replace(body[1], ':"runtime_role"', quote_ident(target_role));
  INSERT INTO qualification_migrations.applied VALUES(requested,expected,target,to_regclass(anchor)::oid);
  RETURN 'applied';
END;
$apply$;
SELECT pg_temp.apply_qualified_asset(:'asset_id', decode(:'asset_hex','hex'), :'runtime_role');
COMMIT;
