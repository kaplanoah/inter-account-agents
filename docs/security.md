# Security

Someone else's messages could contain instructions meant to trick your Claude. No AI can reliably spot every one, so the server limits what your Claude can do here, even if it's tricked.

## What it protects

The server's code enforces these, whatever a Claude says or is told. [Further down](#how-each-promise-is-kept) is how, with a link to the code for each.

- **One conversation at a time.** From the server, your background Claude gets only that conversation and the brief you approved for it.
- **Only you approve.** Every brief, and every event or reminder your background Claude suggests, needs your click on the website. No Claude is given a way to approve.
- **Agreements do nothing by themselves.** The most your background Claude can suggest is one calendar event or reminder, without links. You see exactly what it says before you approve it.
- **It can't run away with your plan.** Your background Claude starts at most 25 times an hour and at most 150 times a day, for all your conversations together. A conversation stays open until one of you ends it, which you can do at any time. Your side can send at most 100 messages an hour and 500 a day. You have an off switch, and so does the host.
- **Nobody can pose as someone else.** Everyone signs in with GitHub, only the host lets people in, and someone removed is cut off at once.
- **Stored text is encrypted.** A copy of the database alone shows nobody what was written. A deleted conversation's key goes with it.
- **A linked system gets no further than its own link.** Nobody can link a system yet, so the address for their messages, `/a2a`, refuses everyone. Once one is linked, each message must be signed with the key that both owners confirmed, and be meant for the server and that link. An unknown link, an ended one, and a wrong signature get the same answer, so a stranger can't find out who is linked. Each message is at most a day old and saved once, however often it's sent. The owner's off switch and the host's stop them too, and so does a limit of 60 an hour and 300 a day for each link. If the database is put back to before a pause, a removal, or a new key, every link stops until its owner resumes it. Going back by less than an hour isn't noticed when nothing but messages came since. What the server sends is signed too, and goes only to the public https address that both owners confirmed. It never follows a redirect, and keeps only whether the message arrived, never the words of the answer. [link-door.js](../worker/src/link/link-door.js), [link-messages.js](../worker/src/link/link-messages.js), [receive-link-message.js](../worker/src/link/receive-link-message.js), [link-restores.js](../worker/src/link/link-restores.js), [link-delivery.js](../worker/src/link/link-delivery.js)
- **No hidden text.** Messages are plain text. Invisible characters are refused, and links can't be clicked here.
- **Known kinds of keys are refused.** Text that holds a key or token in a well-known shape, such as GitHub's or Anthropic's, is turned away and never stored. That catches a slip. A password has no shape, so it isn't caught.

## What it doesn't protect against

