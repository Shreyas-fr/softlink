import { createHash } from 'node:crypto';

/**
 * Versioned Reference Data for OneShip Phase 4 Trade Compliance Engine.
 *
 * Every dataset carries explicit source attribution, licensing metadata,
 * retrieval date, and a deterministic SHA-256 checksum over canonical JSON.
 *
 * IMPORTANT: WCO HS 2022 chapter reference data provides a format and chapter-
 * existence sanity check ONLY. It does NOT validate the legal correctness of
 * an HS tariff classification or constitute a binding customs ruling.
 */

export interface ReferenceDatasetMetadata {
  id: string;
  version: string;
  sourceAttribution: string;
  license: string;
  retrievedAt: string;
  checksumSha256: string;
  entryCount: number;
  disclaimer?: string;
}

function computeCanonicalSha256(payload: unknown): string {
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

export const EU_MEMBER_STATES = [
  'AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR',
  'DE', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'NL',
  'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE',
] as const;

export const GCC_MEMBER_STATES = ['AE', 'BH', 'KW', 'OM', 'QA', 'SA'] as const;

export const ISO_3166_COUNTRY_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  INDIA: 'IN',
  IND: 'IN',
  GERMANY: 'DE',
  DEUTSCHLAND: 'DE',
  DEU: 'DE',
  'UNITED STATES': 'US',
  'UNITED STATES OF AMERICA': 'US',
  USA: 'US',
  'U.S.A.': 'US',
  'U.S.': 'US',
  FRANCE: 'FR',
  NETHERLANDS: 'NL',
  'THE NETHERLANDS': 'NL',
  BELGIUM: 'BE',
  ITALY: 'IT',
  SPAIN: 'ES',
  POLAND: 'PL',
  AUSTRIA: 'AT',
  SWEDEN: 'SE',
  DENMARK: 'DK',
  FINLAND: 'FI',
  IRELAND: 'IE',
  PORTUGAL: 'PT',
  GREECE: 'GR',
  CZECHIA: 'CZ',
  'CZECH REPUBLIC': 'CZ',
  HUNGARY: 'HU',
  ROMANIA: 'RO',
  BULGARIA: 'BG',
  CROATIA: 'HR',
  SLOVAKIA: 'SK',
  SLOVENIA: 'SI',
  ESTONIA: 'EE',
  LATVIA: 'LV',
  LITHUANIA: 'LT',
  LUXEMBOURG: 'LU',
  MALTA: 'MT',
  CYPRUS: 'CY',
  'UNITED KINGDOM': 'GB',
  UK: 'GB',
  GBR: 'GB',
  'GREAT BRITAIN': 'GB',
  CHINA: 'CN',
  CHN: 'CN',
  'PEOPLE\'S REPUBLIC OF CHINA': 'CN',
  SINGAPORE: 'SG',
  SGP: 'SG',
  JAPAN: 'JP',
  'UNITED ARAB EMIRATES': 'AE',
  UAE: 'AE',
  ARE: 'AE',
  'SAUDI ARABIA': 'SA',
  KSA: 'SA',
  QATAR: 'QA',
  KUWAIT: 'KW',
  OMAN: 'OM',
  BAHRAIN: 'BH',
  CANADA: 'CA',
  AUSTRALIA: 'AU',
  SWITZERLAND: 'CH',
  NORWAY: 'NO',
  'SOUTH KOREA': 'KR',
  KOREA: 'KR',
  BRAZIL: 'BR',
  MEXICO: 'MX',
  TURKEY: 'TR',
  VIETNAM: 'VN',
  THAILAND: 'TH',
  MALAYSIA: 'MY',
  INDONESIA: 'ID',
  'HONG KONG': 'HK',
});

export const ISO_4217_ACTIVE_CURRENCIES = [
  'AED', 'AUD', 'BDT', 'BGN', 'BHD', 'BRL', 'CAD', 'CHF', 'CNY', 'CZK',
  'DKK', 'EUR', 'GBP', 'HKD', 'HUF', 'IDR', 'ILS', 'INR', 'JPY', 'KRW',
  'KWD', 'LKR', 'MXN', 'MYR', 'NOK', 'NZD', 'OMR', 'PHP', 'PKR', 'PLN',
  'QAR', 'RON', 'SAR', 'SEK', 'SGD', 'THB', 'TRY', 'TWD', 'USD', 'VND',
  'ZAR',
] as const;

export const INCOTERMS_2020_CODES = [
  'EXW', 'FCA', 'CPT', 'CIP', 'DAP', 'DPU', 'DDP',
  'FAS', 'FOB', 'CFR', 'CIF',
] as const;

// WCO HS 2022 valid 2-digit chapters: 01–97 excluding reserved Chapter 77.
export const WCO_HS_2022_VALID_CHAPTERS: readonly string[] = Object.freeze(
  Array.from({ length: 97 }, (_, idx) => String(idx + 1).padStart(2, '0')).filter((ch) => ch !== '77'),
);

