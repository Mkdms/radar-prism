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

Installing and updating:

- **The installer and the agent are signed.** The private half of the release key is not on the panel. Before a server runs the installer as root, it checks the signature with openssl and the release key written in the install lines; if the check fails, nothing runs. The agent's SHA-256 is written in the installer, so the signature covers the agent too.
- **Updating and removing are commands on the server itself.** An update fetches the panel's new installer and runs it only if it checks against the key kept on the server since the agent was installed, and is not an older version. Removing asks the panel for nothing.
- So whoever controls the panel's deployment (the Cloudflare account, or root on the panel's server) cannot change what a server runs. What they can do is make installing and updating fail.
- Two things this does not cover: the release key's private half being leaked; and a first install whose lines were copied from a panel that was already taken over. Against the second, compare the key in the lines with the one published in the README.

Builds and images:

- The compose files for a server of your own name each image by its digest, the fingerprint of its contents, not by a tag such as `latest` that can be pointed elsewhere. What runs on the server does not change until you change that line.
- The images the build starts from, and every build step on GitHub, are fixed by their contents as well. Dependencies are fixed by `pnpm-lock.yaml` and `go.sum`.
- A deploy to Cloudflare is built from a release tag. The agent builds to the same bytes on every machine, and the build stops unless what it made is what the release signed.
- Images from 0.2.8 on carry a statement, signed by GitHub, of the commit they were built from: `gh attestation verify oci://ghcr.io/mkdms/radar-prism@sha256:<digest> --repo Mkdms/radar-prism`.

This project has had no third-party security audit.
