/** @param {string} version Such as v22.21.0, or >=22.21. */
const readNumbers = (version) => (version.match(/\d+/g) ?? []).map(Number);

/**
 * @param {string} version
 * @param {string} oldest
 */
function isOlder(version, oldest) {
  const numbers = readNumbers(version);
  for (const [index, needed] of readNumbers(oldest).entries()) {
    const actual = numbers[index] ?? 0;
    if (actual !== needed) return actual < needed;
  }
  return false;
}

/**
 * The first thing this computer lacks for setup, and how to fix it. Null when it's ready. Without
 * this, each would show up later as an error that doesn't name its cause.
 * @param {{ nodeVersion: string, neededNode: string, hasPackages: boolean, isTerminal: boolean, folder: string }} computer
 * @returns {string | null}
 */
export function findMissingPrerequisite(computer) {
  const { nodeVersion, neededNode, hasPackages, isTerminal, folder } = computer;
  if (isOlder(nodeVersion, neededNode)) {
    return [
      `Setup needs Node.js ${neededNode.replace(">=", "")} or newer, and this computer runs ${nodeVersion.replace("v", "")}.`,
      "Update it the way you installed it: `nvm install --lts` with nvm, `brew upgrade node` with Homebrew, or the installer from https://nodejs.org.",
      `Then open a new terminal window and run: cd "${folder}" && npm ci`,
    ].join("\n");
  }
  if (!hasPackages) return "The packages setup uses aren't installed. Run `npm ci`.";
  if (!isTerminal) {
    return "Setup asks you questions, so it needs a terminal window you can type in. Open one in this folder.";
  }
  return null;
}
