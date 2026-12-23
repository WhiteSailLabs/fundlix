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

# Exercise the real grant upgrade in the fixture's already-proven empty database.
# No additional cluster, production entry point, or externally supplied DSN.
qualify_daily_grant_upgrade() {
  local target=$1 grant=scripts/deploy/postgres-daily-scheduled-grant.sql
  local status=0 state before after oid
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
  # A nonexistent fixture role fails GRANT after CREATE TABLE/INDEX/POLICY inside the asset.
  admin_psql -d "$target" -v VERBOSITY=verbose -v runtime_role="absent_$suffix" -f - \
    < "$grant" >"$fixture_dir/upgrade-fault.log" 2>&1 || status=$?
  [[ $status == 3 ]] && grep -q '42704:' "$fixture_dir/upgrade-fault.log" || {
    echo 'Expected missing role inside the grant migration' >&2; return 1;
  }
  after=$(admin_psql -At -d "$target" -c "$state")
  [[ "$before" == "$after" &&
    $(admin_psql -At -d "$target" -c "SELECT to_regclass('open_etf_runtime.daily_scheduled_grant') IS NULL") == t ]] ||
    { echo 'Failed migration changed the old schema or its data' >&2; return 1; }
  admin_psql -d "$target" -v runtime_role="$role" -f - < "$grant"
  oid=$(admin_psql -At -d "$target" -c "SELECT 'open_etf_runtime.daily_scheduled_grant'::regclass::oid")
  status=0
  admin_psql -d "$target" -v VERBOSITY=verbose -v runtime_role="$role" -f - \
    < "$grant" >"$fixture_dir/upgrade-repeat.log" 2>&1 || status=$?
  # The historical raw SQL refuses duplicates. A future verified no-op is also acceptable.
  if ((status)); then
    [[ $status == 3 ]] && grep -q '42P07:' "$fixture_dir/upgrade-repeat.log" || {
      echo 'Unexpected repeated migration failure' >&2; return 1;
    }
  fi
  after=$(admin_psql -At -d "$target" -c "$state WHERE o.scheduled_grant_id IS NULL
    AND o.scheduled_grant_ordinal IS NULL AND o.scheduled_grant_dispatched IS FALSE")
  [[ "$before" == "$after" &&
    $(admin_psql -At -d "$target" -c "SELECT 'open_etf_runtime.daily_scheduled_grant'::regclass::oid") == "$oid" ]] ||
    { echo 'Reapplying the grant migration changed the old row or replaced the table' >&2; return 1; }
  echo 'Daily grant upgrade preserved original rows, rolled back the fault and tolerated safe retry'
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
