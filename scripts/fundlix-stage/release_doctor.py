#!/usr/bin/env python3
"""Read-only Fundlix release handoff; stdout never includes prompts, answers, or credentials."""
import argparse, base64, collections, datetime, hashlib, json, pathlib, re, stat, sys, zipfile

class Stop(Exception): pass

def need(ok, code):
    if not ok: raise Stop(code)

def loadj(blob):
    def distinct(pairs):
        out = {}
        for k,v in pairs:
            need(k not in out, "DUPLICATE_JSON_KEY")
            out[k]=v
        return out
    return json.loads(blob,object_pairs_hook=distinct,parse_constant=lambda _: (_ for _ in ()).throw(Stop("INVALID_JSON")))
def sha(blob): return hashlib.sha256(blob).hexdigest()
def fmt(s,pat): return isinstance(s,str) and re.fullmatch(pat,s) is not None
def digest(s): return fmt(s,r"[0-9a-f]{64}")
def oid(s): return fmt(s,r"[0-9a-f]{40}")
def identity(s):return fmt(s,r"[a-zA-Z0-9][a-zA-Z0-9._-]{0,155}")
def isint(i):return type(i)==int
def filebytes(root,relative,allowed_name,limit):
    path=pathlib.PurePosixPath(relative)
    need(not path.is_absolute() and '\\' not in relative and '..' not in path.parts and '.' not in relative.split('/') and path.name==allowed_name,"INVALID_FILE_REFERENCE")
    p=root
    for seg in path.parts:
        p=p/seg
        need(not p.is_symlink(),"SYMLINK_REJECTED")
    need(p.is_file() and stat.S_ISREG(p.stat().st_mode) and p.stat().st_size<=limit, "MISSING_OR_OVERSIZE_FILE")
    with p.open('rb') as f: data=f.read(limit+1)
    need(len(data)<=limit,"OVERSIZE_FILE")
    return data
