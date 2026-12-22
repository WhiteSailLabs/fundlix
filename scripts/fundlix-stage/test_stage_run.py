"""Provider-free contract; test data and private raw output never leave this directory."""
import hashlib,io,json,os,shutil,subprocess,sys,threading,time,unittest
from contextlib import redirect_stdout
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch
import test_stage_handoff as prior
import stage_run as app

class Wire(unittest.TestCase):
    def setUp(self):
        h=prior.StageHandoff();h.setUp();self.addCleanup(h.doCleanups);self.h=h
        h.policy.update(evidenceMode="local",observationKeySha256=None);h.write_policy()
        h.bundle.pop("stage");h.bundle_path=h.root/"bundle.json";h.write_bundle()
        planfile=h.root/"plan.json";plan=json.loads(planfile.read_bytes())
        for x in plan["cases"]: x["rubricSha256"]="e"*64
        planfile.write_bytes(prior.js(plan));h.bundle["files"]["plan"]["sha256"]=prior.sha(planfile.read_bytes());h.write_bundle()
        h.payload["binding"]=app.hand.trusted_doctor(prior.DOCTOR)["check"](h.bundle,h.root,None)["binding"]
        self.obs=h.control/"stage-observation.json";self.snapshot()
        self.cfg=dict(control=str(h.control),inbox=str(h.scratch),projectPath=str(h.scratch/"private-project"),
            installs=str(h.scratch/"managed-app"),evaluators=str(h.scratch/"managed-eval"),node="/usr/bin/node",
            prepare="/managed/prepare",submit="/managed/submit",read="/managed/read",readTimeout=9,askTimeout=10,versionBudget=200)
        self.cfg["observerRevision"]="d"*40;self.cfg["observerFiles"]={}
        for fn in ("integrations/observe.mjs","src/native-report-adapter.mjs","src/evaluate.mjs","src/is-main.mjs"):
            file=Path(self.cfg["evaluators"])/self.cfg["observerRevision"]/fn;file.parent.mkdir(parents=True,exist_ok=True)
            file.write_bytes(b"synthetic module ignored by injected test transport")
            self.cfg["observerFiles"][fn]=prior.sha(file.read_bytes())
        self.config=h.scratch/"managed.json";self.config.write_text(json.dumps(self.cfg));self.config.chmod(0o600)
        self.tasks=json.loads((h.root/"tasks.json").read_bytes())["tasks"]
        (h.root/"reports").mkdir(mode=0o700)
        self.seen=[];self.received={};self.fault=None;self.log=[];self.bad_project=False
    def snapshot(self):
        self.obs.write_text(json.dumps(self.h.payload));self.obs.chmod(0o600)
    def invoke(self,argv,timeout,want_json=True):
        a=list(map(str,argv)); self.seen.append(a)
        if a[0]==self.cfg["prepare"]:
            if self.fault=="connect": raise TimeoutError
            if self.fault=="host-budget":
                return dict(code="STAGE_VERSION_BUDGET_MISMATCH",frozenVersionBudget=200,registeredVersionBudget=100)
            if self.fault=="invalid-host-budget":
                return dict(code="STAGE_VERSION_BUDGET_MISMATCH",frozenVersionBudget=200,registeredVersionBudget="SECRET")
            return True
        if "inspect" in a:
            return dict(projectId="different" if self.bad_project else prior.PROJECT,persistence="postgres@1",
                config=dict(gateway=dict(model="gpt-6.3-astra"),openAIResponsesProfile="text-only-astra@1"))
        if "ask" in a:
            rid=a[a.index("--run")+1]; t=next(x for x in self.tasks if x["runId"]==rid)
            self.assertEqual(a[0],self.cfg["submit"]);self.assertEqual(a[a.index("--question")+1],str(self.h.root/t["questionFile"]))
            self.assertEqual(a[a.index("--eval-batch")+1],str(self.h.root))
            self.assertNotIn("casebook",str(a));self.assertNotIn("rubric",str(a))
            if self.fault=="ask": raise TimeoutError
            if self.fault=="unobserved": return {"run":{"rootUsage":{"model":1}},"output":{"runId":rid,"kind":"report","status":"active"}}
            if self.fault!="sent_pending": self.received[rid]="fail" if len(self.received) in getattr(self,"quality_misses",{2}) else "pass"
            return {"output":{"runId":rid,"kind":"published-answer","status":"completed","publicationStatus":"published",
                              "answer":{"text":"SECRET_FAKE_ANSWER","sha256":prior.sha(b"SECRET_FAKE_ANSWER")}}}
        if "report" in a:
            self.assertEqual(a[0],self.cfg["read"]);self.assertNotIn("--approve-provider",a);return True
        self.assertEqual(a[0],self.cfg["node"]);self.assertEqual(a[-2:],["--casebook","release-casebook.json"])
        rows=[dict(caseId=x["caseId"],runId=x["runId"],state=self.received.get(x["runId"],"pending")) for x in self.tasks]
        for row in rows:
            if row["state"]!="pending":
                rid=row["runId"];cid=row["caseId"];t=next(t for t in self.tasks if t["runId"]==rid)
                ans="synthetic "+cid;ah=prior.sha(ans.encode());rp=self.h.root/t["reportFile"];rp.parent.mkdir(exist_ok=True)
                rp.write_bytes(prior.js(dict(runId=rid,status="completed",kind="published-answer",publicationStatus="published",answer=dict(text=ans,sha256=ah))))
                row["key"]=prior.sha(rid.encode()); scores=self.h.root/"live-scores";scores.mkdir(exist_ok=True)
                sc=dict(schema="fundlix-observed-score@1",key=row["key"],verdict=row["state"],answerSha256=ah,
                        binding=dict(sourceType="operator-capture",caseId=cid,runId=rid,questionSha256=t["promptSha256"],
                                     reportSha256=prior.sha(rp.read_bytes()),casebookSha256=self.h.bundle["files"]["casebook"]["sha256"]))
                (scores/(row["key"]+".json")).write_bytes(prior.js(sc))
        return dict(schema="fundlix-observed-status@1",rows=rows)
    def go(self):
        return app.safe_dispatch(self.config,self.h.bundle_path,self.invoke,self.log.append)
    def asks(self): return [x for x in self.seen if "ask" in x]
    def variant(self,v,text,limit=200):
        # New immutable inbox item, new full ref + original Run IDs; static registration remains unchanged.
        h=self.h;src=h.root;dest=h.scratch/("variant-"+str(len(list(h.scratch.glob("variant-*")))));dest.mkdir()
        for f in ("actions.zip","fundlix-linux-x64.tar.gz","plan.json","tasks.json","manifest.json","release-casebook.json"):
            shutil.copyfile(src/f,dest/f)
        (dest/"questions").mkdir()
        (dest/"reports").mkdir(mode=0o700)
        data={k:json.loads((dest/h.bundle["files"][k]["path"]).read_bytes()) for k in ("plan","casebook","tasks","manifest")}
        sha1=hashlib.sha1(v.encode(),usedforsecurity=False).hexdigest()
        data["plan"].update(version=v,candidateSha=sha1); data["plan"]["profile"]["maxRequestsPerVersion"]=limit
        for i,(plan,book,task,man) in enumerate(zip(data["plan"]["cases"],data["casebook"]["cases"],data["tasks"]["tasks"],data["manifest"]["cases"])):
            q=text+" ["+str(i)+"]";digest=prior.sha(q.encode());rid="run-"+sha1[:8]+"-"+str(i)
            (dest/task["questionFile"]).write_text(q,encoding="utf8");book["prompt"]=q;plan["promptSha256"]=digest
            if plan["group"]=="change": plan["change"]["commit"]=sha1
            task.update(runId=rid,promptSha256=digest);man.update(runId=rid,promptSha256=digest)
        data["tasks"]["casebookSha256"]=prior.sha(prior.js(data["casebook"]))
        for k,vv in data.items():
            body=prior.js(vv);name=h.bundle["files"][k]["path"];(dest/name).write_bytes(body);h.bundle["files"][k]["sha256"]=prior.sha(body)
        h.bundle["candidate"].update(version=v,branch="release/"+v,sha=sha1)
        for ci in h.bundle["ci"].values(): ci["headSha"]=sha1
        h.bundle["artifact"]["headSha"]=h.bundle["coldInstall"]["headSha"]=sha1
        h.root=dest; h.bundle_path=dest/"bundle.json";h.write_bundle();self.tasks=data["tasks"]["tasks"]
        if v=="2.01.3":return
        h.payload["binding"]=app.hand.trusted_doctor(prior.DOCTOR)["check"](h.bundle,dest,None)["binding"]
        h.payload["runs"]=[dict(caseId=t["caseId"],runId=t["runId"],state="not_sent") for t in self.tasks]
        self.snapshot(); self.received={}
    def preflight(self,*,refresh=True):
        def invoke(argv,timeout,want_json=True):
            if refresh and str(argv[0])==self.cfg["prepare"]:
                self.h.payload["preflightNonce"]=argv[2]
                self.snapshot()
            return self.invoke(argv,timeout,want_json)
        return app.safe_dispatch(self.config,self.h.bundle_path,invoke,self.log.append,preflight_only=True)

    def load_tier(self,n):
        self.h.fixture_bundle(question_count=n)
        self.h.bundle.pop("stage")
        self.h.write_bundle()
        self.tasks=json.loads((self.h.root/"tasks.json").read_bytes())["tasks"]
        self.snapshot()

    def test_tiered_batch_counts_observe_all_and_never_resubmit(self):
        for n in (10,20,30):
            with self.subTest(n=n):
                self.load_tier(n)
                self.variant("3.2."+str(n),"synthetic variant")
                self.quality_misses=set(range(n//10))
                before=len(self.asks()); result=self.go()
                self.assertTrue(result["runtimeHealthy"])
                self.assertEqual((result["questionCount"],result["minPassRateBps"],result["minQualified"]),(n,9000,n*9//10))
                self.assertEqual((result["code"],result["denominator"]),("BATCH_OBSERVED",n))
                self.assertEqual(result["counts"],dict(sent=n,confirmedSent=n,originals=n,qualified=n-len(self.quality_misses),unknown=0))
                self.assertEqual(self.go()["inventoryKey"],result["inventoryKey"])
                self.assertEqual(len(self.asks())-before,n)
                self.assertEqual(len({a[a.index("--run")+1] for a in self.asks()[-n:]}),n)

    def test_tier_readback_rejects_short_inventory_before_submission(self):
        self.load_tier(20)
        self.h.payload["runs"].pop();self.snapshot()
        result=self.go()
        self.assertEqual((result["code"],result["denominator"]),("STAGE_RUN_INVENTORY_MISMATCH",20))
        self.assertFalse(self.asks())

    def test_modern_resume_skips_absent_untouched_reports_but_reads_possible_sends(self):
        self.load_tier(20)
        transport=self.broker_transport()
        rid=self.tasks[0]["runId"]
        reads=[]
        def model_pending(argv,*rest):
            a=list(map(str,argv))
            if "report" in a:
                requested=a[a.index("--run")+1]
                reads.append(requested)
                if requested != rid and requested not in self.received:
                    return None  # production read helper has no report for an unstarted Run
            return transport(argv,*rest)
        self.fault="unobserved"
        result=app.safe_dispatch(self.config,self.h.bundle_path,model_pending)
        self.assertEqual(result["code"],"SUBMISSION_UNKNOWN")
        reads.clear()
        # Still unknown despite fresh PG saying not_sent: its fsynced intent requires a read.
        self.fault=None
        result=app.safe_dispatch(self.config,self.h.bundle_path,model_pending)
        self.assertEqual((result["code"],reads,len(self.asks())),("SUBMISSION_UNKNOWN",[rid],1))
        reads.clear()
        self.received[rid]="pass";self.h.payload["runs"][0]["state"]="returned"
        finished=app.safe_dispatch(self.config,self.h.bundle_path,model_pending)
        self.assertEqual((finished["code"],finished["runtimeHealthy"],finished["counts"]["originals"]),("BATCH_OBSERVED",True,20))
        self.assertEqual(len(self.asks()),20)
        self.assertEqual(len(set(reads)),20)
        self.assertEqual(len(reads),20) # 1 existing read + 19 post-ask reads, no speculative reads

    def test_tier_process_fault_not_lost_after_all_originals_or_on_reread(self):
        self.load_tier(20)
        def transient(argv,timeout,want_json=True):
            if "report" in argv and len(self.asks())==1: return None
            return self.invoke(argv,timeout,want_json)
        result=app.safe_dispatch(self.config,self.h.bundle_path,transient,self.log.append)
        self.assertEqual((result["code"],result["denominator"],result["counts"]["originals"]),("STAGE_RUNTIME_FAILED",20,20))
        self.assertIs(result["runtimeHealthy"],False)
        self.assertEqual(self.go()["code"],"STAGE_RUNTIME_FAILED")
        self.assertEqual(len(self.asks()),20)

    def test_preflight_reuses_registered_authority_for_two_versions_without_claim_or_provider(self):
        for version in ("3.36.2","12.14.7"):
            self.variant(version,"same registration, distinct exact UTF-8: 预发")
            self.seen.clear()
            result=self.preflight()
            self.assertEqual((result["phase"],result["code"],result["counts"]),
                ("preflight","STAGE_PREFLIGHT_READ_ONLY_OK",None))
            binding=self.h.payload["binding"]
            self.assertEqual((result["version"],result["candidateSha"],result["planSha256"]),
                (version,binding["sha"],binding["planSha256"]))
            self.assertEqual([call[0] for call in self.seen],[self.cfg["prepare"],self.cfg["read"]])
            self.assertIn("inspect",self.seen[1])
            self.assertEqual(list(self.h.control.glob("v*")),[])
            self.assertEqual(list(self.h.root.glob("live-scores")),[])

    def test_preflight_rejects_question_identity_stale_observation_and_budget(self):
        question=self.h.root/self.tasks[0]["questionFile"]
        original=question.read_bytes()
        question.write_bytes(original+b"altered")
        self.assertEqual(self.preflight()["code"],"QUESTION_HASH_MISMATCH")
        self.assertFalse(self.seen)
        question.write_bytes(original)
        self.assertEqual(self.preflight(refresh=False)["code"],"STAGE_PREFLIGHT_OBSERVATION_NOT_FRESH")
        self.bad_project=True
        self.assertEqual(self.preflight()["code"],"STAGE_PROJECT_MISMATCH")
        self.bad_project=False
        self.cfg["versionBudget"]=100;self.config.write_text(json.dumps(self.cfg))
        self.assertEqual(self.preflight()["code"],"STAGE_VERSION_BUDGET_MISMATCH")
        self.assertFalse(self.asks())
        self.assertEqual(list(self.h.control.glob("v*")),[])

    def test_preflight_reports_existing_or_unknown_without_touching_dispatch_history(self):
        version="3.9.1";self.variant(version,"separate immutable batch")
        claim=self.h.control/("v"+version+".claim.json")
        b=self.h.payload["binding"]
        claim.write_bytes(prior.js(dict(schema="fundlix.stage-handoff-claim/v1",candidate=b["sha"],
            version=version,innerSha256=b["tarSha256"],planSha256=b["planSha256"],
            tasksSha256=b["tasksSha256"],projectId=prior.PROJECT,targetId=self.h.policy["targetId"])))
        claim.chmod(0o600)
        original=claim.read_bytes()
        self.assertEqual(self.preflight()["code"],"STAGE_PREFLIGHT_EXISTING_BATCH")
        ledger=self.h.control/("v"+version+".stage-events.jsonl")
        ledger.write_bytes(prior.js([b["sha"],self.tasks[0]["runId"],"intent","e"*64])+b"\n")
        ledger.chmod(0o600)
        progress=ledger.read_bytes()
        self.assertEqual(self.preflight()["code"],"STAGE_PREFLIGHT_UNKNOWN_RUN")
        self.assertEqual((claim.read_bytes(),ledger.read_bytes()),(original,progress))
        self.assertFalse(self.asks())
        self.assertFalse(any("report" in call for call in self.seen))
        self.assertEqual(list(self.h.control.glob("inventory-*")),[])

    def test_preflight_cli_exposes_no_release_or_submission_authority(self):
        env={"FUNDLIX_STAGE_CONFIG":str(self.config)};output=io.StringIO()
        with patch.dict(os.environ,env),patch.object(sys,"argv",["stage_run.py","--preflight-only",str(self.h.bundle_path)]),            patch.object(app,"safe_dispatch",return_value=app.outcome("preflight","STAGE_PREFLIGHT_READ_ONLY_OK","RUN_PROTECTED_STAGE_WORKFLOW")) as run,redirect_stdout(output):
            self.assertEqual(app.main(),0)
        self.assertIs(run.call_args.kwargs["preflight_only"],True)
        result=json.loads(output.getvalue())
        self.assertIs(result["preflightOnly"],True)
        self.assertIs(result["releaseEligible"],False)
        self.assertEqual(result["attemptedThisInvocation"],0)

    def test_budget_mismatch_is_explicit_before_stage_connection_or_claim(self):
        for i,(frozen,registered) in enumerate(((200,100),(100,200),(201,200))):
            self.variant(f"3.11.{i}","bounded independent batch",frozen)
            self.cfg["versionBudget"]=registered;self.config.write_text(json.dumps(self.cfg))
            r=self.go()
            self.assertEqual(r["code"],"STAGE_VERSION_BUDGET_MISMATCH")
            self.assertEqual(r["frozenVersionBudget"],frozen)
            self.assertEqual(r["registeredVersionBudget"],registered)
            self.assertEqual(r["attemptedThisInvocation"],0)
            self.assertEqual(self.seen,[])
            self.assertFalse(any(self.h.control.glob("*.claim.json")))
    def test_independent_registered_200_and_historic_100_each_run_exactly_ten(self):
        for v,cap in (("3.11.5",200),("3.11.6",100)):
            self.variant(v,"bounded independent batch",cap);before=len(self.asks())
            self.cfg["versionBudget"]=cap;self.config.write_text(json.dumps(self.cfg))
            self.assertEqual(self.go()["code"],"BATCH_OBSERVED")
            self.assertEqual(len(self.asks())-before,10)
        self.assertEqual(len({a[a.index("--run")+1] for a in self.asks()}),20)
    def test_host_different_budget_is_redacted_and_no_claim_is_written(self):
        self.fault="host-budget";r=self.go()
        self.assertEqual(r["code"],"STAGE_VERSION_BUDGET_MISMATCH")
        self.assertEqual((r["frozenVersionBudget"],r["registeredVersionBudget"]),(200,100))
        self.assertEqual(r["attemptedThisInvocation"],0)
        self.assertEqual(len(self.seen),1);self.assertFalse(self.asks())
        self.assertFalse(any(self.h.control.glob("*.claim.json")))
        self.fault="invalid-host-budget";r=self.go()
        self.assertEqual(r["code"],"STAGE_PREFLIGHT_FAILED")
        self.assertNotIn("SECRET",json.dumps(r))
    def test_prepare_transport_only_parses_bounded_failure_json(self):
        mismatch=dict(code="STAGE_VERSION_BUDGET_MISMATCH",frozenVersionBudget=200,registeredVersionBudget=100)
        wire=json.dumps(mismatch).encode()
        for rc,body,want in ((0,b"",True),(2,wire,mismatch),(0,wire,None),(1,wire,None),
                (2,b"x"*257,None),(2,b'{"code":"a","code":"b"}',None)):
            with patch.object(app.subprocess,"run",return_value=subprocess.CompletedProcess([],rc,stdout=body)) as child:
                self.assertEqual(app.call(["/managed/prepare"],3,"prepare"),want)
                self.assertEqual(child.call_args.kwargs["stderr"],subprocess.DEVNULL)
    def test_resume_after_original_recovers_only_other_nine_untouched(self):
        self.fault="ask";self.assertEqual(self.go()["code"],"ASK_TIMEOUT_RESULT_UNKNOWN")
        rid=self.tasks[0]["runId"];self.received[rid]="pass";self.fault=None
        self.assertEqual(self.go()["code"],"RESUME_NOT_PROVEN_SAFE");self.assertEqual(len(self.asks()),1)
        self.h.payload["runs"][0]["state"]="returned";self.snapshot()
        result=self.go();self.assertEqual(result["counts"]["originals"],10);self.assertEqual(len(self.asks()),10)
        self.assertEqual(len({a[a.index("--run")+1] for a in self.asks()}),10)
    def test_saved_original_after_grader_crash_reobserves_never_reasks(self):
        original=self.invoke;fault=[False]
        def degrade(argv,*rest):
            a=list(map(str,argv))
            if a[0]==self.cfg["node"] and self.received and not fault[0]:
                fault[0]=True; raise TimeoutError
            return original(argv,*rest)
        r=app.safe_dispatch(self.config,self.h.bundle_path,degrade);self.assertEqual(r["code"],"OBSERVER_TIMED_OUT")
        self.assertEqual(len(self.asks()),1)
        self.h.payload["runs"][0]["state"]="returned";self.snapshot()
        r=self.go();self.assertEqual(r["code"],"BATCH_OBSERVED")
        self.assertEqual(len({a[a.index("--run")+1] for a in self.asks()}),10);self.assertEqual(len(self.asks()),10)
    def test_connect_failure_before_ask_recovers_without_duplicate(self):
        self.fault="connect";self.assertEqual(self.go()["attemptedThisInvocation"],0)
        self.fault=None;self.assertEqual(self.go()["counts"]["originals"],10);self.assertEqual(len(self.asks()),10)
    def broker_transport(self, fault=None, refresh=True, pg_override=None):
        intent_path=self.h.control/"v2.0.0.stage-events.jsonl"
        def transport(argv,*rest):
            a=list(map(str,argv))
            if a[0]==self.cfg["prepare"] and refresh:
                self.h.payload["preflightNonce"]=a[2]
                if pg_override:self.h.payload["runs"][0]["state"]=pg_override
                self.snapshot()
            if "ask" in a and fault:
                self.seen.append(a)
                sha,rid,kind,nonce=json.loads(intent_path.read_bytes().splitlines()[-1])
                self.assertEqual(kind,"intent")
                value=dict(schema="fundlix-stage-submit-local@1",state="never-launched",reason="STAGE_BROKER_REFUSED",
                           candidateSha=sha,runId=rid,attempt=nonce)
                if fault=="wrong-nonce":value["attempt"]="f"*64
                if fault=="wrong-run":value["runId"]="wrong"
                if fault=="extra-data":value["unexpected"]="never log this"
                return value
            return self.invoke(argv,*rest)
        return transport
    def test_known_never_launch_only_reopens_after_new_pg_proof(self):
        invoke=lambda t:app.safe_dispatch(self.config,self.h.bundle_path,t,self.log.append)
        r=invoke(self.broker_transport("refuse"))
        self.assertEqual(r["code"],"PRE_NATIVE_REFUSAL_NEEDS_FRESH_PG")
        self.assertIsNone(r["counts"]["sent"]);self.assertEqual(len(self.asks()),1)
        r=invoke(self.broker_transport(refresh=False))
        self.assertEqual(r["code"],"SUBMISSION_UNKNOWN");self.assertEqual(len(self.asks()),1)
        r=invoke(self.broker_transport())
        self.assertEqual(r["counts"]["originals"],10)
        call_ids=[a[a.index("--run")+1] for a in self.asks()]
        self.assertEqual(len(call_ids),11);self.assertEqual(len(set(call_ids)),10)
        rec=[json.loads(x) for x in (self.h.control/"v2.0.0.stage-events.jsonl").read_bytes().splitlines()]
        self.assertEqual([x[2] for x in rec if x[1]==call_ids[0]],["owner","intent","never-launched","intent","sent"])
        self.assertNotEqual(rec[1][3],rec[3][3])
    def test_affirmative_pg_unknown_poison_survives_later_empty_lookup(self):
        run=lambda t:app.safe_dispatch(self.config,self.h.bundle_path,t)
        self.assertEqual(run(self.broker_transport("refuse"))["code"],"PRE_NATIVE_REFUSAL_NEEDS_FRESH_PG")
        self.assertEqual(run(self.broker_transport(pg_override="unknown"))["code"],"SUBMISSION_UNKNOWN")
        self.assertEqual(run(self.broker_transport(pg_override="not_sent"))["code"],"SUBMISSION_UNKNOWN")
        self.assertEqual(len(self.asks()),1)
    def test_uncorrelated_or_malformed_helper_output_keeps_unknown_sticky(self):
        # Each subtest gets a fresh fenced fixture; legacy unknown stays sticky irrespective of PG.
        with self.subTest("mismatched nonce"):
            run=lambda t:app.safe_dispatch(self.config,self.h.bundle_path,t)
            self.assertEqual(run(self.broker_transport("wrong-nonce"))["code"],"SUBMISSION_UNKNOWN")
            self.assertEqual(run(self.broker_transport())["code"],"SUBMISSION_UNKNOWN")
            self.assertEqual(len(self.asks()),1)
    def test_explicit_broker_recovery_is_bounded_without_repeat_native(self):
        run=lambda t:app.safe_dispatch(self.config,self.h.bundle_path,t)
        self.assertEqual(run(self.broker_transport("refuse"))["code"],"PRE_NATIVE_REFUSAL_NEEDS_FRESH_PG")
        self.assertEqual(run(self.broker_transport("refuse"))["code"],"PRE_NATIVE_REFUSAL_NEEDS_FRESH_PG")
        r=run(self.broker_transport());self.assertEqual(r["code"],"KNOWN_UNSENT_RECOVERY_LIMIT")
        self.assertEqual(r["counts"]["sent"],0);self.assertEqual(len(self.asks()),2)
    def test_two_new_versions_unicode_and_independent_batches(self):
        for v,q in (("0.12.38","中文问题：比较两个长期目标。"),("23456789.4.50","¿Distintos costes? 行末。")):
            self.variant(v,q)
            r=self.go();self.assertEqual(r["counts"]["sent"],10);self.assertEqual(r["counts"]["originals"],10)
            self.assertTrue((self.h.control/("v"+v+".claim.json")).exists())
        self.assertEqual(len(self.asks()),20);self.assertEqual(len({a[a.index("--run")+1] for a in self.asks()}),20)
    def test_invalid_version_no_connect(self):
        self.variant("2.01.3","invalid version");self.assertEqual(self.go()["code"],"INVALID_RELEASE_VERSION");self.assertFalse(self.seen)
    def test_concurrent_2_8_32_one_owner_actual_flock(self):
        for racers in (2,8,32):
            self.variant("5.9."+str(racers),"concurrency "+str(racers));started=threading.Event();release=threading.Event()
            def transport(argv,*rest):
                if "ask" in list(map(str,argv)) and not started.is_set():
                    started.set();assert release.wait(4)
                return self.invoke(argv,*rest)
            before=len(self.asks())
            with ThreadPoolExecutor(max_workers=racers) as pool:
                first=pool.submit(app.safe_dispatch,self.config,self.h.bundle_path,transport);self.assertTrue(started.wait(4))
                others=list(pool.map(lambda _:self.go(),range(racers-1)))
                self.assertTrue(all(x["code"]=="ACTIVE_EXECUTOR" for x in others));release.set()
                self.assertEqual(first.result()["code"],"BATCH_OBSERVED")
            self.assertEqual(len(self.asks())-before,10)
    def test_different_versions_share_stage_concurrency_bound(self):
        first=self.h.bundle_path; self.variant("7.20.99","another branch"); second=self.h.bundle_path
        # Both paths are admitted under the same registration; block during first event's preflight.
        busy=threading.Event(); release=threading.Event()
        def hold(argv,*args):
            if str(argv[0])==self.cfg["prepare"]:
                busy.set();assert release.wait(4);return None
            return self.invoke(argv,*args)
        with ThreadPoolExecutor(max_workers=2) as pool:
            one=pool.submit(app.safe_dispatch,self.config,first,hold);self.assertTrue(busy.wait(4))
            two=app.safe_dispatch(self.config,second,self.invoke)
            self.assertEqual(two["code"],"ACTIVE_EXECUTOR");release.set()
            self.assertEqual(one.result()["code"],"STAGE_PREFLIGHT_FAILED")
        self.assertEqual(self.asks(),[])
    def test_ten_exact_asks_one_fail_no_leak(self):
        r=self.go();self.assertEqual((r["code"],r["counts"]),("BATCH_OBSERVED",dict(sent=10,confirmedSent=10,originals=10,qualified=9,unknown=0)))
        self.assertEqual(len(self.asks()),10);self.assertEqual(len(set(x[x.index("--run")+1] for x in self.asks())),10)
        log=json.dumps([self.log,r]);self.assertNotIn("SECRET_FAKE_ANSWER",log);self.assertNotIn(str(self.h.scratch),log)
        self.assertTrue(any(x.get("elapsedMs") is not None and "startedAt" in x for x in self.log))
        second=self.go();self.assertEqual(second["code"],"BATCH_OBSERVED");self.assertEqual(second["inventoryKey"],r["inventoryKey"]);self.assertEqual(len(self.asks()),10)
    def test_crash_between_atomic_claim_and_first_intent_recovers_only_unsent(self):
        real_open=os.open
        def fail_owner_record(path,flags,*args,**kwargs):
            if str(path).endswith(".stage-events.jsonl") and flags&os.O_WRONLY:
                raise OSError("synthetic interruption")
            return real_open(path,flags,*args,**kwargs)
        with patch.object(app.os,"open",side_effect=fail_owner_record):
            self.assertEqual(self.go()["phase"],"blocked")
        self.assertTrue(self.h.record.exists());self.assertFalse(self.asks())
        self.assertEqual(self.go()["code"],"BATCH_OBSERVED")
        self.assertEqual(len(self.asks()),10)
        self.assertEqual(self.go()["code"],"BATCH_OBSERVED")
        self.assertEqual(len(self.asks()),10)
    def test_observer_missing_and_unsafe_report_dir_is_identifiable_without_raw_stderr(self):
        reports=self.h.root/"reports";reports.rmdir()
        self.assertEqual(self.go()["code"],"OBSERVER_REPORT_DIRECTORY_MISSING")
        self.assertEqual(self.asks(),[])
        reports.symlink_to(self.h.root/"questions",target_is_directory=True)
        self.seen.clear()
        self.assertEqual(self.go()["code"],"OBSERVER_REPORT_DIRECTORY_UNSAFE")
        self.assertEqual(self.seen,[])
    def test_observer_process_and_protocol_errors_are_stable_without_raw_details(self):
        for value,code in ((None,"OBSERVER_PROCESS_FAILED"),({"schema":"path-or-private-answer"},"OBSERVER_PROTOCOL_INVALID")):
            def transport(argv,*rest):
                if str(argv[0])==self.cfg["node"]: return value
                return self.invoke(argv,*rest)
            r=app.safe_dispatch(self.config,self.h.bundle_path,transport,self.log.append)
            self.assertEqual(r["code"],code)
            self.assertNotIn("path-or-private-answer",json.dumps([r,self.log]))
            self.assertEqual(self.asks(),[])
            self.assertFalse(self.h.record.exists())
        # A child may print arbitrary stderr on failure. The configured observer transport
        # suppresses it instead of forwarding it as a diagnostic or a task answer.
        import contextlib,io
        err=io.StringIO()
        with contextlib.redirect_stderr(err):
            self.assertIsNone(app.call([sys.executable,"-c","import sys;sys.stderr.write('private details');sys.exit(1)"],2))
        self.assertEqual(err.getvalue(),"")
    def test_wrong_observer_closure_blocks_before_connect(self):
        (Path(self.cfg["evaluators"])/self.cfg["observerRevision"]/"src/evaluate.mjs").write_text("changed")
        self.assertEqual(self.go()["code"],"OBSERVER_CLOSURE_MISMATCH");self.assertFalse(self.seen)
    def test_machine_rows_do_not_contain_original(self):
        result=self.go();doc=json.loads((self.h.control/("inventory-"+result["inventoryKey"]+".json")).read_bytes())
        self.assertEqual(doc["schema"],"fundlix-stage-dispatch-inventory@1");self.assertTrue(all(x["dispatch"]=="sent" for x in doc["rows"]))
        self.assertEqual(len(doc["rows"]),10);self.assertEqual(set(doc["rows"][2]),{"caseId","runId","dispatch"})
        self.assertNotIn("SECRET",json.dumps(doc));self.assertNotIn("synthetic",json.dumps(doc))
    def test_missing_registration_and_connect_timeout_distinct(self):
        self.config.rename(self.config.with_suffix(".else"))
        self.assertEqual(self.go()["code"],"STAGE_CONFIGURATION_MISSING")
        self.config.with_suffix(".else").rename(self.config);self.fault="connect"
        r=self.go();self.assertEqual(r["code"],"STAGE_CONNECT_TIMED_OUT");self.assertEqual(r["attemptedThisInvocation"],0)
        self.assertFalse(self.h.record.exists());self.assertEqual(self.asks(),[])
    def test_unknown_sticky_even_when_guard_claims_unsent(self):
        self.fault="ask";r=self.go()
        self.assertEqual(r["code"],"ASK_TIMEOUT_RESULT_UNKNOWN"); self.assertIsNone(r["counts"]["sent"])
        self.fault=None; follow=self.go();self.assertEqual(follow["code"],"SUBMISSION_UNKNOWN");self.assertIsNone(follow["counts"]["sent"]);self.assertEqual(len(self.asks()),1)
    def test_sent_pending_does_not_get_another_ask(self):
        self.fault="sent_pending";r=self.go()
        self.assertEqual(r["code"],"SENT_AWAITING_ORIGINAL");self.assertEqual(r["counts"]["sent"],1)
        self.go();self.assertEqual(len(self.asks()),1)
    def test_empty_writes_never_confirm_sent(self):
        self.fault="unobserved";r=self.go();self.assertEqual(r["code"],"SUBMISSION_UNKNOWN");self.assertIsNone(r["counts"]["sent"])
    def test_bad_project_prevents_claim(self):
        self.bad_project=True;self.assertEqual(self.go()["code"],"STAGE_PROJECT_MISMATCH")
        self.assertFalse(self.h.record.exists());self.assertEqual(self.asks(),[])
    def test_conflicting_task_digest_prevents_preparation(self):
        (self.h.root/"questions"/"fixed-0.txt").write_text("replacement")
        self.assertEqual(self.go()["code"],"QUESTION_HASH_MISMATCH");self.assertFalse(self.seen)
    def test_unrelated_bundle_location_denied(self):
        other=self.h.scratch/"not-a-bundle.json";other.write_text("{}")
        self.assertEqual(app.safe_dispatch(self.config,other,self.invoke)["code"],"UNTRUSTED_EVENT");self.assertFalse(self.seen)
    def test_other_process_lock_does_not_queue(self):
        import fcntl
        fd=os.open(self.h.control,os.O_DIRECTORY);self.addCleanup(os.close,fd)
        fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
        self.assertEqual(self.go()["code"],"ACTIVE_EXECUTOR");self.assertEqual(self.seen,[])
    def test_native_subprocess_timeout_is_bounded(self):
        start=time.monotonic()
        with self.assertRaises(TimeoutError):app.call([sys.executable,"-c","import time;time.sleep(8)"],0.08)
        self.assertLess(time.monotonic()-start,2)
