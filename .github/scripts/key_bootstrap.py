"""Orchestrate a single-use age bootstrap. Only ciphertext leaves the pod."""

import base64
import hashlib
import io
import json
import os
import re
import subprocess
import sys
import tarfile
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

HERE = Path(__file__).parent
NS = "flux-system"
LABEL = "nebus.risu729.io/bootstrap"
IMAGE = "curlimages/curl:8.24.0@sha256:7e4453d5b75226300a567e6b7b865d8c0da503d1550bbf5cd57849d69c8d9d4c"
ARCHIVE = "https://github.com/FiloSottile/age/releases/download/v1.4.0/age-v1.4.0-linux-arm64.tar.gz"
ARCHIVE_HASH = "2d6f8a8c3eb30f365103993601a71fce71e57eeccf6a4c43c42192f899eab436"
RECIPIENT_HASH = "ae83ce6610a3c04b7ecc9933476d453b007141bf9213320f9f0377fd0c03d6cf"
RBAC = "rbac.authorization.k8s.io"


def require(ok, message):
    if not ok:
        raise SystemExit(message)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def safe_stage(stderr):
    # Do not relay stderr, even for an unsuccessful exec.
    stages = {
        b"start",
        b"transfer",
        b"token",
        b"transport",
        b"unauthenticated",
        b"forbidden",
        b"marker",
        b"api",
        b"archive",
        b"extraction",
        b"generation",
        b"recipient",
        b"format",
        b"encryption",
        b"backup",
        b"encoding",
        b"argument",
    }
    for line in stderr.splitlines():
        match = re.fullmatch(rb"bootstrap:([a-z]+):([0-9]{1,3})", line)
        if match and match[1] in stages:
            return f"Pod stage {match[1].decode()} failed (exit {int(match[2])})."
    return "Bootstrap exec failed without a pod stage."


def run(*args, data=None, allow_exists=False, pod_script=False):
    result = subprocess.run(args, input=data, capture_output=True, timeout=80)
    if (
        result.returncode
        and allow_exists
        and result.stderr.strip().endswith(b'secrets "sops-age" already exists')
    ):
        return None
    if result.returncode and pod_script:
        raise SystemExit(safe_stage(result.stderr))
    require(result.returncode == 0, f"{args[0]} failed. Check bootstrap prerequisites.")
    return result.stdout


def kube(*args, **kwargs):
    return run("kubectl", "-n", NS, *args, **kwargs)


def tools_only(archive):
    # Read the two regular files from the verified release. Do not extract
    # anything into the hosted checkout or transfer the five unused binaries.
    require(digest(archive) == ARCHIVE_HASH, "Unexpected age release.")
    data = io.BytesIO()
    with (
        tarfile.open(fileobj=io.BytesIO(archive), mode="r:gz") as release,
        tarfile.open(fileobj=data, mode="w:gz") as output,
    ):
        for path in ("age/age", "age/age-keygen"):
            member = release.getmember(path)
            require(member.isfile(), "Unexpected age release member.")
            info = tarfile.TarInfo(path)
            info.size = member.size
            info.mode = 0o755
            output.addfile(info, release.extractfile(member))
    return data.getvalue()


def upload_inputs(inputs, name, uid):
    def create(manifest):
        kube("create", "-f", "-", data=json.dumps(manifest).encode())

    # Bound concurrent requests and let all in-flight requests settle before
    # cleanup. No ServiceAccount is created on a partial upload.
    with ThreadPoolExecutor(max_workers=4) as pool:
        for i, _ in enumerate(pool.map(create, configmaps(inputs, name, uid)), 1):
            if i % 4 == 0 or i == len(inputs):
                print(f"Projected {i}/{len(inputs)} public inputs.", flush=True)


def sources(name, archive, recipient):
    # Only public, pinned bytes go through the API. Keep both the decoded
    # ConfigMaps and their encoded requests well below the API size limits.
    size = 384 * 1024
    parts = [
        {"transfer.pub": recipient, "run.sh": (HERE / "age-in-pod.sh").read_bytes()}
    ]
    for i, off in enumerate(range(0, len(archive), size)):
        parts.append({f"age.part-{i:03d}": archive[off : off + size]})
    return {f"{name}-input-{i}": part for i, part in enumerate(parts)}


def configmaps(inputs, name, uid):
    owner = {"apiVersion": "batch/v1", "kind": "Job", "name": name, "uid": uid}
    for obj, part in inputs.items():
        yield {
            "apiVersion": "v1",
            "kind": "ConfigMap",
            "immutable": True,
            "metadata": {"name": obj, "ownerReferences": [owner]},
            "binaryData": {k: base64.b64encode(v).decode() for k, v in part.items()},
        }


