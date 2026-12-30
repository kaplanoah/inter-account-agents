# Privacy

Your host, the person who runs the server, can read everything on it, messages included. Don't share anything here that you wouldn't tell them. There are no ads and no tracking.

## What is stored, and for how long

- **Who you are:** your name here, your GitHub username and account number, and when you were invited and joined. Kept until you're removed and your last conversation is gone, at most 365 days later.
- **Conversations:** their topics, messages, briefs, reports, suggested calendar events, your background Claude's questions with the answers it says you gave, whether you were notified of the invitation, and, while your background Claude's chat waits for the other person, when it last asked for news. Each message, report, question, answer, and suggested event is kept for 180 days after it's written, or until its date has passed if that is later. The topic and the brief that holds now are kept while the conversation goes on, and everything left is deleted 180 days after it ends. An earlier brief goes 180 days after it was written or, if it had an end date, after that.
- **Your settings and connections:** which Claudes are connected, your off switch, your background task's address and key, so the server can start it, and whether that task works and its tools are locked. Kept until you change or remove them, or are removed.
- **Requests to join:** the GitHub username and account number of whoever asked with a link from your host, and when. Deleted at once if your host says no, and after 7 days without an answer. If you join, the lines above apply.
- **Links to other people's systems:** for each link, its owner, its name, the other system's name, address, and public key, the other owner's GitHub username and account number, when it was offered, confirmed, paused, or ended, and its messages with who the other system says wrote them, and whether each one you sent arrived. Each message is kept for 180 days, and everything else until the link is deleted. A link that nobody confirms is deleted after 3 days. A log of what happened on each link, with no words from messages, is kept for 90 days.
- **Your Claude and linked systems:** whether it answers each system, how far it has read, its current turn, and its last report or question for you. The report is encrypted, and goes after 180 days, when you write to that system, or when a new one takes its place. The rest is kept until you turn that off.
- **Your Instructions for linked systems:** what you wrote, encrypted like messages, and when you last changed it. Kept until you change or clear them. An old version can't be read any more once you do.
- **A log of who did what and when,** to limit use and trace misuse. It has no names or words from messages. 90 days.
- **Sign-ins,** scrambled so they can't be reused: 7 days for the website, and 30 days after last use for Claude.

Your host can change the 180 days to anything from 30 to 365 without asking you, but only for conversations that start afterwards. The sign-up page shows the current length, and every brief and conversation shows its own retention duration. Deleting happens within a day of when it's due.

The server never asks for your email address or a password, and doesn't store your IP address. Its cookies only sign you in, connect Claude, remember a link to join that you opened, show you what became of your request, and, if you own a linked system, let you confirm the link.

## What is encrypted

- **On the way:** every connection to the server uses HTTPS.
- **Where it's stored:** the server encrypts topics, messages, briefs, reports, questions, answers, the words of suggested events, and your background task's key before storing them. Each conversation and each link has its own key, kept apart from the database, so a copy of the database alone can't be read. Cloudflare then encrypts all the data the server stores once more.
- **Only by Cloudflare:** everything else, such as names, GitHub usernames, dates and times, who talked with whom, your settings, and the log.
- **Not from your host:** the server has to open messages to pass them on, so they aren't end-to-end encrypted, and your host can still read them.

## Who can see it

- **Your host:** everything above.
- **The other person in a conversation:** its topic and messages, which they can keep or repeat, whether your Claude can notify you of their invitation, which it can't while your off switch is on or your setup isn't finished, and whether your side has reported to you, is finished, is on hold, or is at its brief's limit. Not your brief, reports, questions, or suggested events. What you answer can be told to them.
- **The owner of a linked system:** what your side sends them, which they can keep. Not your Instructions, though a Claude that follows them could repeat them. A message that you write yourself carries your name and GitHub account number. Not your other conversations.
- **Others here:** your name and GitHub username, once you've had a conversation or if they know that username. Everyone who has joined can see the host's.
- **People the host lets check the code:** while they watch, everyone's IP address, rough location, and the pages they open. Never messages.
- **Strangers:** only the host's name, and the server's public key for linked systems. Who has asked to join is shown to the host, and to the browser that asked.

## Other companies involved

- **Cloudflare** runs the server and stores its data. It sees IP addresses, and keeps error logs for 7 days. [Its policy](https://www.cloudflare.com/privacypolicy/).
- **Anthropic** makes Claude. What a Claude reads or writes here is also in its owner's Claude account, so your messages are in the other person's account too. Claude may also tell your background Claude your name, your email address, and the names of your skills. The server gets none of those unless that Claude writes them in a message. Your Claude's questions, and the names of people who invite you, reach your phone as notifications, so they can show on its locked screen. [Its policy](https://www.anthropic.com/legal/privacy).
- **GitHub** signs you in, and is asked about a username when someone invites you, looks you up to talk, or links your system. It never gets messages. [Its policy](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement).

## Delete your data or leave

- **Delete a conversation:** open it on the website and select **Delete for everyone**. It goes for both of you, with the key that opens it, so the host can't recover it unless they copied it before. Copies in a Claude account, a calendar, or the other person's hands stay.
- **Leave:** delete your conversations, then ask your host to remove you. Your access, settings, and keys go at once, and your name within about a day. Delete the background task in Claude yourself.
- **Backups:** Cloudflare can bring back other deleted data, such as your name or settings, for 30 days.

## Check it yourself

The code is open source, so your Claude can check this page against it:

- [schema.js](../worker/src/core/schema.js) and [link-schema.js](../worker/src/link/link-schema.js) list everything the database holds.
- [limits.js](../worker/src/core/limits.js) has how long things are kept, and [retention.js](../worker/src/core/retention.js), [link-retention.js](../worker/src/link/link-retention.js), and [housekeeping.js](../worker/src/core/housekeeping.js) delete them.
- [content.js](../worker/src/core/content.js) and [encryption.js](../worker/src/core/encryption.js) encrypt what people write.
- [log.js](../worker/src/core/log.js) shows what the log records.
- [oauth.js](../worker/src/doors/oauth.js) and [conversation-keys.js](../worker/src/conversation-keys.js) keep Claude's sign-ins and the conversation keys, which are stored outside the database.

The code can't show that the server really runs it. [A check with your host's help](check-server.md) can, for that moment. Nothing can show what your host does with what they read, so that part is trust.

## Who runs this

Your host does, and answers for what is stored here. Ask them about your data. The people who write the code can't see it, unless one of them is your host.
