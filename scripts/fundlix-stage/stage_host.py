"""Private Stage adapter. Fixed wrappers receive only stage_run's documented argv."""
import base64, datetime as dt, hashlib, io, json, os, re, shlex, stat, subprocess, sys, tarfile, tempfile
from pathlib import Path
from urllib.parse import unquote, urlsplit
import stage_handoff as H

HERE=Path(__file__).resolve().parent
BASE={"PATH":"/usr/bin:/bin","LANG":"C","LC_ALL":"C"}
DSN="OPEN_ETF_AGENT_RUNTIME_DATABASE_URL"
STORE="OPEN_ETF_AGENT_RUNTIME_STORE"
OFFICIAL="https://api.openai.com/v1/responses"
ENTRY="dist/src/research-cli.mjs"
CODES=r"[A-Z0-9_]{1,72}"

class NoNativeLaunch(Exception):
    def __init__(self,candidate,run_id,attempt):
        self.attestation=dict(schema="fundlix-stage-submit-local@1",state="never-launched",reason="STAGE_BROKER_REFUSED",
                              candidateSha=candidate,runId=run_id,attempt=attempt)

def check(ok,code): H.require(ok,code)
def strict(path): return H.absolute(path)
def blob(p,limit=2*1024**2): return H.read_regular(p,limit)
def private(p): return H.decode(H.read_regular(strict(p),131072,owner_only=True))
def stamp(t): return t.strftime("%Y-%m-%dT%H:%M:%SZ")
def run(argv,env=BASE,data=None,timeout=14):
    r=subprocess.run(list(map(str,argv)),input=data,stdin=None if data is not None else subprocess.DEVNULL,
                     stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,env=env,timeout=timeout,check=False)
    check(len(r.stdout)<=2*1024**2,"CHILD_OUTPUT_INVALID")
    return r.returncode,r.stdout

def launch_json(argv,env,data=None,fail="CHILD_READ_FAILED"):
    rc,raw=run(argv,env,data)
    check(rc==0,fail)
    return H.decode(raw)

def pg_environment(cfg):
    p=strict(cfg["pgEnvironment"])
    text=H.read_regular(p,16768,owner_only=True).decode("utf-8")
    env={}
    for line in text.splitlines():
        if not line or line.lstrip().startswith("#"): continue
        m=re.fullmatch(r"(?:export[ \t]+)?([A-Z_]+)=(.*)",line.strip())
        if not m or m[1] not in (STORE,DSN): continue
        fields=shlex.split(m[2])
        check(len(fields)==1 and m[1] not in env,"STAGE_PG_ENV_INVALID")
        env[m[1]]=fields[0]
    check(set(env)=={STORE,DSN} and env[STORE]=="postgres","STAGE_PG_ENV_INVALID")
    u=urlsplit(env[DSN]);p=cfg["postgres"]
    check(u.scheme in ("postgres","postgresql") and u.hostname in ("127.0.0.1","localhost","::1") and
          u.hostname==p["host"] and (u.port or 5432)==p["port"] and unquote(u.username or "")==p["user"] and
          unquote(u.path[1:])==p["db"] and bool(u.password) and not u.query and not u.fragment,
          "STAGE_PG_ENDPOINT_SCOPE")
    return BASE|env

