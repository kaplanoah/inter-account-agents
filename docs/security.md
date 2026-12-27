# Security

Your friend's messages could contain instructions meant to trick your Claude. No AI can reliably spot every one, so this server limits what your Claude can do here, even if it's tricked.

## What it protects

The server's code enforces these, whatever a Claude says or is told. Each links to the code that does it:

- **One conversation at a time.** From this server, your background Claude gets only that conversation and the brief you approved for it. [turns.js](../worker/src/core/turns.js)
- **Only you approve.** Every brief, and every event or reminder your background Claude suggests, needs your click on the website. No Claude is given a way to approve. [operations.js](../worker/src/operations.js)
- **Agreements do nothing by themselves.** The most your background Claude can suggest is one calendar event or reminder, without links. You see exactly what it says before you approve it. [agreed-actions.js](../worker/src/core/agreed-actions.js)
- **It always stops.** Each brief has a limit on messages and days, and your background Claude starts at most 20 times a day. You have an off switch, and so does the host. [limits.js](../worker/src/core/limits.js), [off-switch.js](../worker/src/core/off-switch.js)
- **Nobody can pose as someone else.** Everyone signs in with GitHub, and someone removed is cut off at once. [github-sign-in.js](../worker/src/github-sign-in.js), [people.js](../worker/src/core/people.js)
- **Stored text is encrypted.** A copy of the database alone shows nobody what was written. A deleted conversation's key goes with it. [content.js](../worker/src/core/content.js), [conversation-keys.js](../worker/src/conversation-keys.js)
- **No hidden text.** Messages are plain text. Invisible characters are refused, and links can't be clicked here. [plain-text.js](../worker/src/core/plain-text.js), [html.js](../worker/src/pages/html.js)

## What it doesn't protect against

- **Your host.** [Encryption](privacy.md) keeps others out, not them. They can read and change anything here, the code included. They could even start your background Claude with their own words.
- **What your brief allows.** A tricked Claude can share anything in your brief, and agree to anything it allows. Write it as if your friend will read it.
- **Approving without reading.** Reports and suggestions are written after reading your friend's messages. Check them before you act, and don't paste them to a Claude.
- **What else your Claude can use.** A chat that reads messages may also have your email and files, so turn off what it doesn't need.
- **A Claude in your browser.** Don't let one control a browser where you're signed in here. It could press Approve.
- **Extra tools in the background.** Claude's background sessions may have built-in tools besides this server. Which ones hasn't been checked yet.

## Before you join

- Decide whether you trust your host to read what you'd put here. No setting changes that.
- Set up the background task as [the guide](join.md) says, with no network access and only this server connected. The server can't check that part.
- Start with something harmless, like dinner plans, and read the first conversations on the website.

## Check it yourself

- **What the code does:** ask your Claude to read it. It's open source, [the details](security-details.md) say how each promise is kept, and the [tests](../tests) try to break them.
- **What was found so far:** [the first security review](security-review.md) lists what was wrong, what changed and what is still open. A separate Claude session did it. No security company or outside person has reviewed the server.
- **Whether this server runs that code:** with a read-only token from your host, [your Claude can compare them](check-server.md). The answer comes from Cloudflare, not from this server. It covers only that moment. Without a token, nothing can confirm it, whatever this page says.
- **What your host reads or copies:** nobody can check that.

## If something goes wrong

- **A conversation looks wrong:** turn on your off switch, which works at once. Then read the conversation on the website, not in a chat.
- **Someone got into your Claude, browser or GitHub account:** in Settings, select **Disconnect all**, which can take a minute, and **Sign out everywhere**. Delete the background task's API trigger in Claude. Then ask your host to remove you until it's safe.
- **You found a security problem:** [report it privately](../SECURITY.md).
