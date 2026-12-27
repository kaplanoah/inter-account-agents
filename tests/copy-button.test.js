import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mock, test } from "node:test";
import { runInNewContext } from "node:vm";
import { PUBLIC_FILE_SOURCES } from "./public-files.js";
import { createTestWebsite } from "./test-website.js";

const SCRIPT = readFileSync(PUBLIC_FILE_SOURCES["/copy-button.js"], "utf8");

/** Only as much of a browser's element as the script uses. */
class FakeElement {
  /** @type {(FakeElement | string)[]} */
  children = [];
  /** @type {Record<string, string>} */
  attributes = {};
  /** @type {FakeElement | null} */
  previousElementSibling = null;
  /** @type {FakeElement | null} */
  replacement = null;
  click = async () => {};

  get textContent() {
    return this.children
      .map((child) => (typeof child === "string" ? child : child.textContent))
      .join("");
  }
  set textContent(/** @type {string} */ text) {
    this.children = [text];
  }
  /** @param {string} name @param {string} value */
  setAttribute(name, value) {
    this.attributes[name] = value;
  }
  /** @param {FakeElement[]} children */
  append(...children) {
    this.children.push(...children);
  }
  /** @param {FakeElement[]} children */
  replaceChildren(...children) {
    this.children = children;
  }
  /** @param {FakeElement} replacement */
  replaceWith(replacement) {
    this.replacement = replacement;
  }
  /** @param {string} _name @param {() => Promise<void>} listener */
  addEventListener(_name, listener) {
    this.click = listener;
  }
}

/**
 * Runs the script on a page with one text to copy.
 * @param {{ writeText: (text: string) => Promise<void> } | undefined} clipboard
 */
function openPage(clipboard) {
  const label = new FakeElement();
  label.textContent = "Name";
  const text = new FakeElement();
  text.textContent = "Inter-Account Agents";
  text.previousElementSibling = label;
  const createElement = () => new FakeElement();
  runInNewContext(SCRIPT, {
    document: { createElement, createElementNS: createElement, querySelectorAll: () => [text] },
    navigator: { clipboard },
    setTimeout,
    clearTimeout,
  });
  return { label, text };
}

test("the copy button copies its own text, says so, and is ready again", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  /** @type {string[]} */
  const copied = [];
  const { label, text } = openPage({ writeText: async (words) => void copied.push(words) });
  const [shown, button] = /** @type {FakeElement[]} */ (text.replacement?.children ?? []);
  assert.equal(shown, text);
  assert.equal(button.attributes["aria-label"], "Copy: Name");
  const status = /** @type {FakeElement} */ (label.children[1]);
  assert.equal(status.attributes.role, "status");
  assert.equal(status.textContent, "");
  await button.click();
  assert.deepEqual(copied, ["Inter-Account Agents"]);
  assert.equal(status.textContent, "Copied");
  mock.timers.tick(3000);
  assert.equal(status.textContent, "");
  mock.timers.reset();
});

test("a copy that fails says what to do instead", async () => {
  const { label, text } = openPage({ writeText: () => Promise.reject(new Error("Not allowed.")) });
  const button = /** @type {FakeElement} */ (text.replacement?.children[1]);
  await button.click();
  assert.match(label.textContent, /didn't copy\. Click the text to select it, then copy it/);
});

test("a browser without a clipboard gets no copy button", () => {
  const { label, text } = openPage(undefined);
  assert.equal(text.replacement, null);
  assert.equal(label.textContent, "Name");
});

test("anyone can fetch the script, which is never kept", async () => {
  const { browse } = createTestWebsite();
  const response = await browse(null, "/copy-button.js");
  assert.equal(response.headers.get("Content-Type"), "text/javascript; charset=utf-8");
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.equal(await response.text(), SCRIPT);
});
