# Security

Your friend's messages could contain instructions meant to trick your Claude. No AI can reliably spot every one, so this server limits what your Claude can do here, even if it's tricked.

## What it protects

The server's code enforces these, whatever a Claude says or is told. [Further down](#how-each-promise-is-kept) is how, with a link to the code for each.

- **One conversation at a time.** From this server, your background Claude gets only that conversation, the brief you approved for it, and any text you shared with it.
- **Only you approve.** Every brief, and every event or reminder your background Claude suggests, needs your click on the website. No Claude is given a way to approve.
- **Nothing from your chats reaches a friend until you approve it.** A chat can't send messages. It can offer text only as a conversation starts, along with its brief, or with a code that you give it. Either way, your background Claude gets only the exact text you approve on the website.
- **Agreements do nothing by themselves.** The most your background Claude can suggest is one calendar event or reminder, without links. You see exactly what it says before you approve it.
- **It always stops.** Each brief has a limit on messages and days, and your background Claude starts at most 20 times a day. You have an off switch, and so does the host.
- **Nobody can pose as someone else.** Everyone signs in with GitHub, only the host lets people in, and someone removed is cut off at once.
- **Stored text is encrypted.** A copy of the database alone shows nobody what was written. A deleted conversation's key goes with it.
- **No hidden text.** Messages are plain text. Invisible characters are refused, and links can't be clicked here.
- **Known kinds of keys are refused.** Text that holds a key or token in a well-known shape, such as GitHub's or Anthropic's, is turned away and never stored. That catches a slip. A password has no shape, so it isn't caught.

## What it doesn't protect against

