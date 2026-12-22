-- Optional capability. Apply after the Daily Watch ledger as its migration
-- owner. Never run as the application login or against production for tests.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path = pg_catalog, open_etf_runtime;
CREATE TABLE open_etf_runtime.daily_scheduled_grant (
  scope text NOT NULL DEFAULT open_etf_runtime.scope_key(),
  watch_id text NOT NULL,
  grant_id text NOT NULL,
  policy jsonb NOT NULL CHECK (jsonb_typeof(policy) = 'object' AND octet_length(policy::text) <= 4096),
  active boolean NOT NULL DEFAULT true,
  last_ordinal bigint NOT NULL DEFAULT 0 CHECK (last_ordinal >= 0),
  PRIMARY KEY(scope,watch_id,grant_id),
  FOREIGN KEY(scope,watch_id) REFERENCES open_etf_runtime.daily_watch(scope,id)
);
CREATE UNIQUE INDEX daily_scheduled_grant_current
  ON open_etf_runtime.daily_scheduled_grant(scope,watch_id) WHERE active;
ALTER TABLE open_etf_runtime.daily_scheduled_grant ENABLE ROW LEVEL SECURITY;
ALTER TABLE open_etf_runtime.daily_scheduled_grant FORCE ROW LEVEL SECURITY;
CREATE POLICY owner_scope ON open_etf_runtime.daily_scheduled_grant
  USING (scope = open_etf_runtime.scope_key())
  WITH CHECK (scope = open_etf_runtime.scope_key());
REVOKE ALL ON open_etf_runtime.daily_scheduled_grant FROM PUBLIC;
GRANT SELECT, INSERT ON open_etf_runtime.daily_scheduled_grant TO :"runtime_role";
GRANT UPDATE(active,last_ordinal) ON open_etf_runtime.daily_scheduled_grant TO :"runtime_role";

ALTER TABLE open_etf_runtime.daily_occurrence
  ADD COLUMN scheduled_grant_id text,
  ADD COLUMN scheduled_grant_ordinal bigint,
  ADD COLUMN scheduled_grant_dispatched boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT daily_scheduled_grant_pair CHECK (
    (scheduled_grant_id IS NULL AND scheduled_grant_ordinal IS NULL AND NOT scheduled_grant_dispatched)
    OR
    (scheduled_grant_id IS NOT NULL AND scheduled_grant_ordinal IS NOT NULL
      AND scheduled_grant_ordinal > 0 AND email_state = 'off' AND NOT imported)
  ),
  ADD FOREIGN KEY(scope,watch_id,scheduled_grant_id)
    REFERENCES open_etf_runtime.daily_scheduled_grant(scope,watch_id,grant_id),
  ADD UNIQUE(scope,watch_id,scheduled_grant_id,scheduled_grant_ordinal);

-- Once a Watch has opted in, neither an old writer nor a revoked grant may
-- quietly claim its later occurrences through the legacy provider path.
CREATE FUNCTION open_etf_runtime.enforce_daily_scheduled_grant_claim()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, open_etf_runtime
AS $grant$
BEGIN
  IF NOT NEW.imported AND NEW.scheduled_grant_id IS NULL AND EXISTS (
    SELECT 1 FROM open_etf_runtime.daily_scheduled_grant
    WHERE scope = NEW.scope AND watch_id = NEW.watch_id
  ) THEN
    RETURN NULL;
  END IF;
  RETURN NEW;
END;
$grant$;
CREATE TRIGGER enforce_daily_scheduled_grant_claim BEFORE INSERT
  ON open_etf_runtime.daily_occurrence FOR EACH ROW
  EXECUTE FUNCTION open_etf_runtime.enforce_daily_scheduled_grant_claim();

CREATE FUNCTION open_etf_runtime.revoke_daily_grant_on_watch_edit()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, open_etf_runtime
AS $edit$
BEGIN
  IF ROW(OLD.question, OLD.question_revision, OLD.local_time, OLD.enabled, OLD.after_ms,
         OLD.config_version, OLD.email_enabled, OLD.email_version, OLD.digest_version) IS DISTINCT FROM
     ROW(NEW.question, NEW.question_revision, NEW.local_time, NEW.enabled, NEW.after_ms,
         NEW.config_version, NEW.email_enabled, NEW.email_version, NEW.digest_version) THEN
    UPDATE open_etf_runtime.daily_scheduled_grant
      SET active = false WHERE scope = NEW.scope AND watch_id = NEW.id AND active;
  END IF;
  RETURN NEW;
END;
$edit$;
CREATE TRIGGER revoke_daily_grant_on_watch_edit AFTER UPDATE
  ON open_etf_runtime.daily_watch FOR EACH ROW
  EXECUTE FUNCTION open_etf_runtime.revoke_daily_grant_on_watch_edit();

-- Older digest workers do not understand the research-only marker. Refuse a
-- newly claimed digest containing such a row before any sender sees it.
CREATE FUNCTION open_etf_runtime.enforce_research_only_digest()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, open_etf_runtime
AS $digest$
BEGIN
  IF NOT NEW.imported AND EXISTS (
    SELECT 1
    FROM jsonb_array_elements(NEW.rows_json::jsonb) AS entry(item)
    JOIN open_etf_runtime.daily_occurrence occurrence ON occurrence.watch_id = entry.item->>'watchId'
    WHERE occurrence.scope = NEW.scope AND occurrence.day = NEW.day
      AND occurrence.scheduled_grant_id IS NOT NULL
  ) THEN
    RETURN NULL;
  END IF;
  RETURN NEW;
END;
$digest$;
CREATE TRIGGER enforce_research_only_digest BEFORE INSERT
  ON open_etf_runtime.daily_digest_day FOR EACH ROW
  EXECUTE FUNCTION open_etf_runtime.enforce_research_only_digest();
COMMIT;
