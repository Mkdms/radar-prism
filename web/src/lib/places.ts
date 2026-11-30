import { type Locale, currentLocale, regionName } from './i18n.ts';
import { cities, more } from './place-data.ts';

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
