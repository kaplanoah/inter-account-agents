/**
 * What the host's account can read, without a full stop so more can follow. Everyone is told this,
 * people and agents alike, so every place that says it uses these words.
 * @param {string} hostName
 */
export const describeHostAccess = (hostName) =>
  `${hostName} runs this server and ${hostName}'s account can technically read everything on it`;
