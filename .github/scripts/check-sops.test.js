import { expect, test } from "bun:test";
import { validate } from "./check-sops.js";

const keys = ["age1pq1owner", "age1pq1host"];
const value = "ENC[AES256_GCM,data:YQ==,iv:Yg==,tag:Yw==,type:str]";
const metadata = (target) => ({
  mac: value,
  age: [keys[0], target].map((recipient) => ({
    recipient,
    enc: "-----BEGIN AGE ENCRYPTED FILE-----\nYQ==\n-----END AGE ENCRYPTED FILE-----",
  })),
});
const host = (doc) => validate("hosts/tamia/secrets.yaml", JSON.stringify(doc), keys);
const cluster = (doc) => validate("kubernetes/test.yaml", doc, [keys[0], "age1pq1cluster"]);

test("host secrets need both recipients and ciphertext for every value", () => {
  const record = { token: value, sops: metadata(keys[1]) };
  host(record);
  expect(() =>
    validate("hosts/tamia/secrets.yaml", JSON.stringify(record), [keys[0], keys[0]]),
  ).toThrow();
  for (const bad of [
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
    { ...secret, sops: metadata(keys[1]) },
    { ...secret, sops: metadata("age1pq1unknown") },
  ]) {
    expect(() => cluster("kind: Service\n---\n" + JSON.stringify(bad))).toThrow();
    expect(() => cluster(JSON.stringify({ kind: "List", items: [bad] }))).toThrow();
  }
  expect(() => cluster("kind: Secret\ndata: [")).toThrow();
});
