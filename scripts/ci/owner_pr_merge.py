import re, itertools, posixpath


def require(ok, why):
    if not ok:
        raise ValueError(why)


def hit(pattern, s):
    require(
        re.fullmatch(r"[\w ./*?-]+", pattern, re.ASCII),
        "unsupported path filter: " + pattern,
    )
    parts = re.split(r"(\*\*/|\*\*|\*|\?)", pattern)
    return bool(
        re.fullmatch(
            "".join(
                {"**/": "(?:.*/)?", "**": ".*", "*": "[^/]*", "?": "[^/]"}.get(
                    x, re.escape(x)
                )
                for x in parts
            ),
            s,
        )
    )


def selected(ps, s):
    result = False
    for p in ps:
        if hit(p.removeprefix("!"), s):
            result = not p.startswith("!")
    return result


def relevant(w, paths, base):
    on = w.get("on", {})
    if isinstance(on, str):
        on = [on]
    if "pull_request" not in on:
        return False
    c = (on.get("pull_request") or {}) if isinstance(on, dict) else {}
    require(
        isinstance(c, dict)
        and set(c) <= set("types branches branches-ignore paths paths-ignore".split()),
        "unsupported PR trigger",
    )
    if "synchronize" not in c.get("types", ["synchronize"]):
        return False
    return (
        ("branches" not in c or selected(c["branches"], base))
        and not any(hit(v, base) for v in c.get("branches-ignore", []))
        and ("paths" not in c or any(selected(c["paths"], p) for p in paths))
        and (
            "paths-ignore" not in c
            or any(not any(hit(v, p) for v in c["paths-ignore"]) for p in paths)
        )
    )


def jobnames(w):
    out = []
    for key, j in w["jobs"].items():
        require(not j.get("uses"), "unsupported reusable job")
        m = (j.get("strategy") or {}).get("matrix", {})
        require(
            isinstance(m, dict) and "exclude" not in m, "unsupported dynamic matrix"
        )
        axes = {k: v for k, v in m.items() if k != "include"}
        require(
            all(
                isinstance(v, list) and all(isinstance(i, str) for i in v)
                for v in axes.values()
            ),
            "unsupported matrix values",
        )
        require(
            not (axes and "include" in m),
            "mixed include/axis matrix requires explicit support",
        )
        rows = m.get("include") or [
            dict(zip(axes, v)) for v in itertools.product(*axes.values())
        ]
        for row in rows:
            template = j.get("name", key)
            name = re.sub(
                r"\$\{\{\s*matrix\.(\w+)\s*\}\}", lambda x: str(row[x[1]]), template
            )
            require("{" not in name, "unsupported job name")
            if not j.get("name") and row:
                name += " (" + ", ".join(map(str, row.values())) + ")"
            out.append(name)
    return sorted(out)


def check_ci(files, flows, runs, n, sha, repoid, branch):
    required = {
        p: (wid, w) for p, (wid, w) in flows.items() if relevant(w, files, "main")
    }
    require(".github/workflows/verify.yml" in required, "baseline Verify missing")
    for path, (wid, w) in required.items():
        pool = [
            x
            for x in runs
            if x["workflow_id"] == wid
            and x["path"] == path
            and x["event"] == "pull_request"
            and x["head_sha"] == sha
            and (x.get("head_repository") or {}).get("id") == repoid
            and x["head_branch"] == branch
            and any(p["number"] == n for p in x["pull_requests"])
        ]
        require(pool, "missing/stale " + path)
        run = max(pool, key=lambda x: (x["id"], x["run_attempt"]))
        require(run["status"] == "completed", "await CI " + path)
        require(run["conclusion"] == "success", "CI failed " + path)
        jobs = run["jobs"]
        if path == ".github/workflows/cli-release-delta.yml":
            # Release-only matrix jobs are skipped (and may be unexpanded) on PRs.
            require(
                w["jobs"]["build"]["if"] == "github.event_name == 'workflow_run'"
                and w["jobs"]["compare"]["needs"] == ["evidence", "build"],
                "unexpected CLI delta gates",
            )
            jobs = [
                j
                for j in jobs
                if not (
                    j["conclusion"] == "skipped"
                    and re.fullmatch(r"build(?: \(.*\))?|compare", j["name"])
                )
            ]
            w = {
                **w,
                "jobs": {
                    k: v for k, v in w["jobs"].items() if k not in ("build", "compare")
                },
            }
        require(
            sorted(j["name"] for j in jobs) == jobnames(w)
            and all(
                j["status"] == "completed" and j["conclusion"] == "success"
                for j in jobs
            ),
            "jobs missing/skipped/failed " + path,
        )
    return len(required)


