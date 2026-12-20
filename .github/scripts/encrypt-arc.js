// Run on the App owner's machine. SOPS needs only the cluster public key.
import { createPrivateKey } from "node:crypto";
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { targets, validate } from "./check-sops.js";

const output = "kubernetes/arc/runners/github-app.sops.yaml";
const [app, installation, path] = process.argv.slice(2);
if (!path || ![app, installation].every((id) => /^[1-9][0-9]*$/.test(id))) {
  console.error(
    "Usage: bun .github/scripts/encrypt-arc.js APP_ID INSTALLATION_ID PRIVATE_KEY_FILE",
  );
  process.exit(1);
}

try {
  const rules = Bun.YAML.parse(readFileSync(".sops.yaml", "utf8")).creation_rules;
  const { flux } = targets(rules);
  if (!flux || realpathSync(path).startsWith(realpathSync(".") + "/")) throw new Error();
  const pem = readFileSync(path, "utf8");
  if (createPrivateKey(pem).asymmetricKeyType !== "rsa") throw new Error();
  const encode = (value) => Buffer.from(value, "utf8").toString("base64");
  const input = {
    apiVersion: "v1",
    data: {
      github_app_id: encode(app),
      github_app_installation_id: encode(installation),
      github_app_private_key: encode(pem),
    },
    kind: "Secret",
    metadata: { name: "arc-github-app", namespace: "arc-runners" },
  };
  const encrypted = Bun.spawnSync(
    [
      "sops",
      "encrypt",
      "--filename-override",
      output,
      "--input-type",
      "json",
      "--output-type",
      "yaml",
    ],
    { stdin: Buffer.from(JSON.stringify(input)), stderr: "pipe" },
  );
  if (!encrypted.success) throw new Error();
  const source = encrypted.stdout.toString();
  validate(output, source, flux);
  if (Bun.YAML.parse(source).kind !== "Secret") throw new Error();
  writeFileSync(output, source, { flag: "wx", mode: 0o600 });
  console.log("Encrypted " + output);
} catch {
  // Never include the original error, key, IDs or SOPS output.
  console.error("Cannot create ARC Secret. Check inputs, recipient, SOPS and existing file.");
  process.exitCode = 1;
}