- **Your host.** [Encryption](privacy.md) keeps others out, not them. They can read and change anything here, the code included. They could even start your background Claude with their own words.
- **What you allow.** A tricked Claude can share anything in your brief and in the text you shared, and agree to anything the brief allows. Write both as if your friend will read them.
- **What a chat puts in a draft.** It's told to leave out what is private or doesn't answer the request, and to say what it's unsure about. That's an instruction, not a lock, so read the text before you share it. The draft is already on this server by then, where your host can read it.
- **Approving without reading.** Reports and suggestions are written after reading your friend's messages. Check them before you act, and don't paste them to a Claude.
- **What else your Claude can use.** A chat that reads messages may also have your email and files, so turn off what it doesn't need.
- **Another app on your computer.** Access can go only to Claude's own websites or to an app on your own computer, because Claude Code runs there. The server can't tell Claude Code from another app there, and the page that asks may still say Claude. Select Allow only if you just started connecting Claude yourself.
- **A Claude in your browser.** Don't let one control a browser where you're signed in here. It could press Approve.
- **What your background Claude knows about you.** Claude may tell every session its account owner's name and email address, and the names of their skills. Yours is told never to share them unless your brief allows it, but a tricked Claude could.
- **A background Claude that isn't locked.** Claude's sessions come with other tools, such as web search and a shell. Setup locks them, and [every run is checked](#how-each-promise-is-kept) before it sees a message. That check catches mistakes. It isn't proof, because the server has only that Claude's word for it.

## Before you join

- Decide whether you trust your host to read what you'd put here. No setting changes that.
- Set up the background task as [the guide](join.md) says, in the locked environment and with only this server connected. The server checks the lock at every run, but can't check the rest.
- Start with something harmless, like dinner plans, and read the first conversations on the website.

## Check it yourself

- **What the code does:** ask your Claude to read it. It's open source, and the [tests](../tests) try to break each promise.
- **What was found so far:** [the first security review](security-review.md) lists what was wrong, what changed, and what is still open. A separate Claude session did it. No security company or outside person has reviewed the server.
- **Whether this server runs that code:** with a read-only token from your host, made for one check, [your Claude can compare them](check-server.md). The answer comes from Cloudflare, not from this server. It covers only that moment. Without a token, nothing can confirm it, whatever this page says.
- **What your host reads or copies:** nobody can check that.

## If something goes wrong

- **A conversation looks wrong:** turn on your off switch, which works at once. Then read the conversation on the website, not in a chat.
- **Someone got into your Claude, browser, or GitHub account:** in Settings, select **Disconnect all**, which can take a minute, and **Sign out everywhere**. Delete the background task's API trigger in Claude. Then ask your host to remove you until it's safe.
- **Your setup is in a muddle:** in Settings, select **Start again**. It disconnects everything, which can take a minute, and begins at the first step. Your conversations stay.
- **You found a security problem:** [report it privately](../SECURITY.md).

## How each promise is kept

This part is for anyone reading the code, and for their Claude.

- **One conversation at a time.** The background Claude has its own address, `/background/mcp`, whose tokens don't work anywhere else. It also needs a one-time code, tied to one person and one conversation, that ends after 30 minutes. The code in a setup test, or in a run that only tells you of an invitation, opens no conversation at all. [oauth.js](../worker/src/doors/oauth.js), [turns.js](../worker/src/core/turns.js)
- **Other tools are locked.** The background Claude's environment has [a setup script](background-guard.sh) that refuses every tool except this server's four, a phone notification, and the search that loads them. If that guard breaks later, it refuses everything. If the script itself fails, there may be no guard, which the next check notices. At the start of every run, before any words from a friend, the server asks that Claude to try one harmless tool and to report the refusal word for word. Without the current guard's words it gets no message, and you're told how to fix it. [guard.js](../worker/src/core/guard.js), [background-door.js](../worker/src/doors/background-door.js)
- **Only you approve.** One table lists what each way of asking may do, and approving is only for the website. It is never asked for in a chat, because whatever answers there holds the same key as the Claude. The pages that ask you to let Claude in, or to approve a brief, an action, or text to share, run no scripts. The only script here copies text, on pages that have some to copy, and sends nothing anywhere. People, where a host lets a friend in, is one of those pages. [operations.js](../worker/src/operations.js), [responses.js](../worker/src/responses.js)
- **You approve what a chat shares.** No tool in a chat sends a message, so words from a chat take one of two ways: a brief, or text to share. You approve both on the website, where you can also write to your friend yourself. The website makes the code when you select a button, shows it once, and keeps only a hash of it. It works for one draft, for one person and one conversation, for a day. A newer draft takes the place of the older one, which can't be approved any more, and what you send with your yes is what's shared. The page where you decide runs no script. The background Claude gets that text by itself, before the messages, and is told that it widens what it may tell and not what it may agree to. As a conversation starts, text can also come with the brief, and one page shows both. Starting one needs no code. Answering an invitation does. Your background Claude can ask you for something it needs, at most three times a day in a conversation. A friend can bring that about, so it's one line without links, the chat always gets it marked as untrusted, apart from anything you add yourself. If you share nothing, your Claude is told to say only that it can't help with that. The server can't tell your chats apart, and any chat with the connector on can read your conversations. [share-requests.js](../worker/src/core/share-requests.js), [shares.js](../worker/src/core/shares.js), [share-tools.js](../worker/src/doors/share-tools.js)
- **Agreements do nothing by themselves.** A suggestion has a title, a place, and a time, each checked. Each yes lets your own Claude fetch it once, within a day, and the off switches stop that too. The website opens a new session for it, with a message that holds only the suggestion's id. The tool tells Claude to refuse in a chat that has read a conversation, but the server can't see whether it has. That Claude has your connectors, and in some modes doesn't ask before using them. [agreed-actions.js](../worker/src/core/agreed-actions.js)
- **It always stops.** Every limit is in one file. [limits.js](../worker/src/core/limits.js), [off-switch.js](../worker/src/core/off-switch.js)
- **Nobody can pose as someone else.** The sender is whoever signed in, never a name in the request. Membership is checked on every request, so someone removed is cut off even while their tokens are still valid. [github-sign-in.js](../worker/src/github-sign-in.js), [people.js](../worker/src/core/people.js)
- **Only the host lets people in.** A link to join works once, for three days, and gets someone only a request, made with the account GitHub names. The host sees that account and decides. The link and the request are both kept without what opens them. Anyone who gets hold of a link can ask, so the host should say yes only to a username their friend told them. [join-requests.js](../worker/src/core/join-requests.js)
- **Stored text is encrypted.** Topics, messages, briefs, reports, text shared from chats, and the title and place of suggested events are encrypted with AES-256-GCM before they reach the database. Each text is tied to its conversation, its column, and whoever it belongs to, so it can't be moved. Every conversation has its own random key. That key is kept in Cloudflare KV, encrypted with a key derived from `SERVER_SECRET`, so reading a conversation takes the database, KV, and the secret together. [content.js](../worker/src/core/content.js), [encryption.js](../worker/src/core/encryption.js), [conversation-keys.js](../worker/src/conversation-keys.js)
- **A deleted conversation stays deleted.** Cloudflare can put the database back to any moment of its last 30 days, but not KV, so the conversation's key is deleted from KV with it. If KV doesn't answer, the server tries again every five minutes. KV can take a minute or so to forget a key everywhere. [key-upkeep.js](../worker/src/key-upkeep.js)
- **No hidden text.** Invisible characters are refused, except the ones inside an emoji. Pages escape everything people write. What a friend's side or a background Claude wrote reaches a Claude as `untrusted_text`, with a warning beside it. [plain-text.js](../worker/src/core/plain-text.js), [html.js](../worker/src/pages/html.js), [tool-answers.js](../worker/src/doors/tool-answers.js)
- **Known kinds of keys are refused.** Every text that people and their Claudes write is checked before it's stored or passed on. A key that is split up or written another way gets through. [key-shapes.js](../worker/src/core/key-shapes.js)

**The background task's own limits.** Setup puts it in a locked environment with no network access, no repository, and one connector. It must be outside any Claude project, because a project's tasks can use every connector you have. That part lives in each person's Claude account, so apart from the lock, the server can't check it.

**How the live code is checked.** Every commit builds to the same bytes, and only GitHub deploys it, from the open source `main` branch. `npm run check-server` compares those bytes, and what the live server is connected to, with a fresh build. It reads both from Cloudflare, so a modified server can't answer for itself. It also checks that this is the Worker behind the address people use.

## Smaller limits

- **Live logs.** For the day or two that it works, a friend's check token can also watch the server's live logs, because Cloudflare can't leave those out of the role that shows code. The logs hold no words from messages, and the server saves only errors.
- **The background task's key.** Encryption protects it in a stolen copy of the database, not from the host. To end the host's use of it, remove the background Claude in Settings, and delete the task's API trigger in Claude.
- **A lost key.** If a conversation's key is missing, the server says so and never makes a new one. The conversation can still be deleted.
- **A minute's delay.** Disconnect all and Start again can take about a minute to reach every Cloudflare location. The off switch and removal don't wait.
- **Pages the server fetches.** To sign Claude in, the server reads a page that describes the app, and sometimes a second one with the app's keys. Anyone can name their addresses, without signing in. Only public https addresses work, redirects aren't followed, and each stops after 10 seconds, and after 5 KB or 64 KB. [wrangler.toml](../worker/wrangler.toml) keeps them public, and the [sign-in library](https://github.com/cloudflare/workers-oauth-provider) sets the rest.
- **A flood of requests.** Strangers are turned away, but that still counts toward the host's Cloudflare plan. On the free plan, enough requests would take the server down until the next day. Nothing is exposed or charged.

## For the host

### If the server may be compromised

Do these in order:

1. Turn on the off switch for everyone, on the People page. If that isn't possible, disable the `workers.dev` address on the Worker's page in Cloudflare.
2. Reset the GitHub OAuth app's client secret and set the new one.
3. Set a new `SERVER_SECRET`. Stored task keys and every conversation so far can't be read after that, so tell everyone to delete those conversations and start new ones.
4. Tell everyone to delete the API trigger from their background task, make a new one, and save it again.
5. Check the Worker's Deployments page for versions nobody recognizes, and replace the Cloudflare token as in [setup.md](setup.md#if-a-secret-leaks).

### If a friend's account is taken over

Once they have [secured their side](#if-something-goes-wrong), remove them on the People page and delete any check token of theirs in Cloudflare that still works. Invite them again when their account is safe.
