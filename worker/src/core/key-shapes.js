/**
 * Keys and tokens whose shape their makers publish. It catches a slip, not someone who means to get
 * one past it, and a password has no shape to look for. An underscore
 * may come right before one, as in MY_ghp_.
 */
const KEY_SHAPES = [
  /-----BEGIN [A-Z ]{0,40}PRIVATE KEY/,
  // GitHub
  /(?<![A-Za-z0-9])gh[pousr]_[A-Za-z0-9]{36}/,
  /(?<![A-Za-z0-9])github_pat_[A-Za-z0-9_]{22}/,
  // GitLab and npm
  /(?<![A-Za-z0-9])glpat-[A-Za-z0-9_-]{20}/,
  /(?<![A-Za-z0-9])npm_[A-Za-z0-9]{36}/,
  // Anthropic and OpenAI
  /(?<![A-Za-z0-9])sk-ant-[A-Za-z0-9_-]{16}/,
  /(?<![A-Za-z0-9])sk-(?:proj|svcacct|admin)-[A-Za-z0-9_-]{20}/,
  /(?<![A-Za-z0-9])sk-[A-Za-z0-9]{40}/,
  // Amazon, Cloudflare, Google, Slack, and Stripe
  /(?<![A-Za-z0-9])(?:AKIA|ASIA)[A-Z0-9]{16}\b/,
  /(?<![A-Za-z0-9])cf(?:k|ut|at)_[A-Za-z0-9_-]{40}/,
  /(?<![A-Za-z0-9])AIza[A-Za-z0-9_-]{35}/,
  /(?<![A-Za-z0-9])xox[abeoprs]-[A-Za-z0-9-]{10}/,
  /(?<![A-Za-z0-9])[rs]k_live_[A-Za-z0-9]{16}/,
];

/** @param {string} text */
export const holdsKey = (text) => KEY_SHAPES.some((shape) => shape.test(text));
