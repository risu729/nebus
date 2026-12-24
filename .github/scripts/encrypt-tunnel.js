// Run on the owner's machine. SOPS needs only the cluster public key.
import { readFileSync, writeFileSync } from "node:fs";
import { targets, validate } from "./check-sops.js";

const account = "59ea63cc00914b30ca410b062ae2bb7f";
const output = "kubernetes/cloudflared/token.sops.yaml";
const [tunnel, mode] = process.argv.slice(2);
if (
  !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(tunnel) ||
  ![undefined, "--rotate"].includes(mode)
) {
  console.error("Usage: bun .github/scripts/encrypt-tunnel.js TUNNEL_ID [--rotate]");
  process.exit(1);
}

// Read one line without echoing it.
async function hidden(prompt) {
  const { stdin } = process;
  if (stdin.isTTY) {
    process.stderr.write(prompt);
    stdin.setRawMode(true);
  }
  let text = "";
  for await (const chunk of stdin) {
    text += chunk.toString("utf8");
    if (text.includes("\u0003")) process.exit(130);
    if (/[\r\n]/.test(text)) break;
  }
  if (stdin.isTTY) {
    stdin.setRawMode(false);
    process.stderr.write("\n");
  }
  return text;
}

try {
  const rules = Bun.YAML.parse(readFileSync(".sops.yaml", "utf8")).creation_rules;
  const { flux } = targets(rules);
  // Accept the token alone or the dashboard's whole install command.
  const found = (await hidden("Tunnel token: ")).match(/eyJ[A-Za-z0-9+/]+=*/g);
  if (found?.length !== 1) throw new Error();
  const [token] = found;
  // The payload names its account and tunnel, so another tunnel's token fails.
  const { a, t, s } = JSON.parse(Buffer.from(token, "base64").toString("utf8"));
  if (a !== account || t !== tunnel || !s) throw new Error();
  const input = {
    apiVersion: "v1",
    data: { token: Buffer.from(token, "utf8").toString("base64") },
    kind: "Secret",
    metadata: { name: "cloudflared-token", namespace: "cloudflared" },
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
  writeFileSync(output, source, { flag: mode ? "w" : "wx", mode: 0o600 });
  console.log("Encrypted " + output);
  process.exit(0);
} catch {
  // Never include the original error, token or SOPS output.
  console.error(
    "Cannot create the tunnel Secret. Check the token, tunnel ID, SOPS and existing file.",
  );
  process.exit(1);
}
