"""Tell the owner by a GitHub issue that the pilot gate failed on main (#1919).

GitHub mails the assignee when the issue is opened and when it is closed, so no
mail credential lives in CI. Decides from the jobs of one finished CI run; what
the gate proves is decided elsewhere (docs/pilot-readiness.md).
"""
import json
import os
import re
import subprocess
import sys

# Carries the run that failed. The repository is public: only an issue that the
# workflow itself opened counts.
MARKER = re.compile(r"<!-- pilot-gate-notice run:(\d+) -->")
AUTHOR = "github-actions[bot]"
TITLE = "El control previo al piloto falló en main"
# What docs/pilot-readiness.md calls the gate, by the name of its CI jobs.
PROOFS = ("Foundation PostgreSQL proofs", "Sales Network Gate B", "Foundation real browser proofs")
SUMMARY = "Foundation real browser proofs"
BROKEN = ("failure", "timed_out")


def verdict(jobs):
    """failed, passed, or None when the run does not say (cancelled, omitted)."""
    results = {job["name"]: job.get("conclusion") for job in jobs}
    broken = [job["name"] for job in failed_jobs(jobs)]
    # The job that adds up the shards also fails when a newer push cancels the
    # run: that is no failure of the gate, unless a proof failed by itself.
    if any(name != SUMMARY for name in broken) or (broken and "cancelled" not in results.values()):
        return "failed"
    # Not every change needs every proof: an omitted one is not a pass. The
    # browser job also succeeds when its shards were omitted, so ask for them.
    shards = [c for name, c in results.items() if name.startswith("Foundation real browser shard")]
    ran = shards and all(c == "success" for c in shards)
    if ran and all(results.get(name) == "success" for name in PROOFS):
        return "passed"
    return None


def failed_jobs(jobs):
    """Gate A also adds up the rest of CI, so alone it is not the pilot gate."""
    return [job for job in jobs if (job["name"].startswith("Foundation") or job["name"] in PROOFS) and job["name"] != "Foundation Gate A"
            and job.get("conclusion") in BROKEN]


def open_notices(issues):
    """(issue number, run that failed) of the notices among the open issues."""
    found = [(i, MARKER.search(i.get("body") or "")) for i in issues if i["user"]["login"] == AUTHOR]
    return [(i["number"], int(m.group(1))) for i, m in found if m and "pull_request" not in i]


def failure_body(jobs, run_id, run_url, sha):
    lines = "\n".join(f"- [{job['name']}]({job['html_url']})" for job in failed_jobs(jobs))
    return f"""<!-- pilot-gate-notice run:{run_id} -->
El control que comprueba que dos talleres no ven datos uno del otro, y que un respaldo se puede restaurar, falló en `main` con el cambio {sha}.

**No actualices el servidor hasta que este aviso se cierre.** Lo que ya está instalado sigue igual.

Qué falló:
{lines}

Qué hacer:
1. Abrí el enlace de arriba y buscá la primera línea con `FAIL`. La [corrida completa]({run_url}) tiene también los archivos de diagnóstico.
2. Si el error es de la máquina de GitHub (sin red, sin espacio, tiempo agotado), tocá **Re-run failed jobs** en esa corrida.
3. Si es una prueba, corregila o revertí el cambio que la rompió. No la saltees: el detalle de cada una está en `docs/pilot-readiness.md`.
4. Si el servidor ya tiene ese cambio, volvé a la versión anterior (`docs/deployment.md`, §5.4).

Este aviso se cierra solo cuando el control vuelve a pasar en `main`."""


def plan(jobs, notices, run_id, run_url, sha):
    """What to do, as (action, issue number, text)."""
    state = verdict(jobs)
    if state == "failed":
        if not notices:
            return [("open", None, failure_body(jobs, run_id, run_url, sha))]
        # Already told: the mails of a broken main must not pile up.
        return []
    if state == "passed":
        return [("close", number, f"Resuelto: el control previo al piloto volvió a pasar en `main` con el cambio {sha}. "
                                  f"Ya se puede actualizar el servidor. [Ver la corrida]({run_url}).")
                # An old run that passes late says nothing of a newer failure.
                for number, failed_run in notices if run_id >= failed_run]
    return []


def gh(*args, payload=None):
    out = subprocess.run(["gh", "api", *args, *(["--input", "-"] if payload is not None else [])],
                         input=json.dumps(payload) if payload is not None else None,
                         check=True, capture_output=True, text=True).stdout
    return json.loads(out)


def main():
    repo, run_id, sha = os.environ["REPO"], int(os.environ["RUN_ID"]), os.environ["RUN_SHA"]
    run_url = f"https://github.com/{repo}/actions/runs/{run_id}"
    jobs = gh(f"repos/{repo}/actions/runs/{run_id}/jobs?per_page=100")["jobs"]
    notices = open_notices(gh(f"repos/{repo}/issues?state=open&labels=critical&per_page=100"))
    actions = plan(jobs, notices, run_id, run_url, sha)
    for action, number, body in actions:
        if action == "open":
            opened = gh(f"repos/{repo}/issues", payload={"title": TITLE, "body": body, "assignees": [os.environ["OWNER"]],
                                                         "labels": ["bug", "critical"]})
            print(f"Opened #{opened['number']}")
        else:
            gh(f"repos/{repo}/issues/{number}/comments", payload={"body": body})
            gh("-X", "PATCH", f"repos/{repo}/issues/{number}", payload={"state": "closed", "state_reason": "completed"})
            print(f"Closed #{number}")
    if not actions:
        print(f"Nothing to tell: gate {verdict(jobs) or 'not proven by this run'}, open notices {notices}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
