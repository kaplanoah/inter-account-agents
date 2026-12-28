/** A KV namespace in memory. `stored` is what a copy of it would hold. */
export function createFakeKeyNamespace() {
  /** @type {Map<string, string>} */
  const stored = new Map();
  return {
    stored,
    /** Many names give a map, as conversation keys ask. One gives its JSON, as sign-ins ask. */
    get: async (/** @type {any} */ names) =>
      Array.isArray(names)
        ? new Map(names.map((name) => [name, stored.get(name) ?? null]))
        : JSON.parse(stored.get(names) ?? "null"),
    list: async (/** @type {{ prefix: string }} */ { prefix }) => ({
      keys: [...stored.keys()].filter((name) => name.startsWith(prefix)).map((name) => ({ name })),
      list_complete: true,
    }),
    put: async (/** @type {string} */ name, /** @type {string} */ value) => {
      stored.set(name, value);
    },
    delete: async (/** @type {string} */ name) => {
      stored.delete(name);
    },
  };
}
