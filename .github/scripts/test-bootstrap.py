"""Test the real pod script offline with synthetic bytes, a fake API and fake age."""

import base64
import json
import os
import subprocess
import tarfile
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import key_bootstrap as bootstrap


class PodTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.work = Path(directory.name)
        self.script = (
            (bootstrap.HERE / "age-in-pod.sh")
            .read_text()
            .replace("cd /work", "cd .")
            .replace("/inputs/", "./")
            .replace("/var/run/secrets/kubernetes.io/serviceaccount", ".")
        )
        (self.work / "transfer.pub").write_bytes(b"fixture")
        (self.work / "token").write_text("fixture-token")
        self.executable("curl", 'echo "$@" >>requests; echo "$STATUS"')
        self.executable(
            "age-keygen",
            'case "$1" in -o) echo fixture-identity > "$2" ;; -y) echo age1pq1fixture ;; esac',
        )
        self.executable(
            "mock-age", 'test "$3" = fixture; echo fixture-ciphertext > "$5"'
        )
        archive = self.work / "age.part-000"
        with tarfile.open(archive, "w:gz") as bundle:
            for name in ("age", "age-keygen"):
                bundle.add(
                    self.work / ("mock-age" if name == "age" else name), "age/" + name
                )
        self.checksum = bootstrap.digest(archive.read_bytes())

    def executable(self, filename, body):
        path = self.work / filename
        path.write_text("#!/bin/sh\nset -eu\n" + body)
        path.chmod(0o700)

    def phase(self, phase, checksum, status="200", success=True):
        result = subprocess.run(
            ["sh", "-s", "--", phase, checksum, bootstrap.digest(b"fixture")],
            cwd=self.work,
            input=self.script,
            capture_output=True,
            text=True,
            env={
                "PATH": str(self.work) + os.pathsep + os.environ["PATH"],
                "KUBERNETES_SERVICE_HOST": "fd00::1",
                "KUBERNETES_SERVICE_PORT_HTTPS": "443",
                "STATUS": status,
            },
        )
        self.assertEqual(result.returncode == 0, success)
        for marker in ("fixture-identity", "fixture-token"):
            self.assertNotIn(marker, result.stdout + result.stderr)
        return result.stdout

    def test_transfer_mismatch_before_generation(self):
        (self.work / "transfer.pub").write_bytes(b"other")
        self.phase("prepare", self.checksum, success=False)
        self.assertFalse((self.work / "nebus-flux.agekey").exists())
        self.assertFalse((self.work / "requests").exists())

    def test_truncated_archive_stops_before_api(self):
        (self.work / "age.part-000").write_bytes(b"truncated")
        self.phase("prepare", self.checksum, success=False)
        self.assertFalse((self.work / "nebus-flux.agekey").exists())
        self.assertFalse((self.work / "requests").exists())

    def test_conflict_before_generation(self):
        self.phase("prepare", self.checksum, status="422", success=False)
        self.assertFalse((self.work / "nebus-flux.agekey").exists())

    def test_install_tests_the_entire_map_again(self):
        checksum = self.phase("prepare", self.checksum).split()[0]
        guard = {
            "op": "test",
            "path": "/data",
            "value": {"bootstrap.pending": "cGVuZGluZw=="},
        }
        request = self.work / "patch.json"
        self.assertEqual(json.loads(request.read_text()), [guard])
        self.phase("install", checksum)
        calls = (self.work / "requests").read_text().splitlines()
        self.assertTrue(calls[0].endswith("/secrets/sops-age?dryRun=All"))
        self.assertTrue(calls[1].endswith("/secrets/sops-age"))
        for call in calls:
            self.assertIn("--output /dev/null", call)
        self.assertEqual(
            json.loads(request.read_text()),
            [
                guard,
                {
                    "op": "replace",
                    "path": "/data",
                    "value": {
                        "nebus-flux.agekey": base64.b64encode(
                            b"fixture-identity\n"
                        ).decode()
                    },
                },
            ],
        )

    def test_changed_backup_or_identity_cannot_install(self):
        checksum = self.phase("prepare", self.checksum).split()[0]
        self.phase("install", "0" * 64, success=False)
        (self.work / "nebus-flux.agekey").write_text("changed")
        self.phase("install", checksum, success=False)
        self.assertEqual(len((self.work / "requests").read_text().splitlines()), 1)


class RunnerTests(unittest.TestCase):
    def test_immutable_inputs(self):
        data = bytes(range(256)) * 5000
        inputs = bootstrap.sources("example", data, b"fixture")
        volumes = bootstrap.job("example", inputs)["spec"]["template"]["spec"][
            "volumes"
        ]
        names = [v["configMap"]["name"] for v in volumes[1]["projected"]["sources"]]
        self.assertEqual(list(inputs), names)
        files = {}
        for cm in bootstrap.configmaps(inputs, "example", "uid"):
            self.assertTrue(cm["immutable"])
            self.assertLess(len(json.dumps(cm)), 1024 * 1024)
            self.assertEqual(cm["metadata"]["ownerReferences"][0]["uid"], "uid")
            for key, value in cm["binaryData"].items():
                files[key] = base64.b64decode(value)
        self.assertEqual(files.pop("transfer.pub"), b"fixture")
        self.assertEqual(
            files.pop("run.sh"), (bootstrap.HERE / "age-in-pod.sh").read_bytes()
        )
        self.assertEqual(b"".join(files[k] for k in sorted(files)), data)

    def test_safe_stage(self):
        unknown = "Bootstrap exec failed without a pod stage."
        for error in [
            b"bootstrap:other:1",
            b"bootstrap:token:12345",
            b"bootstrap:token:1 hidden",
        ]:
            self.assertEqual(bootstrap.safe_stage(error), unknown)
        self.assertEqual(
            bootstrap.safe_stage(b"hidden\nbootstrap:marker:1\nhidden"),
            "Pod stage marker failed (exit 1).",
        )

    @patch.object(bootstrap, "kube")
    def test_egress(self, kube):
        selector = {
            "matchExpressions": [{"key": bootstrap.LABEL, "operator": "DoesNotExist"}]
        }
        policy = {
            "kind": "NetworkPolicy",
            "metadata": {"name": "allow-egress"},
            "spec": {"egress": [{}], "podSelector": selector},
        }
        kube.return_value = json.dumps({"items": [policy]})
        bootstrap.check_policies()
        for policies in ([], [policy, {"kind": "CiliumClusterwideNetworkPolicy"}]):
            kube.return_value = json.dumps({"items": policies})
            with self.assertRaises(SystemExit):
                bootstrap.check_policies()
        selector.clear()
        kube.return_value = json.dumps({"items": [policy]})
        with self.assertRaises(SystemExit):
            bootstrap.check_policies()

    @patch.object(bootstrap, "run")
    @patch.dict(
        os.environ,
        {
            "RUNNER_TEMP": ".",
            "GITHUB_RUN_ID": "123",
            "GITHUB_SHA": "main",
            "ARTIFACT_ID": "",
        },
    )
    def test_stale_main_or_missing_upload(self, run):
        run.return_value = b"other"
        with self.assertRaisesRegex(SystemExit, "Main advanced"):
            bootstrap.main("prepare")
        run.return_value = b"main"
        with self.assertRaisesRegex(SystemExit, "Missing backup"):
            bootstrap.main("install")


if __name__ == "__main__":
    unittest.main()
