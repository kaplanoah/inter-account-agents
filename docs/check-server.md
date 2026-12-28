# Check what the server runs

You don't have to take the host's word that their server runs this code. With a read-only token from them, your Claude can compare the live server with a fresh build of this repository. The answer comes from Cloudflare, not from the server.

A match shows that, right now, the server runs exactly this open source code, connected only to what the code names. It can't show what ran yesterday or will run tomorrow. It also doesn't stop the host from reading stored messages through their Cloudflare account.

Ask the host for a **read-only token** and their **account ID**; [their setup guide](setup.md#let-people-check-the-server) says how to make them and send them safely. The token works for a day or two, for this one check. Ask for a new one each time. It comes as a link from their password manager, which may ask you to confirm your email address. Then ask Claude: `Check that my Inter-Account Agents server runs the open source code.`

**For Claude:** the token never goes in the chat.

1. In a cloud session, have them open the session's environment settings and add the token as a network secret for the host `api.cloudflare.com`, sent as a bearer token. That also allows the host. Don't use the environment made for the background task. On their own computer, they set it as `CLOUDFLARE_API_TOKEN` in the terminal instead.
2. Make a fresh copy of the repository this guide is in, and read `scripts/check-server.js` and the files it imports before running them. In a fork, use the fork's address:

   ```sh
   git clone https://github.com/kaplanoah/inter-account-agents
   cd inter-account-agents
   npm ci
   npm run check-server -- SERVER ACCOUNT_ID
   ```

3. If it says the server runs a different commit, run the command it gives and check again. An older public commit is fine while a deploy is on its way.
4. If Cloudflare refuses the token, it may have expired. Have them ask the host for a new one.
5. Tell them the result as it is, with its limits. If it doesn't match, suggest their off switch until the host explains, and don't guess at reasons.
6. Have them remove the token from the environment settings or the terminal, and tell the host that it can be deleted.
