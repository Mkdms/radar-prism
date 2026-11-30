import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  CVE_DEFAULTS,
  FEEDS,
  HOLD_UNSCORED,
  SOURCE_BIT,
  digestMessages,
  exploitedMessage,
  feedsFrom,
  fold,
  forWebhook,
  headline,
  kindOf,
  mergeCveSettings,
  parseKev,
  parseNvd,
  parseNvdDetail,
  parseRadar,
  ripe,
  sourcesOf,
} from '../src/cve.ts';
import { WORDING } from '../src/notify.ts';

const NOW = Date.UTC(2026, 10, 30, 12) / 1000;

// Each source's answer, cut down from a real one.
const radarFeed = {
  version: 'https://jsonfeed.org/version/1.1',
  items: [
    {
      id: 'https://radar.cloudflare.com/zero-wire/cves/CVE-2026-138391',
      url: 'https://radar.cloudflare.com/zero-wire/cves/CVE-2026-138391',
      title: 'CVE-2026-138391: D-Link DI-8100 jhttpd httpd_do_recv heap-based overflow',
      summary: 'A vulnerability has been found in D-Link DI-8100 16.07.26A1. The attack may be initiated remotely.',
      date_published: '2026-11-30T06:00:47.236Z',
      tags: ['Critical'],
      _cve: { about: 'https://radar.cloudflare.com/zero-wire/cves/feed/schema.json', id: 'CVE-2026-138391', severity: 'CRITICAL', score: 10, cvss_version: '4.0' },
    },
    { id: 'x', title: 'CVE-2026-120362', summary: 'Not scored by anyone yet.', date_published: '2026-11-30T05:00:00.000Z', tags: [], _cve: { id: 'CVE-2026-120362' } },
    { id: 'y', title: 'CVE-2026-120705: GeoServer eval injection', date_published: '2026-11-20T05:00:00.000Z', _cve: { id: 'CVE-2026-120705', severity: 'HIGH', score: 8.8, cvss_version: '3.1', kev_added: '2026-11-27' } },
    { id: 'z', title: 'A harmless one', date_published: '2026-11-30T05:00:00.000Z', _cve: { id: 'CVE-2026-100001', severity: 'NONE', score: 0, cvss_version: '3.1' } },
    { id: 'bad', title: 'not a CVE', _cve: { id: 'GHSA-xxxx' } },
    { id: 'worse' },
  ],
};

const nvdPage = {
  resultsPerPage: 5,
  startIndex: 0,
  totalResults: 5,
  vulnerabilities: [
    {
      cve: {
        id: 'CVE-2026-138391',
        published: '2026-11-30T06:15:09.123',
        vulnStatus: 'Received',
        descriptions: [
          { lang: 'es', value: 'Se ha encontrado una vulnerabilidad.' },
          { lang: 'en', value: 'A vulnerability has been found in D-Link DI-8100 16.07.26A1. Affected is the function httpd_do_recv.\n\nThe attack may be initiated remotely.' },
        ],
        metrics: {
          cvssMetricV31: [{ type: 'Primary', cvssData: { version: '3.1', baseScore: 9.8, baseSeverity: 'CRITICAL' } }],
          cvssMetricV40: [
            { type: 'Secondary', cvssData: { version: '4.0', baseScore: 9.3, baseSeverity: 'CRITICAL' } },
            { type: 'Primary', cvssData: { version: '4.0', baseScore: 10, baseSeverity: 'CRITICAL' } },
          ],
        },
      },
    },
    { cve: { id: 'CVE-2026-120362', published: '2026-11-30T05:00:00.000', vulnStatus: 'Awaiting Analysis', descriptions: [{ lang: 'en', value: 'Short.' }], metrics: {} } },
    { cve: { id: 'CVE-2019-0001', published: '2019-01-15T10:00:00.000', vulnStatus: 'Modified', descriptions: [{ lang: 'en', value: 'An old one, scored the old way.' }], metrics: { cvssMetricV2: [{ type: 'Primary', baseSeverity: 'HIGH', cvssData: { version: '2.0', baseScore: 7.5 } }] } } },
    { cve: { id: 'CVE-2026-111111', published: '2026-11-29T05:00:00.000', vulnStatus: 'Rejected', descriptions: [{ lang: 'en', value: 'Rejected reason: not a vulnerability.' }] } },
    {
      cve: {
        id: 'CVE-2026-120705',
        published: '2026-11-20T05:00:00.000',
        vulnStatus: 'Analyzed',
        descriptions: [{ lang: 'en', value: 'GeoServer allows evaluation of property names as code.' }],
        metrics: { cvssMetricV31: [{ type: 'Primary', cvssData: { version: '3.1', baseScore: 9.8, baseSeverity: 'CRITICAL' } }] },
        cisaExploitAdd: '2026-11-27',
        cisaVulnerabilityName: 'OSGeo GeoServer Eval Injection Vulnerability',
      },
    },
    { cve: { id: 'nonsense' } },
  ],
};

