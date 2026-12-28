/**
 * Keys and tokens whose shape their makers publish. It catches a slip, not someone who means to get
 * one past it, and a password has no shape to look for.
 */
const KEY_SHAPES = [
  /-----BEGIN [A-Z ]{0,40}PRIVATE KEY/,
  // GitHub
  /\bgh[pousr]_[A-Za-z0-9]{36}/,
  /\bgithub_pat_[A-Za-z0-9_]{22}/,
  // Anthropic and OpenAI
  /\bsk-ant-[A-Za-z0-9_-]{16}/,
  /\bsk-(?:proj|svcacct|admin)-[A-Za-z0-9_-]{20}/,
  // Amazon, Cloudflare, Google, Slack, and Stripe
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/,
  /\bcf(?:k|ut|at)_[A-Za-z0-9_-]{40}/,
  /\bAIza[A-Za-z0-9_-]{35}/,
  /\bxox[abeoprs]-[A-Za-z0-9-]{10}/,
  /\b[rs]k_live_[A-Za-z0-9]{16}/,
];

/** @param {string} text */
export const holdsKey = (text) => KEY_SHAPES.some((shape) => shape.test(text));
