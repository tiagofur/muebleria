import json
import unittest
from unittest import mock

import ci_pilot_notice as notice
from ci_impact import ROOT

URL = "https://github.com/o/r/actions/runs/20"


def jobs(postgres="success", network="success", shard="success", browser="success", other="success"):
    results = {"Foundation PostgreSQL proofs": postgres, "Sales Network Gate B": network, "Foundation real browser shard 1/3": "success",
               "Foundation real browser shard 2/3": shard, "Foundation real browser proofs": browser, "Go Backend Tests": other,
               "Foundation Gate A": "success" if {postgres, network, shard, browser, other} == {"success"} else "failure"}
    return [{"name": n, "conclusion": c, "html_url": URL + "/job/" + n[-3:]} for n, c in results.items()]


def issue(number, body, login=notice.AUTHOR, **more):
    return {"number": number, "body": body, "user": {"login": login}, **more}


class PilotNoticeTest(unittest.TestCase):
    def plan(self, found, notices=(), run_id=20):
        return notice.plan(found, list(notices), run_id, URL, "abc123")

    def test_a_failure_opens_one_notice_with_the_steps(self):
        for found in (jobs(postgres="failure"), jobs(network="failure"), jobs(postgres="timed_out"), jobs(shard="failure", browser="failure"),
                      jobs(shard="failure", browser="failure", other="cancelled"), jobs(shard="skipped", browser="failure")):
            (action, _, body), = self.plan(found)
            self.assertEqual(action, "open")
            for text in ("Qué hacer", "No actualices el servidor", URL + "/job/", "abc123", "docs/pilot-readiness.md"):
                self.assertIn(text, body)
            self.assertEqual(notice.open_notices([issue(7, body)]), [(7, 20)])
            self.assertEqual(self.plan(found, [(7, 20)]), [])

    def test_a_pass_resolves_the_open_notice(self):
        (action, number, body), = self.plan(jobs(), [(7, 20)])
        self.assertEqual((action, number), ("close", 7))
        self.assertIn("Resuelto", body)
        self.assertEqual(self.plan(jobs()), [])

    def test_an_older_run_does_not_resolve_a_newer_failure(self):
        self.assertEqual(self.plan(jobs(), [(7, 21)]), [])

    def test_a_run_that_did_not_prove_it_says_nothing(self):
        for found in (jobs(postgres="cancelled"), jobs(postgres="skipped"), jobs(shard="cancelled", browser="failure"),
                      jobs(shard="skipped"), [], jobs()[:1], [j for j in jobs() if "shard" not in j["name"]]):
            with self.subTest(found=[j["conclusion"] for j in found]):
                self.assertEqual(self.plan(found, [(7, 20)]), [])
                self.assertEqual(self.plan(found), [])

    def test_other_failures_of_ci_are_not_the_gate(self):
        self.assertEqual(self.plan(jobs(other="failure")), [])

    def test_only_the_workflow_itself_writes_notices(self):
        body = "<!-- pilot-gate-notice run:20 -->"
        self.assertEqual(notice.open_notices([issue(1, body, login="stranger"), issue(2, None), issue(3, "x"),
                                              issue(4, body, pull_request={})]), [])

    def test_main_opens_and_then_closes(self):
        env = {"REPO": "o/r", "RUN_ID": "20", "RUN_SHA": "abc123", "OWNER": "someone"}
        calls = []
        state = {"jobs": jobs(postgres="failure"), "issues": []}

        def fake(*args, payload=None):
            if payload is None:
                return state if "/jobs" in args[0] else state["issues"]
            calls.append((args, payload))
            if args[0].endswith("/issues"):
                state["issues"] = [issue(7, payload["body"])]
            return {"number": 7}

        with mock.patch.dict(notice.os.environ, env), mock.patch.object(notice, "gh", fake), mock.patch("builtins.print"):
            notice.main()
            self.assertEqual((calls[0][1]["assignees"], calls[0][1]["title"]), (["someone"], notice.TITLE))
            notice.main()
            self.assertEqual(len(calls), 1)
            state["jobs"] = jobs()
            notice.main()
        self.assertEqual(calls[-1], (("-X", "PATCH", "repos/o/r/issues/7"), {"state": "closed", "state_reason": "completed"}))
        json.dumps([c[1] for c in calls])

    def test_ci_still_has_the_jobs_that_are_read(self):
        ci = (ROOT / ".github/workflows/ci.yml").read_text()
        for name in (*notice.PROOFS, "Foundation real browser shard"):
            self.assertIn("name: " + name, ci)


if __name__ == "__main__":
    unittest.main()