def stamp(v):
    need(fmt(v,r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ"), "INVALID_TIMESTAMP")
    return datetime.datetime.strptime(v,"%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=datetime.timezone.utc)
def emit(state,blocker,next_step,counts=None):
    return dict(state=state,blocker=blocker,next=next_step,counts=counts or dict(sent=None,originals=None,qualified=None),denominator=10,releaseAuthorized=False,willDispatch=False)
def canon(x):return json.dumps(x,sort_keys=True,ensure_ascii=False,separators=(',',':')).encode()
def _attested(att,pin):
    need(digest(pin),"TRUSTED_STAGE_SIGNER_REQUIRED")
    try:
        from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
        from cryptography.exceptions import InvalidSignature
    except ImportError:raise Stop("ED25519_VERIFIER_UNAVAILABLE")
    need(att["type"]=="ed25519" and fmt(att["publicKeyHex"],r"[a-f0-9]{64}"),"UNKNOWN_STAGE_SIGNER")
    pub=bytes.fromhex(att["publicKeyHex"])
    need(sha(pub)==pin,"UNKNOWN_STAGE_SIGNER")
    data=base64.b64decode(att["payloadBase64"],validate=True)
    sig=base64.b64decode(att["signatureBase64"],validate=True)
    try: Ed25519PublicKey.from_public_bytes(pub).verify(sig,data)
    except (InvalidSignature,ValueError):raise Stop("INVALID_STAGE_SIGNATURE")
    return loadj(data)

QUESTION_COUNTS = (10, 20, 30)
LEGACY_GROUPS = {"fixed": 3, "seeded": 3, "change": 4}

def plan_size(plan):
    if plan["schema"] == "fundlix-release-preflight-plan@2":
        need("questionCount" not in plan, "LEGACY_PLAN_COUNT_OVERRIDE")
        need(not {"minPassRateBps","minQualified","caseGroups"}.intersection(plan), "LEGACY_PLAN_POLICY_OVERRIDE")
        return 10
    need(plan["schema"] == "fundlix-release-preflight-plan@3", "PLAN_CANDIDATE_MISMATCH")
    n = plan.get("questionCount")
    need(isint(n) and n in QUESTION_COUNTS, "INVALID_FROZEN_QUESTION_COUNT")
    rate, minimum = plan.get("minPassRateBps"), plan.get("minQualified")
    need(isint(rate) and 9000 <= rate <= 10000 and isint(minimum)
         and minimum == (n * rate + 9999) // 10000, "INVALID_FROZEN_QUALIFICATION")
    groups = plan.get("caseGroups")
    need(type(groups) is dict and set(groups) == {"fixed","seeded","change"}
         and all(isint(v) and v > 0 for v in groups.values()) and sum(groups.values()) == n,
         "TIER_COMPOSITION_MISMATCH")
    budget = plan["profile"].get("maxRequestsPerVersion")
    need(isint(budget) and n <= budget <= 200, "STAGE_BUDGET_NOT_BOUND")
    return n

def check(b,root,pin=None,now=None):
    need(b["schema"]=="fundlix-release-doctor.input/v1","UNKNOWN_SCHEMA")
    c=b["candidate"];ver=c["version"];src=c["sha"];tree=c["tree"]
    need(fmt(ver,r"\d+\.\d+\.\d+") and c["repo"]=="hpoenixf/fundlix" and c["branch"]=="release/"+ver and oid(src) and oid(tree) and oid(c["evalSha"]),"INVALID_CANDIDATE")
    ci=b["ci"]
    need(set(ci)=={"Verify","Compose","Quickstart"},"REQUIRED_CI_MISSING")
    need(len({x["runId"] for x in ci.values()})==3,"DUPLICATE_CI_RUN")
    for run in ci.values():
        need(run["headSha"]==src and isint(run["runId"]) and run["runId"]>0 and run["conclusion"]=="success","CI_NOT_GREEN_FOR_CANDIDATE")
    art=b["artifact"]
    need(isint(art["id"]) and art["id"]>0 and art["headSha"]==src and art["runId"] == ci["Quickstart"]["runId"] and digest(art["zipSha256"]) and digest(art["tarSha256"]),"ARTIFACT_SOURCE_MISMATCH")
    files=b["files"]
    payloads={}
    for k,name in {"zip":"actions.zip","tar":"fundlix-linux-x64.tar.gz","tasks":"tasks.json","manifest":"manifest.json","casebook":"release-casebook.json"}.items():
        f=files[k]; data=filebytes(root,f["path"],name,128*1024*1024 if k in ("zip","tar") else 2*1024*1024)
        need(digest(f["sha256"]) and sha(data)==f["sha256"],"EVIDENCE_DIGEST_MISMATCH")
        if k not in ("zip","tar"):payloads[k]=loadj(data)
    need(files["zip"]["sha256"]==art["zipSha256"] and files["tar"]["sha256"]==art["tarSha256"],"ARTIFACT_HASH_MISMATCH")
    with zipfile.ZipFile(root/files["zip"]["path"]) as z:
        nn="fundlix-linux-x64.tar.gz"
        need(sorted(z.namelist())==sorted([nn,"SHA256SUMS"]) and z.getinfo(nn).file_size<=128*1024*1024 and z.getinfo("SHA256SUMS").file_size<=4096,"UNEXPECTED_ARCHIVE_MEMBERS")
        need(sha(z.read(nn))==art["tarSha256"] and z.read("SHA256SUMS").decode("ascii").strip().split() in ([art["tarSha256"],nn],[art["tarSha256"],"*"+nn]),"ARCHIVED_TAR_MISMATCH")
    ins=b["coldInstall"]
    need(ins["headSha"]==src and ins["tarSha256"]==art["tarSha256"] and ins["passed"] is True,"COLD_INSTALL_UNVERIFIED")
    f=files["plan"]
    need(fmt(pathlib.PurePosixPath(f["path"]).name,r"plan(?:[-.][a-zA-Z0-9_-]+)?\.json"),"INVALID_PLAN_NAME")
    raw=filebytes(root,f["path"],pathlib.PurePosixPath(f["path"]).name,2*1024*1024)
    need(sha(raw)==f["sha256"],"PLAN_DIGEST_MISMATCH")
    plan=loadj(raw); tasks=payloads["tasks"];manifest=payloads["manifest"];book=payloads["casebook"]
    n=plan_size(plan); tiered="questionCount" in plan
    need((plan["version"],plan["candidateSha"],plan["candidateTree"],plan["eval"]["sourceCommit"])==(ver,src,tree,c["evalSha"]),"PLAN_CANDIDATE_MISMATCH")
    need(tasks["casebookSha256"]==files["casebook"]["sha256"] and manifest["schema"]=="fundlix-cli-report-manifest@1" and manifest["sourceType"]=="operator-capture" and book["schema"]=="fundlix-eval-cases@1","BATCH_SOURCE_MISMATCH")
    def index(rows,k):
        need(isinstance(rows,list) and len(rows)==n and all(identity(x[k]) for x in rows),"FROZEN_BATCH_SIZE_MISMATCH" if tiered else "FROZEN_BATCH_NOT_TEN")
        d={x[k]:x for x in rows};need(len(d)==n,"DUPLICATE_CASE");return d
    cp=index(plan["cases"],"caseId");ts=index(tasks["tasks"],"caseId");ms=index(manifest["cases"],"caseId");bs=index(book["cases"],"id")
    need(cp.keys()==ts.keys()==ms.keys()==bs.keys(),"MIXED_CASESETS")
    # The verified plan owns the mix. Only legacy evidence has a fixed 3/3/4 mix.
    groups=plan["caseGroups"] if tiered else LEGACY_GROUPS
    need(collections.Counter(x["group"] for x in cp.values())==groups,"TIER_COMPOSITION_MISMATCH" if tiered else "NOT_3_3_4")
    strata=plan["selection"]["strata"]
    need(isinstance(plan["selection"]["seed"],str) and plan["selection"]["seed"].strip() and len(strata)==3 and {s["id"] for s in strata}=={"fixed","seeded","changes"},"STRATA_MISMATCH")
    for s in strata:
        group="change" if s["id"]=="changes" else s["id"]
        ids={k for k,r in cp.items() if r["group"]==group}
        need((not tiered or isint(s["count"])) and s["count"]==groups[group] and len(s["selected"])==s["count"] and set(s["selected"])==ids and ids<=set(s["candidates"]),"STRATA_MISMATCH")
    runs={}
    for key,t in ts.items():
        m=ms[key];p=cp[key];entry=bs[key];run=t["runId"];pr=t["promptSha256"]
        need(identity(run) and run not in runs and m["runId"]==run and t["action"]=="submit","RUN_BINDING_MISMATCH")
        need(m['report'] is None and m["caseVersion"]==p["caseVersion"]==entry["version"] and m["rubricVersion"]==p["rubricVersion"]==entry["rubric"]["version"],"FROZEN_MANIFEST_MISMATCH")
        need(t["questionFile"]=="questions/"+key+".txt" and t["reportFile"]=="reports/"+key+".report.json","INVALID_BATCH_PATH")
        q=filebytes(root,str(pathlib.PurePosixPath(files["tasks"]["path"]).parent/t["questionFile"]),key+".txt",65536)
        need(sha(q)==pr==m["promptSha256"]==p["promptSha256"]==sha(entry["prompt"].encode()),"QUESTION_HASH_MISMATCH")
        if p["group"]=="change":need(oid(p["change"]["commit"]) and isinstance(p["change"]["assertion"],str) and len(p["change"]["assertion"].strip())>0,"CHANGE_CASE_UNLINKED")
        runs[run]=key
    binding=dict(repo=c["repo"],branch=c["branch"],version=ver,sha=src,tree=tree,evalSha=c["evalSha"],artifactId=art["id"],artifactRunId=art["runId"],archiveSha256=art["zipSha256"],tarSha256=art["tarSha256"],planSha256=f["sha256"],tasksSha256=files["tasks"]["sha256"],manifestSha256=files["manifest"]["sha256"],casebookSha256=files["casebook"]["sha256"])
    if tiered: binding.update({k:plan[k] for k in ("questionCount","minPassRateBps","minQualified")})
    # Snapshot statements alone cannot grant access. With no admitted Stage, only
    # a separately reviewed, per-candidate unsent batch observation may show 0/0/0.
    if b.get("stage") is None:
        snap=b.get("unsentSnapshot")
        confirmed=bool(snap and snap.get("candidateSha")==src and snap.get("tasksSha256")==binding["tasksSha256"] and snap.get("allNeverDispatched") is True and stamp(snap["asOf"]))
        res=emit("WAIT_STAGE","NO_AUTHENTICATED_STAGE_BINDING","REQUEST_EXACT_STAGE_ADMISSION",dict(sent=0,originals=0,qualified=0) if confirmed else None)
        if confirmed:res["countsAsOf"]=snap["asOf"]
    else:
        att=_attested(b["stage"],pin); clock=now or datetime.datetime.now(datetime.timezone.utc)
        need(att["schema"]=="fundlix.stage-observation/v1" and (canon(att["binding"])==canon(binding) if tiered else att["binding"]==binding),"STAGE_BINDING_MISMATCH")
        need(att["stageOnly"] is True and att["isolated"] is True and att["productionAccess"] is False and att["mailEnabled"] is False and att["schedulerEnabled"] is False and att["singleExecutor"] is True and att["scope"]=="observe-frozen-batch" and att["providerProfile"]==plan['profile']['model'],"STAGE_NOT_ISOLATED")
        issued,exp=stamp(att["issuedAt"]),stamp(att["expiresAt"])
        need(issued<=clock<exp and exp-issued<=datetime.timedelta(hours=24),"STAGE_PROOF_EXPIRED_OR_FUTURE")
        rows=att["runs"];need(isinstance(rows,list) and len(rows)==n,"INCOMPLETE_RUN_INVENTORY")
        seen=set();sent=orig=passed=0;unknown=False;pending=False
        for row in rows:
            rid=row["runId"];need(rid in runs and rid not in seen and row["caseId"]==runs[rid],"FOREIGN_OR_DUPLICATE_RUN")
            seen.add(rid); state=row["state"]; ah=row.get("answerSha256");grade=row.get("grade")
            need(state in ("not_sent","sent","unknown","failed","returned"),"INVALID_RUN_STATE")
            if state in ("sent","failed","returned"):sent+=1
            if state=="unknown":
                need(row.get("dispatchConfirmed") is None or type(row.get("dispatchConfirmed"))==bool,"INVALID_DISPATCH")
                if row.get("dispatchConfirmed") is True:sent+=1
                unknown=True
            if state=="returned":
                need(digest(ah) and grade in ("qualified","unqualified","pending") and row["gradedBy"]==c["evalSha"] and row["promptSha256"]==ts[runs[rid]]["promptSha256"],"ORIGINAL_OR_GRADE_NOT_BOUND")
                orig+=1;passed+=grade=="qualified";pending|=grade=="pending"
            else:need(ah is None and grade is None,"GRADE_WITHOUT_ORIGINAL")
        counts=dict(sent=sent,originals=orig,qualified=passed)
        if unknown:res=emit("OBSERVE_ONLY","UNKNOWN_RUN_DO_NOT_RETRY","READ_BACK_EXISTING_RUN",counts)
        elif all(r["state"]=="not_sent" for r in rows):res=emit("READY_FOR_EXECUTOR",None,"HAND_OFF_FROZEN_BATCH_ONCE",counts)
        elif any(r["state"] in ("not_sent","sent") for r in rows) or pending:res=emit("BATCH_IN_PROGRESS",None,"READ_BACK_EXISTING_RUN",counts)
        else:res=emit("BATCH_OBSERVED",None,"COMPARE_COUNTS_WITH_VERSION_POLICY",counts)
        res["countsAsOf"]=att["issuedAt"]
    res["denominator"]=n
    res["binding"]=binding
    return res

def verify_github(b):
    # Optional read-only GETs. Endpoint and repo are fixed; no auth/env tokens.
    import urllib.request, urllib.error
    def get(route):
        try:
            request=urllib.request.Request("https://api.github.com/repos/hpoenixf/fundlix/"+route,headers={"User-Agent":"fundlix-private-release-doctor/0.5", "Accept":"application/vnd.github+json"})
            class NoRedirect(urllib.request.HTTPRedirectHandler):
                def redirect_request(self,*args): return None
            with urllib.request.build_opener(NoRedirect).open(request,timeout=8) as r:
                raw=r.read(1024*1024+1); need(len(raw)<=1024*1024,"GITHUB_RESPONSE_TOO_LARGE")
            return loadj(raw)
        except (OSError,ValueError):raise Stop("GITHUB_READBACK_UNAVAILABLE")
    c=b["candidate"]; art=b["artifact"]
    head=get("git/ref/heads/"+c["branch"])["object"];need(head["type"]=="commit" and head["sha"]==c["sha"],"REMOTE_BRANCH_MOVED")
    tree=get("git/commits/"+c["sha"])["tree"]["sha"];need(tree==c["tree"],"REMOTE_TREE_MISMATCH")
    workflows={"Verify":"verify.yml","Compose":"compose-tryout.yml","Quickstart":"quickstart.yml"}
    for name,local in b["ci"].items():
        r=get("actions/runs/"+str(local["runId"]))
        need(r.get("id")==local["runId"] and r.get("head_sha")==c["sha"] and r.get("head_branch")==c["branch"] and r.get("path")==".github/workflows/"+workflows[name] and r.get("status")=="completed" and r.get("conclusion")=="success" and r["head_repository"]["full_name"]==c["repo"],"REMOTE_CI_MISMATCH")
    a=get("actions/artifacts/"+str(art["id"]))
    need(a["id"]==art["id"] and a.get("expired") is False and a.get("digest")=="sha256:"+art["zipSha256"] and a["workflow_run"]["id"]==art["runId"] and a["workflow_run"]["head_sha"]==c["sha"] and a["workflow_run"]["head_branch"]==c["branch"],"REMOTE_ARTIFACT_MISMATCH")

def main():
    parser=argparse.ArgumentParser(description="Read a frozen Fundlix release snapshot; never executes it.")
    parser.add_argument("--bundle",type=pathlib.Path,required=True);parser.add_argument("--evidence-dir",type=pathlib.Path,required=True);parser.add_argument("--trusted-stage-key-sha256")
    parser.add_argument("--verify-github",action="store_true",help="Re-read the public GitHub ref, tree, CI runs and artifact metadata; no authentication, no writes")
    a=parser.parse_args()
    try:
        need(not a.bundle.is_symlink() and a.bundle.is_file() and a.bundle.stat().st_size<=2*1024*1024 and a.evidence_dir.is_dir() and not a.evidence_dir.is_symlink(),"INVALID_INPUT")
        b=loadj(a.bundle.read_bytes());result=check(b,a.evidence_dir,a.trusted_stage_key_sha256)
        if a.verify_github: verify_github(b)
        result["githubReadback"]="public-live" if a.verify_github else "operator-snapshot"
        result["sentCountDefinition"]="confirmed dispatches; unknown submissions are not counted as confirmed"
    except Stop as e:result=emit("BLOCKED",str(e),"FIX_OR_READ_BACK_EVIDENCE")
    except (KeyError,TypeError,ValueError,AttributeError,OSError,UnicodeError,OverflowError,RuntimeError,IndexError,zipfile.BadZipFile) as e:
        result=emit("BLOCKED","INVALID_OR_MISSING_EVIDENCE","FIX_OR_READ_BACK_EVIDENCE")
    print(json.dumps(result,ensure_ascii=False,separators=(",",":")))
    return 0 if result["state"] not in ("WAIT_STAGE","BLOCKED","OBSERVE_ONLY") else 2
if __name__=="__main__": sys.exit(main())
