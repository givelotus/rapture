#!/usr/bin/env python3

import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


class ImageSmokeCheckout(unittest.TestCase):
    def test_docker_smoke_uses_exact_checkout_and_isolated_runs(self):
        with tempfile.TemporaryDirectory() as scratch:
            root = Path(scratch)
            checkout = root / "checkout"
            script_source = Path(__file__).with_name("rapture-check-image.sh")
            script = checkout / "scripts" / script_source.name
            script.parent.mkdir(parents=True)
            shutil.copy2(script_source, script)

            docker = root / "docker"
            docker.write_text(
                f"#!{sys.executable}\n"
                + """
import json
import os
from pathlib import Path
import sys

args = sys.argv[1:]
with open(os.environ["DOCKER_CALL_LOG"], "a") as log:
    print(json.dumps(args), file=log)
owner_file = Path(os.environ["DOCKER_OWNER_FILE"])
fail_mode = os.environ["DOCKER_FAIL_MODE"]
if args[0] == "run" and "--network" in args:
    if "--entrypoint" not in args:
        print("[rapture-full-bots] Hosted startup requires RAPTURE_FULL_BOTS=1"
              if fail_mode != "bots-import" else "Error: cannot resolve module", file=sys.stderr)
        raise SystemExit(0 if fail_mode == "bots-success" else 1)
elif args[0] == "run" and fail_mode:
    owner = args[args.index("--label") + 1].split("=")[1]
    owner_file.write_text(owner if fail_mode == "owned" else "different-instance")
    raise SystemExit(125)
if args[0] == "inspect":
    if not owner_file.exists():
        raise SystemExit(1)
    print("a" * 64, owner_file.read_text())
"""
            )
            docker.chmod(0o755)
            calls = root / "calls"
            owner_file = root / "owner"
            env = dict(
                os.environ,
                PATH=f"{root}{os.pathsep}{os.environ['PATH']}",
                DOCKER_CALL_LOG=str(calls),
                DOCKER_OWNER_FILE=str(owner_file),
            )

            def run(revision, fail_mode="", component="gateway"):
                return subprocess.run(
                    [str(script), component, revision],
                    cwd=checkout,
                    env=dict(env, DOCKER_FAIL_MODE=fail_mode),
                    capture_output=True,
                    text=True,
                )

            def commands():
                return [json.loads(line) for line in calls.read_text().splitlines()]

            def git(*args):
                return subprocess.check_output(["git", *args], cwd=checkout, text=True).strip()

            no_checkout = run("0" * 40)
            git("init", "--quiet", "--template=")
            git("add", ".")
            git(
                "-c",
                "user.name=Fixture",
                "-c",
                "user.email=fixture@example.test",
                "-c",
                "commit.gpgsign=false",
                "commit",
                "--quiet",
                "-m",
                "Fixture",
            )
            wrong_revision = run("0" * 40)
            for result in (no_checkout, wrong_revision):
                self.assertEqual(result.returncode, 64, result.stderr)
                self.assertIn("does not match the local Git checkout", result.stderr)
            self.assertFalse(calls.exists())

            revision = git("rev-parse", "HEAD")
            matched = run(revision)
            self.assertEqual(matched.returncode, 0, matched.stderr)
            self.assertEqual([c[0] for c in commands()], ["build", "run", "inspect", "image"])

            for fail_mode, cleanup in (("owned", ["logs", "rm"]), ("other", [])):
                with self.subTest(fail_mode=fail_mode):
                    calls.write_text("")
                    failed = run(revision, fail_mode)
                    self.assertEqual(failed.returncode, 125, failed.stderr)
                    observed = commands()
                    self.assertEqual([c[0] for c in observed], ["build", "run", "inspect", *cleanup, "image"])
                    args = observed[1]
                    name = args[args.index("--name") + 1]
                    self.assertEqual(observed[2][-1], name)
                    if cleanup:
                        container_id = "a" * 64
                        self.assertEqual(observed[3], ["logs", container_id])
                        self.assertEqual(observed[4], ["rm", "--force", "--volumes", container_id])

            for fail_mode, expected in (("", 0), ("bots-import", 1), ("bots-success", 1)):
                with self.subTest(echo_mode=fail_mode):
                    calls.write_text("")
                    result = run(revision, fail_mode=fail_mode, component="bots")
                    self.assertEqual(result.returncode, expected, result.stderr)
                    observed = commands()
                    self.assertEqual([c[0] for c in observed], ["build", "run", "run", "inspect", "image"])
                    self.assertEqual(observed[0][1:3], ["-f", "packages/bot/Dockerfile"])
                    for args in observed[1:3]:
                        self.assertEqual(args[args.index("--network") + 1], "none")
                        for forbidden in ("--publish", "--env", "--env-file", "--mount", "--volume"):
                            self.assertNotIn(forbidden, args)
                    self.assertEqual(observed[1][observed[1].index("--entrypoint") + 1], "sh")
                    self.assertNotIn("--entrypoint", observed[2])


if __name__ == "__main__":
    unittest.main()
