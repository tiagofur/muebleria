import os
from pathlib import Path
import subprocess
import tempfile
import unittest

SCRIPT = Path(__file__).resolve().parent / "scan-image.sh"
# "docker run ... -c COMMAND" runs COMMAND here, with a scripted apk.
DOCKER = """#!/bin/sh
[ "$1" = save ] && { echo image >"$4"; exit 0; }
for last; do :; done
exec sh -c "$last"
"""


class ScanImageTest(unittest.TestCase):
    def scan(self, update=0, version="Installed:  Available:", scanner=1):
        with tempfile.TemporaryDirectory() as directory:
            for name, body in {
                "docker": DOCKER,
                "apk": f'#!/bin/sh\n[ "$1" = update ] && exit {update}\nprintf "%s\\n" "{version}"\n',
                "osv-scanner": f"#!/bin/sh\necho report\nexit {scanner}\n",
            }.items():
                path = Path(directory) / name
                path.write_text(body)
                path.chmod(0o755)
            env = {**os.environ, "PATH": f"{directory}:{os.environ['PATH']}"}
            env.pop("GITHUB_STEP_SUMMARY", None)
            run = subprocess.run(["bash", str(SCRIPT), "image", f"{directory}/out"], env=env,
                                 capture_output=True, text=True, check=False)
            return run.returncode, run.stderr

    def test_an_updated_image_passes(self):
        self.assertEqual(self.scan()[0], 0)
        self.assertEqual(self.scan(scanner=0)[0], 0)

    def test_a_pending_fix_blocks(self):
        code, error = self.scan(version="Installed:  Available:\nopenssl-3.5.9-r0 < 3.5.10-r0")
        self.assertEqual(code, 1)
        self.assertIn("openssl-3.5.9-r0", error)

    def test_what_could_not_be_checked_does_not_pass(self):
        for unreachable in (1, 2):
            self.assertNotEqual(self.scan(update=unreachable)[0], 0)
        self.assertNotEqual(self.scan(scanner=127)[0], 0)


if __name__ == "__main__":
    unittest.main()
