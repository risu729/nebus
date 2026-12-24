import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const account = "59ea63cc00914b30ca410b062ae2bb7f";
const tunnel = "00000000-0000-4000-8000-000000000001";
const token = (value) => Buffer.from(JSON.stringify(value)).toString("base64");

test("encrypt only this tunnel's token and never print it", () => {
  const dir = mkdtempSync(join(tmpdir(), "tunnel-test-"));
  try {
    const cwd = join(dir, "checkout");
    mkdirSync(join(cwd, "kubernetes/cloudflared"), { recursive: true });
    const file = join(cwd, "kubernetes/cloudflared/token.sops.yaml");
    const key = join(dir, "age");
    expect(Bun.spawnSync(["age-keygen", "-o", key], { stderr: "pipe" }).success).toBe(true);
    const age = Bun.spawnSync(["age-keygen", "-y", key]).stdout.toString().trim();
    const config = Bun.YAML.parse(readFileSync(".sops.yaml", "utf8"));
    config.creation_rules.find((r) => r.path_regex === "^kubernetes/").age = age;
    writeFileSync(join(cwd, ".sops.yaml"), JSON.stringify(config));
    const encrypt = (input, ...args) => {
      const result = Bun.spawnSync(
        [process.execPath, resolve(".github/scripts/encrypt-tunnel.js"), ...args],
        { cwd, stdin: Buffer.from(input), stderr: "pipe" },
      );
      expect(result.stdout.toString() + result.stderr.toString()).not.toContain("eyJ");
      return result.success;
    };
    const decrypted = () => {
      const result = Bun.spawnSync(["sops", "decrypt", "--output-type", "json", file], {
        env: { PATH: process.env.PATH, SOPS_AGE_KEY_FILE: key },
        stderr: "pipe",
      });
      return Buffer.from(JSON.parse(result.stdout.toString()).data.token, "base64").toString();
    };

    const first = token({ a: account, t: tunnel, s: btoa("first") });
    expect(encrypt(first + "\n")).toBe(false);
    const unpadded = token({ a: account, t: tunnel, s: btoa("pad") });
    expect(unpadded).toEndWith("=");
    for (const invalid of [
      "",
      "\n",
      "eyJhIjoi\n",
      token({ a: "0".repeat(32), t: tunnel, s: btoa("x") }) + "\n",
      token({ a: account, t: tunnel.replace("1", "2"), s: btoa("x") }) + "\n",
      token({ a: account, t: tunnel }) + "\n",
      token({ a: account, t: tunnel, s: "not base64" }) + "\n",
      unpadded.replace(/=+$/, "") + "\n",
      first + " " + first + "\n",
    ]) {
      expect(encrypt(invalid, tunnel)).toBe(false);
      expect(existsSync(file)).toBe(false);
    }

    expect(encrypt("sudo cloudflared service install " + first + "\n", tunnel)).toBe(true);
    expect(decrypted()).toBe(first);
    const second = token({ a: account, t: tunnel, s: btoa("second") });
    expect(encrypt(second + "\n", tunnel)).toBe(false);
    expect(decrypted()).toBe(first);
    expect(encrypt(second + "\n", tunnel, "--rotate")).toBe(true);
    expect(decrypted()).toBe(second);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 30_000);