const kevCatalogue = {
  title: 'CISA Catalog of Known Exploited Vulnerabilities',
  count: 2,
  vulnerabilities: [
    {
      cveID: 'CVE-2026-120705',
      vendorProject: 'OSGeo',
      product: 'GeoServer',
      vulnerabilityName: 'OSGeo GeoServer Eval Injection Vulnerability',
      dateAdded: '2026-11-27',
      shortDescription: 'GeoServer contains an eval injection vulnerability.',
      requiredAction: 'Apply mitigations per vendor instructions.',
      dueDate: '2026-12-18',
      knownRansomwareCampaignUse: 'Known',
    },
    { cveID: 'CVE-2021-0002', vendorProject: 'Acme', product: 'Router', vulnerabilityName: 'Acme Router Command Injection', dateAdded: '2021-11-03', shortDescription: 'Old.', requiredAction: 'Update.', dueDate: '2021-11-17', knownRansomwareCampaignUse: 'Unknown' },
    { cveID: 'not-a-cve', dateAdded: '2026-11-27' },
    { cveID: 'CVE-2026-1', dateAdded: '2026-11-27' },
  ],
};

test("Radar's feed is read from the part of each item made for programs", () => {
  const found = parseRadar(radarFeed);
  assert.equal(found.length, 4);
  assert.deepEqual(found[0], {
    id: 'CVE-2026-138391',
    source: 'radar',
    severity: 'critical',
    score: 10,
    cvss: '4.0',
    published: Date.UTC(2026, 10, 30, 6, 0, 47) / 1000,
    title: 'D-Link DI-8100 jhttpd httpd_do_recv heap-based overflow',
    summary: 'A vulnerability has been found in D-Link DI-8100 16.07.26A1. The attack may be initiated remotely.',
  });
  // Not scored: no severity at all, and a title that is only the id is no title.
  assert.equal(found[1].severity, undefined);
  assert.equal(found[1].score, undefined);
  assert.equal(found[1].title, undefined);
  assert.equal(found[2].exploited, Date.UTC(2026, 10, 27) / 1000);
  // A score of 0 is filed with the low ones.
  assert.equal(found[3].severity, 'low');
  assert.equal(found[3].score, 0);
  assert.throws(() => parseRadar({ nothing: true }));
  assert.throws(() => parseRadar('<rss/>'));
});

test("the NVD's answer gives the newest kind of score, and its own analysis before a vendor's", () => {
  const { found, total, start, count } = parseNvd(nvdPage);
  assert.deepEqual([total, start, count], [5, 0, 6]);
  assert.equal(found.length, 5);
  const [first, unscored, old, rejected, exploited] = found;
  assert.equal(first.score, 10);
  assert.equal(first.cvss, '4.0');
  assert.equal(first.severity, 'critical');
  // Its times are UTC, though it does not say so.
  assert.equal(first.published, Date.UTC(2026, 10, 30, 6, 15, 9) / 1000);
  // The English description, on one line, and a title cut from it.
  assert.equal(first.summary, 'A vulnerability has been found in D-Link DI-8100 16.07.26A1. Affected is the function httpd_do_recv. The attack may be initiated remotely.');
  assert.equal(first.title, 'A vulnerability has been found in D-Link DI-8100 16.07.26A1.');
  assert.equal(unscored.severity, undefined);
  assert.deepEqual([old.severity, old.score, old.cvss], ['high', 7.5, '2.0']);
  assert.equal(rejected.rejected, true);
  assert.equal(exploited.exploited, Date.UTC(2026, 10, 27) / 1000);
  assert.equal(exploited.title, 'OSGeo GeoServer Eval Injection Vulnerability');
  assert.throws(() => parseNvd({ message: 'rate limited' }));
});

