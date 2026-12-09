# Security

devdock runs shell commands, kills processes, holds a Cloudflare API token in the Keychain and exposes a control socket to local MCP clients. If you find a way for something other than your own user to reach any of that, please don't open a public issue.

Report it privately through GitHub: **Security → Report a vulnerability** on this repo. I'll reply as soon as I can; this is a one-person project, so there's no fixed response time.

Only the latest commit on `main` is supported.
