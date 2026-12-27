import { DatabaseSync } from "node:sqlite";

/**
 * The store's SQLite storage, played by an in-memory node:sqlite database.
 * @returns {{ sql: import("../worker/src/core/schema.js").Sql, transact: <Value>(run: () => Value) => Value }}
 */
export function createFakeStorage() {
  const database = new DatabaseSync(":memory:");
  return {
    sql: {
      exec: (query, ...bindings) => {
        const statement = database.prepare(query);
        if (statement.columns().length === 0) {
          statement.run(...bindings);
          return { toArray: () => [] };
        }
        // Plain objects, like the rows a Durable Object returns.
        const rows = statement.all(...bindings).map((row) => ({ ...row }));
        return { toArray: () => rows };
      },
    },
    transact: (run) => {
      database.exec("BEGIN");
      try {
        const value = run();
        database.exec("COMMIT");
        return value;
      } catch (error) {
        database.exec("ROLLBACK");
        throw error;
      }
    },
  };
}
