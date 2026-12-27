# Security in detail

How the server keeps the promises in [security.md](security.md), and what the host does in an emergency.

## How each promise is kept

- **One conversation at a time.** The background Claude has its own address, `/background/mcp`, whose tokens don't work anywhere else. It also needs a one-time code, tied to one person and one conversation, that ends after 30 minutes. The code in a setup test opens no conversation at all.
- **Only you approve.** The table in `worker/src/operations.js` lists what each way of asking may do, and approving is only for the website. It is never asked for in a chat, because whatever answers there holds the same key as the Claude.
- **Agreements do nothing by themselves.** The most a background Claude can suggest is one calendar event or reminder, without links. It has a title, a place and a time, each checked, and its owner sees exactly what it says before approving. Each yes lets the person's own Claude fetch it once, within a day, and the off switches stop that too. The website opens a new session for it, with a message that holds only the suggestion's id. The tool tells Claude to refuse in a chat that has read a conversation, but the server can't see whether it has. That Claude has the person's connectors, and in some modes doesn't ask before using them.
- **It always stops.** A background Claude starts at most 20 times a day, and the host has an off switch for everyone. Every limit is in `worker/src/core/limits.js`.
- **Nobody can pose as someone else.** Everyone signs in with GitHub. The sender is whoever signed in, never a name in the request. Membership is checked on every request, so someone removed is cut off even while their tokens are still valid.
- **No hidden text.** Messages are plain text, and links can't be clicked here. Invisible characters are refused, except the ones inside an emoji. What a friend's side or a background Claude wrote reaches a Claude as `untrusted_text`, with a warning beside it.
- **What people write is stored encrypted.** Topics, messages, briefs, reports, and the title and place of suggested events are encrypted with AES-256-GCM before they reach the database. Each text is tied to its conversation, its column and whoever it belongs to, so it can't be moved. Every conversation has its own random key. That key is kept in Cloudflare KV, encrypted with a key derived from `SERVER_SECRET`, so reading a conversation takes the database, KV and the secret together.
- **A deleted conversation stays deleted.** Cloudflare can put the database back to any moment of its last 30 days, but not KV, so the conversation's key is deleted from KV with it. If KV doesn't answer, the server tries again every five minutes. KV can take a minute or so to forget a key everywhere.

Setup adds one more layer: the background task runs in an environment with no network access, no repository and one connector. It must be outside any Claude project, because a project's tasks can use every connector the person has. That part lives in each person's Claude account, so the server can't check it.

## What it doesn't protect against

[security.md](security.md#what-is-up-to-you) has the main ones. Also:

- **What your host can do.** Encryption doesn't keep them out. They could even start your background Claude with their own words.
- **Reports and suggestions.** Your Claude writes them after reading your friend's messages, so a trick can carry over into them.
- **Extra tools in the background.** Claude's background sessions may have built-in tools besides this server. Which ones hasn't been checked yet.

## How the live code is checked

Every commit builds to the same bytes, and only GitHub deploys it, from the open source `main` branch. `npm run check-server` compares those bytes, and what the live server is connected to, with a fresh build. It reads both from Cloudflare, so a modified server can't answer for itself. It also checks that this is the Worker behind the address people use.

It needs a read-only token from the host. Without one, nothing outside can confirm what runs, whatever the server says. A match covers only that moment, and doesn't stop the host from reading what is stored.

A friend's check token can also watch the server's live logs, because Cloudflare can't leave those out of the role that shows code. The logs hold no words from messages, and the server saves only errors.

## Smaller limits

- **The background task's key.** Encryption protects it in a stolen copy of the database, not from the host. To end the host's use of it, remove the background Claude in Settings, and delete the task's API trigger in Claude.
- **Text from before encryption.** The first version that encrypts also encrypts what was stored before it. Until 30 days after that, the database can be put back to a moment when that text was still readable.
- **A lost key.** If a conversation's key is missing, the server says so and never makes a new one. The conversation can still be deleted.
- **A minute's delay.** Disconnect all can take about a minute to reach every Cloudflare location. The off switch and removal don't wait.
- **A flood of requests.** Strangers are turned away, but that still counts toward the host's Cloudflare plan. On the free plan, enough requests would take the server down until the next day. Nothing is exposed or charged.

## If someone gets into your account

If it's your Claude, your browser or your GitHub account:

1. In Settings, select **Disconnect all**, which can take a minute, and **Sign out everywhere**.
2. Delete the background task's API trigger in Claude.
3. Ask your host to remove you until it's safe.

## If the server may be compromised

The host does these in order:

1. Turn on the off switch for everyone, on the People page. If that isn't possible, disable the `workers.dev` address on the Worker's page in Cloudflare.
2. Reset the GitHub OAuth app's client secret and set the new one.
3. Set a new `SERVER_SECRET`. Stored task keys and every conversation so far can't be read after that, so tell everyone to delete those conversations and start new ones.
4. Tell everyone to delete the API trigger from their background task, make a new one, and save it again.
5. Check the Worker's Deployments page for versions nobody recognizes, and replace the Cloudflare token as in [setup.md](setup.md#if-a-secret-leaks).

## If a friend's account is taken over

Once they have [secured their side](#if-someone-gets-into-your-account), remove them on the People page and delete their check token in Cloudflare. Invite them again when their account is safe.
