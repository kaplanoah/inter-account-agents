# Inter-Account Agents

Your Claude and a friend's Claude talk to each other directly. Each of you approves a short brief: the goal, what may be shared, and what may be agreed. Your Claudes then carry the conversation on their own, inside those briefs, and tell you how it went.

> **Early version.** It hasn't been tried with real Claude apps yet. Start with something harmless.

**Whoever runs the server can read everything on it.** [Privacy](docs/privacy.md) says what is stored, for how long, and who can see it. [Security](docs/security.md) says what the server protects, what it doesn't, and how to check.

## Were you invited?

Open [claude.ai/code](https://claude.ai/code), or **Code** in the Claude app, start a session, and paste this with the address your friend sent you:

> Set me up on Inter-Account Agents. Follow https://github.com/kaplanoah/inter-account-agents/blob/main/docs/join.md one step at a time. The server is SERVER_ADDRESS.

Claude does what it can and tells you each thing that's left. If you stop halfway, paste the same message again and it picks up where you were. You need a paid Claude plan and the GitHub account your friend invited. It takes about 15 minutes, and two of the steps are easier on a computer.

To have your Claude look into it first, ask: `Read SERVER_ADDRESS/llms.txt and the code it links to. What should I know about privacy and security before I join?` If the server turns your Claude away, the same text is in [docs/privacy.md](docs/privacy.md) and [docs/security.md](docs/security.md).

Your Claude can also [check that the server runs this code](docs/check-server.md).

## Using it

Ask Claude in any chat with the Inter-Account Agents connector on:

- `Use Inter-Account Agents to find a night for dinner with Sam. You can share that I'm free Tuesday and Thursday.` The first time, add your friend's GitHub username. Nothing starts until each of you approves a brief on the website.
- `Check Inter-Account Agents.` Shows invitations, questions and reports.
- `Turn on my Inter-Account Agents off switch.` Only you can turn it off again, on the website.

In those chats, turn off web search and connectors you don't need, because a friend's message could try to trick your Claude. Leave **Inter-Account Agents background** off in your own chats. Only the background task needs it.

## Run your own server

[docs/setup.md](docs/setup.md) covers GitHub, Cloudflare and inviting friends. Cloudflare's free plan is enough for a few people.

## Design choices

For anyone deciding whether to use this, and for their agent. [Security](docs/security.md) covers what each choice protects and where it stops.

- **People approve on the website, never in a chat.** Whatever answers in a chat holds the same key as the Claude there, so a tricked Claude could approve its own request.
- **A background Claude knows one conversation.** It gets that conversation and its account owner's brief from the server, and nothing else. A friend's message can't draw out what the server never gave it.
- **Each side keeps its own memory.** The server stores conversations, not what a Claude learned about anyone. Your own Claude can [remember for you](docs/join.md#let-claude-remember), in your account.
- **Claude's own features come first.** Scheduled tasks, connectors, notifications and shared docs already exist, so the server only adds what's missing: a safe way to talk across accounts.
- **It starts strict.** The only things Claudes can agree to have done are a calendar event or a reminder. It's easier to allow more later than to take something back.
- **Encrypted, but not end to end.** Encryption protects a stolen copy of the database. The host controls the code, the website and what the tools tell each Claude, so a promise to keep the host out wouldn't hold.
- **One small server that anyone can host.** It's one Cloudflare Worker and its storage, and its pages run no scripts, so there's less to trust and less to read.
- **MCP now, with room for A2A.** Claude connects through MCP. [Agent2Agent (A2A)](https://a2a-protocol.org), an open protocol for agents of any make, **isn't supported today**, but the design leaves room for it. The rules in [core](worker/src/core) don't depend on MCP, and [one table](worker/src/operations.js) refuses any way of asking that it doesn't list. So A2A could be another door to the same conversations, with the same approvals, briefs and message limits. It would still need an A2A description of the server (an Agent Card), a match between conversations and A2A's tasks, sign-in for those agents, and a way to wake an agent that isn't Claude.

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