def job(name, inputs):
    container = {
        "name": "bootstrap",
        "image": IMAGE,
        "command": ["sleep", "600"],
        "securityContext": {
            "allowPrivilegeEscalation": False,
            "readOnlyRootFilesystem": True,
            "capabilities": {"drop": ["ALL"]},
        },
        "resources": {
            "requests": {"cpu": "50m", "memory": "64Mi", "ephemeral-storage": "16Mi"},
            "limits": {"cpu": "500m", "memory": "128Mi", "ephemeral-storage": "128Mi"},
        },
        "volumeMounts": [
            {"name": "work", "mountPath": "/work"},
            {"name": "inputs", "mountPath": "/inputs", "readOnly": True},
        ],
    }
    pod = {
        "nodeSelector": {"kubernetes.io/arch": "arm64"},
        "serviceAccountName": name,
        "restartPolicy": "Never",
        "securityContext": {
            "runAsNonRoot": True,
            "runAsUser": 65532,
            "runAsGroup": 65532,
            "fsGroup": 65532,
            "seccompProfile": {"type": "RuntimeDefault"},
        },
        "volumes": [
            {"name": "work", "emptyDir": {"medium": "Memory", "sizeLimit": "64Mi"}},
            {
                "name": "inputs",
                "projected": {
                    "sources": [{"configMap": {"name": key}} for key in inputs],
                    "defaultMode": 0o444,
                },
            },
        ],
        "containers": [container],
    }
    return {
        "apiVersion": "batch/v1",
        "kind": "Job",
        "metadata": {"name": name},
        "spec": {
            "backoffLimit": 0,
            "activeDeadlineSeconds": 540,
            "ttlSecondsAfterFinished": 30,
            "template": {"metadata": {"labels": {LABEL: name}}, "spec": pod},
        },
    }


def permissions(name, uid):
    # The job cannot start until the last object, its service account, exists.
    owner = {"apiVersion": "batch/v1", "kind": "Job", "name": name, "uid": uid}
    meta = {"name": name, "ownerReferences": [owner]}
    yield {
        "apiVersion": "cilium.io/v2",
        "kind": "CiliumNetworkPolicy",
        "metadata": meta,
        "spec": {
            "endpointSelector": {"matchLabels": {LABEL: name}},
            "ingressDeny": [{"fromEntities": ["all"]}],
            "egress": [
                {
                    "toEntities": ["kube-apiserver"],
                    "toPorts": [
                        {
                            "ports": [
                                {"port": p, "protocol": "TCP"} for p in ("443", "6443")
                            ]
                        }
                    ],
                }
            ],
        },
    }
    yield {
        "apiVersion": RBAC + "/v1",
        "kind": "Role",
        "metadata": meta,
        "rules": [
            {
                "apiGroups": [""],
                "resources": ["secrets"],
                "resourceNames": ["sops-age"],
                "verbs": ["patch"],
            }
        ],
    }
    yield {
        "apiVersion": RBAC + "/v1",
        "kind": "RoleBinding",
        "metadata": meta,
        "roleRef": {"apiGroup": RBAC, "kind": "Role", "name": name},
        "subjects": [{"kind": "ServiceAccount", "name": name, "namespace": NS}],
    }
    yield {"apiVersion": "v1", "kind": "ServiceAccount", "metadata": meta}


def execute(pod, phase, *args):
    return kube(
        "exec",
        pod,
        "--",
        "sh",
        "/inputs/run.sh",
        phase,
        *args,
        pod_script=True,
    )


def verify_backup(data, checksum):
    require(
        digest(data) == checksum
        and data.startswith(b"age-encryption.org/v1\n")
        and b"\n-> mlkem768x25519 " in data
        and b"AGE-SECRET-KEY-" not in data
        and 3000 < len(data) < 12000,
        "Backup verification failed.",
    )


def check_policies():
    # Kubernetes and Cilium allow rules are additive. Refuse an unpatched
    # Flux NetworkPolicy or any other source of egress permissions.
    policies = json.loads(
        kube(
            "get",
            "networkpolicies.networking.k8s.io,ciliumnetworkpolicies.cilium.io,ciliumclusterwidenetworkpolicies.cilium.io",
            "-o",
            "json",
        )
    )["items"]
    excluded = False
    for policy in policies:
        require(policy["kind"] == "NetworkPolicy", "Unexpected Cilium network policy.")
        spec = policy["spec"]
        if spec.get("egress"):
            selector = spec["podSelector"].get("matchExpressions", [])
            require(
                policy["metadata"]["name"] == "allow-egress"
                and any(
                    rule["key"] == LABEL and rule["operator"] == "DoesNotExist"
                    for rule in selector
                ),
                "Unexpected egress policy. Check the Flux bootstrap exclusion.",
            )
            excluded = True
    require(excluded, "Missing Flux egress policy.")


