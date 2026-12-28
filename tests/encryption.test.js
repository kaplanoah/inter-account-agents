import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { checkPlainText } from "../worker/src/core/plain-text.js";
import {
  ENCRYPTED_MARK,
  decryptText,
  encryptText,
  isEncrypted,
} from "../worker/src/core/encryption.js";

const key = randomBytes(32);
const place = ["conversation", "text", "ada"];

test("encrypted text opens only with its key, in its place, and unchanged", () => {
  const stored = encryptText("Caf\u00e9 at 7? \u{1F355}", key, place);
  assert.ok(isEncrypted(stored));
  // Random letters spell a short word now and then, but never hold an accent or a space.
  assert.doesNotMatch(stored, /Caf\u00e9| at 7/);
  assert.equal(decryptText(stored, key, place), "Caf\u00e9 at 7? \u{1F355}");
  assert.equal(decryptText(stored, randomBytes(32), place), null);
  assert.equal(decryptText(stored, key, ["conversation", "text", "sam"]), null);
  assert.equal(decryptText(stored, key, ["conversation", "texta", "da"]), null);
  const bytes = Buffer.from(stored.slice(ENCRYPTED_MARK.length), "base64url");
  for (const index of [0, 15, bytes.length - 1]) {
    const changed = Buffer.from(bytes);
    changed[index] ^= 1;
    assert.equal(decryptText(ENCRYPTED_MARK + changed.toString("base64url"), key, place), null);
  }
  assert.equal(decryptText(stored.slice(0, 20), key, place), null);
  assert.equal(decryptText(ENCRYPTED_MARK, key, place), null);
});

test("the same text never looks the same twice", () => {
  assert.notEqual(encryptText("Yes", key, place), encryptText("Yes", key, place));
});

test("nobody can write a text that passes for an encrypted one", () => {
  assert.throws(
    () => checkPlainText(`${ENCRYPTED_MARK}abc`, { name: "message", maxLength: 100 }),
    /invisible or control/,
  );
});
