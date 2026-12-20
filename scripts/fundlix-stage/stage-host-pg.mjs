// The candidate's already installed pg dependency is the only non-core module.
// This process cannot mutate PostgreSQL; read-only transaction, local timeouts.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const sha=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const scope=(workspace,kind,id)=>sha([workspace,kind,id]);
try {
  const [app]=process.argv.slice(2);
  const cfg=JSON.parse(readFileSync(0,'utf8'));
  const {Client}=createRequire(app+'/package.json')('pg');
  const pg=new Client({connectionString:process.env.OPEN_ETF_AGENT_RUNTIME_DATABASE_URL,connectionTimeoutMillis:4500});
  try {
    await pg.connect(); await pg.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await pg.query("SET LOCAL statement_timeout='6s'");
    await pg.query("SET LOCAL lock_timeout='2s'");
    const {rows:[id]}=await pg.query(`SELECT current_database() AS db, current_user AS role,
      session_user AS login, pg_catalog.host(pg_catalog.inet_server_addr()) AS host,
      pg_catalog.inet_server_port() AS port, g.rolsuper OR g.rolbypassrls OR g.rolcreatedb OR
      g.rolcreaterole OR g.rolreplication OR has_database_privilege(current_user,current_database(),'CREATE')
      OR has_schema_privilege(current_user,'open_etf_runtime','CREATE') AS elevated,
      current_setting('transaction_read_only')='on' AS ro
      FROM pg_catalog.pg_roles g WHERE g.rolname=current_user`);
    if (!id || id.db!==cfg.db || id.role!==cfg.user || id.login!==cfg.user || id.port!==cfg.port ||
        id.host!==cfg.server || id.elevated!==false || id.ro!==true) throw Error('ROLE_SCOPE');
    const {rows:[rls]}=await pg.query(`SELECT count(*)::integer AS protected
      FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='open_etf_runtime' AND c.relname IN ('owner_bindings','runs','requests','publication_versions')
      AND c.relrowsecurity AND c.relforcerowsecurity AND pg_catalog.row_security_active(c.oid)`);
    if(rls.protected!==4) throw Error('RLS_SCOPE');
    const set=(name)=>pg.query("SELECT set_config('open_etf_runtime.scope',$1,true)",[name]);
    const admission='endpoint-'+sha({endpoint:new URL(cfg.endpoint).href,mode:'live'});
    await set(scope(cfg.projectId,'admission',admission));
    const {rows:[installed]}=await pg.query('SELECT count(*)::integer AS seen FROM open_etf_runtime.capacity WHERE route_id=$1',[admission]);
    if(installed.seen!==1) throw Error('MISSING_CAPACITY_REGISTRATION');
    const {rows:reservations}=await pg.query('SELECT run_id,state FROM open_etf_runtime.requests WHERE run_id=ANY($1::text[])',[cfg.runIds]);
    const states=[];
    for(const runId of cfg.runIds){
      await set(scope(cfg.projectId,'session',runId));
      const {rows:[state]}=await pg.query(`SELECT EXISTS(SELECT 1 FROM open_etf_runtime.owner_bindings) AS owner,
        EXISTS(SELECT 1 FROM open_etf_runtime.runs WHERE run_id=$1) AS run,
        EXISTS(SELECT 1 FROM open_etf_runtime.publication_versions WHERE run_id=$1) AS publication`,[runId]);
      const marks=reservations.filter(r=>r.run_id===runId).map(r=>r.state);
      if(marks.length>1) throw Error('MORE_THAN_ONE_REQUEST');
      // A dispatched database intent is *not* proof of reaching the provider.
      const value=marks[0]==='completed' && state.run && state.publication?'returned':
        (!state.owner && !state.run && !state.publication && !marks.length?'not_sent':'unknown');
      states.push({runId,state:value});
    }
    await pg.query('ROLLBACK'); process.stdout.write(JSON.stringify(states));
  } finally { await pg.end().catch(()=>{}); }
} catch { process.exitCode=2; }