def scope(p, n, sha, repoid, owner, *, event=None):
    require(
        p["number"] == n
        and not p["draft"]
        and p["state"] == "open"
        and p["base"]["ref"] == "main"
        and p["base"]["repo"]["id"] == repoid
        and (p["head"].get("repo") or {}).get("id") == repoid
        and p["user"]["id"] == owner
        and not p["head"]["ref"].startswith("release/"),
        "not internal ordinary PR",
    )
    require(
        not (
            {v["name"].lower() for v in p.get("labels", [])}
            & {"security", "security-sensitive", "do-not-merge", "release"}
        ),
        "hold label",
    )
    if p["head"]["sha"] != sha and event == "workflow_run":
        # A completed CI event can arrive after an update. Never adopt the new
        # head: it must collect its own review receipt and complete its own CI.
        print("superseded workflow_run:", n, sha, "is no longer the PR head; no merge")
        return False
    require(p["head"]["sha"] == sha, "reviewed head changed")
    return True


def ordinary(path, status):
    return not (
        path.startswith(
            (
                ".github/workflows/",
                ".github/actions/",
                ".github/release",
                "scripts/ci/",
                "scripts/deploy/",
                "scripts/fundlix-stage/",
                "src/admission/",
                "src/auth/",
                "src/credentials/",
            )
        )
        or posixpath.basename(path) in {".npmrc", ".env", "CODEOWNERS"}
        or (
            path.startswith("src/account/")
            and not (status == "added" and path.endswith("-readiness.mts"))
        )
    )


def comment_ready(comments, sha, owner):
    last = None
    for c in sorted(comments, key=lambda v: v["id"]):
        if (
            c["user"]["id"] == owner
            and c["author_association"] == "OWNER"
            and c["created_at"] == c["updated_at"]
        ):
            cmd = c["body"].strip()
            if cmd in {"/merge-reviewed " + sha, "/hold-merge " + sha}:
                last = cmd
    return last == "/merge-reviewed " + sha


