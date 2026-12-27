import { registerHooks } from "node:module";

// Node has no Workers runtime, and the sign-in library names one of its classes. This gives it an
// empty one, so pages can be tested here. `tests/local` runs the real thing.
registerHooks({
  resolve: (specifier, context, nextResolve) =>
    specifier === "cloudflare:workers"
      ? { url: "data:text/javascript,export class WorkerEntrypoint {}", shortCircuit: true }
      : nextResolve(specifier, context),
});