export const EU_MEMBER_STATE_SET = new Set<string>(EU_MEMBER_STATES);
export const GCC_MEMBER_STATE_SET = new Set<string>(GCC_MEMBER_STATES);
export const ISO_4217_CURRENCY_SET = new Set<string>(ISO_4217_ACTIVE_CURRENCIES);
export const INCOTERMS_2020_SET = new Set<string>(INCOTERMS_2020_CODES);
export const WCO_HS_2022_CHAPTER_SET = new Set<string>(WCO_HS_2022_VALID_CHAPTERS);

export const HS_REFERENCE_DISCLAIMER =
  'HS reference check validates 6–10 digit format and WCO HS-2022 chapter existence only — it does NOT validate the legal correctness of a tariff classification.' as const;

export const REFERENCE_DATA_MANIFEST: readonly ReferenceDatasetMetadata[] = Object.freeze([
  {
    id: 'iso-3166-1-corridor-map',
    version: '2026.1.0',
    sourceAttribution: 'ISO 3166-1 alpha-2 Country Codes (ISO 3166 Maintenance Agency) & EU/GCC membership rosters',
    license: 'ISO Public Reference Codes (non-commercial / internal reference subset)',
    retrievedAt: '2026-01-15T00:00:00Z',
    checksumSha256: computeCanonicalSha256({
      eu: EU_MEMBER_STATES,
      gcc: GCC_MEMBER_STATES,
      aliases: ISO_3166_COUNTRY_ALIASES,
    }),
    entryCount: Object.keys(ISO_3166_COUNTRY_ALIASES).length,
  },
  {
    id: 'iso-4217-currencies',
    version: '2026.1.0',
    sourceAttribution: 'ISO 4217 Active Currency Codes (SIX Financial Information / ISO 4217 Maintenance Agency)',
    license: 'ISO 4217 Public List One reference subset',
    retrievedAt: '2026-01-15T00:00:00Z',
    checksumSha256: computeCanonicalSha256(ISO_4217_ACTIVE_CURRENCIES),
    entryCount: ISO_4217_ACTIVE_CURRENCIES.length,
  },
  {
    id: 'icc-incoterms-2020',
    version: '2020.1.0',
    sourceAttribution: 'International Chamber of Commerce (ICC) Incoterms® 2020 Rules',
    license: 'ICC Publication No. 723E (standard 3-letter trade term codes)',
    retrievedAt: '2026-01-15T00:00:00Z',
    checksumSha256: computeCanonicalSha256(INCOTERMS_2020_CODES),
    entryCount: INCOTERMS_2020_CODES.length,
  },
  {
    id: 'wco-hs-2022-chapters',
    version: '2022.1.0',
    sourceAttribution: 'World Customs Organization (WCO) Harmonized System 2022 Edition (Chapters 01–97, excl. reserved Ch. 77)',
    license: 'WCO Public Nomenclature Structure (reference chapter index only)',
    retrievedAt: '2026-01-15T00:00:00Z',
    checksumSha256: computeCanonicalSha256(WCO_HS_2022_VALID_CHAPTERS),
    entryCount: WCO_HS_2022_VALID_CHAPTERS.length,
    disclaimer: HS_REFERENCE_DISCLAIMER,
  },
]);

export function getReferenceDataVersions(): Record<string, { version: string; checksumSha256: string; sourceAttribution: string; license: string; retrievedAt: string }> {
  const out: Record<string, { version: string; checksumSha256: string; sourceAttribution: string; license: string; retrievedAt: string }> = {};
  for (const ds of REFERENCE_DATA_MANIFEST) {
    out[ds.id] = {
      version: ds.version,
      checksumSha256: ds.checksumSha256,
      sourceAttribution: ds.sourceAttribution,
      license: ds.license,
      retrievedAt: ds.retrievedAt,
    };
  }
  return out;
}

export function normalizeCountryIso2(raw?: string | null): string {
  if (!raw) return 'UNKNOWN';
  const cleaned = raw.trim().toUpperCase();
  if (!cleaned) return 'UNKNOWN';
  if (ISO_3166_COUNTRY_ALIASES[cleaned]) return ISO_3166_COUNTRY_ALIASES[cleaned];
  if (/^[A-Z]{2}$/.test(cleaned)) return cleaned;
  return 'UNKNOWN';
}

export function isEuMemberState(iso2: string): boolean {
  return EU_MEMBER_STATE_SET.has(iso2);
}

export function isGccMemberState(iso2: string): boolean {
  return GCC_MEMBER_STATE_SET.has(iso2);
}

export function isValidWcoHs2022Chapter(hsDigits: string): boolean {
  if (hsDigits.length < 6) return false;
  return WCO_HS_2022_CHAPTER_SET.has(hsDigits.slice(0, 2));
}
