// Runs under the runner's bundled Node binary with no GitHub credentials.
// All network tests make TCP connections only. Never request metadata.
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const {
  accessSync,
  chmodSync,
  constants,
  copyFileSync,
  existsSync,
  readFileSync,
  statfsSync,
  statSync,
  unlinkSync,
  writeFileSync,
} = require("node:fs");
const { connect } = require("node:net");

function testPort(host, port, allowed) {
  return new Promise((resolve, reject) => {
    const socket = connect({ host, port });
    socket.setTimeout(5000);
    socket.once("connect", () => {
      socket.destroy();
      if (allowed) resolve();
      else reject();
    });
    socket.once("timeout", () => {
      socket.destroy();
      if (allowed) reject();
      else resolve();
    });
    // A resolution error or refused connection is not evidence of a policy drop.
    socket.once("error", reject);
  });
}

// Use fixed exit codes so the hosted side never needs pod logs.
let failure = 10;
async function check() {
  assert.equal(process.arch, "arm64");
  assert.equal(process.getuid(), 1001);
  const status = readFileSync("/proc/self/status", "utf8");
  assert.match(status, /^CapEff:\s+0+$/m);
  assert.match(status, /^NoNewPrivs:\s+1$/m);
  assert.match(status, /^Seccomp:\s+2$/m);
  assert(!existsSync("/var/run/docker.sock"));
  assert(!existsSync("/var/run/secrets/kubernetes.io/serviceaccount/token"));
  accessSync("/home/runner", constants.W_OK);
  for (const tool of ["/home/runner/bin/Runner.Listener", "git", "tar", "jq", "gzip"]) {
    execFileSync(tool, ["--version"], { stdio: "ignore", timeout: 15_000 });
  }
  failure = 14;
  const scratch = ["/home/runner/_work", "/home/runner/.local", "/home/runner/.cache", "/tmp"];
  const device = statSync(scratch[0]).dev;
  for (const path of scratch) {
    assert.equal(statSync(path).dev, device);
    const fs = statfsSync(path);
    assert.equal(fs.type, 0x01021994); // TMPFS_MAGIC
    assert.equal(fs.blocks * fs.bsize, 3 * 1024 ** 3);
    const binary = path + "/arc-probe";
    copyFileSync("/usr/bin/true", binary, constants.COPYFILE_EXCL);
    chmodSync(binary, 0o700);
    execFileSync(binary, [], { stdio: "ignore", timeout: 5000 });
    unlinkSync(binary);
  }
  const { dns, nodes, api, marker } = JSON.parse(process.argv[1]);
  failure = 11;
  await Promise.all(dns.map((ip) => testPort(ip, 53, true)));
  await testPort("github.com", 443, true);
  failure = 12;
  await Promise.all([
    ...dns.map((ip) => testPort(ip, 9153, false)),
    ...api.map((ip) => testPort(ip, 443, false)),
    ...nodes.map((ip) => testPort(ip, 6443, false)),
    testPort("169.254.169.254", 80, false),
  ]);
  failure = 11;
  await testPort("github.com", 443, true);
  if (marker) {
    // Preflight needs all pods alive in the same snapshot. Stay idle after
    // success until foreground deletion. The Job deadline covers cancellation.
    failure = 13;
    process.once("SIGTERM", () => process.exit(0));
    writeFileSync(marker, "", { flag: "wx" });
    setTimeout(() => process.exit(failure), 180_000);
  }
}

check().catch(() => {
  process.exitCode = failure;
});