def binding_for(cfg,bundle_p):
    bundle_p=strict(bundle_p);root=bundle_p.parent
    check(bundle_p.name=="bundle.json" and bundle_p.is_relative_to(strict(cfg["inbox"])),"BUNDLE_OUTSIDE_MANAGED_INBOX")
    bundle=H.decode(blob(bundle_p)); doctor=H.trusted_doctor(HERE/"release_doctor.py")
    binding=doctor["check"](bundle,root,None)["binding"]
    tasks_path=root/bundle["files"]["tasks"]["path"]
    tasks=H.verified_tasks(blob(tasks_path),binding)
    p=bundle["files"]["plan"]["path"]
    plan_bytes=doctor["filebytes"](root,p,Path(p).name,2*1024**2)
    check(H.matches(H.VERSION,binding["version"]),"STAGE_PLAN_SCOPE_MISMATCH")
    H.check_frozen_budget(plan_bytes,binding["planSha256"],cfg.get("versionBudget"))
    app=strict(strict(cfg["installs"])/binding["sha"])
    expected={f"version={binding['version']}",f"commit={binding['sha']}",f"tree={binding['tree']}","platform=linux/x64"}
    receipt=set(blob(app/"release.receipt",8192).decode("ascii").splitlines())
    check(expected.issubset(receipt) and blob(app/"install.sha256",1024).decode().split()==
          [binding["tarSha256"],"fundlix-linux-x64.tar.gz"],"INSTALLED_CANDIDATE_NOT_BOUND")
    node=strict(cfg["node"])
    # Validate the shipped installed bytes, not git checkout HEAD or launcher exit status.
    # Larger package integrity is checked once during PREPARE; the host install tree must stay immutable.
    return binding,tasks_path.parent,tasks,app,node,bundle,root

def verify_install(app,tar):
    roots={"dist","node_modules","package.json","package-lock.json","release.receipt"}
    indexed=set()
    with tarfile.open(tar,"r:gz") as ar:
        for member in ar:
            rp=Path(member.name)
            check(not rp.is_absolute() and rp.parts and rp.parts[0] in roots and ".." not in rp.parts
                  and rp not in indexed,"UNEXPECTED_INSTALLED_ARCHIVE_ENTRY")
            indexed.add(rp)
            p=app/rp
            if member.isdir(): check(p.is_dir() and strict(p)==p,"INSTALLED_TREE_MISMATCH")
            elif member.issym():
                check(rp.parts[:2]==("node_modules",".bin") and p.is_symlink() and os.readlink(p)==member.linkname
                      and p.resolve().is_relative_to(app/"node_modules"),"INSTALLED_SYMLINK_MISMATCH")
            else:
                check(member.isfile() and strict(p)==p,"INSTALLED_TREE_MISMATCH")
                contents=ar.extractfile(member)
                check(contents is not None and hashlib.sha256(blob(p,128*1024**2)).digest()==
                      hashlib.file_digest(contents,"sha256").digest(),"INSTALLED_CONTENT_MISMATCH")
    # Reject added JS files, package.json and directories which can change Node resolution.
    for root in ("dist","node_modules"):
        check(all(p.relative_to(app) in indexed for p in (app/root).rglob("*")),"UNEXPECTED_INSTALLED_FILE")
    check(Path(ENTRY) in indexed,"MISSING_RESEARCH_ENTRY")

def policy(cfg):
    pol=private(strict(cfg["control"])/H.POLICY_FILE)
    check(pol["evidenceMode"]=="local" and H.matches(H.UUID,pol["projectId"]) and H.matches(H.TARGET,pol["targetId"]),"INVALID_STAGE_POLICY")
    return pol
def project_args(cfg): return ["--project",str(strict(cfg["projectPath"]))]
def inspect(cfg,app,node,env,project_id):
    value=launch_json([node,app/ENTRY,"project","inspect",*project_args(cfg)],env,fail="NATIVE_PROJECT_INSPECT_FAILED")
    c=value["config"];g=c["gateway"]
    check(value["schemaVersion"]=="research-project-record@2" and value["projectId"]==project_id and value["persistence"]=="postgres@1"
          and g["endpoint"]==OFFICIAL and g["mode"]=="live" and g["protocol"]=="responses"
          and g["model"]=="gpt-6.3-astra" and not g.get("stream",False) and c["openAIResponsesProfile"]=="text-only-astra@1"
          and c["limits"]["model"]==c["limits"]["maxRounds"]==1, "STAGE_PROJECT_SCOPE_MISMATCH")
    return value

