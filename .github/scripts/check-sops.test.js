import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "bun:test";
import { targets, validate } from "./check-sops.js";

const tamia = "age1pq1host";
const flux = "age1pq1cluster";
const value = "ENC[AES256_GCM,data:YQ==,iv:Yg==,tag:Yw==,type:str]";
const metadata = (...keys) => ({
  mac: value,
  age: keys.map((recipient) => ({
    recipient,
    enc: "-----BEGIN AGE ENCRYPTED FILE-----\nYQ==\n-----END AGE ENCRYPTED FILE-----",
  })),
});
const host = (doc) => validate("hosts/tamia/secrets.yaml", JSON.stringify(doc), tamia);
const cluster = (doc) => validate("kubernetes/test.yaml", doc, flux);

test("rules require one distinct recipient per environment", () => {
  const hostRule = { path_regex: "^hosts/tamia/secrets\\.yaml$", age: tamia };
  const clusterRule = {
    path_regex: "^kubernetes/",
    age: flux,
    encrypted_regex: "^(data|stringData)$",
  };
  expect(targets([hostRule, clusterRule])).toEqual({ tamia, flux });
  for (const rules of [
    [],
    [hostRule],
    [hostRule, { ...clusterRule, encrypted_regex: "^data$" }],
    [hostRule, { ...clusterRule, path_regex: "^kubernetes/application/" }],
    [hostRule, hostRule],
    [{ ...hostRule, pgp: "other" }, clusterRule],
    [hostRule, { ...clusterRule, key_groups: [{ age: [tamia] }] }],
    [hostRule, clusterRule, clusterRule],
    [{ ...hostRule, age: tamia + "," + flux }, clusterRule],
    [hostRule, { ...clusterRule, age: tamia }],
    [hostRule, { ...clusterRule, age: "age1classic" }],
    [hostRule, { ...clusterRule, age: "age1pq1other," + flux }],
  ])
    expect(() => targets(rules)).toThrow();
});

test("host secrets need the tamia recipient and ciphertext for every value", () => {
  const record = { token: value, sops: metadata(tamia) };
  host(record);
  for (const bad of [
    { ...record, sops: metadata("age1pq1owner", tamia) },
    { ...record, sops: metadata(tamia, tamia) },
    {},
    { ...record, token: "plaintext" },
    { ...record, token: null },
    { ...record, sops: { ...record.sops, pgp: [{}] } },
    { ...record, sops: metadata("age1pq1cluster") },
    { ...record, sops: { mac: value } },
  ]) {
    expect(() => host(bad)).toThrow();
  }
});

test("check both Secret fields across documents and lists", () => {
  const secret = {
    kind: "Secret",
    data: { key: value },
    stringData: { key: value },
    sops: metadata("age1pq1cluster"),
  };
  cluster(JSON.stringify(secret));
  expect(() => validate("kubernetes/test.yaml", JSON.stringify(secret), undefined)).toThrow();
  expect(() => cluster("kind: SecretList\nitems:\n  - data: {key: plaintext}")).toThrow();
  cluster("kind: Service\n");
  for (const bad of [
    { kind: "Secret", data: { key: "plaintext" } },
    { ...secret, data: { key: "base64" } },
    { ...secret, stringData: { key: "plaintext" } },
    { ...secret, sops: metadata(tamia) },
    { ...secret, sops: metadata("age1pq1owner", flux) },
    { ...secret, sops: metadata("age1pq1unknown") },
  ]) {
    expect(() => cluster("kind: Service\n---\n" + JSON.stringify(bad))).toThrow();
    expect(() => cluster(JSON.stringify({ kind: "List", items: [bad] }))).toThrow();
  }
  expect(() => cluster("kind: Secret\ndata: [")).toThrow();
});

test("the reserved ciphertext suffix requires a single encrypted v1 Secret", () => {
  const path = "kubernetes/probe.sops.yaml";
  const secret = {
    apiVersion: "v1",
    kind: "Secret",
    data: { probe: value },
    sops: { ...metadata(flux), encrypted_regex: "^(data|stringData)$" },
  };
  const check = (text) => validate(path, text, flux);
  check(JSON.stringify(secret));
  for (const bad of [
    { ...secret, kind: "ConfigMap" },
    { ...secret, sops: { ...secret.sops, unencrypted_suffix: "_clear" } },
    { ...secret, data: {} },
    { ...secret, sops: metadata(flux) },
    { ...secret, stringData: { extra: "plaintext" } },
    [secret],
  ])
    expect(() => check(JSON.stringify(bad))).toThrow();
  expect(() => check(JSON.stringify(secret) + "\n---\nkind: Service")).toThrow();
});

