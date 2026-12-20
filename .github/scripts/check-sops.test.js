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
  const clusterRule = { path_regex: "^kubernetes/", age: flux };
  expect(targets([hostRule, clusterRule])).toEqual({ tamia, flux });
  for (const rules of [
    [],
    [hostRule, hostRule],
    [{ ...hostRule, pgp: "other" }],
    [hostRule, { ...clusterRule, key_groups: [{ age: [tamia] }] }],
    [hostRule, clusterRule, clusterRule],
    [{ ...hostRule, age: tamia + "," + flux }],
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
