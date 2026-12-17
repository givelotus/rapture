"""Exercise the runner entrypoint with tools that record calls and never start services."""

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().with_name("check-cashweb-sign-in.sh")
TOOL = r"""
import json
import os
from pathlib import Path
import sys

name, *args = sys.argv
name = Path(name).name
variables = {
    key: os.environ.get(key)
    for key in (
        "APP_BRAND", "APP_DIST_DIR", "APP_EXTENSIONS_DIST_DIR",
        "CASHWEB_EXTENSION_DIR", "CASHWEB_PLAYWRIGHT", "CASHWEB_PWA_NGINX_ORIGIN",
    )
}
with open(os.environ["COMMAND_LOG"], "a") as log:
    log.write(json.dumps([name, args, variables]) + "\n")

if name == "uname":
    print("Linux")
elif name == "docker" and args[0] == "run":
    print("c0ffee")
elif name == "docker" and args[0] == "port":
    print(os.environ.get("MOCK_LISTENER", "127.0.0.1:24000"))
elif name == "curl":
    if "--dump-header" in args:
        Path(args[args.index("--dump-header") + 1]).write_text(
            "HTTP/1.1 200 OK\r\n"
            "Cache-Control: no-store\r\n"
            "Referrer-Policy: no-referrer\r\n"
            "Content-Security-Policy: default-src 'none'; frame-ancestors 'none'\r\n\r\n"
        )
    Path(args[args.index("--output") + 1]).write_text('<main id="frank-connect"></main>')
elif name == "xvfb-run":
    os.execvp(args[1], args[1:])
elif name == "node" and "app/test/browser/cashweb-sign-in.mjs" in args:
    sys.exit(int(os.getenv("MOCK_BROWSER_EXIT", "0")))
"""


class CheckCashWebSignIn(unittest.TestCase):
    def invoke(self, *args, **overrides):
        with tempfile.TemporaryDirectory() as temp:
            home = Path(temp)
            shim = home / "runner-tool"
            shim.write_text(f"#!{sys.executable}\n" + TOOL)
            shim.chmod(0o755)
            for name in ("curl", "docker", "node", "openssl", "yarn", "uname", "xvfb-run"):
                (home / name).symlink_to(shim)
            scratch = home / "scratch"
            scratch.mkdir()
            log = home / "commands.jsonl"
            environment = dict(os.environ)
            environment.pop("DISPLAY", None)
            environment.update(
                {
                    "PATH": f"{home}{os.pathsep}{os.environ['PATH']}",
                    "TMPDIR": str(scratch),
                    "COMMAND_LOG": str(log),
                    "CASHWEB_PLAYWRIGHT": "/pinned/node_modules/playwright",
                    **overrides,
                }
            )
            # Use an unrelated working directory. The script locates its checkout itself.
            result = subprocess.run(
                [SCRIPT, *args], cwd=home, env=environment, text=True, capture_output=True, check=False
            )
            self.assertEqual(list(scratch.iterdir()), [])
            calls = [json.loads(line) for line in log.read_text().splitlines()] if log.exists() else []
            return result, calls

    def test_uses_loopback_production_image_and_temporary_extension(self):
        result, calls = self.invoke("rapture-pwa:example")
        self.assertEqual(result.returncode, 0, result.stderr)
        docker = [args for tool, args, _ in calls if tool == "docker"]
        self.assertEqual([args[0] for args in docker], ["run", "port", "cp", "rm"])
        self.assertIn("--pull=never", docker[0])
        self.assertIn("127.0.0.1::8080", docker[0])
        self.assertEqual(docker[0][-1], "rapture-pwa:example")
        self.assertEqual(docker[-1], ["rm", "--force", "c0ffee"])
        curl = next(args for tool, args, _ in calls if tool == "curl")
        self.assertEqual(curl[-1], "http://127.0.0.1:24000/connect")
        nodes = [(args, env) for tool, args, env in calls if tool == "node"]
        package_env = next(env for args, env in nodes if "app/scripts/build-extension.mjs" in args)
        browser_env = next(env for args, env in nodes if "app/test/browser/cashweb-sign-in.mjs" in args)
        self.assertEqual(package_env, browser_env)
        self.assertEqual(browser_env["APP_BRAND"], "rapture")
        self.assertEqual(browser_env["CASHWEB_EXTENSION_DIR"], browser_env["APP_EXTENSIONS_DIST_DIR"] + "/chrome")
        self.assertNotIn("/app/dist/", browser_env["CASHWEB_EXTENSION_DIR"])
        self.assertEqual(browser_env["CASHWEB_PLAYWRIGHT"], "/pinned/node_modules/playwright")
        self.assertEqual(browser_env["CASHWEB_PWA_NGINX_ORIGIN"], "http://127.0.0.1:24000")
        self.assertIn("xvfb-run", [tool for tool, _, _ in calls])

    def test_rejects_non_loopback_listener_and_cleans_up(self):
        result, calls = self.invoke("rapture-pwa:example", MOCK_LISTENER="0.0.0.0:24000")
        self.assertEqual(result.returncode, 1)
        self.assertNotIn("curl", [tool for tool, _, _ in calls])
        self.assertEqual(calls[-1][0:2], ["docker", ["rm", "--force", "c0ffee"]])

    def test_preserves_browser_failure_status_and_cleans_up(self):
        result, calls = self.invoke("rapture-pwa:example", MOCK_BROWSER_EXIT="42", DISPLAY=":12")
        self.assertEqual(result.returncode, 42)
        self.assertNotIn("xvfb-run", [tool for tool, _, _ in calls])
        self.assertEqual(calls[-1][0:2], ["docker", ["rm", "--force", "c0ffee"]])

    def test_bad_invocations_do_not_run_tools(self):
        for args in ((), ("--help",), ("rapture-pwa:example", "extra")):
            with self.subTest(args=args):
                result, calls = self.invoke(*args)
                self.assertEqual(result.returncode, 64)
                self.assertEqual(calls, [])


if __name__ == "__main__":
    unittest.main()
