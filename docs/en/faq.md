# FAQ

[← Back to the README](../../README.en.md)

- [Questions](#questions)
- [Resource use](#resource-use)
- [How a server's region is found](#how-a-servers-region-is-found)

## Questions

**I did not write down the setup key.**
On Cloudflare, `pnpm cf:deploy --new-setup-key` makes another. On your own server, `docker compose exec panel setup-key` shows it again at any time. Once setup is done the key opens nothing and need not be kept.

**A server has the agent installed but stays offline on the panel.**
On that server, look at `systemctl status prism-agent` and `journalctl -u prism-agent -n 50`. The usual causes: a mistyped token (replace it from the panel, then run the install command the panel gives on the server again and paste the new one when asked); a panel address that is not `https://`; or a panel reached through Cloudflare with a protection that shows a challenge page (Under Attack mode, challenge rules), which the agent, not being a browser, cannot pass.

**Updating an agent asks for a token, and I do not have one.**
Press Enter. The question reads `This machine already has an agent token. Press Enter to keep it, or paste a new one...`: the server has a token stored, and Enter keeps it. A token is shown once, when the server is added, and cannot be read from the panel afterwards, nor does it need to be. Only after replacing the token in the panel is there a new one to paste here.

**The install lines say `openssl: command not found`, or `Verification Failure`.**
The first means the system has no openssl command: install it (`apt install openssl` or `dnf install openssl`) and run the lines again. The second means the signature did not check, and the installer was not run: what was downloaded is not the file the release key signed. The usual cause is a challenge or sign-in page in front of the panel (a Cloudflare challenge, Access), so that what came down is a web page. It can also be that the key in the lines is not the one the panel signs with now, for instance after the panel was deployed again from a build signed with a key of your own: copy the lines from the panel again. If neither is the case, do not work around the check.

**The region is wrong.**
Pick the country by hand on the server's page, under Edit. The lookup does not override a region picked by hand.

**I lost my authenticator, or forgot the password.**
Without the authenticator, sign in with one of the recovery codes given at setup in place of the code, then set up a new authenticator under Settings → Account. There is currently no way to recover a forgotten password.

**How many servers can one panel take?**
Cloudflare's free plan is bound by a daily request allowance: about 40 servers at one report every 2 seconds, about 100 at every 5. The panel shows the use and warns before it runs out. Your own server has no such limit; 30 servers were tested, more were not.

**Windows, macOS, or Linux without systemd?**
The install script supports Linux with systemd only. The agent itself can be run by hand elsewhere, but that is outside what is tested.

**Why no automatic updates?**
Automatic updates would mean someone can make every server run a new program at the same moment. The panel only says that a newer version exists; when to update is up to you, and the server checks the signature first.

## Resource use

Measured, by the methods listed under the table.

| What | Memory | CPU | Disk |
|---|---|---|---|
| Agent | 12.4 MB | 0.07% of one core | A program of about 7.5 MB; writes nothing while running |
| Panel container, idle | 17 MB | Next to none | An image of about 100 MB |
| Panel container, 30 servers | About 68 MB | Under 1% of one core | See below |
| Caddy container, idle | 14 MB | Next to none | An image of about 25 MB |

- Agent: a Debian 12 container, reporting every 2 seconds, run for 300 seconds.
- Panel: 30 real agents reporting every 2 seconds with one dashboard open, run for 40 minutes. Memory rose from 49 MB to 68 MB over the first 10 minutes and then held between 66 and 70 MB. Longer runs, of days or more, were not tested.
- The database's size is an estimate from the length of one record, not a measurement over the full retention period: about 5 MB per server once full (3 days of minutes, 400 days of hours).
- The agent's traffic is an estimate too: about 460 bytes a report with encryption and TCP overhead, so about 0.6 GB a month upstream at one report every 2 seconds.

## How a server's region is found

A region is a country. It is shown in front of the server's name and gives the server its point on the map. A region picked by hand always wins. Without one, it is found automatically, from a source that depends on how the panel is deployed:

| How the panel is deployed | Where the region comes from | Precision |
|---|---|---|
| Cloudflare (option 1) | The location Cloudflare gives with each connection | City |
| Your own server, through a Cloudflare Tunnel or Cloudflare's proxy | The country Cloudflare writes in a request header | Country |
| Your own server, otherwise | A table of address ranges built into the image, looked up by the address the agent connects from | Country |

In none of these does the panel send an agent's address to a third party. The panel does note the address each server last connected from and shows it on that server's page, to the admin only. The agent reports no address of its own, so this is the one the panel sees: for a server that goes out through NAT or a proxy, the address it goes out from.

The built-in table is `geo-whois-asn-country` from [ip-location-db](https://github.com/sapics/ip-location-db), compiled from the regional internet registries' public records and released under CC0. Packed, it is about 4 MB. Its edition is fixed with the image and it never updates itself over the network. Data of this kind is wrong for some data centres: of 17 data-centre addresses checked, it placed 15 correctly. When a region is wrong, pick the country by hand on the server's page under Edit; after that the lookup no longer overrides it. Addresses on private networks are not looked up.
