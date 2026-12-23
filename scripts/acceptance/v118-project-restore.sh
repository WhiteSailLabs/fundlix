# Sourced by v118-postgres.sh after it creates a disposable database and role.
# All dump, tar and comparison files live under its mode-0700 temporary root.
checkpoint_action() {
  local connection="$1" action="$2" project_path="$3"
  env -i PATH="$PATH" LANG=C TMPDIR="$fixture_dir" OPEN_ETF_AGENT_RUNTIME_STORE=postgres \
    OPEN_ETF_AGENT_RUNTIME_DATABASE_URL="$connection" \
    node scripts/acceptance/v118-project-restore.mjs "$action" "$project_path"
}

create_checkpoint_database() {
  admin_psql -d postgres -v db="$1" -v app_role="$role" <<'SQL'
CREATE DATABASE :"db";
REVOKE ALL ON DATABASE :"db" FROM PUBLIC;
GRANT CONNECT ON DATABASE :"db" TO :"app_role";
SQL
}

qualify_added_case() {
  local name="$1" test_path="$2" target="${1}_$suffix" tap="$fixture_dir/${1}.tap"
  local status=0
  create_checkpoint_database "$target" || return 1
  admin_psql -d "$target" -v runtime_role="$role" -f - < "$schema" || return 1
  env -i PATH="$PATH" LANG=C TMPDIR="$fixture_dir" OPEN_ETF_TEST_POSTGRES_URL="${url%/*}/$target" \
    node --test --test-reporter=tap "$test_path" >"$tap" 2>&1 || status=$?
  printf '%s qualification\n' "$name"
  awk '
    /^# (tests|pass|fail|cancelled|skipped|todo) [0-9]+$/ || /^not ok [0-9]+ - / {print; next}
    /code: / && match($0, /[\047"][A-Z][A-Z0-9_]+[\047"]/) {print "Failure code " substr($0,RSTART+1,RLENGTH-2); next}
    /at / && match($0, /(test|src)\/[a-z0-9A-Z_./-]+\.mjs:[0-9]+:[0-9]+/) {print "Failure location " substr($0,RSTART,RLENGTH)}
  ' "$tap"
  if ((status)); then return "$status"; fi
  awk '
    /^# tests [0-9]+$/ { tests=$3 }
    /^# pass [0-9]+$/ { passed=$3 }
    END { exit !(tests > 0 && passed == tests) }
  ' "$tap"
}

# Apply the exact packaging input through the qualification transaction; never read a hosted DSN.
fixture_ledger_apply() {
  local db=$1 asset=$2 target_role=$3 hex
  hex=$(od -An -tx1 -v "$asset" | tr -d ' \n')
  admin_psql -At -d "$db" -v VERBOSITY=verbose -v asset_id=daily-scheduled-grant -v runtime_role="$target_role" -v asset_hex="$hex" \
    -c "SET statement_timeout='25s'; SET lock_timeout='20s'" -f - < scripts/acceptance/v118-ledger-apply.sql
}

