import type { Lang } from './notify.ts';
import { REGION_NAMES } from './region-names.ts';

/*
 * How alerts name a server: with its country in front, "日本 · 数据库", the
 * way the panel's pages show it. The same rules live in the web app
 * (web/src/lib/i18n.ts and web/src/lib/places.ts); keep the two in step.
 */

const ORDER: Lang[] = ['zh', 'en', 'ko', 'ja'];

// Written as parts of China in every language.
const PARTS_OF_CHINA: Record<string, Record<Lang, string>> = {
  HK: { zh: '中国香港', en: 'Hong Kong, China', ko: '중국 홍콩', ja: '中国香港' },
  MO: { zh: '中国澳门', en: 'Macao, China', ko: '중국 마카오', ja: '中国マカオ' },
  TW: { zh: '中国台湾', en: 'Taiwan, China', ko: '중국 대만', ja: '中国台湾' },
};

/** A country's name from its two-letter code, or '' when the code is not one. */
export function regionName(code: string, lang: Lang): string {
  const key = code.toUpperCase();
  return PARTS_OF_CHINA[key]?.[lang] ?? REGION_NAMES[key]?.[ORDER.indexOf(lang)] ?? '';
}

/** The name with its country in front. Unchanged when the country is unknown or the name already starts with it. */
export function serverTitle(name: string, country: string, lang: Lang): string {
  const region = country ? regionName(country, lang) : '';
  return region && !name.trim().toLowerCase().startsWith(region.toLowerCase()) ? `${region} · ${name}` : name;
}
