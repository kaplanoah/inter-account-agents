// Signs and checks in Cloudflare's own runtime, whose cryptography isn't Node's.
import { isSignedJson, openSigningKey, signJson } from "../../worker/src/link/signed-json.js";

export default {
  /** @param {Request} request */
  async fetch(request) {
    const { secret, document, other } = /** @type {any} */ (await request.json());
    const signingKey = await openSigningKey(secret);
    const signature = await signJson(document, { kind: "message", signingKey });
    const { publicKey } = signingKey;
    return Response.json({
      publicKey,
      signature,
      isSigned: await isSignedJson(document, signature, { kind: "message", publicKey }),
      isOtherSigned: await isSignedJson(other, signature, { kind: "message", publicKey }),
      isMismatchRefused: await openSigningKey(
        JSON.stringify({ ...JSON.parse(secret), x: "A".repeat(43) }),
      ).then(
        () => false,
        () => true,
      ),
    });
  },
};
