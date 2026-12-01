# Security

[← Back to the README](../../README.en.md)

What a server gains in attack surface by running the agent:

- **No listening port.** It only connects out to the panel, so a scan from outside finds nothing.
- **No commands.** If the panel sends anything after the connection is made, the agent disconnects. The code has nothing that runs a command or writes a file.
- **One number from the panel**: how often to report. The agent reads it once, as the connection is made, and accepts only a whole number of seconds from 1 to 60. A server that sets its own interval keeps it.
- **One destination.** It connects to the panel's address only and refuses redirects, so a compromised panel cannot use it to reach the server's private network.
- **A dedicated account**: no shell, no privileges, no way to gain any, a read-only file system and a limited set of system calls. Older systems get a weaker sandbox.
- **A leaked token** only lets someone report false readings for that one server. It can be replaced from the panel.

On the panel's side:

- The password is stored with Argon2id. The authenticator secret and the Telegram token are stored encrypted.
- Sign-in is throttled by the visitor's address, with a second, global limit on the authenticator code. The session cookie is `HttpOnly`, `Secure`, `SameSite=Strict` and bound to the host name.
- Every request that changes something, and every WebSocket, is checked for the site it comes from. Pages carry a content security policy and load nothing from outside.
- Without a session, all that can be read is what the admin has ticked for [the public page](public-page.md). By default that is nothing.

The risk that remains is **the moment of installing or updating**. The install command runs as root, and both the script and the agent come from your panel. Whoever controls the panel's deployment (the Cloudflare account, or root on the panel's server) could take over a server the next time you run the install command on it. The panel's sign-in password alone does not allow that: the panel has no interface for changing those files.

This project has had no third-party security audit.
