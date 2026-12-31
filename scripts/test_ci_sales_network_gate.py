import re
import unittest

import ci_sales_network_gate as gate

REQUIRED = ["TestA/One", "TestA/Two", "TestB"]
GOOD = "=== RUN   TestA\n--- PASS: TestA (1s)\n    --- PASS: TestA/One (0s)\n    --- PASS: TestA/Two (0s)\n--- PASS: TestB (0.1s)\nok\n"


class SalesNetworkGateTest(unittest.TestCase):
    def test_every_proof_passed(self):
        self.assertEqual(gate.problems(REQUIRED, GOOD), [])

    def test_a_missing_skipped_or_failed_proof_is_a_failure(self):
        for log in ("", "ok  	pkg	0.1s [no tests to run]", GOOD.replace("TestA/Two", "TestA/Renamed"), GOOD.replace("PASS: TestB", "SKIP: TestB"),
                    GOOD.replace("PASS: TestA/One", "FAIL: TestA/One"), GOOD + "--- SKIP: TestC (0s)\n", GOOD + "--- FAIL: TestB (0s)\n"):
            with self.subTest(log=log):
                self.assertNotEqual(gate.problems(REQUIRED, log), [])

    def test_the_manifest_names_what_exists(self):
        for package in ("tests/pilotreadiness", "internal/storage"):
            source = "\n".join(path.read_text() for path in (gate.ROOT / "backend-go" / package).glob("*_test.go"))
            names = gate.proofs(package)
            self.assertEqual(len(names), len(set(names)))
            for name in names:
                root, _, step = name.partition("/")
                self.assertIn(f"func {root}(t *testing.T)", source, name)
                if step:
                    self.assertTrue(f'{{"{step}", ' in source or f't.Run("{step}", ' in source, name)
            self.assertTrue(re.fullmatch(r"\^\(Test\w+(\|Test\w+)*\)\$", gate.pattern(package)))
        for spec in gate.proofs("browser"):
            self.assertTrue((gate.ROOT / spec).is_file(), spec)

    def test_every_step_of_the_journey_is_required(self):
        source = (gate.ROOT / "backend-go/tests/pilotreadiness/sales_network_gate_test.go").read_text()
        steps = re.findall(r'^\t\t\{"(\w+)", ', source, re.M)
        self.assertGreater(len(steps), 10)
        self.assertEqual([f"TestSalesNetworkGate/{step}" for step in steps],
                         [name for name in gate.proofs("tests/pilotreadiness") if name.startswith("TestSalesNetworkGate/")])


if __name__ == "__main__":
    unittest.main()
