# Security

## What the project guarantees

- **No secrets in the repository.** A test fails if a tracked file holds a real token, key, account id or Worker address, and GitHub blocks a push that holds a known kind of token.
- **Only reviewed code goes live.** `main` changes only through a pull request that passes every check, and only `main` can use the Cloudflare token.
- **Dependencies are held down.** Versions are exact, releases younger than a week are skipped, and no package runs its own code during an install.
- **A broken release doesn't stay.** Each deploy is checked live, and undone if it fails.

[docs/security.md](docs/security.md) covers the server itself: what it promises, what it doesn't protect against, and what to do if something goes wrong. [docs/security-details.md](docs/security-details.md) says how. [docs/privacy.md](docs/privacy.md) says what it stores and who can see it, with [the details](docs/privacy-details.md).

## Reporting a problem

Please report security issues privately through GitHub's "Report a vulnerability" button on the Security tab, not in a public issue.