test('the score that stands for a CVE is a primary one before a secondary, whatever their versions', () => {
  const metrics = {
    cvssMetricV40: [{ source: 'cna@vuldb.com', type: 'Secondary', cvssData: { version: '4.0', baseScore: 1.9, baseSeverity: 'LOW', vectorString: 'CVSS:4.0/AV:L' } }],
    cvssMetricV31: [{ source: 'cna@vuldb.com', type: 'Primary', cvssData: { version: '3.1', baseScore: 3.3, baseSeverity: 'LOW', vectorString: 'CVSS:3.1/AV:L/AC:L/PR:L/UI:N/S:U/C:L/I:N/A:N' } }],
    cvssMetricV2: [{ source: 'cna@vuldb.com', type: 'Secondary', baseSeverity: 'LOW', cvssData: { version: '2.0', baseScore: 1.7, vectorString: 'AV:L/AC:L/Au:S/C:P/I:N/A:N' } }],
  };
  const page = { vulnerabilities: [{ cve: { id: 'CVE-2026-138387', published: '2026-11-30T05:18:06.953', metrics } }] };
  const [found] = parseNvd(page).found;
  assert.deepEqual([found.score, found.cvss, found.severity], [3.3, '3.1', 'low']);
  assert.deepEqual(parseNvdDetail(page, 'CVE-2026-138387').scores.map((s) => [s.version, s.score, s.primary]), [['3.1', 3.3, true], ['4.0', 1.9, false], ['2.0', 1.7, false]]);
});

test("a CVE's own page gets who is affected, every score, the weaknesses and the references", () => {
  const cve = {
    id: 'CVE-2026-138387',
    sourceIdentifier: 'cna@vuldb.com',
    published: '2026-11-30T05:18:06.953',
    lastModified: '2026-11-30T05:18:07.393',
    vulnStatus: 'Deferred',
    descriptions: [{ lang: 'en', value: 'A weakness has been identified in log-viewer up to 0.5.0.\nThe attack can only be executed locally.' }],
    affected: [
      {
        source: 'cna@vuldb.com',
        affectedData: [
          {
            vendor: 'example-dev',
            product: 'log-viewer',
            versions: [
              { version: '0.1', status: 'affected' },
              { version: '0.5.0', status: 'affected' },
              { version: '0.6', status: 'unaffected' },
              { version: '1.0', lessThan: '1.4', status: 'affected' },
              { version: '0', lessThanOrEqual: '0.0.9', status: 'affected' },
            ],
          },
          { vendor: 'someone', product: '' },
        ],
      },
    ],
    metrics: { cvssMetricV31: [{ source: 'cna@vuldb.com', type: 'Primary', cvssData: { version: '3.1', baseScore: 3.3, baseSeverity: 'LOW', vectorString: 'CVSS:3.1/AV:L/AC:L/PR:L/UI:N/S:U/C:L/I:N/A:N' } }] },
    weaknesses: [{ source: 'cna@vuldb.com', type: 'Primary', description: [{ lang: 'en', value: 'CWE-287' }, { lang: 'en', value: 'CWE-306' }, { lang: 'en', value: 'CWE-287' }, { lang: 'en', value: 'NVD-CWE-noinfo' }] }],
    references: [
      { url: 'https://github.com/example-dev/log-viewer/issues/253', source: 'cna@vuldb.com', tags: ['Issue Tracking', 'Exploit'] },
      { url: 'https://github.com/example-dev/log-viewer/issues/253' },
      { url: 'javascript:alert(1)' },
      { url: 'https://vuldb.com/vuln/445190' },
      { url: 7 },
    ],
  };
  const detail = parseNvdDetail({ vulnerabilities: [{ cve: { id: 'CVE-2026-000001' } }, { cve }] }, 'CVE-2026-138387');
  assert.deepEqual(detail, {
    status: 'Deferred',
    assigner: 'cna@vuldb.com',
    published: Date.UTC(2026, 10, 30, 5, 18, 6) / 1000,
    modified: Date.UTC(2026, 10, 30, 5, 18, 7) / 1000,
    description: 'A weakness has been identified in log-viewer up to 0.5.0. The attack can only be executed locally.',
    scores: [{ version: '3.1', score: 3.3, severity: 'low', vector: 'CVSS:3.1/AV:L/AC:L/PR:L/UI:N/S:U/C:L/I:N/A:N', source: 'cna@vuldb.com', primary: true }],
    weaknesses: ['CWE-287', 'CWE-306'],
    affected: [{ vendor: 'example-dev', product: 'log-viewer', versions: ['0.1', '0.5.0', '1.0 – < 1.4', '≤ 0.0.9'], more: 0 }],
    references: [
      { url: 'https://github.com/example-dev/log-viewer/issues/253', tags: ['Issue Tracking', 'Exploit'] },
      { url: 'https://vuldb.com/vuln/445190', tags: [] },
    ],
  });
  // A CVE the NVD does not know, and an answer that is not the NVD's.
  assert.equal(parseNvdDetail({ vulnerabilities: [] }, 'CVE-2026-138387'), null);
  assert.throws(() => parseNvdDetail({ error: 'nope' }, 'CVE-2026-138387'));
});

