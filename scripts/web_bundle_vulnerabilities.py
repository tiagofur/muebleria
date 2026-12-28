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


def vulnerable(report: dict, packages: set[tuple[str, str]]) -> list[tuple[float, str]]:
    """Every advisory about the packages. One without a score counts as high."""
    found = []
    for result in report.get("results") or []:
        for entry in result["packages"]:
            package = entry["package"]
            if (package["name"], package["version"]) not in packages:
                continue
            for group in entry["groups"]:
                score = float(group.get("max_severity") or BLOCKING)
                found.append((score, f'{package["name"]} {package["version"]}: {", ".join(group["ids"])} ({score})'))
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
    for _, line in found:
        print(line)
    blocking = [line for score, line in found if score >= BLOCKING]
    print(f"{len(packages)} packages in the browser, {len(found)} advisories, {len(blocking)} blocking")
    return 1 if blocking else 0


if __name__ == "__main__":
    sys.exit(main())
