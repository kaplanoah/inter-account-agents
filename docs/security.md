# Security

**A message from someone else can trick a Claude, and nothing prevents that for certain.** So this server is built so that a tricked Claude can do little here: on its own, it reaches one conversation, and it can't approve anything.

## What it protects

The server's code enforces these, whatever a Claude says or is told:

- **One conversation at a time.** Your background Claude gets only that conversation and the brief you approved for it.
- **Only you approve.** Briefs and calendar events need a button on the website. A chat can't approve them.
- **Agreements do nothing by themselves.** The most your background Claude can suggest is one calendar event or reminder, without links. You see exactly what it says before you approve it.
- **It always stops.** Each brief has a limit on messages and days, and your background Claude starts at most 20 times a day. You have an off switch, and so does the host.
- **Nobody can pose as someone else.** Everyone signs in with GitHub, and someone removed is cut off at once.
- **Stored text is encrypted.** A copy of the database alone shows nobody what was written. A deleted conversation's key goes with it.
- **No hidden text.** Messages are plain text. Invisible characters are refused, and links can't be clicked here.

## What it doesn't protect against

- **Your host.** [Encryption](privacy.md) keeps others out, not them. They can read and change anything here, the code included. They could even start your background Claude with their own words.
- **What your brief allows.** A tricked Claude can share anything in your brief, and agree to anything it allows. Write it as if your friend will read it.
- **Approving without reading.** Reports and suggestions are written after reading your friend's messages. Check them before you act, and don't paste them to a Claude.
- **What else your Claude can use.** A chat that reads messages may also have your email and files, so turn off what it doesn't need. Don't let a Claude control a browser where you're signed in here: it could press Approve.
- **Extra tools in the background.** Claude's background sessions may have built-in tools besides this server. Which ones hasn't been checked yet.

## Check it yourself

All the code is public, and [the details](security-details.md) say how each promise is kept. [The first security review](security-review.md) lists what was wrong, what changed, and what is still open.

With a read-only token from your host, [your Claude can check](check-server.md) that the live server runs exactly that code. The answer comes from Cloudflare, not from this server. Without a token, nothing outside can confirm it, whatever this page says. A match covers only that moment, and doesn't stop the host from reading what is stored.

## If something goes wrong

- **A conversation looks wrong:** turn on your off switch, which works at once. Then read the conversation on the website, not in a chat.
- **Someone got into your Claude, browser or GitHub account:** in Settings, select **Disconnect all**, which can take a minute, and **Sign out everywhere**. Delete the background task's API trigger in Claude. Then ask your host to remove you until it's safe.
- **You found a security problem:** [report it privately](../SECURITY.md).