test("when the publisher lists no products, the NVD's own list is used, and a long list of versions is cut", () => {
  const match = (criteria, bounds = {}) => ({ vulnerable: true, criteria, ...bounds });
  const cve = {
    id: 'CVE-2026-222222',
    configurations: [
      {
        nodes: [
          {
            cpeMatch: [
              match('cpe:2.3:a:acme:mail_server:*:*:*:*:*:*:*:*', { versionStartIncluding: '2.0', versionEndExcluding: '2.4.1' }),
              match('cpe:2.3:a:acme:mail_server:1.9.3:*:*:*:*:*:*:*'),
              match('cpe:2.3:a:acme:mail_server:*:*:*:*:*:*:*:*', { versionEndIncluding: '1.8' }),
              { vulnerable: false, criteria: 'cpe:2.3:o:linux:linux_kernel:-:*:*:*:*:*:*:*' },
              ...Array.from({ length: 20 }, (_, i) => match(`cpe:2.3:a:other:tool:3.${i}:*:*:*:*:*:*:*`)),
            ],
          },
        ],
      },
    ],
  };
  const { affected } = parseNvdDetail({ vulnerabilities: [{ cve }] }, 'CVE-2026-222222');
  assert.deepEqual(affected[0], { vendor: 'acme', product: 'mail server', versions: ['≥ 2.0, < 2.4.1', '1.9.3', '≤ 1.8'], more: 0 });
  assert.equal(affected.length, 2);
  assert.deepEqual([affected[1].product, affected[1].versions.length, affected[1].more], ['tool', 12, 8]);
});

test('a title cut from a description is its first sentence, and not too long', () => {
  assert.equal(headline('Buffer overflow in foo before 1.2.3 allows remote code execution. More follows.'), 'Buffer overflow in foo before 1.2.3 allows remote code execution.');
  assert.equal(headline('Short.'), 'Short.');
  const long = headline('A ' + 'very '.repeat(40) + 'long sentence without an end');
  assert.ok(long.length <= 110 && long.endsWith('…'), long);
  // A version number is not the end of a sentence.
  assert.equal(headline('Foo 1.2 before 1.2.9 mishandles input. Second.'), 'Foo 1.2 before 1.2.9 mishandles input.');
});

