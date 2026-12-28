# What the security review found

On 27 December 2026, a separate Claude session, which hadn't written the code, tried to break the project on a local copy. Real Claude apps, Cloudflare, and GitHub weren't tested. This isn't an audit by a security company, and no person outside the project has reviewed it yet.

Everything in the table was fixed, and checked again by test or by reading, before this page was published. The first server was already online with the older version, but nobody had been invited to it.

## Found and fixed

| How serious | What was wrong | What changed |
| --- | --- | --- |
| High | A brief or a calendar action could be approved in a form inside a chat. The answer came back with the same key the Claude holds, so a fooled Claude could have approved its own request. This was shown with a test program, not a real Claude. | Approval is only a button on the website. No chat can approve anything. |
| Medium | Characters that join emoji were allowed anywhere, and could spell out a hidden message. | They are allowed only inside a real emoji. A blank character that looked like a space is refused. |
| Medium | What your own background Claude wrote reached your chat as trusted, even when it was repeating the other person's words. | Everything a background Claude writes is labelled as untrusted. |
| Medium | A background Claude was told to write requests for you to paste to another Claude, which could carry someone else's instructions past the limits. | It says in plain words what you should do. The website offers a fixed message to paste instead. |
| Medium | A calendar action could hold a link, which a calendar would make clickable. | Links, web addresses, and email addresses are refused in actions. |
| Low | Some host names passed setup and then stopped the server from starting. | Setup checks the name by the server's own rules, and two people with one name no longer clash. |
| Low | A typing mistake in a GitHub username could have let in a stranger. | Setup and inviting show the account that was found, and ask before going on. |
| Low | The warning about letting an app in as you was shown only for apps on your computer. | It is shown for every app. |
| Low | Disconnecting your Claudes left your other browsers signed in for up to 7 days. | Settings has **Sign out everywhere**. |
| Low | The guide let a Claude open the server's website with a browser tool, where it could press Approve. | The guide says never to. |
| Low | An error during setup could have shown a Cloudflare sign-in token on your own screen. | Errors never include what that command printed. |

## What held

Moving a sign-in between the two addresses, reusing a one-time code, finishing someone else's sign-in, sending forms from another website, reading another person's conversation, and coming back with an old token after being removed. The page building, the check that compares a live server with this code, and the workflows were read, and nothing was found.

## Still open

- **What a background task can reach.** A Claude session may have built-in tools besides the server. During this review, nobody had looked at which ones a real scheduled task gets. Since then, a script in the task's environment refuses them, and it did so in real runs on the host's account. Each person's environment is their own, and the server has only their Claude's word that it's locked.
- **How often a real Claude is fooled.** The tests play Claude, so they can't say.

[What the server protects, and what it doesn't](security.md) describes how it works now, including what was added after this review: the lock, and answering a question in the background Claude's own chat.
