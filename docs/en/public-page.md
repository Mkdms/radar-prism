# The public page

[← Back to the README](../../README.en.md)

To let others see how the servers are doing without signing in, turn it on under **Settings → Site → Public page**. It is the panel's own pages, read-only, and off by default.

**Where it is**, one of three:

| Choice | What happens |
|---|---|
| Nowhere | There is no public page |
| At `/status` | Visitors open `https://your-domain/status`; the panel itself still asks for a sign-in |
| As the front page | The panel's address opens the public page, with sign-in at the top right; `/status` opens it too |

**What it shows**. Always, once it is on: each server's name and category, whether it is online, its country and the name of its system, CPU, memory and disk as percentages, network speed, disk read and write speed, packets, load and uptime. The rest is ticked item by item, and each item says what it tells others:

| Tick | Adds |
|---|---|
| Sizes | Cores, and how much memory and disk each server has and uses |
| System details | System version, kernel version, processor model, kind of virtual machine, counts of processes and connections |
| Traffic used | What each server moved in the last 24 hours, 30 days, this month and since it started, and the totals |
| Plans | Traffic allowance, what is used and left, and the renewal date |
| IP address, masked | The first half of the address each server connects from, like `203.0.*.*` or `2001:db8:*` |
| Server pages | A page for each server with up to 30 days of CPU, memory and bandwidth |
| Node map (page) | Which countries the servers are in |
| Wall (page) | The rotating display for a big screen |

**Never shown, whatever is ticked**: a whole IP address, a token, the agent's version, the note on a plan and its term, the city or a place set by hand (visitors see the country), and anything of the panel's settings.

- What is not ticked is not hidden on the page: the panel does not send it to visitors at all.
- Visitors have nothing to add, edit or delete with, and the requests that do those need a session anyway.
- To see what visitors see, sign in and open `/status`.
- When a change is saved, visitors already watching are given the new set at once.
- With server pages on, the bandwidth chart shows how much traffic there is, with or without "Traffic used".
- At most 64 visitors at once. On Cloudflare, visitors count against the daily request allowance too.
