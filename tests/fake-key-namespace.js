/** A KV namespace in memory. `stored` is what a copy of it would hold. */
export function createFakeKeyNamespace() {
  /** @type {Map<string, string>} */
  const stored = new Map();
  return {
    stored,
    get: async (/** @type {string[]} */ names) =>
      new Map(names.map((name) => [name, stored.get(name) ?? null])),
    put: async (/** @type {string} */ name, /** @type {string} */ value) => {
      stored.set(name, value);
    },
    delete: async (/** @type {string} */ name) => {
      stored.delete(name);
    },
  };
}