test("CISA's catalogue gives what it asks to be done, and by when", () => {
  const found = parseKev(kevCatalogue);
  assert.equal(found.length, 2);
  assert.deepEqual(found[0], {
    id: 'CVE-2026-120705',
    source: 'kev',
    exploited: Date.UTC(2026, 10, 27) / 1000,
    kev: { vendor: 'OSGeo', product: 'GeoServer', action: 'Apply mitigations per vendor instructions.', due: '2026-12-18', ransomware: true },
    title: 'OSGeo GeoServer Eval Injection Vulnerability',
    summary: 'GeoServer contains an eval injection vulnerability.',
  });
  assert.equal(found[1].kev.ransomware, false);
  assert.throws(() => parseKev([]));
});

test('accounts of one CVE fold into one record that remembers who said what', () => {
  const radar = parseRadar(radarFeed)[2];
  const nvd = parseNvd(nvdPage).found[4];
  const kev = parseKev(kevCatalogue)[0];

  let { cve, changed, exploitedNow } = fold(null, nvd, NOW);
  assert.equal(changed, true);
  assert.equal(exploitedNow, true);
  assert.equal(cve.seen, NOW);
  assert.deepEqual(sourcesOf(cve.sources), ['nvd']);
  assert.equal(cve.title, 'OSGeo GeoServer Eval Injection Vulnerability');
  assert.equal(cve.score, 9.8);

  // The same account again changes nothing.
  ({ changed, exploitedNow } = fold(cve, nvd, NOW + 60));
  assert.equal(changed, false);
  assert.equal(exploitedNow, false);

  // The CVE record's own title, which Radar carries, is the best one. The latest score stands.
  ({ cve, changed, exploitedNow } = fold(cve, radar, NOW + 60));
  assert.equal(changed, true);
  assert.equal(exploitedNow, false);
  assert.equal(cve.title, 'GeoServer eval injection');
  assert.equal(cve.score, 8.8);
  assert.equal(cve.seen, NOW);
  assert.deepEqual(sourcesOf(cve.sources), ['radar', 'nvd']);

  // CISA adds what to do about it, but its shorter title and description replace nothing.
  ({ cve } = fold(cve, kev, NOW + 120));
  assert.deepEqual(sourcesOf(cve.sources), ['radar', 'nvd', 'kev']);
  assert.equal(cve.title, 'GeoServer eval injection');
  assert.equal(cve.summary, 'GeoServer allows evaluation of property names as code.');
  assert.equal(cve.kev.due, '2026-12-18');
  assert.equal(cve.sources, SOURCE_BIT.radar | SOURCE_BIT.nvd | SOURCE_BIT.kev);
});

test('a CVE first known only from the catalogue takes its date from there, until its own is known', () => {
  const kev = parseKev(kevCatalogue)[0];
  let { cve } = fold(null, kev, NOW);
  assert.equal(cve.published, kev.exploited);
  assert.equal(cve.severity, '');
  assert.equal(cve.score, null);
  ({ cve } = fold(cve, parseNvd(nvdPage).found[4], NOW));
  assert.equal(cve.published, Date.UTC(2026, 10, 20, 5) / 1000);
  // The fuller description replaces CISA's line.
  assert.equal(cve.summary, 'GeoServer allows evaluation of property names as code.');
});

test('a score that arrives later fills in a CVE that had none, and never the other way', () => {
  const [, unscored] = parseRadar(radarFeed);
  let { cve } = fold(null, unscored, NOW);
  assert.equal(kindOf(cve), 'unscored');
  ({ cve } = fold(cve, { id: cve.id, source: 'nvd', severity: 'high', score: 7.5, cvss: '3.1' }, NOW + 3600));
  assert.equal(kindOf(cve), 'high');
  // A source that has no score to give leaves the one that is there.
  ({ cve } = fold(cve, unscored, NOW + 7200));
  assert.equal(cve.score, 7.5);
});

