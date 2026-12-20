import { expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

test("encrypt a disposable App key outside the checkout with only the public recipient", () => {
  const dir = mkdtempSync(join(tmpdir(), "arc-test-"));
  try {
    const cwd = join(dir, "checkout");
    const out = join(cwd, "kubernetes/arc/runners");
    mkdirSync(out, { recursive: true });
    const file = join(out, "github-app.sops.yaml");
    const key = join(dir, "age");
    const run = (...cmd) => Bun.spawnSync(cmd, { cwd, stderr: "pipe" });
    expect(run("age-keygen", "-o", key).success).toBe(true);
    const age = run("age-keygen", "-y", key).stdout.toString().trim();
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const pem = privateKey.export({ type: "pkcs1", format: "pem" });
    const path = join(dir, "test.pem");
    writeFileSync(path, pem);
    const encrypt = (p) =>
      run(process.execPath, resolve(".github/scripts/encrypt-arc.js"), "19", "42", p);
    const config = Bun.YAML.parse(readFileSync(".sops.yaml", "utf8"));
    config.creation_rules = config.creation_rules.filter((r) => r.path_regex.startsWith("^hosts/"));
    const save = () => writeFileSync(join(cwd, ".sops.yaml"), JSON.stringify(config));
    save();
    expect(encrypt(path).success).toBe(false);
    config.creation_rules.push({
      path_regex: "^kubernetes/",
      age,
      encrypted_regex: "^(data|stringData)$",
    });
    save();
    const inside = join(cwd, "rejected.pem");
    writeFileSync(inside, pem);
    for (const invalid of [inside, key, join(dir, "missing")]) {
      expect(encrypt(invalid).success).toBe(false);
      expect(existsSync(file)).toBe(false);
    }
    expect(encrypt(path).success).toBe(true);
    expect(encrypt(path).success).toBe(false);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const result = Bun.spawnSync(["sops", "decrypt", "--output-type", "json", file], {
      cwd,
      env: { PATH: process.env.PATH, SOPS_AGE_KEY_FILE: key },
      stderr: "pipe",
    });
    expect(result.success).toBe(true);
    const { data } = JSON.parse(result.stdout.toString());
    const decode = (value) => Buffer.from(value, "base64").toString("utf8");
    expect(decode(data.github_app_private_key) === pem).toBe(true);
    expect(decode(data.github_app_id)).toBe("19");
    expect(decode(data.github_app_installation_id)).toBe("42");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
