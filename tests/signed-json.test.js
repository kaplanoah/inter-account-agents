import test from "node:test";
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { FlattenedSign, importJWK } from "jose";
import {
  isSignedJson,
  makeKeyId,
  openSigningKey,
  readPublicKey,
  signJson,
} from "../worker/src/link/signed-json.js";

const DOCUMENT = { text: "Which nights are free?", number: 3 };

async function makeSecret() {
  const { privateKey } = /** @type {CryptoKeyPair} */ (
    await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"])
  );
  return JSON.stringify(await crypto.subtle.exportKey("jwk", privateKey));
}

const makeKey = async () => openSigningKey(await makeSecret());

test("a signature opens for the document, the key, and the kind it was made for", async () => {
  const signingKey = await makeKey();
  const { publicKey } = signingKey;
  const signature = await signJson(DOCUMENT, { kind: "message", signingKey });
  assert.equal(await isSignedJson(DOCUMENT, signature, { kind: "message", publicKey }), true);
  // The same document, with its fields in another order.
  const reordered = { number: 3, text: DOCUMENT.text };
  assert.equal(await isSignedJson(reordered, signature, { kind: "message", publicKey }), true);
});

test("anything else about it makes the signature worthless", async () => {
  const signingKey = await makeKey();
  const { publicKey } = signingKey;
  const signature = await signJson(DOCUMENT, { kind: "message", signingKey });
  const expected = { kind: "message", publicKey };
  const isSigned = (/** @type {any} */ document, /** @type {any} */ changes = {}) =>
    isSignedJson(document, { ...signature, ...changes }, expected);
  assert.equal(await isSigned({ ...DOCUMENT, text: "Which nights are full?" }), false);
  assert.equal(await isSigned({ ...DOCUMENT, extra: true }), false);
  assert.equal(await isSigned({ text: DOCUMENT.text }), false);
  assert.equal(await isSigned({ ...DOCUMENT, number: undefined }), false);
  assert.equal(await isSigned(DOCUMENT, { signature: "" }), false);
  assert.equal(await isSigned(DOCUMENT, { signature: undefined }), false);
  assert.equal(await isSigned(DOCUMENT, { protected: "" }), false);
  assert.equal(await isSignedJson(DOCUMENT, signature, { kind: "terms", publicKey }), false);
  const other = await makeKey();
  const forOther = { kind: "message", publicKey: other.publicKey };
  assert.equal(await isSignedJson(DOCUMENT, signature, forOther), false);
});

/**
 * A signature that is right in every way but its header.
 * @param {string} secret
 * @param {Record<string, unknown>} header
 */
async function signWithHeader(secret, header) {
  const key = await importJWK(JSON.parse(secret), "EdDSA");
  const { protected: encoded, signature } = await new FlattenedSign(
    new TextEncoder().encode('{"number":3,"text":"Which nights are free?"}'),
  )
    .setProtectedHeader(/** @type {any} */ (header))
    .sign(key);
  return { protected: /** @type {string} */ (encoded), signature };
}

test("a header has to say exactly what was agreed", async () => {
  const secret = await makeSecret();
  const { publicKey, keyId } = await openSigningKey(secret);
  const expected = { kind: "message", publicKey };
  const header = { alg: "EdDSA", kid: keyId, typ: "message" };
  const isSigned = async (/** @type {Record<string, unknown>} */ changes) =>
    isSignedJson(DOCUMENT, await signWithHeader(secret, { ...header, ...changes }), expected);
  assert.equal(await isSigned({}), true);
  assert.equal(await isSigned({ typ: undefined }), false);
  assert.equal(await isSigned({ typ: "terms" }), false);
  assert.equal(await isSigned({ kid: "another" }), false);
  // A signature never brings its own key, or an address to fetch one from.
  assert.equal(await isSigned({ jwk: publicKey }), false);
  assert.equal(await isSigned({ jku: "https://example.com/keys.json" }), false);
});

