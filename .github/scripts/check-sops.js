// Validate the public envelope without loading an identity or printing input.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const encrypted =
  /^ENC\[AES256_GCM,data:[A-Za-z0-9+/]+=*,iv:[A-Za-z0-9+/]+=*,tag:[A-Za-z0-9+/]+=*,type:str\]$/;
const mapping = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

function check(condition) {
  if (!condition) throw new Error("Invalid encrypted file");
}

const hostPath = "hosts/tamia/secrets.yaml";
const digest = (value) => createHash("sha256").update(value).digest("hex");
const retiredOwner = "0490afe704819adf12397bb38c09f7155d2ae589e5515ec193ae92c9f6a5f0e9";
// Remove with the Nix exception on the next tamia edit (docs/tamia.md).
const original = "c22479d0bdd86f3e5bd5314b19a9b893ac4cfb58a77031487e3282dfdb2f8a11";

function recipient(rule) {
  const allowed = ["path_regex", "age", "encrypted_regex"];
  check(Object.keys(rule).every((field) => allowed.includes(field)));
  const key = rule.age;
  check(typeof key === "string" && /^age1pq1[a-z0-9]+$/.test(key));
  check(digest(key) !== retiredOwner);
  return key;
}

export function targets(rules) {
  const host = rules.filter((r) => r.path_regex === "^hosts/tamia/secrets\\.yaml$");
  const cluster = rules.filter((r) => r.path_regex.startsWith("^kubernetes/"));
  check(host.length === 1 && cluster.length === 1 && rules.length === host.length + cluster.length);
  const tamia = recipient(host[0]);
  check(cluster[0].path_regex === "^kubernetes/");
  check(cluster[0].encrypted_regex === "^(data|stringData)$");
  check(host[0].encrypted_regex === undefined);
  const flux = recipient(cluster[0]);
  check(tamia !== flux);
  return { tamia, flux };
}

function envelope(doc, target, legacy = false) {
  check(target);
  // Only age is allowed. Reject additional key sources and key groups.
  const fields = ["age", "mac", "lastmodified", "version", "unencrypted_suffix", "encrypted_regex"];
  check(Object.keys(doc.sops).every((key) => fields.includes(key)));
  const { age, mac } = doc.sops;
  check(typeof mac === "string" && encrypted.test(mac));
  check(Array.isArray(age) && age.length === (legacy ? 2 : 1));
  check(age.at(-1).recipient === target);
  if (legacy) check(digest(age[0].recipient) === retiredOwner);
  for (const { recipient, enc } of age) {
    check(typeof recipient === "string" && /^age1pq1[a-z0-9]+$/.test(recipient));
    check(
      typeof enc === "string" &&
        /^-----BEGIN AGE ENCRYPTED FILE-----\n[A-Za-z0-9+/=\n]+\n-----END AGE ENCRYPTED FILE-----\n?$/.test(
          enc,
        ),
    );
  }
}

function encryptedValues(values) {
  check(mapping(values));
  for (const value of Object.values(values)) {
    check(typeof value === "string" && encrypted.test(value));
  }
}

function manifest(doc, target) {
  if (Array.isArray(doc)) {
    for (const item of doc) manifest(item, target);
  } else if (mapping(doc)) {
    // SecretList items can omit kind. Require individually encrypted Secrets.
    check(doc.kind !== "SecretList");
    if (doc.kind === "Secret") {
      envelope(doc, target);
      for (const key of ["data", "stringData"]) {
        if (key in doc) encryptedValues(doc[key]);
      }
    }
    if ("items" in doc) manifest(doc.items, target);
  }
}

export function validate(path, source, target) {
  const doc = Bun.YAML.parse(source);
  if (path.startsWith("hosts/")) {
    check(mapping(doc));
    check(path === hostPath);
    envelope(doc, target, digest(source) === original);
    const { sops, ...values } = doc;
    check(Object.keys(values).length > 0);
    encryptedValues(values);
  } else {
    if (path.endsWith(".sops.yaml")) {
      check(mapping(doc) && doc.apiVersion === "v1" && doc.kind === "Secret");
      check(Object.keys(doc.data ?? {}).length + Object.keys(doc.stringData ?? {}).length > 0);
      check(doc.sops.unencrypted_suffix === undefined);
      check(doc.sops.encrypted_regex === "^(data|stringData)$");
    }
    manifest(doc, target);
  }
}

if (import.meta.main) {
  try {
    const config = Bun.YAML.parse(readFileSync(".sops.yaml", "utf8"));
    const { tamia, flux } = targets(config.creation_rules);
    for (const path of new Set([hostPath, ...process.argv.slice(2)])) {
      if (path.startsWith("hosts/") || path.startsWith("kubernetes/")) {
        validate(path, readFileSync(path, "utf8"), path.startsWith("hosts/") ? tamia : flux);
      }
    }
  } catch {
    console.error(
      "Invalid SOPS configuration, ciphertext or target. See docs/development.md#secrets.",
    );
    process.exitCode = 1;
  }
}
