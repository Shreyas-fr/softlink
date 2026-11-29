/**
 * TradeComplianceEngine — pure, deterministic pre-shipment trade compliance
 * assessment for OneShip international corridors.
 *
 * Zero I/O, zero external calls. Evaluates corridor-specific mandatory and
 * recommended documents, HS Code presence, ISO-4217 currency, and gross weight
 * across extracted shipment document fields.
 */

export const TRADE_COMPLIANCE_DISCLAIMER =
  'Automated pre-shipment compliance check — not an official customs determination.' as const;

export type TradeComplianceStatus = 'COMPLIANT' | 'WARNINGS' | 'NON_COMPLIANT';
export type TradeComplianceCheckSeverity = 'REQUIRED' | 'RECOMMENDED' | 'WARNING';

export interface TradeComplianceDocumentInput {
  id: string;
  documentType: string;
  version?: number;
  isLatest?: boolean;
  approvalStatus?: string | null;
  verificationStatus?: string | null;
  fileName?: string | null;
  extractedFields?: Record<string, unknown> | null;
}

export interface AssessTradeComplianceInput {
  originCountry?: string | null;
  destinationCountry?: string | null;
  documents: TradeComplianceDocumentInput[];
  cargoDescription?: string | null;
}

export interface TradeComplianceCheck {
  code: string;
  label: string;
  severity: TradeComplianceCheckSeverity;
  passed: boolean;
  detail: string;
  sourceRef?: string;
}

export interface TradeComplianceAssessment {
  corridor: string;
  originCountry: string;
  destinationCountry: string;
  complianceScore: number;
  status: TradeComplianceStatus;
  missingMandatoryDocs: string[];
  missingRecommendedDocs: string[];
  hsCodeDetected: string | null;
  checks: TradeComplianceCheck[];
  disclaimer: typeof TRADE_COMPLIANCE_DISCLAIMER;
}

const EU_MEMBER_STATES = new Set<string>([
  'AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR',
  'DE', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'NL',
  'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE',
]);

const COUNTRY_NAME_TO_ISO2: Record<string, string> = {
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
  CHINA: 'CN',
  JAPAN: 'JP',
  SINGAPORE: 'SG',
  'UNITED ARAB EMIRATES': 'AE',
  UAE: 'AE',
  CANADA: 'CA',
  AUSTRALIA: 'AU',
};

const ISO_4217_CURRENCIES = new Set<string>([
  'USD', 'EUR', 'INR', 'GBP', 'JPY', 'CNY', 'CHF', 'CAD', 'AUD', 'SGD',
  'AED', 'HKD', 'SEK', 'NOK', 'DKK', 'PLN', 'CZK', 'HUF', 'RON', 'BGN',
  'KRW', 'BRL', 'MXN', 'ZAR', 'SAR', 'QAR', 'THB', 'MYR', 'IDR', 'VND',
  'NZD', 'TRY', 'ILS', 'PHP', 'TWD', 'PKR', 'BDT', 'LKR',
]);

const DOC_TYPE_LABELS: Record<string, string> = {
  COMMERCIAL_INVOICE: 'Commercial Invoice',
  PACKING_LIST: 'Packing List',
  BILL_OF_LADING: 'Bill of Lading',
  CERTIFICATE_OF_ORIGIN: 'Certificate of Origin',
  CUSTOMS_DECLARATION: 'Customs Declaration',
  ISF_10_PLUS_2: 'ISF 10+2 Filing',
};

export function normalizeCountryCode(raw: string | null | undefined): string {
  if (!raw || typeof raw !== 'string') return 'UNKNOWN';
  const cleaned = raw.trim().toUpperCase();
  if (!cleaned) return 'UNKNOWN';
  if (/^[A-Z]{2}$/.test(cleaned)) {
    return cleaned === 'UK' ? 'GB' : cleaned;
  }
  if (COUNTRY_NAME_TO_ISO2[cleaned]) {
    return COUNTRY_NAME_TO_ISO2[cleaned];
  }
  return cleaned;
}