test("a signature that names no way of signing is refused", async () => {
  const { publicKey, keyId } = await makeKey();
  const header = JSON.stringify({ alg: "none", kid: keyId, typ: "message" });
  const signature = { protected: Buffer.from(header).toString("base64url"), signature: "" };
  assert.equal(await isSignedJson(DOCUMENT, signature, { kind: "message", publicKey }), false);
});

test("a key's name is its thumbprint", async () => {
  // The example in RFC 8037, appendix A.3.
  const publicKey = readPublicKey({
    kty: "OKP",
    crv: "Ed25519",
    x: "11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo",
  });
  assert.ok(publicKey);
  assert.equal(await makeKeyId(publicKey), "kPrK_qmxVWaYVA9wwBF6Iuo3vVzz7TxHCTwXBygrS4k");
});

test("only the public half of a key is read, and only of the right sort", async () => {
  const secret = JSON.parse(await makeSecret());
  assert.deepEqual(Object.keys(readPublicKey(secret) ?? {}).sort(), ["crv", "kty", "x"]);
  for (const wrong of [
    null,
    "key",
    {},
    { ...secret, kty: "EC" },
    { ...secret, crv: "X25519" },
    { ...secret, x: "short" },
    { ...secret, x: 1 },
  ]) {
    assert.equal(readPublicKey(wrong), null);
  }
});

/** @param {string} hex */
const readKeyFromHex = (hex) =>
  readPublicKey({ kty: "OKP", crv: "Ed25519", x: Buffer.from(hex, "hex").toString("base64url") });

test("a weak key, which any made-up signature fits, is refused", async () => {
  // Node takes this one: the signature below fits both documents without anyone having signed.
  const weak = { kty: "OKP", crv: "Ed25519", x: `AQ${"A".repeat(41)}` };
  const key = await importJWK(weak, "EdDSA");
  const forged = new Uint8Array(64);
  forged[0] = 1;
  for (const text of ["one", "two"]) {
    const data = new TextEncoder().encode(text);
    assert.ok(await crypto.subtle.verify("Ed25519", /** @type {CryptoKey} */ (key), forged, data));
  }
  assert.equal(readPublicKey(weak), null);
  for (const last of ["00", "80"]) {
    assert.equal(readKeyFromHex(`00${"00".repeat(30)}${last}`), null);
    assert.equal(readKeyFromHex(`01${"00".repeat(30)}${last}`), null);
  }
  for (const last of ["7f", "ff"])
    assert.equal(readKeyFromHex(`ec${"ff".repeat(30)}${last}`), null);
  for (const last of ["05", "85"]) {
    const start = "26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc";
    assert.equal(readKeyFromHex(start + last), null);
  }
  for (const last of ["7a", "fa"]) {
    const start = "c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac03";
    assert.equal(readKeyFromHex(start + last), null);
  }
});

test("each key has one spelling, so it has one fingerprint", async () => {
  const { x } = JSON.parse(await makeSecret());
  const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  // The last letter holds two bits that belong to no byte.
  const other = x.slice(0, -1) + letters[letters.indexOf(x.at(-1)) + 1];
  assert.deepEqual(Buffer.from(other, "base64url"), Buffer.from(x, "base64url"));
  const read = (/** @type {string} */ part) =>
    readPublicKey({ kty: "OKP", crv: "Ed25519", x: part });
  assert.ok(read(x));
  assert.equal(read(other), null);
  // The curve's prime plus 3 is another way to write 3.
  for (const last of ["7f", "ff"])
    assert.equal(readKeyFromHex(`f0${"ff".repeat(30)}${last}`), null);
  assert.ok(readKeyFromHex(`03${"00".repeat(31)}`));
});

test("a broken signing key is refused without repeating it", async () => {
  const secret = JSON.parse(await makeSecret());
  const broken = ["not JSON", "null", "{}", { ...secret, d: undefined }, { ...secret, d: "short" }];
  // The public half of another key.
  broken.push({ ...secret, x: JSON.parse(await makeSecret()).x });
  for (const value of broken) {
    const text = typeof value === "string" ? value : JSON.stringify(value);
    await assert.rejects(openSigningKey(text), {
      message: "The signing key isn't an Ed25519 private key.",
    });
  }
});
