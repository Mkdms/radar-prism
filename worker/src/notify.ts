/*
 * Alerts leave the panel through channels the admin sets up: a Telegram bot,
 * a webhook, or both. The wording lives here, in the four interface languages.
 */

export type Lang = 'zh' | 'en' | 'ko' | 'ja';
export const LANGS: Lang[] = ['zh', 'en', 'ko', 'ja'];

import type { CveWording } from './cve.ts';

export type Gauge = 'cpu' | 'mem' | 'disk';

interface Wording {
  gauge: Record<Gauge, string>;
  offline: (name: string, minutes: number) => string;
  online: (name: string) => string;
  high: (name: string, gauge: string, percent: number, minutes: number) => string;
  normal: (name: string, gauge: string) => string;
  traffic: (name: string, percent: number, used: string, quota: string) => string;
  expiring: (name: string, days: number, date: string) => string;
  expired: (name: string, date: string) => string;
  /** The panel's own cost on Cloudflare: percent of the daily allowance spoken for, requests used today, the allowance. */
  quota: (percent: number, used: string, limit: string) => string;
  quotaOk: (level: number) => string;
  cve: CveWording;
  test: string;
}

export const WORDING: Record<Lang, Wording> = {
  zh: {
    gauge: { cpu: ' CPU ', mem: '内存', disk: '硬盘' },
    offline: (name, minutes) => `${name} 已离线 ${minutes} 分钟`,
    online: (name) => `${name} 恢复在线`,
    high: (name, gauge, percent, minutes) => `${name} 的${gauge}占用已连续 ${minutes} 分钟高于 ${percent}%`,
    normal: (name, gauge) => `${name} 的${gauge}占用恢复正常`,
    traffic: (name, percent, used, quota) => `${name} 本周期流量已用 ${percent}%（${used} / ${quota}）`,
    expiring: (name, days, date) => `${name} 还有 ${days} 天到期（${date}）`,
    expired: (name, date) => `${name} 今天到期（${date}）`,
    quota: (percent, used, limit) => `Cloudflare 免费额度预警：按现在的速度，一天要用掉 ${percent}%（今天已用 ${used} / ${limit} 次请求）。用完后面板会报错，到 UTC 0 点恢复。可以调大 Agent 的上报间隔，或减少服务器`,
    quotaOk: (level) => `Cloudflare 免费额度：用量已回到 ${level}% 以下`,
    cve: {
      digest: (count) => `新公开的漏洞 ${count} 条`,
      kinds: { exploited: '已被利用', critical: '严重', high: '高危', medium: '中危', low: '低危', unscored: '未评分' },
      exploited: (date) => `漏洞已被实际利用（CISA ${date} 列入）`,
      ransomware: '已知被用于勒索软件攻击',
      action: '处置要求：',
      due: '期限：',
      source: '来源',
      more: (count) => `另有 ${count} 条没有列出，见面板的漏洞页`,
      list: (names) => names.join('、'),
    },
    test: '这是一条来自 Radar Prism 的测试通知',
  },
  en: {
    gauge: { cpu: 'CPU', mem: 'memory', disk: 'disk' },
    offline: (name, minutes) => `${name} has been offline for ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`,
    online: (name) => `${name} is back online`,
    high: (name, gauge, percent, minutes) => `${name}: ${gauge} has been above ${percent}% for ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`,
    normal: (name, gauge) => `${name}: ${gauge} is back to normal`,
    traffic: (name, percent, used, quota) => `${name} has used ${percent}% of this cycle's traffic (${used} of ${quota})`,
    expiring: (name, days, date) => `${name} expires in ${days} ${days === 1 ? 'day' : 'days'} (${date})`,
    expired: (name, date) => `${name} expires today (${date})`,
    quota: (percent, used, limit) => `Cloudflare free allowance: at the current pace the panel uses ${percent}% of it in a day (${used} of ${limit} requests so far today). Past the limit the panel fails until midnight UTC. Lengthen the agents' report interval, or monitor fewer servers`,
    quotaOk: (level) => `Cloudflare free allowance: use is back under ${level}%`,
    cve: {
      digest: (count) => `${count} new ${count === 1 ? 'CVE' : 'CVEs'}`,
      kinds: { exploited: 'Exploited', critical: 'Critical', high: 'High', medium: 'Medium', low: 'Low', unscored: 'Not scored yet' },
      exploited: (date) => `Now known to be exploited (listed by CISA on ${date})`,
      ransomware: 'Known to be used in ransomware campaigns',
      action: 'Required action:',
      due: 'Due:',
      source: 'Source:',
      more: (count) => `${count} more not listed here. See the CVE page of the panel`,
      list: (names) => names.join(', '),
    },
    test: 'This is a test notification from Radar Prism',
  },
  ko: {
    gauge: { cpu: 'CPU', mem: '메모리', disk: '디스크' },
    offline: (name, minutes) => `${name}이(가) ${minutes}분째 오프라인입니다`,
    online: (name) => `${name}이(가) 다시 온라인입니다`,
    high: (name, gauge, percent, minutes) => `${name}: ${gauge} 사용률이 ${minutes}분 동안 ${percent}%를 넘었습니다`,
    normal: (name, gauge) => `${name}: ${gauge} 사용률이 정상으로 돌아왔습니다`,
    traffic: (name, percent, used, quota) => `${name}: 이번 주기 트래픽의 ${percent}%를 사용했습니다 (${used} / ${quota})`,
    expiring: (name, days, date) => `${name}: 만료까지 ${days}일 남았습니다 (${date})`,
    expired: (name, date) => `${name}: 오늘 만료됩니다 (${date})`,
    quota: (percent, used, limit) => `Cloudflare 무료 한도 경고: 지금 속도라면 하루에 ${percent}%를 사용합니다 (오늘 ${used} / ${limit}건 사용). 한도를 넘으면 UTC 0시까지 패널에 오류가 납니다. 에이전트의 보고 간격을 늘리거나 서버 수를 줄이세요`,
    quotaOk: (level) => `Cloudflare 무료 한도: 사용량이 ${level}% 아래로 돌아왔습니다`,
    cve: {
      digest: (count) => `새로 공개된 취약점 ${count}건`,
      kinds: { exploited: '악용 확인', critical: '심각', high: '높음', medium: '중간', low: '낮음', unscored: '점수 없음' },
      exploited: (date) => `실제 악용이 확인된 취약점 (CISA ${date} 등재)`,
      ransomware: '랜섬웨어 공격에 쓰인 것으로 알려짐',
      action: '조치 요구:',
      due: '기한:',
      source: '출처',
      more: (count) => `${count}건은 여기에 싣지 않았습니다. 패널의 취약점 페이지를 확인하세요`,
      list: (names) => names.join(', '),
    },
    test: 'Radar Prism에서 보낸 테스트 알림입니다',
  },
  ja: {
    gauge: { cpu: 'CPU ', mem: 'メモリ', disk: 'ディスク' },
    offline: (name, minutes) => `${name} が ${minutes} 分間オフラインです`,
    online: (name) => `${name} がオンラインに戻りました`,
    high: (name, gauge, percent, minutes) => `${name}：${gauge}使用率が ${minutes} 分間 ${percent}% を超えています`,
    normal: (name, gauge) => `${name}：${gauge}使用率が通常に戻りました`,
    traffic: (name, percent, used, quota) => `${name}：今期のトラフィックを ${percent}% 使用しました（${used} / ${quota}）`,
    expiring: (name, days, date) => `${name}：あと ${days} 日で期限切れです（${date}）`,
    expired: (name, date) => `${name}：本日が期限です（${date}）`,
    quota: (percent, used, limit) => `Cloudflare 無料枠の警告：現在のペースでは 1 日で ${percent}% を使います（本日 ${used} / ${limit} リクエスト）。上限を超えると UTC 0 時までパネルがエラーになります。Agent の送信間隔を長くするか、サーバーを減らしてください`,
    quotaOk: (level) => `Cloudflare 無料枠：使用量が ${level}% 未満に戻りました`,
    cve: {
      digest: (count) => `新しく公開された脆弱性 ${count} 件`,
      kinds: { exploited: '悪用を確認', critical: '緊急', high: '重要', medium: '警告', low: '注意', unscored: '未評価' },
      exploited: (date) => `実際の悪用が確認された脆弱性（CISA が ${date} に登録）`,
      ransomware: 'ランサムウェア攻撃での使用が知られています',
      action: '求められる対応：',
      due: '期限：',
      source: '出典',
      more: (count) => `ほか ${count} 件は省略しました。パネルの脆弱性ページをご覧ください`,
      list: (names) => names.join('、'),
    },
    test: 'Radar Prism からのテスト通知です',
  },
};

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];

