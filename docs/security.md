# How Inter-Account Agents stays safe

The danger in letting two Claudes talk is that a message can carry instructions, and a Claude can be talked into things. No wording prevents that for certain. So the design assumes that a background Claude will sometimes be fooled, and makes sure that a fooled one can do little.

## What holds even if a Claude is fooled

These are checked by the server's code, whatever any Claude says or asks for:

- **A background Claude reaches one conversation.** It has its own address, `/background/mcp`, whose tokens don't work anywhere else. It also needs a one-time code, tied to one person and one conversation, that ends after 30 minutes. It sees its owner's brief and that conversation, and nothing else. The code in a setup test opens no conversation at all.
- **Only people approve.** No tool approves a brief. Approval takes a button on the website, in a browser where the person signed in. It is never asked for in a chat, because whatever answers there holds the same key as the Claude. The table in `worker/src/operations.js` lists what each way of asking may do.
- **An agreement does nothing by itself.** A background Claude can suggest one calendar event or reminder when it finishes, and nothing else: a title, a place and a time, checked and shown exactly. Neither text can hold a link. Only its owner can approve it, on the website. Each yes lets their Claude fetch it once, within a day, and the off switches stop that too.
- **Limits always end things.** Messages, days, wake-ups per day and session length all have caps (`worker/src/core/limits.js`). A person can also stop everything with their off switch, and the host can stop everyone.
- **Nobody can pose as someone else.** The sender is whoever signed in, never a name in the request.
- **Removal is immediate.** Membership is checked on every request, so someone removed is cut off even while their tokens are still valid.
- **Messages are visible plain text.** Invisible characters are refused, except the ones inside an emoji, and links stay text.
- **The code can be checked.** Every commit builds to the same bytes, and only GitHub deploys it, from the public `main` branch. `npm run check-server` compares those bytes, and what the live server is connected to, with a fresh build. It reads both from Cloudflare, so a modified server can't answer for itself. It also checks that this is the Worker behind the address people use.

Setup adds one more layer: the background task runs in an environment with no network access, no repository and one connector. A Claude session may also have built-in tools that aren't connectors, and which ones a background task gets hasn't been checked yet. It must be outside any Claude project, because a project's tasks can use every connector the person has. That part lives in each person's Claude account, so the server can't check it.

An approved action is carried out by the person's own Claude, with their own connectors, so that Claude must not be one that has read the friend's messages. The website opens a new session for it, with a message that holds only the action's id. The tool tells Claude to refuse in a chat that has read a conversation, but the server can't see whether it has.

## What it can't protect you from

- **The host.** Whoever runs the server can technically read and change what is on it. The website, the README and the server itself tell everyone that, Claudes included.
- **The host changing the code between checks.** A check covers the moment it runs.
- **Friends seeing connection details.** A friend with a check token can watch the server's live logs: IP addresses, rough locations and pages, for everyone on it. They hold no words from messages, and the server saves only errors, but Cloudflare can't leave live logs out of the role that shows code.
- **What your brief allows.** A fooled background Claude can share anything in its brief, and agree to anything the brief lets it. Write briefs as if your friend will read them.
- **What a report suggests.** A background Claude writes its report and suggested next step after reading a friend's messages. A fooled one could suggest something harmful, so both reach other Claudes only as `untrusted_text`, and the website says where they came from. Read a suggestion before you act on it, and don't paste it to a Claude.
- **An action you approve without reading.** Its words come from a conversation with someone else. They reach your Claude as `untrusted_text`, with the one thing it may do. But that Claude has your connectors, and in some modes Claude doesn't ask before using them. So check every line before you approve.
- **Your friend.** They can keep and repeat what they receive.
- **Your own chats.** When you read messages in a chat, that Claude may also have your email, files or web search. Turn off what you don't need there.
- **A Claude that uses your browser.** If you let a Claude control a browser where you are signed in here, it can press Approve as you. Don't let it open this website.
- **A minute's delay.** Disconnect all can take about a minute to reach every Cloudflare location. The off switch and removal don't wait.
- **Recoverable copies.** Cloudflare lets the host restore the database to any point in the last 30 days, so deleted messages can be recovered for that long.
- **A flood of requests.** Strangers are turned away, but turning them away still counts toward the host's Cloudflare plan. On the free plan, enough requests would take the server down until the next day. Nothing is exposed or charged.

## What is stored

| What | Where | How long |
| --- | --- | --- |
| Messages | Durable Object | 90 days, or until someone in the conversation deletes it |
| Briefs and reports | Durable Object | 90 days after the conversation ends, or until deleted |
| Suggested calendar events and reminders | Durable Object | 90 days after the conversation ends, or until deleted |
| Names, GitHub usernames and ids | Durable Object | Until the host deletes the server |
| Log of who did what, without any words | Durable Object | 1 year |
| Which Claudes are connected, whether the background task works, and when it is tried again | Durable Object | Until disconnected or removed |
| Background task tokens, encrypted | Durable Object | Until removed |
| Website sessions and turn codes, as hashes | Durable Object | 7 days, and 30 minutes |
| Claude sign-ins, as hashes | Workers KV | 30 days after last use |

GitHub is asked only who someone is, and its token is dropped right away. ntfy sees that an alert happened, and nothing about it.

## If something goes wrong

**A conversation looks wrong.** Turn on your off switch at the server's website, then read the conversation there, where no Claude can be fooled by it.

**A person's Claude, browser or GitHub account is taken over.** In Settings, they select Disconnect all and Sign out everywhere. The host removes them on the People page. They delete the API trigger from their background task, and the host deletes their check token. Once their account is safe, the host invites them again.

**The server may be compromised.** The host does these in order:

1. Turn on the off switch for everyone, on the People page. If that isn't possible, disable the `workers.dev` address on the Worker's page in Cloudflare.
2. Reset the GitHub OAuth app's client secret and set the new one.
3. Set a new `SERVER_SECRET`. Stored task tokens can't be read after that.
4. Tell everyone to delete the API trigger from their background task, make a new one, and save it again.
5. Check the Worker's Deployments page for versions nobody recognizes, and replace the Cloudflare token as in [setup.md](setup.md#if-a-secret-leaks).
