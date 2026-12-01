# The CVE page

[← Back to the README](../../README.en.md)

The CVEs page gathers vulnerabilities as they are published. It is off by default: open it, tick the sources and turn it on.

| Source | What it gives | License |
|---|---|---|
| [Cloudflare Radar](https://radar.cloudflare.com/zero-wire/cves) | The 100 newest CVEs, with a title and a score | CC BY-NC 4.0: credit required, no commercial use |
| [NVD](https://nvd.nist.gov/) | Every CVE, scores given later, and the details of each | Public domain |
| [CISA KEV](https://www.cisa.gov/known-exploited-vulnerabilities-catalog) | Vulnerabilities known to be exploited, with what CISA asks to be done | Public domain |

- **The list**: one entry per CVE, naming the sources it came from. Filter by severity, by being exploited, by source; search ids and text; in pages. CVEs are kept 60 days, exploited ones a year.
- **Batches**: an audit often ends in seven or eight CVEs for one product, published in the same minute. CVEs published within 30 minutes of each other whose titles name the same product are folded into one row: the product, how many, how many of each severity, and the highest score among them. It opens in place to the entries. The name is read from the titles, so CVEs whose titles do not name the product are left as they are.
- **A CVE's page**: affected products and versions, every score with its vector, weaknesses, references. These come from the NVD, asked when the page is opened.
- **Messages**: one at once for a CVE newly listed as exploited; for the rest a digest once an hour, grouped by severity, each entry with its sources and a link. A CVE with no score waits up to a day for one. Which kinds are sent is yours to pick.
- **Limits**: the panel does not know what software your servers run, so it cannot say which of them a CVE affects. For commercial use, leave Cloudflare Radar unticked.
- **On Cloudflare's free plan**: about 100 requests and about 10,000 database rows written a day (the plan allows 100,000 of each), and reads within the 5 million rows a day it allows. These are estimates from the code, not measured on a real account.

The sources are read every 15 minutes (Radar), 30 minutes (NVD) and 2 hours (CISA). Nothing of yours is sent to them. A webhook receives the CVEs as data as well as text, under `cves`, with `kind` set to `cve` or `cve_exploited`. How batches are told, and how that was checked against real CVEs, is in [docs/cve.md](../cve.md) (in Chinese).
