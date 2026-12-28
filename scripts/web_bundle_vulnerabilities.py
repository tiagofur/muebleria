"""Known vulnerabilities in the libraries that reach the browser (#461).

pnpm-lock.yaml also lists the tools that build the apps, where an advisory
about a server or a command line means nothing for a workshop. The source maps
of a real build say which packages were bundled; only those can block.

    vite build --sourcemap --outDir DIST
    python3 scripts/web_bundle_vulnerabilities.py DIST
"""
from __future__ import annotations

import json
from pathlib import Path
import re
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
BLOCKING = 7.0  # CVSS "high"
PACKAGE = re.compile(r"node_modules/\.pnpm/([^/]+)/node_modules/((?:@[^/]+/)?[^/]+)/")


def bundled_packages(dist: Path) -> set[tuple[str, str]]:
    found = set()
    for path in dist.rglob("*.map"):
        for source in json.loads(path.read_text(encoding="utf-8"))["sources"]:
            for directory, name in PACKAGE.findall(source):
                prefix = name.replace("/", "+") + "@"
                if directory.startswith(prefix):
                    found.add((name, re.split(r"[_(]", directory[len(prefix):])[0]))
    return found


def fixed_ids(entry: dict) -> set[str]:
    """The advisories that some version of the package already corrects."""
    return {advisory["id"] for advisory in entry.get("vulnerabilities") or []
            for affected in advisory.get("affected") or [] if affected["package"]["name"] == entry["package"]["name"]
            for versions in affected.get("ranges") or [] for event in versions["events"] if "fixed" in event}


def vulnerable(report: dict, packages: set[tuple[str, str]]) -> list[tuple[bool, float, str]]:
    """(blocks, score, text) of every advisory about the packages.

    One without a score counts as high. One without a fix only informs: it would
    stop every change while nobody can act on it. Malware (MAL-) always blocks:
    its advisory names the poisoned versions, and the way out is another one."""
    found = []
    for result in report.get("results") or []:
        for entry in result["packages"]:
            package = entry["package"]
            if (package["name"], package["version"]) not in packages:
                continue
            fixed = fixed_ids(entry)
            for group in entry["groups"]:
                score = float(group.get("max_severity") or BLOCKING)
                fixable = not fixed.isdisjoint(group["ids"])
                malware = any(advisory.startswith("MAL-") for advisory in group["ids"])
                found.append((malware or (fixable and score >= BLOCKING), score,
                              f'{package["name"]} {package["version"]}: {", ".join(group["ids"])} ({score})'
                              + ("" if fixable else ", no fix published")))
    return sorted(set(found), reverse=True)


def scan(lockfile: Path) -> dict:
    run = subprocess.run(["osv-scanner", "scan", "source", "--offline-vulnerabilities", "--download-offline-databases",
                          "--format", "json", "-L", str(lockfile)],
                         stdout=subprocess.PIPE, text=True, check=False)
    if run.returncode not in (0, 1):  # 1 is "found something"
        raise SystemExit(f"osv-scanner failed with {run.returncode}")
    return json.loads(run.stdout)


def main() -> int:
    packages = bundled_packages(Path(sys.argv[1]))
    if not any(name == "react-dom" for name, _ in packages):
        raise SystemExit("the build has no source maps, or they no longer name their packages")
    found = vulnerable(scan(ROOT / "pnpm-lock.yaml"), packages)
    for _, _, line in found:
        print(line)
    blocking = [line for blocks, _, line in found if blocks]
    print(f"{len(packages)} packages in the browser, {len(found)} advisories, {len(blocking)} blocking")
    return 1 if blocking else 0


if __name__ == "__main__":
    sys.exit(main())
