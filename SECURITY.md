# Security policy

## Report a weakness

Use GitHub's [private report form](https://github.com/WB-DevWorld/AccessLobby/security/advisories/new). Only the maintainers can read it. Please do not open a public issue or pull request that describes a weakness.

Tell us what you did, what happened, what you expected and the version if you know it. `https://api.accesslobby.com/health/live` shows the release that production runs.

Test only with accounts you own. Do not read other people's data, slow the service down or send unwanted email.

We have not promised a reply time or a reward.

## What is covered

The website, the API, the sign-in service configuration, the WordPress plugin and the Node.js kit in this repository. Fixes go to the main branch and reach production with the next release; older releases are not patched separately.

A weakness in Keycloak, PostgreSQL, Next.js or another supplier's software is best reported to that supplier. Tell us as well if our use of it makes it worse.

## For contributors

The rules the code follows are in the [security notes](docs/security.md). Never put a password, key, token, server address or personal data in this repository, an issue or a log. If you did, replace the secret first, then clean up: Git history keeps what was pushed. Pull requests from outside accounts follow [SEC-005](docs/handoff/decisions/SEC-005.md).
