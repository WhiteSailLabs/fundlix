#!/usr/bin/env python3
"""Version-neutral entrypoint for the existing supervised Stage service. No credentials accepted."""
import argparse, fcntl, hashlib, json, os, re, secrets, stat, subprocess, sys, time
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace
import stage_handoff as hand

class Halt(Exception):
    pass

def check(ok, code):
    if not ok: raise Halt(code)

def private_json(path):
    s=path.lstat()
    check(stat.S_ISREG(s.st_mode) and s.st_uid in (0,os.geteuid()) and not s.st_mode & 0o077,"UNSAFE_REGISTRATION")
    return hand.decode(hand.read_regular(path,131072))

def call(argv, timeout, want_json=True):
    # Fixed helpers obtain their own scoped identity from the existing supervisor, never from the event.
    # Do not pass model credentials to the observer/read path. Never log their stdout or stderr.
    try:
        r=subprocess.run(list(map(str,argv)),stdin=subprocess.DEVNULL,stdout=subprocess.PIPE if want_json else subprocess.DEVNULL,
                         stderr=subprocess.DEVNULL,timeout=timeout,env={"PATH":os.defpath,"LC_ALL":"C","LANG":"C"},check=False)
        if want_json=="prepare":
            if r.returncode==0: return True if not r.stdout else None
            if r.returncode==2 and 0<len(r.stdout)<=256: return hand.decode(r.stdout)
            return None
        if r.returncode: return None
        return json.loads(r.stdout) if want_json and len(r.stdout)<=2**21 else (True if not want_json else None)
    except subprocess.TimeoutExpired: raise TimeoutError from None
    except (OSError,subprocess.SubprocessError,ValueError,hand.Block): return None

def outcome(phase,code,next_action,counts=None,denominator=None):
    return dict(phase=phase,code=code,next=next_action,counts=counts,denominator=denominator)

def resolve_only(path):
    path=Path(path)
    check(path.is_absolute() and path.resolve()==path,"UNTRUSTED_LOCAL_PATH")
    return path

def verify_observer(cfg,revision):
    # Evaluation implementation and frozen selector can legitimately be different commits.
    files=cfg.get("observerFiles")
    required={"integrations/observe.mjs","src/native-report-adapter.mjs","src/evaluate.mjs","src/is-main.mjs"}
    check(isinstance(files,dict) and set(files)==required,"OBSERVER_CLOSURE_NOT_REGISTERED")
    for name,expected in files.items():
        check(isinstance(expected,str) and re.fullmatch(r"[0-9a-f]{64}",expected),"INVALID_OBSERVER_DIGEST")
        module=resolve_only(cfg["evaluators"]/revision/name)
        try: actual=hashlib.sha256(hand.read_regular(module,2*1024**2)).hexdigest()
        except FileNotFoundError: raise Halt("OBSERVER_MODULE_MISSING") from None
        check(actual==expected,"OBSERVER_CLOSURE_MISMATCH")

def inventory_doc(binding,tasks,rows,sent,unknown):
    received={r["runId"] for r in rows if r["state"] in ("pass","fail","blocked")}
    return {"schema":"fundlix-stage-dispatch-inventory@1","candidateSha":binding["sha"],
            "planSha256":binding["planSha256"],"rows":[{"caseId":t["caseId"],"runId":t["runId"],
            "dispatch":"sent" if t["runId"] in (sent|received) else
            ("unknown" if t["runId"] in unknown else "not-sent")} for t in tasks]}