def open_bao_check(cfg):
    rc,body=run([strict(cfg["python"]),strict(cfg["officialRunner"]),"check"])
    lines=body.splitlines()
    check(rc==0 and len(lines)==3 and
          re.fullmatch(rb"SSH_OK CLI_[a-f0-9]{7,40}_OK TLS_OK OPENBAO_UNSEALED",lines[0]) is not None
          and lines[1]==b"STAGE_READ_200 PROD_READ_403 METADATA_403 CERT_LOGIN_OK"
          and lines[2]==b"AUTH_CHECK_OK", "EXISTING_STAGE_AUTH_REQUIRED")

def provider_key(cfg):
    from cryptography.hazmat.primitives import hashes,serialization
    from cryptography.hazmat.primitives.asymmetric import padding,rsa
    ephemeral=rsa.generate_private_key(public_exponent=65537,key_size=4096)
    pub=ephemeral.public_key().public_bytes(serialization.Encoding.DER,serialization.PublicFormat.SubjectPublicKeyInfo)
    rc,out=run([strict(cfg["python"]),strict(cfg["officialRunner"]),"handoff"],data=base64.b64encode(pub)+b"\n")
    check(rc==0,"EXISTING_STAGE_HANDOFF_REQUIRED")
    box=base64.b64decode(out.strip(),validate=True)
    check(len(box)==512,"EXISTING_STAGE_HANDOFF_INVALID")
    k=ephemeral.decrypt(box,padding.OAEP(mgf=padding.MGF1(hashes.SHA256()),algorithm=hashes.SHA256(),label=None))
    check(re.fullmatch(rb"[!-~]{12,1024}",k) is not None,"EXISTING_STAGE_KEY_INVALID")
    return k+b"\n"

def ensure_reports(batch):
    """Recover a transfer-omitted output directory, never create or replace evidence."""
    fd=os.open(strict(batch),os.O_DIRECTORY|os.O_NOFOLLOW)
    try:
        created=False
        try: os.mkdir("reports",mode=0o700,dir_fd=fd);created=True
        except FileExistsError: pass
        info=os.stat("reports",dir_fd=fd,follow_symlinks=False)
        check(stat.S_ISDIR(info.st_mode) and info.st_uid==os.geteuid() and
              info.st_mode&0o777==0o700,"OBSERVER_REPORT_DIRECTORY_UNSAFE")
        if created: os.fsync(fd)
    finally: os.close(fd)

def atomic_observation(ctrl,value):
    fd,p=tempfile.mkstemp(prefix=".stage-observation-",dir=ctrl)
    try:
        with os.fdopen(fd,"wb") as f:
            f.write((json.dumps(value,separators=(",",":"))+"\n").encode());f.flush();os.fsync(f.fileno())
        os.replace(p,ctrl/H.OBSERVATION_FILE)
        dirfd=os.open(ctrl,os.O_DIRECTORY)
        try: os.fsync(dirfd)
        finally: os.close(dirfd)
    finally:
        if os.path.exists(p): os.unlink(p)