function resolveCorridor(origin: string, destination: string): {
  corridor: string;
  ruleSet: 'IN_EU' | 'IN_US' | 'DEFAULT';
} {
  if (origin === 'IN' && destination === 'DE') {
    return { corridor: 'IN->DE', ruleSet: 'IN_EU' };
  }
  if (origin === 'IN' && EU_MEMBER_STATES.has(destination)) {
    return { corridor: 'IN->EU', ruleSet: 'IN_EU' };
  }
  if (origin === 'IN' && destination === 'US') {
    return { corridor: 'IN->US', ruleSet: 'IN_US' };
  }
  return { corridor: `${origin}->${destination}`, ruleSet: 'DEFAULT' };
}

function unwrapFieldValue(raw: unknown): unknown {
  if (raw && typeof raw === 'object' && 'value' in raw) {
    return (raw as { value?: unknown }).value ?? null;
  }
  return raw ?? null;
}

function extractStringField(
  fields: Record<string, unknown> | null | undefined,
  keys: readonly string[],
): string | null {
  if (!fields) return null;
  for (const key of keys) {
    const val = unwrapFieldValue(fields[key]);
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim();
    }
    if (typeof val === 'number' && Number.isFinite(val)) {
      return String(val);
    }
  }
  return null;
}

/**
 * Matches a 6-to-10-digit HS / Harmonized Tariff code, with optional dots
 * (e.g. "847130", "8471.30", "8471.30.00", "HS Code: 6204.62.40").
 */
