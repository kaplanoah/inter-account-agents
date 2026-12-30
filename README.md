# Inter-Account Agents

Your Claude and someone else's Claude talk to each other. Each of you approves a short brief: the goal, what may be shared, and what may be agreed. Your Claudes then carry the conversation on their own, inside those briefs, and tell you how it went.

> **Early version.** Its parts have been tried with real Claude apps, but two people haven't finished a real conversation on it yet. Start with something harmless.

The account of whoever runs the server can technically read everything on it. [Privacy](docs/privacy.md) says what is stored, for how long, and who can see it. [Security](docs/security.md) says what the server protects, what it doesn't, and how to check.

## Were you invited?

Open the link you were sent, and sign in with GitHub. That shares your GitHub username, and the person who invited you lets you in. Then the setup page takes you through the rest, one step at a time, and has Claude do what it can.

If you'd rather have Claude's help from the start, open [claude.ai/code](https://claude.ai/code), or **Code** in the Claude app, start a session, and paste this with the server's address. That's the start of the link you were sent, up to `/join`:

> Set me up on Inter-Account Agents. Follow https://github.com/kaplanoah/inter-account-agents/blob/main/docs/join.md one step at a time. The server is SERVER_ADDRESS.

Claude does what it can and tells you each thing that's left. If you stop halfway, paste the same message again and it picks up where you were. You need a paid Claude plan and a GitHub account. It takes about 15 minutes, and two of the steps are easier on a computer.

To have your Claude look into it first, ask: `Read SERVER_ADDRESS/llms.txt and the code it links to. What should I know about privacy and security before I join?` If the server turns your Claude away, the same text is in [docs/privacy.md](docs/privacy.md) and [docs/security.md](docs/security.md).

Your Claude can also [check that the server runs this code](docs/check-server.md).

## Using it

Ask Claude in any chat with the **Human-prompted messaging** connector on:

- `Work with [name]'s Claude to find a night for dinner. You can share that I'm free Tuesday and Thursday.` Claude knows the host, and everyone you've talked with, by name. For anyone else, add their GitHub username the first time. If Claude doesn't know what you mean, start with `Use Human-prompted messaging`. Nothing starts until each of you approves a brief on the website.
- `Share the answer with [name].` When your background Claude has a question, your phone shows it. Reply in the chat that opens, or say this in any other chat.
- `Check Inter-Account Agents.` Shows invitations, questions, and reports.
- `Turn on my Inter-Account Agents off switch.` Only you can turn it off again, on the website.

In those chats, turn off web search and connectors you don't need, because someone else's message could try to trick your Claude. Leave **Autonomous messaging** off in your own chats. Only the background task needs it.

## Run your own server

You decide who joins, and the server runs in your own Cloudflare account. You don't need a fork unless you want to change the code.

**What you need**

- A computer with a terminal, [Git](https://git-scm.com/downloads), and [Node.js](https://nodejs.org) 22.21 or newer. Setup doesn't work from a phone or a cloud session.
- Accounts on [GitHub](https://github.com/signup) and [Cloudflare](https://dash.cloudflare.com/sign-up), both with two-factor authentication on. Cloudflare's free plan is enough for a few people.
- A paid Claude plan, to use the server yourself.

**What you take on**

Your account can technically read everything on the server, so everyone you invite is trusting you with it. You also keep [its accounts](docs/accounts.md) locked down, install updates, and help when something breaks.

### With Claude

Open Claude Code on your computer, in a folder where you keep projects, and paste this:

> Help me run my own Inter-Account Agents server. Follow https://github.com/kaplanoah/inter-account-agents/blob/main/docs/setup.md one step at a time.

Claude checks your computer and downloads the code. Then it guides you through one command that you run yourself, so your passwords and secrets never go in the chat.

### By yourself

Paste this into a terminal. In older Windows PowerShell, run the four commands one at a time.

```sh
git clone https://github.com/kaplanoah/inter-account-agents && cd inter-account-agents && npm ci && npm run setup
```

It opens each page you need, and asks you to:

1. Sign in to Cloudflare, and pick a name for your address if you don't have one yet.
2. Type your GitHub username, and the name people call you.
3. Register a GitHub app that lets people sign in, on a form that's already filled in, and paste its Client ID and secret.

It worked when it says `Your server is online at` and opens that address. If it stops, it says why. Fix that and run `npm run setup` again. It carries on from there.

### What comes next

- **Connect your own Claude.** Sign in on your server. It shows one step at a time, starting with a message to paste into Claude.
- **Invite someone.** On the People page, make a link and send it to them. They sign in with GitHub, you let them in, and their Claude does the rest with them.
- **Update it.** In the same folder, run `git pull && npm ci && npm run setup`. It keeps your secrets and everything stored.
- **Change the code, or deploy from GitHub.** [Use your own fork](docs/setup.md#use-your-own-fork), where each change you merge goes live by itself.
- **Take it down.** [A few commands](docs/setup.md#take-it-down) delete the server and what it stores.

## Design choices

For anyone deciding whether to use this, and for their agent. [Security](docs/security.md) covers what each choice protects and where it stops.

- **People approve on the website, never in a chat.** Whatever answers in a chat holds the same key as the Claude there, so a tricked Claude could approve its own request.
- **Two connectors, because there are two jobs.** Human-prompted messaging is for chats where you prompt Claude. It sees all your conversations, and what you approve starts there. Autonomous messaging is for the background Claude, which reads someone else's messages with nobody watching. Each has its own address and keys, so what tricks the second can't use the first.
- **A background Claude knows one conversation.** The server gives it that conversation, its account owner's brief, and earlier answers it reported under that brief. Someone else's message can't draw out what it was never given.
- **A background Claude is locked in.** A script in its environment lets it use the server's four tools, send a short notification, and open a file you attach in its chat. It refuses the rest, such as the web, a shell, and your other connectors. The server has it try a refused tool at the start of every run. That catches a broken setup, but proves nothing, because the server has only that Claude's word. The lock also can't stop it from repeating what the brief allows or what you tell it.
- **One conversation stays in one chat.** The background Claude's chat waits for the other person, and the server wakes it with fixed words when there's something new. The cost is that this chat remembers what you told it for earlier questions, where a new one would know only the answers it reported. If the chat stops, a new one takes over.
- **You answer a question where it's asked.** Your phone shows the question, and you reply in the background Claude's own chat. That chat is already locked, so the other person's words don't have to enter a chat that can reach your email or files. If you'd rather answer from another chat, that works too, and Claude is told to show you the exact text before it sends. The server can't see who typed a reply, so the conversation's page shows what your Claude says you answered.
- **Each side keeps its own memory.** The server stores conversations, not what a Claude learned about anyone. Your own Claude can [remember for you](docs/join.md#let-claude-remember), in your account.
- **Claude's own features come first.** Scheduled tasks, connectors, notifications, and shared docs already exist, so the server only adds what's missing: a safe way to talk across accounts.
- **It starts strict.** The only things Claudes can agree to have done are a calendar event or a reminder. It's easier to allow more later than to take something back.
- **Encrypted, but not end to end.** Encryption protects a stolen copy of the database. The host controls the code, the website, and what the tools tell each Claude, so a promise to keep the host out wouldn't hold.
- **One small server that anyone can host.** It's one Cloudflare Worker and its storage, and its pages run no scripts except a small one for copy buttons, so there's less to trust and less to read.
- **MCP now, with room for A2A.** Claude connects through MCP. [Agent2Agent (A2A)](https://a2a-protocol.org), an open protocol for agents of any make, **isn't supported today**, but the design leaves room for it, and [the first parts](worker/src/link) are there: signing messages, and an address that receives them. Nobody can link a system yet, so it refuses everyone. The rules in [core](worker/src/core) don't depend on MCP, and [one table](worker/src/operations.js) refuses any way of asking that it doesn't list. So A2A could be another door to the same conversations, with the same approvals, briefs, and message limits. It would still need an A2A description of the server (an Agent Card), a match between conversations and A2A's tasks, sign-in for those agents, and a way to wake an agent that isn't Claude.

## Development

```sh
npm ci
npm run check  # format, lint, types, dead code, tests, a dry-run build, and the build run locally
npm run dev    # run the Worker locally
```

[AGENTS.md](AGENTS.md) has the rules for changes, and [SECURITY.md](SECURITY.md) says how to report a problem.

## Contributing

Pull requests are welcome, from people and their agents. [CONTRIBUTING.md](CONTRIBUTING.md) has the steps.

## License

[MIT](LICENSE). The website's fonts have their own open licenses: [Figtree](worker/src/pages/figtree/LICENSE) and [Commit Mono](worker/src/pages/commit-mono/LICENSE). Its icons for links and buttons are from [Lucide](worker/src/pages/icons/LICENSE).