def prepare(cfg,args):
    check(len(args)==1 or (len(args)==2 and H.matches(H.HEX64,args[1])),"STAGE_PREPARE_ARGUMENTS")
    preflight_nonce=args[1] if len(args)==2 else None
    binding,batch,tasks,app,node,bundle,root=binding_for(cfg,args[0])
    env=pg_environment(cfg)
    verify_install(app,root/bundle["files"]["tar"]["path"])
    pol=policy(cfg); proj=inspect(cfg,app,node,env,pol["projectId"])
    ids=[t["runId"] for t in tasks]
    payload=cfg["postgres"]|{"projectId":pol["projectId"],"endpoint":proj["config"]["gateway"]["endpoint"],"runIds":ids}
    rows=launch_json([node,HERE/"stage-host-pg.mjs",app],env,json.dumps(payload).encode(),"STAGE_PG_INVENTORY_FAILED")
    check(isinstance(rows,list) and [r["runId"] for r in rows]==ids and all(r["state"] in ("unknown","returned","not_sent") for r in rows),
          "STAGE_PG_INVENTORY_INVALID")
    for t,r in zip(tasks,rows,strict=True):
        # The host mirrors a frozen task into durable local storage before DB dispatch.
        # No report or PG row must mask a retained admission intent.
        for f in (strict(cfg["projectPath"])/"tasks"/(t["runId"]+".json"),batch/t["reportFile"]):
            if os.path.lexists(f) and r["state"]=="not_sent": r["state"]="unknown"
        r["caseId"]=t["caseId"]
    if all(r["state"]=="not_sent" for r in rows): open_bao_check(cfg)
    ensure_reports(batch)
    now=dt.datetime.now(dt.timezone.utc)
    atomic_observation(strict(cfg["control"]),dict(schema="fundlix.stage-observation/v1",binding=binding,
        scope="observe-frozen-batch",stageOnly=True,isolated=True,productionAccess=False,mailEnabled=False,
        schedulerEnabled=False,singleExecutor=True,providerProfile="gpt-6.3-astra",projectId=pol["projectId"],
        stageTargetId=pol["targetId"],projectPersistence="postgres@1",issuedAt=stamp(now),
        expiresAt=stamp(now+dt.timedelta(minutes=14)),runs=rows,preflightNonce=preflight_nonce))

def process(cfg,mode,args,env):
    a=args; check(len(a)>4 and a[1]=="research" and a[4:6]==project_args(cfg),"STAGE_COMMAND_SCOPE")
    cli=strict(a[0]);obs=private(strict(cfg["control"])/H.OBSERVATION_FILE);b=obs["binding"]
    app=strict(strict(cfg["installs"])/b["sha"]);node=strict(cfg["node"])
    check(cli==app/"bin"/"fundlix" and obs["projectId"]==policy(cfg)["projectId"],"STAGE_COMMAND_SCOPE")
    if mode=="read" and a[2:4]==["project","inspect"] and len(a)==6:
        return run([node,app/ENTRY,*a[2:]],env)
    check(len(a)>=10 and a[6]=="--run" and a[-2]=="--eval-batch","STAGE_COMMAND_SCOPE")
    rid=a[7];batch=strict(a[-1])
    # inbox contains only the trusted channel's events. Parent search is bounded within inbox.
    inbox=strict(cfg["inbox"])
    check(batch.is_relative_to(inbox),"STAGE_BATCH_SCOPE")
    dirs=[batch,*batch.parents]
    bundle_p=next((d/"bundle.json" for d in dirs if d.is_relative_to(inbox) and (d/"bundle.json").is_file()),None)
    check(bundle_p is not None,"MISSING_FROZEN_BUNDLE")
    bundle=H.decode(blob(bundle_p))
    tasks_path=strict(bundle_p.parent/bundle["files"]["tasks"]["path"])
    tasks_bytes=blob(tasks_path)
    check(tasks_path.parent==batch and H.digest(tasks_bytes)==b["tasksSha256"] and
          bundle["candidate"]["sha"]==b["sha"],"STAGE_TASK_BINDING")
    tasks=H.verified_tasks(tasks_bytes,b)
    t=next((t for t in tasks if t["runId"]==rid),None)
    check(t is not None,"RUN_NOT_IN_FROZEN_BATCH")
    if mode=="read" and a[2:4]==["run","report"] and len(a)==10:
        return run([node,app/ENTRY,*a[2:]],env)
    check(mode=="submit" and a[2:4]==["run","ask"] and a[8:13]==["--question",str(batch/t["questionFile"]),
          "--approve-provider","--approve-data","--approve-cost"] and len(a)==15,"STAGE_COMMAND_SCOPE")
    check(H.digest(blob(batch/t["questionFile"],65536))==t["promptSha256"],"STAGE_QUESTION_MISMATCH")
    claim=private(strict(cfg["control"])/("v"+b["version"]+".claim.json"))
    check((claim["candidate"],claim["planSha256"],claim["tasksSha256"],claim["projectId"])==
          (b["sha"],b["planSha256"],b["tasksSha256"],obs["projectId"]),"STAGE_CLAIM_REQUIRED")
    check(H.claim_size_matches(claim,b),"STAGE_CLAIM_REQUIRED")
    check(next((r["state"] for r in obs["runs"] if r["runId"]==rid),None)=="not_sent","RUN_ALREADY_OR_UNKNOWN")
    # stage_run fsyncs original per-run intent before calling submit; native ask independently prevents ID reuse.
    intents=H.read_regular(strict(cfg["control"])/("v"+b["version"]+".stage-events.jsonl"),65536,owner_only=True)
    check(intents.endswith(b"\n"),"STAGE_INTENT_TORN")
    entries=[H.decode(x) for x in intents.splitlines()]
    _,_,pending,_,_=H.managed_progress(intents,b["sha"],{x["runId"] for x in tasks})
    tail=entries[-1]
    check(rid in pending and tail[:3]==[b["sha"],rid,"intent"],"STAGE_INTENT_REQUIRED")
    return invoke_native(cfg,app,node,a[2:],env,b["sha"],rid,pending[rid])