# Clone only the freshly seeded fixture; keep the serial rollback/retry case independent.
qualify_ledger_contention() {
  local original=$1 grant=$2 state=$3 before=$4 race="ledger_race_$suffix"
  local locks holder left right failed=0 results digest intact after
  admin_psql -d postgres -v race="$race" -v original="$original" -v app="$role" <<'SQL'
CREATE DATABASE :"race" TEMPLATE :"original";
REVOKE ALL ON DATABASE :"race" FROM PUBLIC;
GRANT CONNECT ON DATABASE :"race" TO :"app";
SQL
  # Audit committed creation of the actual table, not just what each runner reports.
  admin_psql -d "$race" <<'SQL'
CREATE TABLE public.qualify_grant_creations (object_id oid NOT NULL);
CREATE FUNCTION public.qualify_watch_ddl() RETURNS event_trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO public.qualify_grant_creations
    SELECT objid FROM pg_event_trigger_ddl_commands()
    WHERE command_tag='CREATE TABLE' AND object_type='table' AND object_identity='open_etf_runtime.daily_scheduled_grant';
END $$;
CREATE EVENT TRIGGER qualify_watch_ddl ON ddl_command_end WHEN TAG IN ('CREATE TABLE')
  EXECUTE FUNCTION public.qualify_watch_ddl();
SQL
  locks="SELECT * FROM pg_locks WHERE locktype='advisory' AND classid=692 AND objid=1
    AND objsubid=2 AND mode='ExclusiveLock' AND database=(SELECT oid FROM pg_database WHERE datname=current_database())"
  # The holder releases *only* after seeing two backend PIDs waiting for the
  # actual migration lock. A scheduler that runs the clients serially must fail.
  admin_psql -d "$race" >"$fixture_dir/ledger-holder.log" 2>&1 <<SQL &
SET statement_timeout='15s';
BEGIN;
SELECT pg_advisory_xact_lock(692,1);
DO \$wait\$ BEGIN
  WHILE (SELECT count(DISTINCT pid) FROM ($locks) q WHERE NOT granted) <> 2 LOOP
    PERFORM pg_sleep(0.05);
  END LOOP;
END \$wait\$;
COMMIT;
SQL
  holder=$!
  if ! admin_psql -d "$race" >"$fixture_dir/ledger-ready.log" 2>&1 <<SQL
SET statement_timeout='7s';
DO \$wait\$ BEGIN
  WHILE NOT EXISTS (SELECT FROM ($locks) q WHERE granted) LOOP PERFORM pg_sleep(0.05); END LOOP;
END \$wait\$;
SQL
  then
    wait "$holder" || :
    echo 'The qualification holder never acquired the migration lock' >&2; return 1
  fi
  fixture_ledger_apply "$race" "$grant" "$role" >"$fixture_dir/ledger-left.out" 2>"$fixture_dir/ledger-left.err" & left=$!
  fixture_ledger_apply "$race" "$grant" "$role" >"$fixture_dir/ledger-right.out" 2>"$fixture_dir/ledger-right.err" & right=$!
  wait "$holder" || failed=1; wait "$left" || failed=1; wait "$right" || failed=1
  results=$(LC_ALL=C sort "$fixture_dir/ledger-left.out" "$fixture_dir/ledger-right.out")
  [[ $failed == 0 && $results == $'applied\nskipped' ]] ||
    { echo 'Expected two simultaneous lock waiters with one apply and one skip' >&2; return 1; }
  digest=$(sha256sum "$grant"); digest=${digest%% *}
  intact=$(admin_psql -At -d "$race" -v expected="$digest" -v app="$role" <<'SQL'
SELECT (SELECT count(*)=1 AND bool_and(id='daily-scheduled-grant' AND encode(digest,'hex')=:'expected'
  AND runtime_role=to_regrole(quote_ident(:'app'))::oid AND target_object='open_etf_runtime.daily_scheduled_grant'::regclass::oid)
  FROM qualification_migrations.applied)
  AND (SELECT count(*)=1 AND bool_and(object_id='open_etf_runtime.daily_scheduled_grant'::regclass::oid)
       FROM public.qualify_grant_creations);
SQL
)
  after=$(admin_psql -At -d "$race" -c "$state WHERE o.scheduled_grant_id IS NULL
    AND o.scheduled_grant_ordinal IS NULL AND o.scheduled_grant_dispatched IS FALSE")
  [[ $intact == t && $after == "$before" ]] ||
    { echo 'Concurrent upgrade changed the original rows or did not commit exactly one table/receipt' >&2; return 1; }
  echo 'Two blocked PostgreSQL clients returned one apply and one skip; one table/receipt, original rows retained'
}

qualify_daily_grant_upgrade() {
  local target=$1 grant=scripts/deploy/postgres-daily-scheduled-grant.sql
  local status=0 state before after oid receipt
  admin_psql -d "$target" -v runtime_role="$role" -f - < scripts/deploy/postgres-daily-watch.sql
  admin_psql -d "$target" -v runtime_role="$role" <<'SQL'
SET ROLE :"runtime_role";
SET open_etf_runtime.scope = 'old-daily-fixture';
SET search_path = open_etf_runtime, pg_catalog;
INSERT INTO daily_binding(origin) VALUES ('fresh');
INSERT INTO daily_watch(id,position,question,local_time,enabled,after_ms,email_enabled,question_revision)
VALUES ('w' || repeat('1',24),1,'existing watch','09:00',1,1,0,1);
INSERT INTO daily_occurrence(watch_id,day,instant,question,conversation_id,message_id,run_id,status,email_state)
VALUES ('w' || repeat('1',24),'2026-01-02',1,'existing question','c1','m1','r1','completed','off');
SQL
  # Preserve all old fields, not just row counts, and require the new fields' safe defaults.
  state="SELECT jsonb_build_array(to_jsonb(b),to_jsonb(w),
           to_jsonb(o)-'scheduled_grant_id'-'scheduled_grant_ordinal'-'scheduled_grant_dispatched')
         FROM open_etf_runtime.daily_binding b JOIN open_etf_runtime.daily_watch w USING(scope)
         JOIN open_etf_runtime.daily_occurrence o ON (o.scope,o.watch_id)=(w.scope,w.id)"
  before=$(admin_psql -At -d "$target" -c "$state")
  [[ -n "$before" ]] || return 1
  qualify_ledger_contention "$target" "$grant" "$state" "$before"
  # A nonexistent fixture role fails GRANT after CREATE TABLE/INDEX/POLICY inside the asset.
  fixture_ledger_apply "$target" "$grant" "absent_$suffix" >"$fixture_dir/upgrade-fault.log" 2>&1 || status=$?
  [[ $status == 3 ]] && grep -q '42704:' "$fixture_dir/upgrade-fault.log" || {
    echo 'Expected missing role inside the grant migration' >&2; return 1;
  }
  after=$(admin_psql -At -d "$target" -c "$state")
  [[ "$before" == "$after" &&
    $(admin_psql -At -d "$target" -c "SELECT to_regclass('open_etf_runtime.daily_scheduled_grant') IS NULL AND to_regclass('qualification_migrations.applied') IS NULL") == t ]] ||
    { echo 'Failed migration changed data, schema, or receipt' >&2; return 1; }
  receipt=$(fixture_ledger_apply "$target" "$grant" "$role")
  [[ $receipt == applied ]] || { echo 'Missing first-apply receipt' >&2; return 1; }
  oid=$(admin_psql -At -d "$target" -c "SELECT 'open_etf_runtime.daily_scheduled_grant'::regclass::oid")
  receipt=$(fixture_ledger_apply "$target" "$grant" "$role")
  [[ $receipt == skipped ]] || { echo 'Duplicate migration was not skipped' >&2; return 1; }
  cp "$grant" "$fixture_dir/changed-grant.sql"
  printf '\n' >> "$fixture_dir/changed-grant.sql"
  status=0
  fixture_ledger_apply "$target" "$fixture_dir/changed-grant.sql" "$role" >"$fixture_dir/upgrade-drift.log" 2>&1 || status=$?
  [[ $status == 3 ]] && grep -q 'P0693:' "$fixture_dir/upgrade-drift.log" || {
    echo 'Changed bytes were not rejected' >&2; return 1;
  }
  admin_psql -d "$target" -c "INSERT INTO qualification_migrations.applied SELECT 'unrecognized',digest,runtime_role,target_object FROM qualification_migrations.applied"
  status=0
  fixture_ledger_apply "$target" "$grant" "$role" >"$fixture_dir/upgrade-unknown.log" 2>&1 || status=$?
  [[ $status == 3 ]] && grep -q 'P0692:' "$fixture_dir/upgrade-unknown.log" || {
    echo 'Unknown migration receipt was not rejected' >&2; return 1;
  }
  after=$(admin_psql -At -d "$target" -c "$state WHERE o.scheduled_grant_id IS NULL
    AND o.scheduled_grant_ordinal IS NULL AND o.scheduled_grant_dispatched IS FALSE")
  [[ "$before" == "$after" &&
    $(admin_psql -At -d "$target" -c "SELECT 'open_etf_runtime.daily_scheduled_grant'::regclass::oid") == "$oid" ]] ||
    { echo 'Reapplying the grant migration changed the old row or replaced the table' >&2; return 1; }
  echo 'Daily grant upgrade retained old rows, rolled back DDL and receipt, skipped replay, and rejected drift/unknown'
}

restore_project_checkpoint() {
  local project_path="$fixture_dir/project" checkpoint="$fixture_dir/checkpoint"
  local empty_db="empty_$suffix" restored_db="restored_$suffix"
  local active owner_count target extra_status=0
  mkdir -p "$checkpoint"
  qualify_added_case driver test/v118-driver-commit-ack.test.mjs || extra_status=1
  qualify_added_case permissions test/v118-role-immutability.test.mjs || extra_status=1
  qualify_added_case five test/v118-five-slot-owner-crash.test.mjs || extra_status=1
  checkpoint_action "$url" seed "$project_path"
  checkpoint_action "$url" snapshot "$project_path" >"$fixture_dir/before.json"

  # The writers were short-lived Node processes. Freeze reconnection and check
  # there are no remaining source clients before capturing either half.
  admin_psql -d postgres -v db="$database" -v app_role="$role" <<'SQL'
REVOKE CONNECT ON DATABASE :"db" FROM :"app_role";
SQL
  active=$(admin_psql -At -d postgres -v db="$database" <<'SQL'
SELECT COUNT(*) FROM pg_stat_activity WHERE datname=:'db';
SQL
)
  [[ "$active" == 0 ]] || { echo 'Source database still has a connected client' >&2; return 1; }
  docker exec "$container" pg_dump -U postgres -d "$database" --format=custom \
    --no-owner --schema=open_etf_runtime >"$checkpoint/runtime.dump"
  tar -C "$fixture_dir" -cf "$checkpoint/workspace.tar" project
  (cd "$checkpoint" && sha256sum runtime.dump workspace.tar > checksums && sha256sum --check checksums)
  mv "$project_path" "$fixture_dir/quiesced-source"
  tar -C "$fixture_dir" -xf "$checkpoint/workspace.tar"

  for target in "$empty_db" "$restored_db"; do
    create_checkpoint_database "$target"
  done
  admin_psql -d "$empty_db" -v runtime_role="$role" -f - < "$schema"
  checkpoint_action "${url%/*}/$empty_db" empty "$project_path"
  owner_count=$(admin_psql -At -d "$empty_db" -c 'SELECT COUNT(*) FROM open_etf_runtime.owner_bindings')
  [[ "$owner_count" == 0 ]] || { echo 'Empty-database read created an owner' >&2; return 1; }

  docker exec -i "$container" pg_restore -U postgres -d "$restored_db" \
    --exit-on-error --single-transaction --no-owner <"$checkpoint/runtime.dump"
  checkpoint_action "${url%/*}/$restored_db" snapshot "$project_path" >"$fixture_dir/after.json"
  cmp -s "$fixture_dir/before.json" "$fixture_dir/after.json" || {
    echo 'Restored Project receipt, tickets or budget counters changed' >&2; return 1;
  }
  node --input-type=module - "$fixture_dir/after.json" <<'JS'
import {readFileSync} from 'node:fs';
const state = JSON.parse(readFileSync(process.argv[2], 'utf8'));
console.log('Paired restore matched answer SHA-256', state.answer, 'and report SHA-256', state.report);
console.log('Original receipts and absolute workspace matched;', state.tickets.length,
  'original tickets;', state.usage.model, 'model debits;', state.usage.tool, 'tool debits');
JS
  qualify_daily_grant_upgrade "$empty_db"
  return "$extra_status"
}
