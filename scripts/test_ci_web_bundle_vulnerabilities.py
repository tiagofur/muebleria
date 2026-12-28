import json
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
from web_bundle_vulnerabilities import bundled_packages, vulnerable


def entry(name, version, *scores, fix="9.9.9"):
    return {"package": {"name": name, "version": version},
            "vulnerabilities": [{"id": f"GHSA-{i}", "affected": [{"package": {"name": name}, "ranges": [
                {"events": [{"introduced": "0"}] + ([{"fixed": fix}] if fix else [])}]}]} for i in range(len(scores))],
            "groups": [{"ids": [f"GHSA-{i}"], "max_severity": score} for i, score in enumerate(scores)]}


class WebBundleVulnerabilitiesTest(unittest.TestCase):
    def test_reads_the_packages_of_the_source_maps(self):
        with tempfile.TemporaryDirectory() as directory:
            (Path(directory) / "assets").mkdir()
            (Path(directory) / "assets" / "index.js.map").write_text(json.dumps({"sources": [
                "../../src/App.tsx",
                "../../node_modules/.pnpm/react-dom@19.2.7_react@19.2.7/node_modules/react-dom/index.js",
                "../../node_modules/.pnpm/@react-three+drei@10.7.7_@types+react@19.2.17/node_modules/@react-three/drei/core.js",
            ]}))
            self.assertEqual(bundled_packages(Path(directory)), {("react-dom", "19.2.7"), ("@react-three/drei", "10.7.7")})

    def test_only_the_bundled_version_counts(self):
        report = {"results": [{"packages": [entry("fflate", "0.6.10", "7.5", "5.3"), entry("fflate", "0.8.3", "9.8"),
                                            entry("tar", "6.2.1", "9.2"), entry("three", "1.0.0", ""), entry("jszip", "3.0.0", "9.1", fix=None)]}]}
        found = vulnerable(report, {("fflate", "0.6.10"), ("three", "1.0.0"), ("jszip", "3.0.0")})
        self.assertEqual([(blocks, score) for blocks, score, _ in found],
                         [(True, 7.5), (True, 7.0), (False, 9.1), (False, 5.3)])
        hijacked = entry("jszip", "3.0.0", "3.1", fix=None)
        hijacked["groups"][0]["ids"] = ["MAL-2026-1"]
        self.assertTrue(vulnerable({"results": [{"packages": [hijacked]}]}, {("jszip", "3.0.0")})[0][0])
        self.assertEqual(vulnerable({"results": None}, {("fflate", "0.6.10")}), [])


if __name__ == "__main__":
    unittest.main()