def invoke_native(cfg,app,node,native_args,env,candidate,rid,nonce):
    try: secret=provider_key(cfg)
    except H.Block as e:
        # Only the fixed broker's explicit refusal/credential validation before any
        # call into native ask can attest zero possible model dispatch. Timeouts,
        # unexpected/partial protocol, and post-launch errors bypass this branch.
        if nonce is not None and str(e) in {"EXISTING_STAGE_HANDOFF_REQUIRED","EXISTING_STAGE_HANDOFF_INVALID","EXISTING_STAGE_KEY_INVALID"}:
            raise NoNativeLaunch(candidate,rid,nonce) from None
        raise
    return run([node,app/ENTRY,*native_args,"--key-stdin"],env,secret,timeout=cfg["askTimeout"])

def main(argv):
    mode=None
    try:
        check(os.geteuid()!=0,"STAGE_SERVICE_ACCOUNT_REQUIRED")
        mode,*args=argv; cfg=private(HERE/"host-config.json")
        if mode=="prepare": prepare(cfg,args);return 0
        check(mode in ("read","submit"),"STAGE_COMMAND_SCOPE")
        rc,result=process(cfg,mode,args,pg_environment(cfg))
        if rc==0:
            # The parent captures this over its local pipe, never sends raw output across SSH.
            # Return no raw report even if another caller asks us directly.
            if mode=="read" and args[2:4]==["project","inspect"]:
                p=H.decode(result);g=p["config"]["gateway"]
                safe=dict(projectId=p["projectId"],persistence=p["persistence"],
                          config=dict(gateway=dict(model=g["model"]),openAIResponsesProfile=p["config"]["openAIResponsesProfile"]))
                sys.stdout.write(json.dumps(safe))
            elif mode=="submit":
                # Parent runner reads the report/observer to confirm original instead of raw ask stdout.
                sys.stdout.write("{}")
        return rc
    except H.VersionBudgetMismatch as e:
        if mode=="prepare":
            sys.stdout.write(json.dumps({"code":H.VERSION_BUDGET_ERROR}|e.values,separators=(",",":")))
        return 2
    except NoNativeLaunch as e:
        # This typed exception is raised solely on the local pre-native branch.
        # A native response never flows into this protocol.
        sys.stdout.write(json.dumps(e.attestation,separators=(",",":")))
        return 0
    except Exception as e:
        code=str(e) if isinstance(e,H.Block) and re.fullmatch(CODES,str(e)) else ("STAGE_HELPER_TIMEOUT" if isinstance(e,subprocess.TimeoutExpired) else "STAGE_HELPER_REJECTED")
        sys.stderr.write(code+"\n");return 2

if __name__=="__main__": sys.exit(main(sys.argv[1:]))