test('an exploited CVE is filed as exploited, whatever its score', () => {
  assert.equal(kindOf({ exploited: NOW, severity: 'low' }), 'exploited');
  assert.equal(kindOf({ exploited: 0, severity: 'critical' }), 'critical');
  assert.equal(kindOf({ exploited: 0, severity: '' }), 'unscored');
});

test('a CVE nobody has scored waits a day for a score before it is told as not scored', () => {
  const base = { told: 0, severity: '', exploited: 0, seen: NOW };
  assert.equal(ripe(base, NOW + 3600), false);
  assert.equal(ripe(base, NOW + HOLD_UNSCORED), true);
  assert.equal(ripe({ ...base, severity: 'medium' }, NOW), true);
  assert.equal(ripe({ ...base, exploited: NOW }, NOW), true);
  // Once told, never again.
  assert.equal(ripe({ ...base, severity: 'critical', told: 1 }, NOW), false);
});

const record = (id, over = {}) => ({ id, published: NOW, seen: NOW, title: `Something wrong in product ${id}`, titleRank: 3, summary: '', severity: 'high', score: 7.5, cvss: '3.1', exploited: 0, kev: null, sources: 3, told: 0, ...over });

test('the digest lists new CVEs under their severity, worst first, each with its sources and a link', () => {
  const cves = [
    record('CVE-2026-0003', { severity: 'low', score: 2.1, cvss: '4.0', sources: SOURCE_BIT.nvd }),
    record('CVE-2026-0001', { severity: 'critical', score: 9.8 }),
    record('CVE-2026-0004', { severity: '', score: null, cvss: '', sources: SOURCE_BIT.radar }),
    record('CVE-2026-0002'),
    record('CVE-2026-0005', { severity: 'critical', score: 10, cvss: '4.0', sources: 7 }),
  ];
  const [text, ...rest] = digestMessages(WORDING.en.cve, cves);
  assert.equal(rest.length, 0);
  assert.ok(text.startsWith('5 new CVEs\n\nCritical · 2\n'), text);
  const order = ['Critical · 2', 'CVE-2026-0001', 'CVE-2026-0005', 'High · 1', 'CVE-2026-0002', 'Low · 1', 'CVE-2026-0003', 'Not scored yet · 1', 'CVE-2026-0004'].map((s) => text.indexOf(s));
  assert.ok(order.every((at, i) => at >= 0 && (i === 0 || at > order[i - 1])), text);
  assert.ok(text.includes('CVE-2026-0001  9.8 (CVSS 3.1)  Something wrong in product CVE-2026-0001\nSource: Cloudflare Radar, NVD  https://radar.cloudflare.com/zero-wire/cves/CVE-2026-0001'), text);
  assert.ok(text.includes('Source: NVD  https://nvd.nist.gov/vuln/detail/CVE-2026-0003'), text);
  assert.ok(text.includes('Source: Cloudflare Radar, NVD, CISA KEV'), text);
  // A CVE with no score says nothing where the score would be.
  assert.ok(text.includes('\nCVE-2026-0004  Something wrong'), text);

  const zh = digestMessages(WORDING.zh.cve, cves)[0];
  assert.ok(zh.startsWith('新公开的漏洞 5 条\n\n严重 · 2\n') && zh.includes('来源 Cloudflare Radar、NVD、CISA KEV'), zh);
  for (const lang of ['ko', 'ja']) assert.ok(digestMessages(WORDING[lang].cve, cves)[0].includes('CVE-2026-0005  10.0 (CVSS 4.0)'));
});

test('a long digest is cut into messages Telegram will take, and past a few of those the rest are counted', () => {
  const many = Array.from({ length: 120 }, (_, i) => record(`CVE-2026-${String(1000 + i)}`, { severity: i < 40 ? 'critical' : 'medium', score: i < 40 ? 9.1 : 5.5 }));
  const parts = digestMessages(WORDING.en.cve, many);
  assert.equal(parts.length, 3);
  assert.ok(parts.every((p) => p.length <= 4096), String(parts.map((p) => p.length)));
  assert.ok(parts.every((p) => p.startsWith('120 new CVEs')));
  // A heading carried over to the next message is repeated there, without its count.
  assert.ok(/^120 new CVEs\n\n(Critical|Medium)\nCVE-/.test(parts[1]), parts[1].slice(0, 80));
  const listed = parts.join('\n').match(/^CVE-2026-\d+ /gm).length;
  assert.ok(listed > 30 && listed < 120, String(listed));
  assert.ok(parts[2].endsWith(`${120 - listed} more not listed here. See the CVE page of the panel`), parts[2].slice(-90));
  // Everything fits when it is allowed more messages.
  assert.ok(!digestMessages(WORDING.en.cve, many, 10).join('').includes('more not listed'));
});

