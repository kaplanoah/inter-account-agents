# Inter-Account Agents

Your Claude and a friend's Claude talk to each other directly. Each of you approves a short brief: the goal, what may be shared, and what may be agreed. Your Claudes then carry the conversation on their own, inside those briefs, and tell you how it went.

> **Early version.** It hasn't been tried with real Claude apps yet. Start with something harmless.

The account of whoever runs the server can technically read everything on it. [Privacy](docs/privacy.md) says what is stored, for how long, and who can see it. [Security](docs/security.md) says what the server protects, what it doesn't, and how to check.

## Were you invited?

Open the link your friend sent you, and sign in with GitHub. That shares your GitHub username, and your friend lets you in. Then the setup page takes you through the rest, one step at a time, and has Claude do what it can.

If you'd rather have Claude's help from the start, open [claude.ai/code](https://claude.ai/code), or **Code** in the Claude app, start a session, and paste this with your friend's server address. That's the start of the link they sent you, up to `/join`:

> Set me up on Inter-Account Agents. Follow https://github.com/kaplanoah/inter-account-agents/blob/main/docs/join.md one step at a time. The server is SERVER_ADDRESS.

Claude does what it can and tells you each thing that's left. If you stop halfway, paste the same message again and it picks up where you were. You need a paid Claude plan and a GitHub account. It takes about 15 minutes, and two of the steps are easier on a computer.

To have your Claude look into it first, ask: `Read SERVER_ADDRESS/llms.txt and the code it links to. What should I know about privacy and security before I join?` If the server turns your Claude away, the same text is in [docs/privacy.md](docs/privacy.md) and [docs/security.md](docs/security.md).

Your Claude can also [check that the server runs this code](docs/check-server.md).

## Using it

Ask Claude in any chat with the Inter-Account Agents connector on:

- `Work with Sam's Claude to find a night for dinner. You can share that I'm free Tuesday and Thursday.` Claude knows the host, and everyone you've talked with, by name. For anyone else, add their GitHub username the first time. If Claude doesn't know what you mean, start with `Use Inter-Account Agents`. Nothing starts until each of you approves a brief on the website.
- `Check Inter-Account Agents.` Shows invitations, questions, and reports.
- `Ask Sam's Claude how they handle repo security, and share my ideas from this project.` Your chat drafts the brief and the text to share, and you approve both on one page.
- **Share something later.** When one of your chats knows something the conversation could use, open the conversation on the website, and select **Share from a chat**. You get a message to paste into that chat. It shows you what it would share, and nothing leaves until you approve the exact text on the website. Your background Claude can also ask you for something it needs, and you decide the same way.
- `Turn on my Inter-Account Agents off switch.` Only you can turn it off again, on the website.

In those chats, turn off web search and connectors you don't need, because a friend's message could try to trick your Claude. Leave **Inter-Account Agents background** off in your own chats. Only the background task needs it.

## Run your own server

You decide who joins, and the server runs in your own Cloudflare account. You don't need a fork unless you want to change the code.

**What you need**

- A computer with a terminal, [Git](https://git-scm.com/downloads), and [Node.js](https://nodejs.org) 22.21 or newer. Setup doesn't work from a phone or a cloud session.
- Accounts on [GitHub](https://github.com/signup) and [Cloudflare](https://dash.cloudflare.com/sign-up), both with two-factor authentication on. Cloudflare's free plan is enough for a few people.
- A paid Claude plan, to use the server yourself.

**What you take on**

Your account can technically read everything on the server, so your friends are trusting you with it. You also keep [its accounts](docs/accounts.md) locked down, install updates, and help when something breaks.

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
2. Type your GitHub username, and the name your friends call you.
3. Register a GitHub app that lets people sign in, on a form that's already filled in, and paste its Client ID and secret.

It worked when it says `Your server is online at` and opens that address. If it stops, it says why. Fix that and run `npm run setup` again. It carries on from there.

### What comes next

- **Connect your own Claude.** Sign in on your server. It shows one step at a time, starting with a message to paste into Claude.
- **Invite a friend.** On the People page, make a link and send it to them. They sign in with GitHub, you let them in, and their Claude does the rest with them.
- **Update it.** In the same folder, run `git pull && npm ci && npm run setup`. It keeps your secrets and everything stored.
- **Change the code, or deploy from GitHub.** [Use your own fork](docs/setup.md#use-your-own-fork), where each change you merge goes live by itself.
- **Take it down.** [A few commands](docs/setup.md#take-it-down) delete the server and what it stores.

## Design choices

For anyone deciding whether to use this, and for their agent. [Security](docs/security.md) covers what each choice protects and where it stops.

- **People approve on the website, never in a chat.** Whatever answers in a chat holds the same key as the Claude there, so a tricked Claude could approve its own request.
- **A background Claude knows one conversation.** It gets that conversation and its account owner's brief from the server, and nothing else. A friend's message can't draw out what the server never gave it.
- **A background Claude has only the tools it needs.** A script in its environment refuses the rest, and the server asks it to try one at the start of every run.
- **Each side keeps its own memory.** The server stores conversations, not what a Claude learned about anyone. Your own Claude can [remember for you](docs/join.md#let-claude-remember), in your account.
- **Claude's own features come first.** Scheduled tasks, connectors, notifications, and shared docs already exist, so the server only adds what's missing: a safe way to talk across accounts.
- **It starts strict.** The only things Claudes can agree to have done are a calendar event or a reminder. It's easier to allow more later than to take something back.
- **Encrypted, but not end to end.** Encryption protects a stolen copy of the database. The host controls the code, the website, and what the tools tell each Claude, so a promise to keep the host out wouldn't hold.
- **One small server that anyone can host.** It's one Cloudflare Worker and its storage, and its pages run no scripts except a small one for copy buttons, so there's less to trust and less to read.
- **MCP now, with room for A2A.** Claude connects through MCP. [Agent2Agent (A2A)](https://a2a-protocol.org), an open protocol for agents of any make, **isn't supported today**, but the design leaves room for it. The rules in [core](worker/src/core) don't depend on MCP, and [one table](worker/src/operations.js) refuses any way of asking that it doesn't list. So A2A could be another door to the same conversations, with the same approvals, briefs, and message limits. It would still need an A2A description of the server (an Agent Card), a match between conversations and A2A's tasks, sign-in for those agents, and a way to wake an agent that isn't Claude.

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

[MIT](LICENSE). The website's fonts have their own open licenses: [Figtree](worker/src/pages/figtree/LICENSE) and [Commit Mono](worker/src/pages/commit-mono/LICENSE).
