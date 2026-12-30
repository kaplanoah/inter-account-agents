import test from "node:test";
import assert from "node:assert/strict";
import { writeCanonicalJson } from "../worker/src/link/canonical-json.js";

test("JSON is written the way RFC 8785 shows", () => {
  // The example in section 3.2.2 of the RFC.
  const sent = String.raw`{
    "numbers": [333333333.33333329, 1E30, 4.50, 2e-3, 0.000000000000000000000000001],
    "string": "\u20ac$\u000F\u000aA'\u0042\u0022\u005c\\\"\/",
    "literals": [null, true, false]
  }`;
  assert.equal(
    writeCanonicalJson(JSON.parse(sent)),
    String.raw`{"literals":[null,true,false],"numbers":[333333333.3333333,1e+30,4.5,0.002,1e-27],"string":"` +
      "\u20ac" +
      String.raw`$\u000f\nA'B\"\\\\\"/"}`,
  );
});

test("names are sorted as RFC 8785 sorts them", () => {
  // The example in section 3.2.3, whose order differs from sorting by code point.
  const names = ["\u20ac", "\r", "\ufb33", "1", "\u{1f600}", "\u0080", "\u00f6"];
  const sorted = ["\r", "1", "\u0080", "\u00f6", "\u20ac", "\u{1f600}", "\ufb33"];
  const document = Object.fromEntries(names.map((name) => [name, 0]));
  assert.deepEqual(
    Object.keys(JSON.parse(writeCanonicalJson(document))).sort(),
    [...sorted].sort(),
  );
  const places = sorted.map((name) => writeCanonicalJson(document).indexOf(JSON.stringify(name)));
  assert.deepEqual(
    places,
    places.toSorted((one, other) => one - other),
  );
  assert.ok(!places.includes(-1));
});

test("the order and the spaces that were sent make no difference", () => {
  const one = JSON.parse('{"b": {"d": 1, "c": [2, 1]}, "a": "x"}');
  const other = JSON.parse('{"a":"x","b":{"c":[2,1],"d":1}}');
  assert.equal(writeCanonicalJson(one), writeCanonicalJson(other));
  const swapped = JSON.parse('{"a":"x","b":{"c":[1,2],"d":1}}');
  assert.notEqual(writeCanonicalJson(one), writeCanonicalJson(swapped));
});

test("a name that JavaScript treats specially is still written", () => {
  assert.equal(writeCanonicalJson(JSON.parse('{"__proto__":{"a":1}}')), '{"__proto__":{"a":1}}');
});

test("what JSON can't hold is refused", () => {
  const values = [undefined, NaN, Infinity, 1n, () => {}, "\ud800", { "\udc00": 1 }, [undefined]];
  for (const value of values) {
    assert.throws(() => writeCanonicalJson(value), TypeError);
    assert.throws(() => writeCanonicalJson({ inside: value }), TypeError);
  }
  // A list with a gap in it.
  assert.throws(() => writeCanonicalJson(new Array(2)), TypeError);
});

test("deep nesting is refused before it can use up the stack", () => {
  const nest = (/** @type {number} */ depth) =>
    JSON.parse(`${"[".repeat(depth)}${"]".repeat(depth)}`);
  assert.equal(writeCanonicalJson(nest(10)), "[[[[[[[[[[]]]]]]]]]]");
  assert.throws(() => writeCanonicalJson(nest(5000)), /nested too deeply/);
});
