#!/usr/bin/env python3

import json
import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).with_name("rapture-publish-image.sh").resolve()
REGISTRY = "us-central1-docker.pkg.dev/staging-project/rapture-staging"
TAG = "parity-123-1"
DIGEST = "sha256:" + "a" * 64
FDB_IMAGE = (
    "us-central1-docker.pkg.dev/chancellor-platform/rapture/foundationdb-build-base"
    "@sha256:ac1d17084ca3f245d963168b9fc9abe8b38c747dad6fbcb2ee7390b06353a35a"
)


class ReleaseContract(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name)
        self.checkout = self.root / "checkout"
        self.checkout.mkdir()
        scripts = self.checkout / "scripts"
        scripts.mkdir()
        self.script = scripts / SCRIPT.name
        shutil.copy2(SCRIPT, self.script)

        self.registry_file = self.checkout / "docs/protocol/chains/v1.json"
        self.registry_file.parent.mkdir(parents=True)
        self.register_network(True)

        (self.checkout / ".gitignore").write_text("local-build-settings/\n")
        self.git("init", "--quiet", "--template=")
        self.commit_fixture()

        self.call = self.root / "call"
        fake_docker = self.root / "docker"
        fake_docker.write_text("""#!/usr/bin/env python3
import json
import os
from pathlib import Path
import sys

args = sys.argv[1:]
Path(os.environ["RAPTURE_TEST_BUILD_CALL"]).write_text(json.dumps(args))
if os.environ.get("RAPTURE_TEST_BUILD_FAIL"):
    sys.exit(9)
metadata = Path(args[args.index("--metadata-file") + 1])
metadata.write_text(os.environ["RAPTURE_TEST_BUILD_METADATA"])
print("build log line")
""")
        fake_docker.chmod(0o755)

    def git(self, *args):
        return subprocess.check_output(["git", *args], cwd=self.checkout, text=True).strip()

    def commit_fixture(self):
        self.git("add", ".")
        self.git(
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
        self.revision = self.git("rev-parse", "HEAD")

    def register_network(self, registered):
        chains = [{"id": "lotus-mainnet"}, {"id": "lotus-testnet"}, {"id": "monad-testnet"}] if registered else []
        self.registry_file.write_text(json.dumps({"chains": chains}))

    def publish(
        self, component, network=None, revision=None, metadata=None, fail=False, cdpath=None, brand=None, jobs=None
    ):
        self.call.unlink(missing_ok=True)
        env = {
            **os.environ,
            "PATH": f"{self.root}{os.pathsep}{os.environ['PATH']}",
            "RAPTURE_TEST_BUILD_CALL": str(self.call),
            "RAPTURE_TEST_BUILD_METADATA": (
                json.dumps({"containerimage.digest": DIGEST}) if metadata is None else metadata
            ),
            "RAPTURE_TEST_BUILD_FAIL": "1" if fail else "",
        }
        env.pop("CARGO_BUILD_JOBS", None)
        if jobs is not None:
            env["CARGO_BUILD_JOBS"] = jobs
        cwd = self.root
        script = self.script
        if cdpath is not None:
            cwd = self.checkout
            script = script.relative_to(cwd)
            env["CDPATH"] = cdpath
        args = [str(script), component, revision or self.revision, REGISTRY, TAG]
        if network is not None:
            args.append(network)
        elif brand is not None:
            args.append("auto")
        if brand is not None:
            args.append(brand)
        return subprocess.run(args, capture_output=True, text=True, cwd=cwd, env=env)

    def assert_build(self, component, flags, network=None, brand=None):
        completed = self.publish(component, network, brand=brand)
        image = f"{REGISTRY}/{component}"
        self.assertEqual(completed.returncode, 0, completed.stderr)
        self.assertEqual(completed.stdout, f"{image}@{DIGEST}\n")
        self.assertIn("build log line", completed.stderr)
        args = json.loads(self.call.read_text())
        metadata = args[args.index("--metadata-file") + 1]
        self.assertFalse(Path(metadata).parent.exists())
        self.assertEqual(
            args,
            [
                "buildx",
                "build",
                "--platform",
                "linux/amd64",
                "--push",
                "--metadata-file",
                metadata,
                "--label",
                f"org.opencontainers.image.revision={self.revision}",
                "--tag",
                f"{image}:{TAG}",
                *flags,
                ".",
            ],
        )

    def test_component_build_arguments(self):
        for component, flags in (
            ("marketing", ["--file", "marketing/Dockerfile"]),
            (
                "relay",
                [
                    "--file",
                    "backend/labs/Dockerfile.cluster",
                    "--target",
                    "relay",
                    "--build-arg",
                    "CARGO_BUILD_JOBS=2",
                    "--build-arg",
                    f"FDB_CLIENT_IMAGE={FDB_IMAGE}",
                ],
            ),
            (
                "gateway",
                ["--file", "packages/mail-gateway/Dockerfile", "--build-arg", "GATEWAY_UID=1000"],
            ),
            ("bots", ["--file", "packages/bot/Dockerfile"]),
        ):
            with self.subTest(component=component):
                self.assert_build(component, flags)

    def test_relay_compile_jobs_come_from_the_runner(self):
        completed = self.publish("relay", jobs="16")
        self.assertEqual(completed.returncode, 0, completed.stderr)
        self.assertIn("CARGO_BUILD_JOBS=16", json.loads(self.call.read_text()))

    def test_pwa_wallet_profiles(self):
        for network, base_chain in (
            (None, ""),
            ("auto", ""),
            ("lotus-mainnet", "lotus-mainnet"),
            ("lotus-testnet", "lotus-testnet"),
            ("monad-testnet", "monad-testnet"),
        ):
            with self.subTest(network=network):
                self.assert_build(
                    "pwa",
                    [
                        "--file",
                        "app/Dockerfile",
                        "--target",
                        "pwa",
                        "--build-arg",
                        "APP_BRAND=rapture",
                        "--build-arg",
                        f"QCLI_GIT_COMMIT_HASH={self.revision}",
                        "--build-arg",
                        "QCLI_MONAD_RELAY_BASE_URL=https://relay.rapture.im",
                        "--build-arg",
                        "QCLI_MONAD_RPC_CHAIN=monad-testnet",
                        "--build-arg",
                        f"QCLI_FRANK_BASE_CHAIN={base_chain}",
                        "--build-arg",
                        "QCLI_MONAD_STAMP_BURN_ADDRESS=0x000000000000000000000000000000000000dEaD",
                    ],
                    network,
                )

    def test_pwa_signet_brand_profile(self):
        self.assert_build(
            "pwa",
            [
                "--file",
                "app/Dockerfile",
                "--target",
                "pwa",
                "--build-arg",
                "APP_BRAND=signet",
                "--build-arg",
                f"QCLI_GIT_COMMIT_HASH={self.revision}",
                "--build-arg",
                "QCLI_MONAD_RELAY_BASE_URL=https://relay.signet.mx",
                "--build-arg",
                "QCLI_MONAD_RPC_CHAIN=monad-testnet",
                "--build-arg",
                "QCLI_FRANK_BASE_CHAIN=lotus-testnet",
                "--build-arg",
                "QCLI_MONAD_STAMP_BURN_ADDRESS=0x000000000000000000000000000000000000dEaD",
            ],
            "lotus-testnet",
            brand="signet",
        )
        rejected = self.publish("pwa", "auto", brand="unknown-brand")
        self.assertNotEqual(rejected.returncode, 0)
        self.assertFalse(self.call.exists())

    def test_unregistered_network_and_wrong_revision_stop_before_docker(self):
        self.register_network(False)
        self.commit_fixture()
        for inputs in (
            {"component": "pwa", "network": "lotus-mainnet"},
            {"component": "pwa", "network": "lotus-testnet"},
            {"component": "pwa", "network": "monad-testnet"},
            {"component": "pwa", "network": "unknown"},
            {"component": "pwa", "network": ""},
            {"component": "marketing", "revision": "0" * 40},
            {"component": "unknown"},
        ):
            with self.subTest(inputs=inputs):
                completed = self.publish(**inputs)
                self.assertEqual(completed.returncode, 64, completed.stderr)
                self.assertEqual(completed.stdout, "")
                self.assertFalse(self.call.exists())

    def test_automatic_pwa_does_not_require_a_build_time_network_pin(self):
        self.register_network(False)
        self.commit_fixture()
        completed = self.publish("pwa")
        self.assertEqual(completed.returncode, 0, completed.stderr)
        self.assertEqual(completed.stdout, f"{REGISTRY}/pwa@{DIGEST}\n")
        args = json.loads(self.call.read_text())
        self.assertEqual(
            [arg for arg in args if arg.startswith("QCLI_FRANK_BASE_CHAIN=")],
            ["QCLI_FRANK_BASE_CHAIN="],
        )

    def test_release_rejects_local_files_before_docker(self):
        self.register_network(False)
        self.assert_dirty()
        self.git("add", str(self.registry_file))
        self.assert_dirty()
        self.git("restore", "--staged", "--worktree", str(self.registry_file))

        extra = self.checkout / "untracked-settings.json"
        extra.write_text("{}")
        self.assert_dirty()
        extra.unlink()

        ignored = self.checkout / "local-build-settings"
        ignored.mkdir()
        (ignored / "overrides.json").write_text("{}")
        self.assert_dirty()

    def assert_dirty(self):
        completed = self.publish("marketing")
        self.assertEqual(completed.returncode, 64, completed.stderr)
        self.assertIn("requires a pristine checkout", completed.stderr)
        self.assertEqual(completed.stdout, "")
        self.assertFalse(self.call.exists())

    def test_cdpath_does_not_pollute_the_image_reference(self):
        completed = self.publish("marketing", cdpath=str(self.checkout))
        self.assertEqual(completed.returncode, 0, completed.stderr)
        self.assertEqual(completed.stdout, f"{REGISTRY}/marketing@{DIGEST}\n")

    def test_sparse_checkout_and_hidden_index_entries_stop_before_docker(self):
        self.git("config", "core.sparseCheckout", "true")
        self.assert_checkout_incomplete()
        self.git("config", "--unset", "core.sparseCheckout")
        for flag in ("assume-unchanged", "skip-worktree"):
            with self.subTest(flag=flag):
                self.git("update-index", f"--{flag}", str(self.registry_file))
                self.assert_checkout_incomplete()
                self.git("update-index", f"--no-{flag}", str(self.registry_file))

    def assert_checkout_incomplete(self):
        completed = self.publish("marketing")
        self.assertEqual(completed.returncode, 64, completed.stderr)
        self.assertIn("requires a full checkout", completed.stderr)
        self.assertEqual(completed.stdout, "")
        self.assertFalse(self.call.exists())

    def test_failed_build_or_bad_metadata_does_not_emit_an_image_reference(self):
        valid_json = json.dumps({"containerimage.digest": DIGEST})
        for inputs in (
            {"fail": True},
            {"metadata": "{}"},
            {"metadata": json.dumps({"containerimage.digest": DIGEST + "\n"})},
            {"metadata": f"{valid_json}\n{valid_json}"},
        ):
            with self.subTest(inputs=inputs):
                completed = self.publish("marketing", **inputs)
                self.assertNotEqual(completed.returncode, 0)
                self.assertEqual(completed.stdout, "")
                args = json.loads(self.call.read_text())
                metadata = args[args.index("--metadata-file") + 1]
                self.assertFalse(Path(metadata).parent.exists())


if __name__ == "__main__":
    unittest.main()