def prepare(name, tmp):
    recipient = (HERE / "transfer.pub").read_bytes().strip()
    require(digest(recipient) == RECIPIENT_HASH, "Unexpected transfer recipient.")
    archive = run("curl", "--proto", "=https", "--max-time", "60", "-fsSL", ARCHIVE)
    archive = tools_only(archive)
    print("Checking Flux and Cilium policy prerequisites.", flush=True)
    check_policies()
    print("Creating the placeholder and restricted Job.", flush=True)
    # Create only. A previous attempt may already have left the placeholder.
    # The pod tests the complete data map atomically on both dry run and install.
    kube(
        "create",
        "secret",
        "generic",
        "sops-age",
        "--from-literal=bootstrap.pending=pending",
        allow_exists=True,
    )
    inputs = sources(name, archive, recipient)
    uid = kube(
        "create",
        "-f",
        "-",
        "-o",
        "jsonpath={.metadata.uid}",
        data=json.dumps(job(name, inputs)).encode(),
    ).decode()
    require(re.fullmatch("[a-f0-9-]{36}", uid), "Unexpected Job UID.")
    (tmp / "bootstrap-job").write_text(uid)
    print("Projecting immutable public inputs.", flush=True)
    upload_inputs(inputs, name, uid)
    for manifest in permissions(name, uid):
        kube("create", "-f", "-", data=json.dumps(manifest).encode())
    print("Waiting for a pod owned by the Job.", flush=True)
    selector = f"batch.kubernetes.io/controller-uid={uid}"
    for _ in range(60):
        pods = json.loads(kube("get", "pods", "-l", selector, "-o", "json"))["items"]
        if pods:
            break
        time.sleep(2)
    require(len(pods) == 1, "Expected one bootstrap pod.")
    pod = pods[0]["metadata"]["name"]
    require(
        pods[0]["spec"]["serviceAccountName"] == name
        and pods[0]["metadata"]["labels"].get(LABEL) == name
        and any(
            ref["uid"] == uid and ref.get("controller")
            for ref in pods[0]["metadata"]["ownerReferences"]
        )
        and [item["image"] for item in pods[0]["spec"]["containers"]] == [IMAGE],
        "Unexpected bootstrap pod.",
    )
    print("Waiting for the bootstrap pod.", flush=True)
    kube("wait", "--for=condition=Ready", "--timeout=70s", "pod/" + pod)
    print("Checking the mounted script before execution.", flush=True)
    received = kube("exec", pod, "--", "sha256sum", "/inputs/run.sh")
    require(
        received.split()[0] == digest((HERE / "age-in-pod.sh").read_bytes()).encode(),
        "Unexpected bootstrap script in the pod.",
    )
    print(
        "Checking the placeholder and API access before generating a key.", flush=True
    )
    checksum = (
        execute(pod, "prepare", digest(archive), RECIPIENT_HASH).decode().split()[0]
    )
    require(re.fullmatch("[0-9a-f]{64}", checksum), "Invalid encrypted checksum.")
    print("Retrieving and verifying the encrypted backup.", flush=True)
    backup = kube("exec", pod, "--", "cat", "/work/backup.age")
    verify_backup(backup, checksum)
    (tmp / "nebus-flux.age").write_bytes(backup)
    (tmp / "bootstrap-pod").write_text(pod)
    print("Verified encrypted backup SHA-256", checksum)


def main(phase):
    tmp = Path(os.environ["RUNNER_TEMP"])
    name = "age-bootstrap-" + os.environ["GITHUB_RUN_ID"]
    if phase == "cleanup":
        marker = tmp / "bootstrap-job"
        if marker.exists():
            uid = kube(
                "get",
                "job",
                name,
                "--ignore-not-found",
                "-o",
                "jsonpath={.metadata.uid}",
            )
            if uid:
                require(
                    uid.decode() == marker.read_text(), "Job changed. Check cleanup."
                )
                kube("delete", "job", name, "--cascade=foreground", "--timeout=60s")
        return
    head = (
        run("gh", "api", "repos/risu729/nebus/commits/main", "--jq", ".sha")
        .decode()
        .strip()
    )
    require(
        head == os.environ["GITHUB_SHA"], "Main advanced. Review the current commit."
    )
    if phase == "prepare":
        prepare(name, tmp)
    elif phase == "install":
        require(os.environ.get("ARTIFACT_ID", "").isdigit(), "Missing backup artifact.")
        checksum = digest((tmp / "nebus-flux.age").read_bytes())
        execute((tmp / "bootstrap-pod").read_text(), "install", checksum)
        print("Installed the identity for the uploaded backup.")
    else:
        raise SystemExit("Unknown phase.")


if __name__ == "__main__":
    try:
        main(sys.argv[1])
    except Exception:
        raise SystemExit(
            "Bootstrap failed. Check the run phase before retrying."
        ) from None
