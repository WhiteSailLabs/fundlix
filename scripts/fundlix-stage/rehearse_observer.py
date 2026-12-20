#!/usr/bin/env python3
"""Provider-free smoke of the real public observer; copies only frozen prompts and writes synthetic reports."""
import argparse, hashlib, json, os, tempfile
from pathlib import Path
from stage_run import eval_rows, call, counts

def rehearsal(node, observer, frozen, workspace):
    def read(p): return json.loads(p.read_bytes())
    def write(p,x): p.write_text(json.dumps(x,ensure_ascii=False),encoding="utf8")
    with tempfile.TemporaryDirectory(dir=workspace,prefix=".fundlix-observer-rehearsal-") as scratch:
        dest=Path(scratch);(dest/"questions").mkdir();(dest/"reports").mkdir()
        tasks=read(frozen/"tasks.json")["tasks"]; assert len(tasks)==10
        for f in ("release-casebook.json","tasks.json"): (dest/f).write_bytes((frozen/f).read_bytes())
        m=read(frozen/"manifest.json"); m["sourceType"]="synthetic-fixture";write(dest/"manifest.json",m)
        for t in tasks:
            assert t["questionFile"]=="questions/"+t["caseId"]+".txt" and "/" not in t["caseId"]
            p=frozen/t["questionFile"]; assert hashlib.sha256(p.read_bytes()).hexdigest()==t["promptSha256"]
            (dest/t["questionFile"]).write_bytes(p.read_bytes())
        observe=lambda:eval_rows(dict(node=str(node),readTimeout=30),observer,dest,tasks,call)
        assert all(r["state"]=="pending" for r in observe())
        t=tasks[0];rid=t["runId"];text="Synthetic contract test; intentionally not an answer."
        answer=dict(text=text,bytes=len(text),sha256=hashlib.sha256(text.encode()).hexdigest(),verification="at-publication")
        receipt=dict(schemaVersion="publication-receipt@1",runId=rid,rootId=rid,blockId="answer",deliveryOrdinal=1,revision=1,
                     payloadHash="a"*64,bindingHash="b"*64)
        doc=dict(runId=rid,status="completed",kind="published-answer",publicationStatus="published",answer=answer,
                 publication=dict(content={"text":text},receipt=receipt))
        report=dest/t["reportFile"];write(report,doc); rows=observe()
        assert rows[0]["state"]=="fail" and all(r["state"]=="pending" for r in rows[1:])
        assert counts(rows,set(),set())["originals"]==1 and counts(rows,set(),set())["qualified"]==0
        doc["runId"]="wrong-synthetic-id"; write(report,doc);rows=observe()
        assert rows[0]["state"]=="unscored" and counts(rows,set(),set())["originals"]==0
        return {"kind":"synthetic-only","initialPending":10,"syntheticFail":1,"mismatchedRunUnscored":1,"providerCalls":0}

if __name__=="__main__":
    os.umask(0o077);p=argparse.ArgumentParser()
    for n in ("node","observer","frozen","workspace"): p.add_argument("--"+n,type=Path,required=True)
    print(json.dumps(rehearsal(**vars(p.parse_args())),separators=(",",":")))
