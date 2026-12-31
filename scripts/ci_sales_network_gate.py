"""What Gate B of the workshop network demands, and whether a run proved it (#462).

  ci_sales_network_gate.py pattern <package>        the -run expression
  ci_sales_network_gate.py browser                  the browser specs
  ci_sales_network_gate.py verify <package> <log>   fails if a proof is missing

`go test -run` is green when a name matches nothing, so a renamed, deleted or
skipped proof is only noticed by asking for each one by name.
"""
import json
from pathlib import Path
import re
import sys

ROOT = Path(__file__).resolve().parents[1]
MANIFEST = ROOT / "scripts/sales_network_gate_proofs.json"
RESULT = re.compile(r"^\s*--- (PASS|FAIL|SKIP): (\S+)", re.M)


def proofs(package):
    return json.loads(MANIFEST.read_text(encoding="utf-8"))[package]


def pattern(package):
    return "^(" + "|".join(sorted({name.split("/")[0] for name in proofs(package)})) + ")$"


def problems(required, log):
    results = {}
    for outcome, name in RESULT.findall(log):
        results.setdefault(name, set()).add(outcome)
    found = [f"{name}: {'/'.join(sorted(results[name])) if name in results else 'did not run'}"
             for name in required if results.get(name) != {"PASS"}]
    return found + [f"{name}: {'/'.join(sorted(outcomes))}" for name, outcomes in results.items()
                    if outcomes != {"PASS"} and name not in required]


def main(args):
    if args[:1] == ["pattern"] and len(args) == 2:
        print(pattern(args[1]))
        return 0
    if args == ["browser"]:
        print("\n".join(proofs("browser")))
        return 0
    if args[:1] == ["verify"] and len(args) == 3:
        required = proofs(args[1])
        missing = problems(required, Path(args[2]).read_text(encoding="utf-8", errors="replace"))
        for line in missing:
            print(f"[gate-b] FAIL: {line}", file=sys.stderr)
        if not missing:
            print(f"[gate-b] {args[1]}: {len(required)} proofs passed")
        return 1 if missing else 0
    print(__doc__, file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