test("recover each environment independently and rotate a disposable key and credential", () => {
  const cwd = mkdtempSync(join(tmpdir(), "sops-recovery-"));
  try {
    const run = (cmd, key, input) =>
      Bun.spawnSync(cmd, {
        cwd,
        stderr: "pipe",
        stdin: input && Buffer.from(input),
        env: {
          PATH: process.env.PATH,
          HOME: cwd,
          XDG_CONFIG_HOME: cwd,
          ...(key ? { SOPS_AGE_KEY_FILE: join(cwd, key) } : {}),
        },
      });
    function ok(cmd, key, input) {
      const result = run(cmd, key, input);
      expect(result.success).toBe(true);
      return result.stdout.toString();
    }
    function backup(id) {
      ok(["age-keygen", "-o", id]);
      const pub = ok(["age-keygen", "-y", id]).trim();
      expect(pub.startsWith("age1pq1")).toBe(true);
      copyFileSync(join(cwd, id), join(cwd, id + ".backup"));
      rmSync(join(cwd, id));
      return pub;
    }
    const host = backup("host");
    const cluster = backup("cluster");
    const next = backup("next");
    const fixture = "kubernetes/example.sops.yaml";
    function rules(key) {
      writeFileSync(
        join(cwd, ".sops.yaml"),
        JSON.stringify({
          creation_rules: [
            { path_regex: "^hosts/tamia/secrets\\.yaml$", age: host },
            { path_regex: "^kubernetes/", age: key, encrypted_regex: "^(data|stringData)$" },
          ],
        }),
      );
    }
    const encrypt = (path) => [
      "sops",
      "encrypt",
      "--filename-override",
      path,
      "--input-type",
      "json",
      "--output-type",
      "yaml",
    ];
    const decrypt = (file) => ["sops", "decrypt", "--output-type", "json", file];
    const hostData = { probe: "host-fixture" };
    const manifest = (token) => ({
      apiVersion: "v1",
      kind: "Secret",
      metadata: { name: "fixture" },
      stringData: { token },
    });
    rules(cluster);
    for (const [path, file, allowed, denied, data, recipient] of [
      ["hosts/tamia/secrets.yaml", "host.yaml", "host.backup", "cluster.backup", hostData, host],
      [
        fixture,
        "cluster.yaml",
        "cluster.backup",
        "host.backup",
        manifest("initial-fixture"),
        cluster,
      ],
    ]) {
      const encrypted = ok(encrypt(path), undefined, JSON.stringify(data));
      validate(path, encrypted, recipient);
      writeFileSync(join(cwd, file), encrypted);
      expect(JSON.parse(ok(decrypt(file), allowed))).toEqual(data);
      expect(run(decrypt(file), denied).success).toBe(false);
    }
    const rotated = ok(
      ["sops", "rotate", "--add-age", next, "--rm-age", cluster, "cluster.yaml"],
      "cluster.backup",
    );
    validate(fixture, rotated, next);
    writeFileSync(join(cwd, "rotated.yaml"), rotated);
    expect(JSON.parse(ok(decrypt("rotated.yaml"), "next.backup"))).toEqual(
      manifest("initial-fixture"),
    );
    expect(run(decrypt("rotated.yaml"), "cluster.backup").success).toBe(false);
    rules(next);
    const changed = manifest("replacement-fixture");
    const fresh = ok(encrypt(fixture), undefined, JSON.stringify(changed));
    validate(fixture, fresh, next);
    writeFileSync(join(cwd, "replacement.yaml"), fresh);
    expect(JSON.parse(ok(decrypt("replacement.yaml"), "next.backup"))).toEqual(changed);
    expect(run(decrypt("replacement.yaml"), "cluster.backup").success).toBe(false);
    rules("age1pq1invalid");
    expect(run(encrypt(fixture), undefined, JSON.stringify(changed)).success).toBe(false);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}, 30000);
