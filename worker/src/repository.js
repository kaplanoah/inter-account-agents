/** Where the public code is. A fork that runs its own version changes this. */
export const REPOSITORY = "https://github.com/kaplanoah/inter-account-agents";

/**
 * The public commit a release was built from, or null for a build that never came from the public
 * repository, such as one on a developer's computer.
 * @param {string} release
 */
export const findPublicCommit = (release) => (/^[\da-f]{12}$/.test(release) ? release : null);