if __name__ == "__main__":
    import os, sys, json, time, base64, urllib.request, urllib.parse, urllib.error, yaml

    env = os.environ
    ev = json.load(open(env["GITHUB_EVENT_PATH"]))
    name = env["GITHUB_EVENT_NAME"]
    repo = ev["repository"]
    R = repo["id"]
    OWNER = repo["owner"]["id"]
    full = repo["full_name"]
    prefix = "/repos/" + full
    require(
        full == "hpoenixf/fundlix" and env["GITHUB_REF"] == "refs/heads/main",
        "unexpected repository/ref",
    )

    class RefuseRedirects(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, req, fp, code, msg, headers, newurl):
            raise urllib.error.HTTPError(
                req.full_url, code, "API redirect refused", headers, fp
            )

    opener = urllib.request.build_opener(RefuseRedirects())

    def api(route, method="GET", body=None):
        url = "https://api.github.com" + (
            "/graphql" if route == "/graphql" else prefix + route
        )
        req = urllib.request.Request(
            url,
            method=method,
            data=None if body is None else json.dumps(body).encode(),
            headers={
                "Authorization": "Bearer " + env["GH_TOKEN"],
                "Accept": "application/vnd.github+json",
                "Content-Type": "application/json",
                "X-GitHub-Api-Version": (
                    "2026-03-10" if route.endswith("/dispatches") else "2022-11-28"
                ),
            },
        )
        with opener.open(req, timeout=20) as res:
            b = res.read()
            return json.loads(b) if b else None

    def pages(route, key=None):
        a = []
        for i in range(1, 12):
            x = api(
                route + ("&" if "?" in route else "?") + "per_page=100&page=" + str(i)
            )
            rows = x[key] if key else x
            a.extend(rows)
            if len(rows) < 100:
                return a
        raise ValueError("incomplete pagination")

    S = lambda value: bool(re.fullmatch(r"[0-9a-f]{40}", value))
    if name == "workflow_dispatch":
        require(ev["sender"]["id"] == OWNER, "dispatch is owner-only")
        n = int(ev["inputs"]["pr"])
        sha = ev["inputs"]["sha"]
        live = ev["inputs"].get("apply") == "true"
    elif name == "issue_comment":
        require(
            ev["comment"]["user"]["id"] == OWNER and "pull_request" in ev["issue"],
            "not owner PR receipt",
        )
        parts = ev["comment"]["body"].strip().split()
        require(len(parts) == 2 and parts[0] == "/merge-reviewed", "not a receipt")
        n = ev["issue"]["number"]
        sha = parts[1]
        live = True
    else:
        r = ev["workflow_run"]
        sha = r["head_sha"]
        live = True
        require(
            r["event"] == "pull_request"
            and (r.get("head_repository") or {}).get("id") == R,
            "not internal PR CI",
        )
        ns = [p["number"] for p in r["pull_requests"] if p["base"]["ref"] == "main"]
        if not ns:
            candidates = pages(
                "/pulls?state=open&base=main&head="
                + urllib.parse.quote(
                    full.split("/")[0] + ":" + r["head_branch"], safe=""
                )
            )
            ns = [p["number"] for p in candidates if p["head"]["sha"] == sha]
        if len(ns) != 1:
            print("no unique candidate")
            sys.exit()
        n = ns[0]
    require(n > 0 and S(sha), "invalid PR/SHA")
    pr = "/pulls/" + str(n)
    comments = "/issues/" + str(n) + "/comments"

    def ready():
        return name == "workflow_dispatch" or comment_ready(pages(comments), sha, OWNER)

    def readpr():
        p = api(pr)
        for _ in range(2):
            if p["state"] != "open" or p.get("mergeable_state") != "unknown":
                break
            time.sleep(1)
            p = api(pr)
        return p

    query = "query($owner:String!,$name:String!,$n:Int!){repository(owner:$owner,name:$name){pullRequest(number:$n){reviewDecision reviewThreads(first:100){pageInfo{hasNextPage} nodes{isResolved}}}}}"

    def review():
        o, r = full.split("/")
        g = api(
            "/graphql",
            "POST",
            {"query": query, "variables": {"owner": o, "name": r, "n": n}},
        )
        require(not g.get("errors"), "reviews unavailable")
        v = g["data"]["repository"]["pullRequest"]
        threads = v["reviewThreads"]
        require(
            v["reviewDecision"] not in ("CHANGES_REQUESTED", "REVIEW_REQUIRED")
            and not threads["pageInfo"]["hasNextPage"]
            and all(x["isResolved"] for x in threads["nodes"]),
            "review blocked/incomplete",
        )
        states = {}
        for x in sorted(pages(pr + "/reviews"), key=lambda a: a["id"]):
            if x["state"] in ("APPROVED", "DISMISSED", "CHANGES_REQUESTED"):
                states[x["user"]["id"]] = x["state"]
        require("CHANGES_REQUESTED" not in states.values(), "changes requested")

    p = readpr()

    def main_verify(tip, allow_dispatch):
        rows = pages(
            "/actions/workflows/verify.yml/runs?branch=main&head_sha=" + tip,
            "workflow_runs",
        )
        old = next(
            (
                x
                for x in rows
                if x["head_sha"] == tip and x["event"] in ("push", "workflow_dispatch")
            ),
            None,
        )
        if old:
            print("main Verify", old["html_url"], old["conclusion"] or old["status"])
        elif allow_dispatch:
            ack = api(
                "/actions/workflows/verify.yml/dispatches", "POST", {"ref": "main"}
            )
            require(
                ack and isinstance(ack.get("workflow_run_id"), int),
                "Verify dispatch uncertain; do not resend automatically",
            )
            run = api("/actions/runs/" + str(ack["workflow_run_id"]))
            print(
                "main Verify",
                run["html_url"],
                "actual_sha",
                run["head_sha"],
                run["conclusion"] or run["status"],
            )
        else:
            print(
                "No matching Verify is visible; inspect original dispatch receipt before any recovery."
            )

    if p.get("merged"):
        print("already merged", n, p["merge_commit_sha"])
        if (
            live
            and p["head"]["sha"] == sha
            and p["user"]["id"] == OWNER
            and (p.get("merged_by") or {}).get("login") == "github-actions[bot]"
            and ready()
            and api("/branches/main")["commit"]["sha"] == p["merge_commit_sha"]
        ):
            main_verify(p["merge_commit_sha"], False)
        sys.exit()
    if not scope(p, n, sha, R, OWNER, event=name):
        sys.exit()
    if not ready():
        print("no current owner review receipt; no write")
        sys.exit()
    files = pages(pr + "/files")
    require(len(files) == p["changed_files"], "incomplete diff")
    paths = [s for a in files for s in [a["filename"], a.get("previous_filename")] if s]
    require(
        all(
            ordinary(s, a["status"])
            for a in files
            for s in [a["filename"], a.get("previous_filename")]
            if s
        ),
        "sensitive path: separate review",
    )
    base = api("/branches/main")["commit"]["sha"]
    configs = {}
    registered = {x["path"]: x for x in pages("/actions/workflows", "workflows")}
    for item in api("/contents/.github/workflows?ref=" + base):
        path = item["path"]
        if not path.endswith((".yml", ".yaml")) or path.endswith("/owner-pr-merge.yml"):
            continue
        raw = api("/contents/" + path + "?ref=" + base)
        w = yaml.load(base64.b64decode(raw["content"]), Loader=yaml.BaseLoader)
        if relevant(w, paths, "main"):
            meta = registered.get(path)
            require(
                meta and meta["state"] == "active",
                "CI workflow missing/disabled: " + path,
            )
            configs[path] = (meta["id"], w)

    def inspect_ci():
        runs = pages(
            "/actions/runs?event=pull_request&head_sha=" + sha, "workflow_runs"
        )
        for run in runs:
            if run["path"] in configs and relevant(
                configs[run["path"]][1], paths, "main"
            ):
                run["jobs"] = pages(
                    "/actions/runs/%d/attempts/%d/jobs"
                    % (run["id"], run["run_attempt"]),
                    "jobs",
                )
        return check_ci(paths, configs, runs, n, sha, R, p["head"]["ref"])

    review()
    try:
        count = inspect_ci()
    except ValueError as exc:
        if name != "workflow_dispatch" and str(exc).startswith(
            ("await CI ", "missing/stale ")
        ):
            print("WAIT, not merged:", exc)
            sys.exit()
        raise
    latest = readpr()
    if not scope(latest, n, sha, R, OWNER, event=name):
        sys.exit()
    require(api("/branches/main")["commit"]["sha"] == base, "base changed; recheck")
    require(
        latest.get("mergeable") is True and latest.get("mergeable_state") == "clean",
        "not clean: " + str(latest.get("mergeable_state")),
    )
    print("eligible", n, sha, "required_workflows", count, "live", live)
    if not live:
        sys.exit()
    require(ready(), "review receipt withdrawn")
    review()
    try:
        r = api(pr + "/merge", "PUT", {"sha": sha, "merge_method": "squash"})
    except urllib.error.HTTPError as exc:
        merged = api(pr)
        if (
            exc.code not in (405, 409)
            or not merged.get("merged")
            or merged["head"]["sha"] != sha
        ):
            raise
        r = {"merged": True, "sha": merged["merge_commit_sha"]}
    actual = api(pr)
    require(
        r.get("merged")
        and actual.get("merged")
        and actual["merge_commit_sha"] == r["sha"],
        "unconfirmed merge",
    )
    print("merged", n, r["sha"])
    main_verify(api("/branches/main")["commit"]["sha"], True)
