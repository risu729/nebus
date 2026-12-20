// Validate the public envelope without loading an identity or printing input.
import { readFileSync } from "node:fs";

const encrypted =
  /^ENC\[AES256_GCM,data:[A-Za-z0-9+/]+=*,iv:[A-Za-z0-9+/]+=*,tag:[A-Za-z0-9+/]+=*,type:str\]$/;
const mapping = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

function check(condition) {
  if (!condition) throw new Error("Invalid encrypted file");
}

function envelope(doc, recipients) {
  check(recipients?.length === 2 && new Set(recipients).size === 2);
  // Only age is allowed. Reject additional key sources and key groups.
  const fields = ["age", "mac", "lastmodified", "version", "unencrypted_suffix", "encrypted_regex"];
  check(Object.keys(doc.sops).every((key) => fields.includes(key)));
  const { age, mac } = doc.sops;
  check(typeof mac === "string" && encrypted.test(mac));
  check(Array.isArray(age) && age.length === 2);
  const actual = new Set();
  for (const { recipient, enc } of age) {
    check(typeof recipient === "string" && /^age1pq1[a-z0-9]+$/.test(recipient));
    check(
      typeof enc === "string" &&
        /^-----BEGIN AGE ENCRYPTED FILE-----\n[A-Za-z0-9+/=\n]+\n-----END AGE ENCRYPTED FILE-----\n?$/.test(
          enc,
        ),
    );
    actual.add(recipient);
  }
  check(actual.size === 2 && recipients.every((key) => actual.has(key)));
}

function encryptedValues(values) {
  check(mapping(values));
  for (const value of Object.values(values)) {
    check(typeof value === "string" && encrypted.test(value));
  }
}

function manifest(doc, recipients) {
  if (Array.isArray(doc)) {
    for (const item of doc) manifest(item, recipients);
  } else if (mapping(doc)) {
    // SecretList items can omit kind. Require individually encrypted Secrets.
    check(doc.kind !== "SecretList");
    if (doc.kind === "Secret") {
      envelope(doc, recipients);
      for (const key of ["data", "stringData"]) {
        if (key in doc) encryptedValues(doc[key]);
      }
    }
    if ("items" in doc) manifest(doc.items, recipients);
  }
}

export function validate(path, source, recipients) {
  const doc = Bun.YAML.parse(source);
  if (path.startsWith("hosts/")) {
    check(mapping(doc));
    envelope(doc, recipients);
    const { sops, ...values } = doc;
    check(Object.keys(values).length > 0);
    encryptedValues(values);
  } else {
    manifest(doc, recipients);
  }
}

if (import.meta.main) {
  try {
    const config = Bun.YAML.parse(readFileSync(".sops.yaml", "utf8"));
    const rule = config.creation_rules.find((r) => r.path_regex === "^hosts/tamia/secrets\\.yaml$");
    const keys = (r) => r.age.split(",").map((s) => s.trim());
    const host = keys(rule);
    const clusterRule = config.creation_rules.find((r) => r.path_regex.startsWith("^kubernetes/"));
    const cluster = clusterRule && keys(clusterRule);
    if (cluster) check(cluster.length === 2 && cluster[0] === host[0] && cluster[1] !== host[1]);
    for (const path of new Set(["hosts/tamia/secrets.yaml", ...process.argv.slice(2)])) {
      if (path.startsWith("hosts/") || path.startsWith("kubernetes/")) {
        validate(path, readFileSync(path, "utf8"), path.startsWith("hosts/") ? host : cluster);
      }
    }
  } catch {
    console.error(
      "Invalid SOPS configuration, ciphertext or recipients. See docs/development.md#secrets.",
    );
    process.exitCode = 1;
  }
}
