const MAX_LENGTH = 300;

// Names that only mean something inside a network.
const PRIVATE_NAME = /(^|\.)(localhost|local|internal|lan|home|arpa|test|invalid|onion)$/;

/**
 * Whether the server may call an address that someone entered: https, with a public name and nothing
 * secret in it. Cloudflare also keeps every request on the public internet: see `wrangler.toml`.
 * @param {string} address
 */
export function isLinkAddress(address) {
  const url = URL.canParse(address) ? new URL(address) : null;
  return (
    url !== null &&
    address.length <= MAX_LENGTH &&
    // Written another way, two addresses that are the same would look different to the owners.
    url.href === address &&
    url.protocol === "https:" &&
    url.port === "" &&
    url.username === "" &&
    url.password === "" &&
    url.search === "" &&
    url.hash === "" &&
    isPublicName(url.hostname)
  );
}

/**
 * A number in place of a name is refused, because it could stand for a machine inside a network. The
 * URL parser has already turned every way to write one into four numbers or brackets.
 * @param {string} name
 */
const isPublicName = (name) =>
  /^[a-z0-9.-]+\.[a-z][a-z0-9-]*$/.test(name) && !PRIVATE_NAME.test(name);