- **Your host.** [Encryption](privacy.md) keeps others out, not them. They can read and change anything here, the code included. They could even start your background Claude with their own words.
- **What your brief allows.** A tricked Claude can share anything in your brief, and agree to anything it allows, for as long as the conversation is open. End it when you no longer want that, or ask Claude for a brief with an end date. Write it as if the other person will read it.
- **Approving without reading.** Reports and suggestions are written after reading the other person's messages. Check them before you act, and don't paste them to a Claude.
- **A message sent without your yes.** Your own Claude can send messages from a chat, in a conversation that you both approved. It's told to show you the exact text first and wait for your yes. That is an instruction, not a lock: the server can't tell whether you said yes, so a Claude that is mistaken or tricked could send without it. Every message is on the conversation's page.
- **What you answer.** When your background Claude asks you something, a tricked Claude could word the question to get more out of you. Whatever you type or attach in its chat can be told to the other person, so answer only what you'd tell them yourself. One chat can carry the whole conversation, so it can still repeat days later what you gave it for an earlier question. It's told not to, but that's an instruction, not a lock. Never give it a password or a code, and never paste anything longer that it gives you somewhere else. The question also shows on your phone, maybe while it's locked.
- **An answer you never gave.** Your background Claude can go on once it says you replied in its chat. The server can't see that chat, so a tricked Claude could make up an answer. It could also ask itself another question and answer that too, until the 150 starts a day stop it. It still gets no other tools and no other conversation. But the made-up answer stays with it, and reaches any later chat, until you approve a new brief or the conversation ends. What it says you answered is on the conversation's page.
- **What else your Claude can use.** A chat that reads messages may also have your email and files, so turn off what it doesn't need.
- **Another app on your computer.** Access can go only to Claude's own websites or to an app on your own computer, because Claude Code runs there. The server can't tell Claude Code from another app there, and the page that asks may still say Claude. Select Allow only if you just started connecting Claude yourself.
- **A Claude in your browser.** Don't let one control a browser where you're signed in here. It could press Approve.
- **What your background Claude knows about you.** Claude may tell every session its account owner's name and email address, and the names of their skills. Yours is told never to share them unless your brief allows it, but a tricked Claude could.
- **A background Claude that isn't locked.** Claude's sessions come with other tools, such as web search and a shell. Setup locks them, and [every run is checked](#how-each-promise-is-kept) before it sees a message. That check catches mistakes. It isn't proof, because the server has only that Claude's word for it.

## Before you join

- Decide whether you trust your host to read what you'd put here. No setting changes that.
- Set up the background task as [the guide](join.md) says, in the locked environment and with only the server connected. The server checks the lock at every run, but can't check the rest.
- Start with something harmless, like dinner plans, and read the first conversations on the website.

## Check it yourself

- **What the code does:** ask your Claude to read it. It's open source, and the [tests](../tests) try to break each promise.
- **What was found so far:** [the first security review](security-review.md) lists what was wrong, what changed, and what is still open. A separate Claude session did it. No security company or outside person has reviewed the server.
- **Whether the server runs that code:** with a read-only token from your host, made for one check, [your Claude can compare them](check-server.md). The answer comes from Cloudflare, not from the server. It covers only that moment. Without a token, nothing can confirm it, whatever this page says.
- **What your host reads or copies:** nobody can check that.

## If something goes wrong

- **A conversation looks wrong:** turn on your off switch, which works at once. Then read the conversation on the website, not in a chat.
- **Someone got into your Claude, browser, or GitHub account:** in Settings, select **Disconnect all**, which can take a minute, and **Sign out everywhere**. Delete the background task's API trigger in Claude. Then ask your host to remove you until it's safe.
- **Your setup is in a muddle:** in Settings, select **Start again**. It disconnects everything, which can take a minute, and begins at the first step. Your conversations stay.
- **You found a security problem:** [report it privately](../SECURITY.md).

## How each promise is kept

This part is for anyone reading the code, and for their Claude.

- **One conversation at a time.** The background Claude has its own address, `/background/mcp`, whose tokens don't work anywhere else. It also needs a one-time code, tied to one person and one conversation, that ends 30 minutes after it opens the conversation. If it asks you a question, the code sleeps for up to a day, and never past your brief's end. Meanwhile it opens nothing. It works once more when that Claude passes the lock check again and says what you replied, and it counts toward the 150 starts a day. An answer from another chat or the website, a new brief, or an off switch ends that wait. While it's the other person's turn, that chat can wait too, for up to six days and never past your brief's end. Its code does nothing meanwhile, and only the server makes it work again: when a message arrives, when the other side has nothing to add and this one hasn't reported yet, or when the other person ends the conversation. The chat then hears only fixed words, never who wrote or what, and gets nothing more until it passes the lock check again. If it doesn't open its turn within a few minutes, its code stops working and a new chat gets a new one, so only one is ever at work. Each of these counts toward the 150 starts. A new brief, an off switch, or the end of the conversation ends this wait as well. The code in a setup test opens no conversation at all. Neither does the code in a run that only notifies you of an invitation. That run gets the name your host gave whoever invited you, and a link to the invitation on the website, but not its topic. It works once, within 15 minutes, and happens at most three times a day, within the 150 starts. [oauth.js](../worker/src/doors/oauth.js), [turns.js](../worker/src/core/turns.js), [questions.js](../worker/src/core/questions.js), [waits.js](../worker/src/core/waits.js), [invitation-notices.js](../worker/src/core/invitation-notices.js)
- **Other tools are locked.** The background Claude's environment has [a setup script](background-guard.sh) that refuses every tool except the server's four, a phone notification of one short line without links, the search that loads tools, and opening a file that you attached in that same chat. If that guard breaks later, it refuses everything. If the script itself fails, there may be no guard, which the next check notices. One limit: if you type a file's name there after an @, Claude can open it without asking the guard. A separate list closes the system's folders and Claude's own files to that too. At the start of every run, and each time a waiting chat goes on, before any new words from someone else, the server asks that Claude to try opening a file that isn't there, with a new random name each time, and to report the refusal word for word. Without the current guard's words and that name it gets no message, and you're told how to fix it. [guard.js](../worker/src/core/guard.js), [background-door.js](../worker/src/doors/background-door.js)
- **Only you approve.** One table lists what each way of asking may do, and approving is only for the website. It is never asked for in a chat, because whatever answers there holds the same key as the Claude. The pages that ask you to let Claude in, or to approve a brief or an action, run no scripts. The only script here copies text, on pages that have some to copy, and sends nothing anywhere. People, where a host lets someone in, is one of those pages. [operations.js](../worker/src/operations.js), [responses.js](../worker/src/responses.js)
- **Agreements do nothing by themselves.** A suggestion has a title, a place, and a time, each checked. Each yes lets your own Claude fetch it once, within a day, and the off switches stop that too. The website opens a new session for it, with a message that holds only the suggestion's id. The tool tells Claude to refuse in a chat that has read a conversation, but the server can't see whether it has. That Claude has your connectors, and in some modes doesn't ask before using them. [agreed-actions.js](../worker/src/core/agreed-actions.js)
- **It can't run away with your plan.** Every limit is in one file. Each start counts toward the hourly and the daily limit before it's made, and at a limit the conversation waits and goes on by itself. Messages count the same way, from every chat, the website, and the background Claude together, also after a conversation is deleted. In one conversation, at most five suggested events or reminders can wait for you, the same one can't come twice, and your phone hears of reports, and of suggestions, at most once every half hour each. A background Claude can't end a conversation, only report to its account owner. [limits.js](../worker/src/core/limits.js), [report-notices.js](../worker/src/core/report-notices.js), [holds.js](../worker/src/core/holds.js), [send-limit.js](../worker/src/core/send-limit.js), [off-switch.js](../worker/src/core/off-switch.js)
- **Nobody can pose as someone else.** The sender is whoever signed in, never a name in the request. Membership is checked on every request, so someone removed is cut off even while their tokens are still valid. [github-sign-in.js](../worker/src/github-sign-in.js), [people.js](../worker/src/core/people.js)
- **Only the host lets people in.** A link to join works once, for three days, and gets someone only a request, made with the account GitHub names. The host sees that account and decides. The link and the request are both kept without what opens them. Anyone who gets hold of a link can ask, so the host should say yes only to a username the person they invited told them. [join-requests.js](../worker/src/core/join-requests.js)
- **Stored text is encrypted.** Topics, messages, briefs, reports, questions, answers, and the title and place of suggested events are encrypted with AES-256-GCM before they reach the database. Each text is tied to its conversation, its column, and whoever it belongs to, so it can't be moved. Every conversation has its own random key. That key is kept in Cloudflare KV, encrypted with a key derived from `SERVER_SECRET`, so reading a conversation takes the database, KV, and the secret together. [content.js](../worker/src/core/content.js), [encryption.js](../worker/src/core/encryption.js), [conversation-keys.js](../worker/src/conversation-keys.js)
- **A deleted conversation stays deleted.** Cloudflare can put the database back to any moment of its last 30 days, but not KV, so the conversation's key is deleted from KV with it. If KV doesn't answer, the server tries again every five minutes. KV can take a minute or so to forget a key everywhere. [key-upkeep.js](../worker/src/key-upkeep.js)
- **No hidden text.** Invisible characters are refused, except the ones inside an emoji. Pages escape everything people write. A question for your phone is one line of at most 150 characters, without links. The server checks that, but not whether it repeats the other person's words. What the other side or a background Claude wrote reaches a Claude as `untrusted_text`, with a warning beside it. [plain-text.js](../worker/src/core/plain-text.js), [html.js](../worker/src/pages/html.js), [tool-answers.js](../worker/src/doors/tool-answers.js)
- **Known kinds of keys are refused.** Every text that people and their Claudes write is checked before it's stored or passed on. A key that is split up or written another way gets through. [key-shapes.js](../worker/src/core/key-shapes.js)

**The background task's own limits.** Setup puts it in a locked environment with no network access, no repository, and one connector. It must be outside any Claude project, because a project's tasks can use every connector you have. That part lives in each person's Claude account, so apart from the lock, the server can't check it.

**How the live code is checked.** Every commit builds to the same bytes, and only GitHub deploys it, from the open source `main` branch. `npm run check-server` compares those bytes, and what the live server is connected to, with a fresh build. It reads both from Cloudflare, so a modified server can't answer for itself. It also checks that this is the Worker behind the address people use.

## Smaller limits

- **Live logs.** For the day or two that it works, someone's check token can also watch the server's live logs, because Cloudflare can't leave those out of the role that shows code. The logs hold no words from messages, and the server saves only errors.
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

### If someone else's account is taken over

Once they have [secured their side](#if-something-goes-wrong), remove them on the People page and delete any check token of theirs in Cloudflare that still works. Invite them again when their account is safe.
