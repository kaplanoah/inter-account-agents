/**
 * What Cloudflare says about a live Worker. Only the parts the check reads.
 * @typedef {{ name: string, type: string, class_name?: string, script_name?: string }} Binding
 * @typedef {{ name: string, content_base64: string }} WorkerModule
 * @typedef {{ main_module?: string, modules?: WorkerModule[], bindings?: Binding[], compatibility_date?: string, compatibility_flags?: string[], assets?: unknown, containers?: unknown[] }} Version
 * @typedef {{ subdomain?: { enabled?: boolean, url?: string }, tail_consumers?: { name: string }[] | null, references?: Record<string, { worker_name?: string, name?: string }[] | null> }} Worker
 *
 * What a build of the public code should look like there.
 * @typedef {{ name: string, mainModule: string, code: Buffer, bindings: Binding[], compatibilityDate: string, compatibilityFlags: string[] }} Build
 */

/**
 * Every way the live server differs from the public code. None means they match.
 * @param {{ address: URL, worker: Worker, versions: Version[], build: Build }} server
 */
export function findServerDifferences({ address, worker, versions, build }) {
  return [
    ...findAddressDifferences(address, worker),
    ...findOutsideAccess(worker, build.name),
    ...(versions.length === 0 ? ["No version of the Worker is live."] : []),
    ...versions.flatMap((version) => findVersionDifferences(version, build)),
  ];
}

/**
 * Ties the Worker being read to the address people use, so nobody can be shown an honest Worker
 * while another one answers them.
 * @param {URL} address
 * @param {Worker} worker
 */
function findAddressDifferences(address, { subdomain }) {
  const url = subdomain?.url ?? "";
  const host = URL.parse(url.includes("://") ? url : `https://${url}`)?.host;
  if (subdomain?.enabled === true && host === address.host) return [];
  return [`This Worker does not answer at ${address.host}.`];
}

/**
 * Other Workers could read sign-ins from its live logs, or call its storage around its rules.
 * @param {Worker} worker
 * @param {string} name
 */
function findOutsideAccess({ tail_consumers: tails, references }, name) {
  const readers = (tails ?? []).map((tail) => `${tail.name} receives its live logs.`);
  const callers = Object.entries(references ?? {}).flatMap(([kind, list]) =>
    (list ?? [])
      .filter((reference) => (reference.worker_name ?? reference.name) !== name)
      .map(() => `Something else in the account is connected to it (${kind}).`),
  );
  return [...readers, ...callers];
}

/**
 * @param {Version} version
 * @param {Build} build
 */
function findVersionDifferences(version, build) {
  const differences = [];
  const [module, ...others] = version.modules ?? [];
  if (
    module === undefined ||
    others.length > 0 ||
    module.name !== build.mainModule ||
    version.main_module !== build.mainModule ||
    !Buffer.from(module.content_base64, "base64").equals(build.code)
  ) {
    differences.push("The live code is not what the public code builds.");
  }
  if (
    version.compatibility_date !== build.compatibilityDate ||
    describeList(version.compatibility_flags ?? []) !== describeList(build.compatibilityFlags)
  ) {
    differences.push("Its runtime settings differ.");
  }
  if (version.assets || (version.containers ?? []).length > 0) {
    differences.push("It also serves files or containers the public code doesn't have.");
  }
  return [...differences, ...findBindingDifferences(version.bindings ?? [], build)];
}

/** @param {string[]} items */
const describeList = (items) => JSON.stringify([...items].sort());

/**
 * What the code is connected to matters as much as the code: it could be given someone else's
 * storage.
 * @param {Binding[]} live
 * @param {Build} build
 */
function findBindingDifferences(live, build) {
  const describe = (/** @type {Binding} */ { name, type, class_name, script_name }) => {
    const isElsewhere = script_name !== undefined && script_name !== build.name;
    return `${name} (${[type, class_name, isElsewhere && `from ${script_name}`].filter(Boolean).join(" ")})`;
  };
  const found = live.map(describe);
  const expected = build.bindings.map(describe);
  return [
    ...found
      .filter((binding) => !expected.includes(binding))
      .map((binding) => `It is connected to something the public code doesn't name: ${binding}.`),
    ...expected
      .filter((binding) => !found.includes(binding))
      .map((binding) => `It is missing a connection the public code names: ${binding}.`),
  ];
}