export function bytesText(n: number): string {
  let v = Math.max(0, n);
  let i = 0;
  while (v >= 1024 && i < UNITS.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(i === 0 || v >= 100 ? 0 : v >= 10 ? 1 : 2)} ${UNITS[i]}`;
}

/** A webhook must be HTTPS. Plain HTTP is only allowed to this machine, for development. */
export function webhookUrl(v: unknown): string | null {
  if (typeof v !== 'string' || v.length > 500) return null;
  let url: URL;
  try {
    url = new URL(v);
  } catch {
    return null;
  }
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) return null;
  if (url.username || url.password) return null;
  return url.toString();
}

export interface Delivery {
  channel: 'telegram' | 'webhook';
  ok: boolean;
  /** HTTP status, or a short reason when the request itself failed. */
  detail: string;
}

async function post(channel: Delivery['channel'], url: string, body: unknown): Promise<Delivery> {
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(8000),
    });
    return { channel, ok: res.ok, detail: String(res.status) };
  } catch (e) {
    return { channel, ok: false, detail: e instanceof Error ? e.name : 'error' };
  }
}

export function sendTelegram(token: string, chat: string, text: string): Promise<Delivery> {
  return post('telegram', `https://api.telegram.org/bot${token}/sendMessage`, { chat_id: chat, text, disable_web_page_preview: true });
}

/** A webhook gets the message and what it is about. Some kinds carry more, such as the CVEs a digest lists. */
export function sendWebhook(url: string, text: string, kind: string, server: string | null, more: Record<string, unknown> = {}): Promise<Delivery> {
  return post('webhook', url, { text, kind, server, at: Math.floor(Date.now() / 1000), ...more });
}