function findHsCodeInText(text: string): string | null {
  if (!text) return null;

  // Prefer explicit HS/Tariff prefixed patterns first
  const prefixed = text.match(
    /(?:HS(?:\s*CODE)?|HTS|TARIFF(?:\s*CODE)?|CN\s*CODE)\s*[:#-]?\s*(\d{4}(?:\.?\d{2}){1,3})/i,
  );
  if (prefixed && prefixed[1]) {
    const digitsOnly = prefixed[1].replace(/\./g, '');
    if (digitsOnly.length >= 6 && digitsOnly.length <= 10) {
      return prefixed[1];
    }
  }

  // Dotted HS code pattern (e.g., 8471.30 or 8471.30.00 or 8471.30.00.10)
  const dotted = text.match(/\b(\d{4}\.\d{2}(?:\.\d{2}){0,2})\b/);
  if (dotted && dotted[1]) {
    const digitsOnly = dotted[1].replace(/\./g, '');
    if (digitsOnly.length >= 6 && digitsOnly.length <= 10) {
      return dotted[1];
    }
  }

  // Standalone 6–10 digit numeric string (only when isolated, not part of a date or long ID)
  const standalone = text.match(/(?:^|[\s,(;])(\d{6,10})(?:$|[\s,);.])/);
  if (standalone && standalone[1]) {
    return standalone[1];
  }

  return null;
}

function parsePositiveNumber(raw: unknown): number | null {
  const val = unwrapFieldValue(raw);
  if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
    return val;
  }
  if (typeof val === 'string') {
    const cleaned = val.replace(/,/g, '').trim();
    const match = cleaned.match(/(\d+(?:\.\d+)?)/);
    if (match && match[1]) {
      const parsed = Number(match[1]);
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
  }
  return null;
}

function formatDocLabel(docType: string): string {
  return DOC_TYPE_LABELS[docType] ?? docType.replace(/_/g, ' ');
}

export function assessTradeCompliance(
  input: AssessTradeComplianceInput,
): TradeComplianceAssessment {
  const originCountry = normalizeCountryCode(input.originCountry);
  const destinationCountry = normalizeCountryCode(input.destinationCountry);
  const { corridor, ruleSet } = resolveCorridor(originCountry, destinationCountry);

  const latestDocs = input.documents.filter(
    (d) => d.isLatest !== false && (d.approvalStatus ?? '').toUpperCase() !== 'QUARANTINED',
  );
  const presentDocTypes = new Set(latestDocs.map((d) => d.documentType.trim().toUpperCase()));

  const mandatoryDocs: string[] = ['COMMERCIAL_INVOICE', 'PACKING_LIST'];
  const recommendedDocs: string[] =
    ruleSet === 'IN_EU'
      ? ['BILL_OF_LADING', 'CERTIFICATE_OF_ORIGIN']
      : ['BILL_OF_LADING'];

  const missingMandatoryDocs = mandatoryDocs.filter((docType) => !presentDocTypes.has(docType));
  const missingRecommendedDocs = recommendedDocs.filter((docType) => !presentDocTypes.has(docType));

  const checks: TradeComplianceCheck[] = [];

  // 1. Mandatory document checks
  for (const docType of mandatoryDocs) {
    const doc = latestDocs.find((d) => d.documentType.trim().toUpperCase() === docType);
    checks.push({
      code: `MANDATORY_DOC_${docType}`,
      label: `${formatDocLabel(docType)} Present`,
      severity: 'REQUIRED',
      passed: Boolean(doc),
      detail: doc
        ? `${formatDocLabel(docType)} uploaded${doc.fileName ? ` (${doc.fileName})` : ''}.`
        : `Missing mandatory ${formatDocLabel(docType)} required for ${corridor} customs clearance.`,
      sourceRef: doc?.fileName ?? undefined,
    });
  }

  // 2. Recommended document checks
  for (const docType of recommendedDocs) {
    const doc = latestDocs.find((d) => d.documentType.trim().toUpperCase() === docType);
    checks.push({
      code: `RECOMMENDED_DOC_${docType}`,
      label: `${formatDocLabel(docType)} Present`,
      severity: 'RECOMMENDED',
      passed: Boolean(doc),
      detail: doc
        ? `${formatDocLabel(docType)} uploaded${doc.fileName ? ` (${doc.fileName})` : ''}.`
        : `${formatDocLabel(docType)} is recommended for ${corridor} corridor shipments.`,
      sourceRef: doc?.fileName ?? undefined,
    });
  }

  // 3. Corridor-specific US ISF 10+2 advisory check
  if (ruleSet === 'IN_US') {
    const hasIsfDoc =
      presentDocTypes.has('ISF_10_PLUS_2') ||
      latestDocs.some((d) => (d.fileName ?? '').toUpperCase().includes('ISF'));
    checks.push({
      code: 'US_ISF_10_PLUS_2',
      label: 'US CBP ISF 10+2 Filing',
      severity: 'RECOMMENDED',
      passed: hasIsfDoc,
      detail: hasIsfDoc
        ? 'ISF 10+2 filing document detected for US ocean import.'
        : 'ISF 10+2 filing must be submitted to US CBP at least 24 hours prior to vessel lading for ocean shipments.',
    });
  }

  // 4. HS Code format detection across extracted fields and cargo description (pattern check only; not official tariff validation)
  let hsCodeDetected: string | null = null;
  let hsSourceRef: string | undefined;
  let hsFromUnverified = false;

  for (const doc of latestDocs) {
    const fields = doc.extractedFields ?? null;
    const isUnverified = (doc.verificationStatus ?? '').toUpperCase() === 'UNVERIFIED';
    const explicitHs = extractStringField(fields, [
      'hsCode',
      'hs_code',
      'tariffCode',
      'harmonizedCode',
      'commodityCode',
    ]);
    if (explicitHs) {
      const matched = findHsCodeInText(explicitHs);
      if (matched) {
        hsCodeDetected = matched;
        hsSourceRef = doc.fileName ?? doc.documentType;
        hsFromUnverified = isUnverified;
        break;
      }
    }
    const cargoDesc = extractStringField(fields, ['cargoDescription', 'description', 'goodsDescription']);
    if (cargoDesc) {
      const matched = findHsCodeInText(cargoDesc);
      if (matched) {
        hsCodeDetected = matched;
        hsSourceRef = doc.fileName ?? doc.documentType;
        hsFromUnverified = isUnverified;
        break;
      }
    }
  }

  if (!hsCodeDetected && input.cargoDescription) {
    const matched = findHsCodeInText(input.cargoDescription);
    if (matched) {
      hsCodeDetected = matched;
      hsSourceRef = 'shipment.cargoDescription';
    }
  }

  checks.push({
    code: 'HS_CODE_PRESENT',
    label: 'HS / Tariff Code Pattern (6–10 digits)',
    severity: 'WARNING',
    passed: Boolean(hsCodeDetected),
    detail: hsCodeDetected
      ? `Format-only HS code pattern detected (${hsCodeDetected})${hsSourceRef ? ` in ${hsSourceRef}` : ''} — not an official tariff classification.${hsFromUnverified ? ' Source extraction is UNVERIFIED and requires human review.' : ''}`
      : 'No 6–10 digit HS / Harmonized Tariff code pattern found in extracted document fields or cargo description.',
    sourceRef: hsSourceRef,
  });

  // 5. ISO-4217 Currency presence check
  let detectedCurrency: string | null = null;
  let currencySourceRef: string | undefined;
  let currencyFromUnverified = false;

  for (const doc of latestDocs) {
    const currencyRaw = extractStringField(doc.extractedFields, ['currency', 'invoiceCurrency']);
    if (currencyRaw) {
      const upper = currencyRaw.trim().toUpperCase();
      if (ISO_4217_CURRENCIES.has(upper)) {
        detectedCurrency = upper;
        currencySourceRef = doc.fileName ?? doc.documentType;
        currencyFromUnverified = (doc.verificationStatus ?? '').toUpperCase() === 'UNVERIFIED';
        break;
      }
    }
  }

  checks.push({
    code: 'ISO_4217_CURRENCY',
    label: 'ISO-4217 Currency Declared',
    severity: 'WARNING',
    passed: Boolean(detectedCurrency),
    detail: detectedCurrency
      ? `Valid ISO-4217 currency (${detectedCurrency}) declared${currencySourceRef ? ` in ${currencySourceRef}` : ''}.${currencyFromUnverified ? ' Source extraction is UNVERIFIED and requires human review.' : ''}`
      : 'No valid 3-letter ISO-4217 currency code detected in extracted invoice/document fields.',
    sourceRef: currencySourceRef,
  });

  // 6. Gross weight presence check
  let detectedGrossWeight: number | null = null;
  let weightSourceRef: string | undefined;
  let weightFromUnverified = false;

  for (const doc of latestDocs) {
    const fields = doc.extractedFields;
    if (!fields) continue;
    const gw = parsePositiveNumber(fields.grossWeight ?? fields.gross_weight);
    if (gw !== null) {
      detectedGrossWeight = gw;
      weightSourceRef = doc.fileName ?? doc.documentType;
      weightFromUnverified = (doc.verificationStatus ?? '').toUpperCase() === 'UNVERIFIED';
      break;
    }
  }

  checks.push({
    code: 'GROSS_WEIGHT_DECLARED',
    label: 'Gross Weight Declared',
    severity: 'WARNING',
    passed: detectedGrossWeight !== null,
    detail:
      detectedGrossWeight !== null
        ? `Gross weight (${detectedGrossWeight}) declared${weightSourceRef ? ` in ${weightSourceRef}` : ''}.${weightFromUnverified ? ' Source extraction is UNVERIFIED and requires human review.' : ''}`
        : 'Positive gross weight not found in extracted shipping documents.',
    sourceRef: weightSourceRef,
  });

  // Compute deterministic weighted compliance score (0..100)
  const severityWeight: Record<TradeComplianceCheckSeverity, number> = {
    REQUIRED: 3,
    WARNING: 2,
    RECOMMENDED: 1,
  };

  let totalWeight = 0;
  let earnedWeight = 0;
  for (const check of checks) {
    const w = severityWeight[check.severity];
    totalWeight += w;
    if (check.passed) {
      earnedWeight += w;
    }
  }

  const complianceScore =
    totalWeight === 0 ? 100 : Math.max(0, Math.min(100, Math.round((earnedWeight / totalWeight) * 100)));

  const hasRequiredFailure = checks.some((c) => c.severity === 'REQUIRED' && !c.passed);
  const hasAnyFailure = checks.some((c) => !c.passed);

  const status: TradeComplianceStatus = hasRequiredFailure
    ? 'NON_COMPLIANT'
    : hasAnyFailure
      ? 'WARNINGS'
      : 'COMPLIANT';

  return {
    corridor,
    originCountry,
    destinationCountry,
    complianceScore,
    status,
    missingMandatoryDocs,
    missingRecommendedDocs,
    hsCodeDetected,
    checks,
    disclaimer: TRADE_COMPLIANCE_DISCLAIMER,
  };
}