def immutable_snapshot(control,prefix,doc):
    check(prefix in ("inventory","observer"),"UNEXPECTED_SNAPSHOT")
    body=(json.dumps(doc,separators=(",",":"))+"\n").encode();key=hashlib.sha256(body).hexdigest()
    basename=prefix+"-"+key+".json";path=control/basename
    try: fd=os.open(path,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
    except FileExistsError:
        check(hand.read_regular(path,131072,owner_only=True)==body,"INCOMPLETE_RESULT_RECORD")
        return key
    with os.fdopen(fd,"wb") as f: f.write(body);f.flush();os.fsync(f.fileno())
    fd=os.open(control,os.O_DIRECTORY);os.fsync(fd);os.close(fd)
    return key

def reports_ready(batch, *, allow_missing=False):
    path=batch/"reports"
    try: meta=path.lstat()
    except FileNotFoundError:
        check(allow_missing,"OBSERVER_REPORT_DIRECTORY_MISSING")
        return
    check(stat.S_ISDIR(meta.st_mode) and meta.st_uid==os.geteuid() and meta.st_mode&0o777==0o700,
          "OBSERVER_REPORT_DIRECTORY_UNSAFE")

def eval_rows(cfg,observer,batch,tasks,run):
    reports_ready(batch)
    out=run([cfg["node"],observer,"once",batch,"--casebook","release-casebook.json"],cfg["readTimeout"])
    check(out is not None,"OBSERVER_PROCESS_FAILED")
    check(isinstance(out,dict) and out.get("schema")=="fundlix-observed-status@1","OBSERVER_PROTOCOL_INVALID")
    rows=out.get("rows"); pairs=[(x["runId"],x["caseId"]) for x in tasks]
    check(isinstance(rows,list) and len(rows)==len(tasks) and [(r.get("runId"),r.get("caseId")) for r in rows]==pairs,"OBSERVER_BATCH_MISMATCH")
    for r in rows:
        check(r.get("state") in ("pending","unscored","pass","fail","blocked"),"OBSERVER_VERDICT_INVALID")
        if r["state"] in ("pass","fail","blocked"):
            check(isinstance(r.get("key"),str) and re.fullmatch(r"[0-9a-f]{64}",r["key"]),"OBSERVER_EVIDENCE_MISSING")
    return rows

def counts(rows, sent, unknown):
    originals={r["runId"] for r in rows if r["state"] in ("pass","fail","blocked")}
    confirmed=sent|originals
    return dict(sent=len(confirmed) if not (unknown-confirmed) else None,confirmedSent=len(confirmed),
                originals=len(originals),qualified=sum(r["state"]=="pass" for r in rows),unknown=len(unknown-confirmed))

def dispatch(cfg_path,bundle_path,run=call,emit=lambda x: None,*,preflight_only=False,_receipt=None):
    # Config and admission hooks are installed by the Stage owner, never supplied by release or test questions.
    try: cfg=private_json(resolve_only(cfg_path))
    except FileNotFoundError: return outcome("blocked","STAGE_CONFIGURATION_MISSING","REGISTER_EXISTING_STAGE_ONCE")
    execute_child=run
    # A later cold read may recover all original answers, but cannot erase an
    # observed process failure from the same admitted tiered batch.
    fault_path=None
    def measured(phase,argv,timeout,want_json=True):
        start=time.monotonic()
        stamp=lambda: datetime.now(timezone.utc).isoformat(timespec="milliseconds")
        at=stamp()
        emit(dict(phase=phase,event="start",time=at,timeoutSeconds=timeout))
        try:
            value=execute_child(argv,timeout,want_json)
            succeeded=value is True if want_json=="prepare" else value is not None
            status="ok" if succeeded else "failed"
        except TimeoutError: value=None; status="timeout"
        if fault_path is not None and phase in ("ask","cold_read","open_eval") and status != "ok":
            try: fd=os.open(fault_path,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
            except FileExistsError: pass
            else:
                os.close(fd); os.fsync(lockfd)
        emit(dict(phase=phase,event="end",time=stamp(),startedAt=at,elapsedMs=round((time.monotonic()-start)*1000),result=status))
        return value,status
    slots=("control","inbox","projectPath","installs","evaluators","node","prepare","submit","read")
    for k in slots: cfg[k]=resolve_only(cfg[k])
    check(cfg["submit"]!=cfg["read"],"SCOPED_HELPERS_NOT_SEPARATE")
    for k,lim in (("readTimeout",600),("askTimeout",3600)):
        check(type(cfg[k]) is int and 0<cfg[k]<=lim,"INVALID_TIMEOUT")
    bundle_path=resolve_only(bundle_path)
    check(bundle_path.is_relative_to(cfg["inbox"]) and bundle_path.name=="bundle.json","UNTRUSTED_EVENT")
    # Evidence paths are relative to the immutable incoming bundle directory; never accept caller-supplied commands.
    root=bundle_path.parent
    control=cfg["control"]
    lockfd=os.open(control,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
    try:
        meta=os.fstat(lockfd)
        check(meta.st_uid==os.geteuid() and meta.st_mode&0o777==0o700,"UNTRUSTED_STAGE_CONTROL")
        # Single authoritative machine. flocks serialize even observations; other processes must not change
        # the target/observer between verify and claim. Do not block or create a parallel executor.
        try: fcntl.flock(lockfd,fcntl.LOCK_EX|fcntl.LOCK_NB)
        except BlockingIOError: return outcome("waiting","ACTIVE_EXECUTOR","OBSERVE_SAME_BATCH_LATER")
        args=SimpleNamespace(bundle=bundle_path,evidence_dir=root,control_dir=control,doctor=Path(__file__).with_name("release_doctor.py"),
                             candidate=None,inner_sha256=None,plan_sha256=None,project=None,claim=False,managed_executor=True)
        args.authorized_budget=cfg.get("versionBudget")
        check(hand.valid_version_budget(args.authorized_budget),"VERSION_BUDGET_NOT_REGISTERED")
        bundle=hand.decode(hand.read_regular(bundle_path,2*1024**2)); doctor=hand.trusted_doctor(args.doctor)
        check(bundle.get("stage") is None,"REQUIRES_EXISTING_LOCAL_STAGE")
        try:
            binding=doctor["check"](bundle,root,None)["binding"]
            plan_file=bundle["files"]["plan"]["path"]
            plan_bytes=doctor["filebytes"](root,plan_file,Path(plan_file).name,2*1024**2)
        except doctor["Stop"] as e: raise Halt(str(e)) from None
        n=hand.bound_size(binding)
        frozen_policy=hand.bound_policy(binding)
        if _receipt is not None: _receipt.update(denominator=n,**frozen_policy)
        def bound_outcome(phase,code,nxt,counts=None): return outcome(phase,code,nxt,counts,n)|frozen_policy
        check(hand.matches(hand.VERSION,binding["version"]),"INVALID_RELEASE_VERSION")
        frozen_budget=hand.check_frozen_budget(plan_bytes,binding["planSha256"],args.authorized_budget)
        sha=binding["sha"]
        evalsha=cfg.get("observerRevision","")
        check(isinstance(evalsha,str) and re.fullmatch(r"[0-9a-f]{40}",evalsha),"OBSERVER_REVISION_NOT_REGISTERED")
        files=bundle["files"]; batch=(root/files["tasks"]["path"]).parent
        for slot in ("tasks","casebook","manifest"):
            check((root/files[slot]["path"]).parent==batch,"BATCH_LOCATION_MISMATCH")
        cli=resolve_only(cfg["installs"]/sha/"bin"/"fundlix")
        observer=resolve_only(cfg["evaluators"]/evalsha/"integrations"/"observe.mjs")
        reports_ready(batch,allow_missing=True)
        verify_observer(cfg,evalsha)
        emit(bound_outcome("preflight","FROZEN_PLAN_VERIFIED","VERIFY_STAGE"))
        # Only the existing, managed preflight can produce an authoritative local observation.
        # It must verify the current branch/CI/installed bytes, immutable Eval checkout, provider cap,
        # and actual isolated PG roles/run ledger. No side effects except recording that observation.
        preflight_nonce=secrets.token_hex(32)
        ok,why=measured("stage_connect",[cfg["prepare"],bundle_path,preflight_nonce],cfg["readTimeout"],"prepare")
        if ok is not True:
            if (type(ok) is dict and set(ok)=={"code","frozenVersionBudget","registeredVersionBudget"}
                    and ok["code"]==hand.VERSION_BUDGET_ERROR
                    and type(ok["frozenVersionBudget"]) is int and ok["frozenVersionBudget"]==frozen_budget
                    and hand.valid_version_budget(ok["registeredVersionBudget"])
                    and ok["registeredVersionBudget"]!=frozen_budget):
                raise hand.VersionBudgetMismatch(frozen_budget,ok["registeredVersionBudget"])
            return bound_outcome("blocked","STAGE_CONNECT_TIMED_OUT" if why=="timeout" else "STAGE_PREFLIGHT_FAILED",
                           "CHECK_STAGE_CONNECTION" )|{"attemptedThisInvocation":0}
        gate=hand.handoff(args)
        check(gate["state"] in ("READY_FOR_HANDOFF","OBSERVE_ONLY"),gate.get("blocker") or "STAGE_NOT_ADMITTED")
        pol=private_json(control/hand.POLICY_FILE)
        check(pol["evidenceMode"]=="local","REQUIRES_EXISTING_LOCAL_STAGE")
        observation=private_json(control/hand.OBSERVATION_FILE)
        check(observation["binding"]==binding and observation["projectId"]==pol["projectId"],"STAGE_OBSERVATION_CHANGED")
        if preflight_only:
            check(observation.get("preflightNonce")==preflight_nonce,"STAGE_PREFLIGHT_OBSERVATION_NOT_FRESH")
        proj=cfg["projectPath"]
        ident,why=measured("project_inspect",[cfg["read"],cli,"research","project","inspect","--project",proj],cfg["readTimeout"])
        if why=="timeout": return bound_outcome("blocked","STAGE_PROJECT_INSPECT_TIMEOUT","CHECK_READ_ONLY_STAGE_CONNECTION")|{"attemptedThisInvocation":0}
        check(isinstance(ident,dict) and ident.get("projectId")==pol["projectId"] and ident.get("persistence")=="postgres@1"
              and ident.get("config",{}).get("gateway",{}).get("model")=="gpt-6.3-astra"
              and ident.get("config",{}).get("openAIResponsesProfile")=="text-only-astra@1","STAGE_PROJECT_MISMATCH")
        tasks=hand.verified_tasks(hand.read_regular(batch/"tasks.json",2*1024**2), binding)
        if "questionCount" in binding and not preflight_only:
            batch_key=hashlib.sha256((binding["planSha256"]+binding["tasksSha256"]).encode("ascii")).hexdigest()
            fault_path=control/("batch-"+batch_key+".process-failed")
        def observe():
            def invoke(argv,timeout):
                value,status=measured("open_eval",argv,timeout)
                check(status!="timeout","OBSERVER_TIMED_OUT")
                return value
            return eval_rows(cfg,observer,batch,tasks,invoke)
        rows=None if preflight_only else observe()
        sent={r["runId"] for r in observation["runs"] if r["state"] in ("sent","returned")}
        unknown={r["runId"] for r in observation["runs"] if r["state"] in ("unknown","failed")}
        # Cross-process progress: persist a minimal pre-send intent before the native call. Never
        # store prompts, answers or credentials here. PG is still authoritative for actual sends.
        ledger_name="v"+binding["version"]+".stage-events.jsonl"
        keys={t["runId"] for t in tasks}
        def note(kind,rid,*extra):
            item=json.dumps([sha,rid,kind,*extra],separators=(",",":")).encode()+b"\n"
            fd=os.open(ledger_name,os.O_WRONLY|os.O_APPEND|os.O_CREAT|os.O_NOFOLLOW,0o600,dir_fd=lockfd)
            try:
                check(os.write(fd,item)==len(item),"PROGRESS_WRITE_UNKNOWN"); os.fsync(fd)
            finally: os.close(fd)
            os.fsync(lockfd)
        try: raw=hand.read_regular(ledger_name,65536,dir_fd=lockfd,owner_only=True)
        except FileNotFoundError: raw=b""
        owned,attempts,pending,no_launch,ledger_sent=hand.managed_progress(raw,sha,keys)
        intents=set(pending);matched=False
        unknown.update(pending);unknown.update(no_launch)
        sent.update(ledger_sent)
        if gate["state"]=="OBSERVE_ONLY" and (control/("v"+binding["version"]+".claim.json")).exists():
            claim=private_json(control/("v"+binding["version"]+".claim.json"))
            check((claim.get("schema"),claim.get("candidate"),claim.get("innerSha256"),
                   claim.get("planSha256"),claim.get("tasksSha256"),claim.get("projectId"),claim.get("targetId"))==
                  ("fundlix.stage-handoff-claim/v1",sha,binding["tarSha256"],binding["planSha256"],
                   binding["tasksSha256"],pol["projectId"],pol["targetId"]),"VERSION_CLAIM_OTHER_CANDIDATE")
            check(hand.claim_size_matches(claim,binding),"VERSION_CLAIM_OTHER_CANDIDATE")
            matched=True
            # The local runner's ownership marker is in the same durable object as its claim.
            # A crash before the separate progress log can be observed; only fresh PG inventory
            # still known unsent and without a local intent is eligible for the remaining loop.
            owned=owned or claim.get("executor")=="fundlix-managed-stage/v1"
        if preflight_only:
            # The approved prepare helper may refresh the observation and create an empty
            # reports directory. Never run the observer (it can write scores), capture reports,
            # reserve the release, or acquire a provider key in this mode.
            reports_ready(batch)
            selection={"version":binding["version"],"candidateSha":sha,"planSha256":binding["planSha256"]}
            if unknown:
                return bound_outcome("waiting","STAGE_PREFLIGHT_UNKNOWN_RUN","READ_SAME_RUNS_ONLY")|selection
            if gate["state"]=="OBSERVE_ONLY" or raw or sent or any(
                    os.path.lexists(batch/t["reportFile"]) for t in tasks):
                return bound_outcome("waiting","STAGE_PREFLIGHT_EXISTING_BATCH","READ_SAME_RUNS_ONLY")|selection
            return bound_outcome("preflight","STAGE_PREFLIGHT_READ_ONLY_OK","RUN_PROTECTED_STAGE_WORKFLOW")|selection
        def read_only(t):
            measured("cold_read",[cfg["read"],cli,"research","run","report","--project",proj,"--run",t["runId"],"--eval-batch",batch],cfg["readTimeout"],False)
        def progress(phase,code,nxt):
            runtime={}
            if fault_path is not None:
                clean=not os.path.lexists(fault_path)
                runtime["runtimeHealthy"]=phase=="complete" and clean
                if phase=="complete" and not clean:
                    phase,code,nxt="blocked","STAGE_RUNTIME_FAILED","REPORT_RESULTS"
            doc=inventory_doc(binding,tasks,rows,sent,unknown)
            return bound_outcome(phase,code,nxt,counts(rows,sent,unknown)) | runtime | {"inventoryKey":immutable_snapshot(control,"inventory",doc),
                    "observerKey":immutable_snapshot(control,"observer",dict(schema="fundlix-observed-status@1",rows=rows)),"observerRevision":evalsha}
        if gate["state"]=="OBSERVE_ONLY":
            db={r["runId"]:r["state"] for r in observation["runs"]}
            fresh=observation.get("preflightNonce")==preflight_nonce
            for t,previous in zip(tasks,rows,strict=True):
                rid=t["runId"]
                # A fresh independent PG inventory plus a clean local ledger and
                # no report proves this ID has nothing to read yet. Do not turn
                # expected absence into a permanent process fault. Never skip
                # a possibly-dispatched ID, an unscored row or a saved report.
                if (frozen_policy and fresh and db[rid]=="not_sent" and rid not in sent
                        and rid not in pending and previous["state"]=="pending"
                        and not os.path.lexists(batch/t["reportFile"])):
                    continue
                read_only(t)
            rows=observe()
            retryable=set(); closed=set()
            if owned and matched and observation.get("preflightNonce")==preflight_nonce:
                for t,r in zip(tasks,rows,strict=True):
                    rid=t["runId"]
                    if rid not in no_launch: continue
                    if (db[rid]!="not_sent" or rid in sent or r["state"]!="pending" or
                        os.path.lexists(batch/t["reportFile"])):
                        # An affirmative contradictory inventory is durable. A later empty
                        # lookup must never wash away a prior possible dispatch.
                        note("pg-conflict",rid,no_launch[rid])
                        intents.add(rid)
                        continue
                    unknown.discard(rid)
                    (retryable if attempts[rid]<2 else closed).add(rid)
            c=counts(rows,sent,unknown)
            if c["originals"]==n: return progress("complete","BATCH_OBSERVED","REPORT_RESULTS")
            # An unfinished known/possible prior submission is observed, never retried. Only the
            # registered owner can resume *other* untouched IDs and only on fresh independent PG evidence.
            if c["unknown"] or c["confirmedSent"]>c["originals"]:
                return progress("waiting","SUBMISSION_UNKNOWN" if c["unknown"] else "SENT_AWAITING_ORIGINAL","READ_SAME_RUNS_ONLY")
            if closed:
                return progress("blocked","KNOWN_UNSENT_RECOVERY_LIMIT","FIX_STAGE_BROKER_NO_AUTO_RETRY")
            settled={r["runId"] for r in rows if r["state"] in ("pass","fail","blocked")}
            todo=set(keys)-settled
            if not (owned and matched):
                return progress("waiting","PREEXISTING_CLAIM_READ_ONLY","OBSERVE_CURRENT_OWNER")
            # The stage database and observer must agree that settled IDs are tied to actual sends.
            # No admission intent/claim/report may exist for *any* candidate for resumed dispatch.
            if (any(db[r] not in ("sent","returned") for r in settled) or
                any(r in intents or (r in no_launch and r not in retryable) or db[r]!="not_sent" for r in todo) or
                any(r["state"]!="pending" for r in rows if r["runId"] in todo) or
                any((batch/t["reportFile"]).exists() for t in tasks if t["runId"] in todo)):
                return progress("waiting","RESUME_NOT_PROVEN_SAFE","REFRESH_STAGE_INVENTORY")
            emit(bound_outcome("resume","NO_PRIOR_NATIVE_SEND_PROVEN" if retryable else "UNTOUCHED_RUNS_CONFIRMED",
                         "SUBMIT_ONLY_PROVEN_UNSENT",c))
        else:
            check(not raw,"INTENT_ALREADY_RECORDED")
            check(all(r["state"]=="pending" for r in rows) and not any((batch/t["reportFile"]).exists() for t in tasks),"REPORT_ALREADY_EXISTS")
            args.claim=True; gate=hand.handoff(args)
            if gate["state"]!="HANDOFF_RECORDED": return bound_outcome("waiting",gate.get("blocker") or "NOT_HANDOFF_OWNER","READ_SAME_RUNS_ONLY")
            note("owner",tasks[0]["runId"]);todo=set(keys)
        for i,t in enumerate(tasks):
            rid=t["runId"]
            if rid not in todo: continue
            check(rid not in intents,"RESUME_DUPLICATE_INTENT");question=batch/t["questionFile"]
            check(hashlib.sha256(hand.read_regular(question,65536)).hexdigest()==t["promptSha256"],"FROZEN_QUESTION_CHANGED")
            emit(bound_outcome("submit","SUBMIT_FROZEN_CASE","READ_SAME_RUN",counts(rows,sent,unknown))|{"ordinal":i+1})
            attempt=secrets.token_hex(32)
            note("intent",rid,attempt)
            x,call_status=measured("ask",[cfg["submit"],cli,"research","run","ask","--project",proj,"--run",rid,"--question",question,"--approve-provider",
                   "--approve-data","--approve-cost","--eval-batch",batch],cfg["askTimeout"])
            expected=dict(schema="fundlix-stage-submit-local@1",state="never-launched",reason="STAGE_BROKER_REFUSED",
                          candidateSha=sha,runId=rid,attempt=attempt)
            if call_status=="ok" and x==expected:
                note("never-launched",rid,attempt)
                # The correlated negative is not itself PG proof. Stop this invocation.
                unknown.add(rid)
                return progress("waiting","PRE_NATIVE_REFUSAL_NEEDS_FRESH_PG","CHECK_SAME_RUN_ADMISSION")
            # The database/native report, not command exit zero, establishes original; no duplicate ask even on timeout.
            output=x.get("output") if isinstance(x,dict) else None
            original=output.get("answer") if isinstance(output,dict) else None
            observed=(isinstance(original,dict) and output.get("runId")==rid and output.get("kind")=="published-answer"
                      and output.get("status")=="completed" and output.get("publicationStatus")=="published"
                      and isinstance(original.get("text"),str) and bool(original["text"].strip())
                      and original.get("sha256")==hashlib.sha256(original["text"].encode("utf-8")).hexdigest())
            if observed: sent.add(rid); note("sent",rid)
            else: unknown.add(rid)
            read_only(t)
            rows=observe(); c=counts(rows,sent,unknown)
            emit(bound_outcome("observe","SAME_RUN_OBSERVED","CONTINUE_OR_WAIT",c)|{"ordinal":i+1})
            if rows[i]["state"] not in ("pass","fail","blocked"):
                state=rows[i]["state"]
                phase,code=("blocked","GRADING_OR_REPORT_INVALID") if state=="unscored" else ("waiting","SENT_AWAITING_ORIGINAL" if observed else ("ASK_TIMEOUT_RESULT_UNKNOWN" if call_status=="timeout" else "SUBMISSION_UNKNOWN"))
                return progress(phase,code,"READ_SAME_RUNS_ONLY")
        return progress("complete","BATCH_OBSERVED","REPORT_RESULTS")
    finally: os.close(lockfd)

def safe_dispatch(*args,**kwargs):
    receipt={}
    try: return dispatch(*args,_receipt=receipt,**kwargs)
    except hand.VersionBudgetMismatch as e:
        return (outcome("blocked",hand.VERSION_BUDGET_ERROR,"ALIGN_MANAGED_VERSION_BUDGET")
                |e.values|receipt|{"attemptedThisInvocation":0})
    except (Halt,hand.Block) as e:
        code=str(e); code=code if re.fullmatch(r"[A-Z0-9_]{1,80}",code) else "INVALID_INPUT"
        return outcome("blocked",code,"FIX_REPORTED_PHASE_THEN_REOBSERVE")|receipt
    except (KeyError,TypeError,ValueError,OSError,AttributeError):
        return outcome("blocked","REGISTRATION_OR_INPUT_UNAVAILABLE","CHECK_STAGE_REGISTRATION")|receipt

def main():
    p=argparse.ArgumentParser()
    p.add_argument("--preflight-only",action="store_true",help="verify managed admission without submitting, claiming or publishing")
    p.add_argument("bundle");a=p.parse_args()
    os.umask(0o077)
    def show(x): print(json.dumps({"time":datetime.now(timezone.utc).isoformat(timespec="milliseconds")} | x,separators=(",",":")),flush=True)
    registered_config=os.environ.get("FUNDLIX_STAGE_CONFIG")
    result=(safe_dispatch(Path(registered_config),Path(a.bundle),emit=show,preflight_only=a.preflight_only) if registered_config
            else outcome("blocked","STAGE_CONFIGURATION_MISSING","REGISTER_EXISTING_STAGE_ONCE"))
    if a.preflight_only:
        result=result|{"preflightOnly":True,"releaseEligible":False,"attemptedThisInvocation":0}
    show(result)
    return 0 if result["phase"]=="complete" or (a.preflight_only and result["code"]=="STAGE_PREFLIGHT_READ_ONLY_OK") else (3 if result["phase"]=="waiting" else 2)
if __name__=="__main__": sys.exit(main())
