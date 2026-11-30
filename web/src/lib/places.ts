import { type Locale, currentLocale, regionName } from './i18n.ts';

// Cities where servers commonly live: in English, as the automatic lookup names them, then in Chinese,
// Korean and Japanese. The first city of a country also stands for that country on the map.
const cities: [city: string, country: string, lat: number, lon: number, zh: string, ko: string, ja: string][] = [
  ['Tokyo', 'JP', 35.68, 139.69, '东京', '도쿄', '東京'],
  ['Osaka', 'JP', 34.69, 135.5, '大阪', '오사카', '大阪'],
  ['Seoul', 'KR', 37.57, 126.98, '首尔', '서울', 'ソウル'],
  ['Hong Kong', 'HK', 22.32, 114.17, '香港', '홍콩', '香港'],
  ['Taipei', 'TW', 25.03, 121.57, '台北', '타이베이', '台北'],
  ['Singapore', 'SG', 1.35, 103.82, '新加坡', '싱가포르', 'シンガポール'],
  ['Shanghai', 'CN', 31.23, 121.47, '上海', '상하이', '上海'],
  ['Beijing', 'CN', 39.9, 116.4, '北京', '베이징', '北京'],
  ['Guangzhou', 'CN', 23.13, 113.26, '广州', '광저우', '広州'],
  ['Shenzhen', 'CN', 22.54, 114.06, '深圳', '선전', '深圳'],
  ['Hangzhou', 'CN', 30.27, 120.16, '杭州', '항저우', '杭州'],
  ['Chengdu', 'CN', 30.57, 104.07, '成都', '청두', '成都'],
  ['Bangkok', 'TH', 13.76, 100.5, '曼谷', '방콕', 'バンコク'],
  ['Kuala Lumpur', 'MY', 3.14, 101.69, '吉隆坡', '쿠알라룸푸르', 'クアラルンプール'],
  ['Jakarta', 'ID', -6.21, 106.85, '雅加达', '자카르타', 'ジャカルタ'],
  ['Manila', 'PH', 14.6, 120.98, '马尼拉', '마닐라', 'マニラ'],
  ['Ho Chi Minh City', 'VN', 10.82, 106.63, '胡志明市', '호찌민', 'ホーチミン'],
  ['Mumbai', 'IN', 19.08, 72.88, '孟买', '뭄바이', 'ムンバイ'],
  ['Bangalore', 'IN', 12.97, 77.59, '班加罗尔', '벵갈루루', 'バンガロール'],
  ['Dubai', 'AE', 25.2, 55.27, '迪拜', '두바이', 'ドバイ'],
  ['Istanbul', 'TR', 41.01, 28.98, '伊斯坦布尔', '이스탄불', 'イスタンブール'],
  ['Moscow', 'RU', 55.76, 37.62, '莫斯科', '모스크바', 'モスクワ'],
  ['Frankfurt', 'DE', 50.11, 8.68, '法兰克福', '프랑크푸르트', 'フランクフルト'],
  ['Nuremberg', 'DE', 49.45, 11.08, '纽伦堡', '뉘른베르크', 'ニュルンベルク'],
  ['Falkenstein', 'DE', 50.48, 12.37, '法尔肯施泰因', '팔켄슈타인', 'ファルケンシュタイン'],
  ['Amsterdam', 'NL', 52.37, 4.9, '阿姆斯特丹', '암스테르담', 'アムステルダム'],
  ['London', 'GB', 51.51, -0.13, '伦敦', '런던', 'ロンドン'],
  ['Paris', 'FR', 48.86, 2.35, '巴黎', '파리', 'パリ'],
  ['Madrid', 'ES', 40.42, -3.7, '马德里', '마드리드', 'マドリード'],
  ['Milan', 'IT', 45.46, 9.19, '米兰', '밀라노', 'ミラノ'],
  ['Zurich', 'CH', 47.38, 8.54, '苏黎世', '취리히', 'チューリッヒ'],
  ['Stockholm', 'SE', 59.33, 18.07, '斯德哥尔摩', '스톡홀름', 'ストックホルム'],
  ['Helsinki', 'FI', 60.17, 24.94, '赫尔辛基', '헬싱키', 'ヘルシンキ'],
  ['Warsaw', 'PL', 52.23, 21.01, '华沙', '바르샤바', 'ワルシャワ'],
  ['Dublin', 'IE', 53.35, -6.26, '都柏林', '더블린', 'ダブリン'],
  // Dallas leads the United States: a real hub near the middle, so a server placed by country is not pinned to one coast.
  ['Dallas', 'US', 32.78, -96.8, '达拉斯', '댈러스', 'ダラス'],
  ['New York', 'US', 40.71, -74.01, '纽约', '뉴욕', 'ニューヨーク'],
  ['Ashburn', 'US', 39.04, -77.49, '阿什本', '애슈번', 'アッシュバーン'],
  ['Miami', 'US', 25.76, -80.19, '迈阿密', '마이애미', 'マイアミ'],
  ['Chicago', 'US', 41.88, -87.63, '芝加哥', '시카고', 'シカゴ'],
  ['Los Angeles', 'US', 34.05, -118.24, '洛杉矶', '로스앤젤레스', 'ロサンゼルス'],
  ['San Jose', 'US', 37.34, -121.89, '圣何塞', '새너제이', 'サンノゼ'],
  ['Seattle', 'US', 47.61, -122.33, '西雅图', '시애틀', 'シアトル'],
  ['Toronto', 'CA', 43.65, -79.38, '多伦多', '토론토', 'トロント'],
  ['Montreal', 'CA', 45.5, -73.57, '蒙特利尔', '몬트리올', 'モントリオール'],
  ['Mexico City', 'MX', 19.43, -99.13, '墨西哥城', '멕시코시티', 'メキシコシティ'],
  ['São Paulo', 'BR', -23.55, -46.63, '圣保罗', '상파울루', 'サンパウロ'],
  ['Santiago', 'CL', -33.45, -70.67, '圣地亚哥', '산티아고', 'サンティアゴ'],
  ['Johannesburg', 'ZA', -26.2, 28.05, '约翰内斯堡', '요하네스버그', 'ヨハネスブルグ'],
  ['Sydney', 'AU', -33.87, 151.21, '悉尼', '시드니', 'シドニー'],
  ['Melbourne', 'AU', -37.81, 144.96, '墨尔本', '멜버른', 'メルボルン'],
];