test('a newly exploited CVE gets a message of its own, with what CISA asks', () => {
  let { cve } = fold(null, parseKev(kevCatalogue)[0], NOW);
  ({ cve } = fold(cve, parseNvd(nvdPage).found[4], NOW));
  const text = exploitedMessage(WORDING.en.cve, cve);
  assert.deepEqual(text.split('\n'), [
    'Now known to be exploited (listed by CISA on 2026-11-27)',
    'CVE-2026-120705  9.8 (CVSS 3.1)  OSGeo GeoServer Eval Injection Vulnerability',
    'Known to be used in ransomware campaigns',
    'Required action: Apply mitigations per vendor instructions.',
    'Due: 2026-12-18',
    'Source: NVD, CISA KEV  https://www.cisa.gov/known-exploited-vulnerabilities-catalog?search_api_fulltext=CVE-2026-120705',
  ]);
  assert.ok(exploitedMessage(WORDING.zh.cve, cve).startsWith('漏洞已被实际利用（CISA 2026-11-27 列入）\nCVE-2026-120705'));
  assert.deepEqual(forWebhook(cve), {
    id: 'CVE-2026-120705',
    title: 'OSGeo GeoServer Eval Injection Vulnerability',
    severity: 'critical',
    score: 9.8,
    cvss: '3.1',
    published: Date.UTC(2026, 10, 20, 5) / 1000,
    exploited: Date.UTC(2026, 10, 27) / 1000,
    sources: ['nvd', 'kev'],
    url: 'https://nvd.nist.gov/vuln/detail/CVE-2026-120705',
  });
});

test('the CVE page is off until turned on, and its settings take only what they know', () => {
  assert.equal(CVE_DEFAULTS.on, false);
  assert.deepEqual(mergeCveSettings(CVE_DEFAULTS, { on: true }), { ...CVE_DEFAULTS, on: true });
  // Lists come back in the panel's own order, whatever order they were sent in.
  assert.deepEqual(mergeCveSettings(CVE_DEFAULTS, { sources: ['kev', 'radar'], push: ['high', 'exploited'] }), { on: false, sources: ['radar', 'kev'], push: ['exploited', 'high'] });
  assert.deepEqual(mergeCveSettings(CVE_DEFAULTS, { push: [] }).push, []);
  assert.throws(() => mergeCveSettings(CVE_DEFAULTS, { sources: ['radar', 'elsewhere'] }), /cve\.sources/);
  assert.throws(() => mergeCveSettings(CVE_DEFAULTS, { push: 'all' }), /cve\.push/);
  assert.throws(() => mergeCveSettings(CVE_DEFAULTS, { on: 'yes' }));
  assert.throws(() => mergeCveSettings(CVE_DEFAULTS, { on: true, sources: [] }), /at least one source/);
  assert.throws(() => mergeCveSettings(CVE_DEFAULTS, null));
  // The stored defaults are not changed by a merge.
  assert.equal(CVE_DEFAULTS.sources.length, 3);
});

test('the sources are read from their public addresses unless others are given', () => {
  assert.deepEqual(feedsFrom(undefined), FEEDS);
  assert.deepEqual(feedsFrom('not json'), FEEDS);
  assert.deepEqual(feedsFrom('{"nvd":"http://127.0.0.1:9/nvd","kev":"ftp://nope","other":"https://x"}'), { ...FEEDS, nvd: 'http://127.0.0.1:9/nvd' });
});
