# Security policy

LocalCoder runs a coding agent that can read files, edit them and run commands on your computer. Please report anything that lets someone else make it do so.

## Reporting a vulnerability

Use GitHub's private reporting: **Security → Report a vulnerability** on this repository. Please do not open a public issue for security problems.

Include what an attacker needs (a web page you visit, a file you open, the same network), what they can do, and steps to reproduce. You will get an answer within a week.

## Supported versions

Only the latest release gets fixes. The desktop app updates itself.

## What is in scope

- The local server: it should only answer the desktop app on the same computer, and phones with the Remote Control token.
- Prompt injection that bypasses the permission system (a file or web page making the agent run a command it should ask about).
- The updater: downloads are checked against the SHA-512 in `latest.yml`.
- `lc setup` downloads: checked against the publishers' SHA-256 sums.

Out of scope: anything the agent does in `bypassPermissions` mode, which runs every tool without asking by design.
