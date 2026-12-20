"""Exercise the real checks with fake CLIs, without cluster credentials."""

import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path


class ClusterChecks(unittest.TestCase):
    def run_check(self, script, responses, success=True):
        with tempfile.TemporaryDirectory() as tmp:
            for cli in ("omnictl", "kubectl"):
                path = Path(tmp, cli)
                path.write_text('#!/bin/sh\nset -eu\ncat "$FIXTURES/${2##*/}"\n')
                path.chmod(0o700)
            for name, records in responses.items():
                Path(tmp, name).write_text("\n".join(map(json.dumps, records)))
            result = subprocess.run(
                ["bash", f".github/scripts/check-{script}.sh"],
                env={"PATH": tmp + os.pathsep + os.environ["PATH"], "FIXTURES": tmp},
                capture_output=True,
                text=True,
            )
            self.assertEqual(result.returncode == 0, success, result.stderr)
            self.assertNotIn("private-marker", result.stdout + result.stderr)
            return result.stdout

    def test_cluster(self):
        node = {
            "spec": {"podCIDRs": ["10.0.0.0/24", "fd00::/64"]},
            "status": {
                "conditions": [{"type": "Ready", "status": "True"}],
                "addresses": [
                    {"type": "InternalIP", "address": ip}
                    for ip in ["10.0.0.1", "fd00::1"]
                ],
            },
        }
        daemon = {
            "kind": "DaemonSet",
            "metadata": {"generation": 1},
            "status": {
                "observedGeneration": 1,
                "desiredNumberScheduled": 3,
                "updatedNumberScheduled": 3,
                "numberReady": 3,
            },
        }
        deployment = {
            "kind": "Deployment",
            "metadata": {"generation": 1},
            "spec": {"replicas": 1},
            "status": {
                "observedGeneration": 1,
                "replicas": 1,
                "availableReplicas": 1,
                "updatedReplicas": 1,
            },
        }
        responses = {
            "readyz": [],
            "nodes": [{"items": [node] * 3}],
            "kube-system": [{"items": [daemon, daemon, deployment, deployment]}],
        }
        self.run_check("cluster", responses)
        for obj, key, bad in [
            (deployment["status"], "replicas", 2),
            (daemon["status"], "numberReady", 2),
            (node["spec"], "podCIDRs", ["10.0.0.0/24"]),
            (node["status"]["conditions"][0], "status", "False"),
        ]:
            with self.subTest(field=key):
                original, obj[key] = obj[key], bad
                self.run_check("cluster", responses, False)
                obj[key] = original

    def test_enrollment(self):
        ids = json.loads(
            subprocess.check_output(
                [
                    "bun",
                    "-e",
                    """
          const docs = Bun.YAML.parse(await Bun.file("omni/cluster-template.yaml").text());
          console.log(JSON.stringify(docs.find(d => d.kind === "ControlPlane").machines));
        """,
                ]
            )
        )
        machines = [{"metadata": {"id": i}} for i in ids]
        identities = [dict(m, spec={"state": "PERSISTENT"}) for m in machines]
        token = {"metadata": {"id": "private-marker"}, "spec": {"name": "nebus"}}
        responses = {
            "Machines.omni.sidero.dev": machines,
            "NodeUniqueTokenStatuses.omni.sidero.dev": identities,
            "JoinTokenStatuses.omni.sidero.dev": [token],
        }
        for state in ["UNKNOWN", "REVOKED", "EXPIRED", "ACTIVE"]:
            with self.subTest(state=state):
                token["spec"]["state"] = state
                output = self.run_check("enrollment", responses, state != "UNKNOWN")
                self.assertEqual("::warning::" in output, state == "ACTIVE")
        machines.append({"metadata": {"id": "private-marker"}})
        self.run_check("enrollment", responses, False)
        machines.pop()
        identities[0]["spec"]["state"] = "EPHEMERAL"
        self.run_check("enrollment", responses, False)


if __name__ == "__main__":
    unittest.main()