// More countries servers are rented in, each at its capital or main hub.
const more: [country: string, lat: number, lon: number][] = [
  ['MO', 22.2, 113.54],
  ['AT', 48.21, 16.37],
  ['BE', 50.85, 4.35],
  ['DK', 55.68, 12.57],
  ['NO', 59.91, 10.75],
  ['PT', 38.72, -9.14],
  ['CZ', 50.08, 14.44],
  ['RO', 44.43, 26.1],
  ['BG', 42.7, 23.32],
  ['UA', 50.45, 30.52],
  ['KZ', 43.24, 76.89],
  ['IL', 32.08, 34.78],
  ['SA', 24.71, 46.68],
  ['AR', -34.6, -58.38],
  ['NZ', -36.85, 174.76],
];

// The head of the list. The rest follow in the order they are written above.
const FIRST = ['CN', 'HK', 'MO', 'TW', 'JP', 'KR', 'SG', 'US'];

/** A country a server can be placed in by hand, with the point that stands for it on the map. */
export interface Region {
  country: string;
  lat: number;
  lon: number;
}

/**
 * The regions on offer when a server is placed by hand: one line per country.
 * Any other country still shows up on its own, from the automatic lookup.
 */
export const REGIONS: Region[] = [...cities.map(([, country, lat, lon]) => ({ country, lat, lon })), ...more.map(([country, lat, lon]) => ({ country, lat, lon }))]
  .filter((r, i, all) => all.findIndex((x) => x.country === r.country) === i)
  .map((r, i) => ({ r, at: FIRST.includes(r.country) ? FIRST.indexOf(r.country) : FIRST.length + i }))
  .sort((a, b) => a.at - b.at)
  .map(({ r }) => r);

/** The listed region a country's name stands for, in the current language. */
export function findRegion(label: string): Region | undefined {
  const wanted = label.trim().toLowerCase();
  return wanted ? REGIONS.find((r) => regionName(r.country).toLowerCase() === wanted) : undefined;
}

const local = new Map<string, Record<Locale, string>>(cities.map(([city, , , , zh, ko, ja]) => [city.toLowerCase(), { en: city, zh, ko, ja }]));

/** A city in the current language, when it is one of the listed ones. Any other keeps the name it came with. */
export const cityName = (city: string): string => local.get(city.trim().toLowerCase())?.[currentLocale()] ?? city;

/**
 * Where a server is, written out: "日本 · 东京", or the country alone when no
 * city is known. A city state is written once.
 */
export function placeLabel(p: { city: string; country: string }): string {
  const country = p.country ? regionName(p.country) : '';
  const city = cityName(p.city);
  return country && city && country.toLowerCase() !== city.toLowerCase() ? `${country} · ${city}` : country || city;
}

/**
 * What goes in front of a server's name: its country and a dot, "日本 · ". Nothing
 * when the country is not known, or when the name already starts with it.
 */
export function regionLead(name: string, country: string | undefined): string {
  const region = country ? regionName(country) : '';
  return region && !name.trim().toLowerCase().startsWith(region.toLowerCase()) ? `${region} · ` : '';
}

/**
 * A server as it is named on screen: "日本 · 数据库". The country comes from
 * where the server is, picked by hand or looked up from its connection, and is
 * written in the reader's language; only "数据库" is stored as the name.
 */
export const serverTitle = (s: { name: string; geo: { country: string } | null }): string => regionLead(s.name, s.geo?.country) + s.name;
