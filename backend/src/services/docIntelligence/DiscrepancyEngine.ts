/**
 * DiscrepancyEngine — pure, deterministic cross-document comparison engine for OneShip.
 *
 * Operates strictly on validated `logistics-v1` extraction JSON (`fields`) and
 * optional shipment context. Contains zero I/O and zero LLM calls so every
 * comparison is 100% reproducible and unit-testable.
 */

import type { ExtractedField } from './logisticsSchema.js';

export type DiscrepancySeverity = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';
export type DiscrepancyType = 'MISMATCH' | 'MISSING';

export type ExtractedFieldsMap = Record<string, ExtractedField | undefined>;

export interface ComparisonDocument {
  documentVersionId: string;
  documentType: string;
  fields: ExtractedFieldsMap;
  uploadedByOrgId?: string | null;
}

export interface ShipmentContext {
  reference?: string | null;
  exporter?: string | null;
  consignee?: string | null;
  destination?: string | null;
  /**
   * Structured destination fields sourced from `model Location` in `prisma/schema/core.prisma`
   * (`Location.city`, `Location.country`; `Location` has `city`, `state`, `country` and no
   * dedicated UN/LOCODE or code column, though `destinationUnLocode` is supported when
   * supplied via custom fields or caller context).
   */
  destinationCity?: string | null;
  destinationCountry?: string | null;
  destinationUnLocode?: string | null;
  originCountry?: string | null;
  quantity?: number | null;
  currency?: string | null;
  declaredValue?: number | null;
  grossWeight?: number | null;
  netWeight?: number | null;
  pickupDate?: string | Date | null;
  deliveryDate?: string | Date | null;
}

export interface CompareShipmentDocumentsInput {
  documents: ComparisonDocument[];
  shipment?: ShipmentContext | null;
  weightTolerancePercent?: number;
}

export interface DiscrepancyCandidate {
  dedupeKey: string;
  documentIds: string[];
  fieldName: string;
  discrepancyType: DiscrepancyType;
  valueA: string | null;
  valueB: string | null;
  valueShipment: string | null;
  severity: DiscrepancySeverity;
  explanation: string;
  recommendedAction: string;
}

const DEFAULT_WEIGHT_TOLERANCE_PCT = 0.5;
const CARGO_FUZZY_THRESHOLD = 0.75;
const CONSIGNEE_JACCARD_THRESHOLD = 0.9;
const LBS_TO_KG = 0.45359237;

const LEGAL_SUFFIXES = new Set([
  'gmbh',
  'pvt',
  'ltd',
  'limited',
  'inc',
  'incorporated',
  'llc',
  'corp',
  'corporation',
  'co',
  'bv',
  'ag',
  'sa',
  'plc',
  'pty',
  'llp',
]);

const ISO2_TO_COUNTRY_NAME: Record<string, string> = {
  de: 'germany',
  in: 'india',
  nl: 'netherlands',
  us: 'united states',
  gb: 'united kingdom',
  uk: 'united kingdom',
  cn: 'china',
  sg: 'singapore',
  ae: 'united arab emirates',
  fr: 'france',
  jp: 'japan',
  kr: 'south korea',
  be: 'belgium',
  es: 'spain',
  it: 'italy',
  au: 'australia',
  ca: 'canada',
  mx: 'mexico',
  br: 'brazil',
  hk: 'hong kong',
  tw: 'taiwan',
  my: 'malaysia',
  th: 'thailand',
  vn: 'vietnam',
  id: 'indonesia',
  pl: 'poland',
  se: 'sweden',
  ch: 'switzerland',
  tr: 'turkey',
  za: 'south africa',
};

const COUNTRY_ALIASES: Record<string, readonly string[]> = {
  usa: ['us', 'united states'],
  uae: ['ae', 'united arab emirates'],
  holland: ['nl', 'netherlands'],
};

const FIELD_ALIASES: Record<string, readonly string[]> = {
  documentNumber: ['documentNumber', 'invoiceNumber', 'packingListNumber', 'bolNumber'],
  shipmentReference: ['shipmentReference', 'reference', 'bookingNumber', 'orderReference'],
  exporter: ['exporter', 'shipper', 'seller', 'consignor'],
  consignee: ['consignee', 'buyer', 'importer'],
  destination: ['destination', 'portOfDischarge', 'destinationPort', 'deliveryLocation'],
  quantity: ['quantity', 'totalQuantity', 'totalPackages', 'packageCount', 'units'],
  unit: ['unit', 'quantityUnit', 'unitOfMeasure', 'uom', 'packageType'],
  countryOfOrigin: ['countryOfOrigin', 'originCountry', 'origin'],
  grossWeight: ['grossWeight', 'totalGrossWeight', 'grossWeightKg'],
  netWeight: ['netWeight', 'totalNetWeight', 'netWeightKg'],
  cargoDescription: ['cargoDescription', 'goodsDescription', 'description', 'commodityDescription'],
  currency: ['currency', 'invoiceCurrency'],
  declaredValue: ['declaredValue', 'totalAmount', 'invoiceTotal', 'totalValue'],
  dates: ['dates', 'issueDate', 'shipDate', 'shipmentDate', 'date'],
};

const REQUIRED_FIELDS_BY_DOC_TYPE: Record<string, readonly { field: string; severity: DiscrepancySeverity }[]> = {
  COMMERCIAL_INVOICE: [
    { field: 'documentNumber', severity: 'LOW' },
    { field: 'exporter', severity: 'HIGH' },
    { field: 'consignee', severity: 'HIGH' },
    { field: 'quantity', severity: 'HIGH' },
    { field: 'currency', severity: 'MEDIUM' },
    { field: 'declaredValue', severity: 'HIGH' },
  ],
  PACKING_LIST: [
    { field: 'documentNumber', severity: 'LOW' },
    { field: 'exporter', severity: 'HIGH' },
    { field: 'consignee', severity: 'HIGH' },
    { field: 'quantity', severity: 'HIGH' },
    { field: 'grossWeight', severity: 'MEDIUM' },
  ],
};

export function getDefaultWeightTolerancePercent(): number {
  const raw = process.env.ONESHIP_WEIGHT_TOLERANCE_PCT;
  if (raw !== undefined && raw.trim() !== '') {
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed >= 0) {
      return parsed;
    }
  }
  return DEFAULT_WEIGHT_TOLERANCE_PCT;
}

export function buildDiscrepancyDedupeKey(
  documentIds: readonly string[],
  fieldName: string,
  discrepancyType: DiscrepancyType,
): string {
  const sortedIds = [...documentIds].sort().join(',');
  return `${sortedIds}:${fieldName}:${discrepancyType}`;
}

function getField(fields: ExtractedFieldsMap | undefined, canonicalName: string): ExtractedField | undefined {
  if (!fields) return undefined;
  const aliases = FIELD_ALIASES[canonicalName] ?? [canonicalName];
  for (const alias of aliases) {
    const entry = fields[alias];
    if (entry !== undefined) {
      return entry;
    }
  }
  return undefined;
}

function isMissingValue(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === 'string') return value.trim().length === 0;
  if (Array.isArray(value)) return value.length === 0;
  return false;
}

function stringifyValue(value: unknown): string | null {
  if (isMissingValue(value)) return null;
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return JSON.stringify(value);
}

function formatSnippetSuffix(field?: ExtractedField): string {
  if (!field?.sourceSnippet) return '';
  const cleaned = field.sourceSnippet.trim().replace(/\s+/g, ' ');
  if (!cleaned) return '';
  const pageInfo = field.sourcePage ? ` (p.${field.sourcePage})` : '';
  return ` [source${pageInfo}: "${cleaned}"]`;
}

function parseNumber(value: unknown, isWeight = false): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;

  const isLbs = isWeight && /\b(lbs?|pounds?)\b/i.test(trimmed);
  const numericMatch = trimmed.replace(/,/g, '').match(/-?\d+(?:\.\d+)?/);
  if (!numericMatch) return null;

  const parsed = Number(numericMatch[0]);
  if (!Number.isFinite(parsed)) return null;
  return isLbs ? parsed * LBS_TO_KG : parsed;
}

function normalizeText(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ');
}

function stripNonAlnum(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function computeTokenOverlap(a: string, b: string): number {
  const tokensA = new Set(normalizeText(a).match(/[\p{L}\p{N}]+/gu) ?? []);
  const tokensB = new Set(normalizeText(b).match(/[\p{L}\p{N}]+/gu) ?? []);
  if (tokensA.size === 0 && tokensB.size === 0) return 1;
  if (tokensA.size === 0 || tokensB.size === 0) return 0;

  let intersection = 0;
  for (const token of tokensA) {
    if (tokensB.has(token)) intersection++;
  }
  const union = new Set([...tokensA, ...tokensB]).size;
  return union === 0 ? 1 : intersection / union;
}

/**
 * Normalizes a legal/company party name for comparison:
 * lowercase, strip punctuation, remove legal suffixes, collapse whitespace.
 */
export function normalizePartyName(raw: string): string {
  const tokens = raw
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter((token) => token.length > 0 && !LEGAL_SUFFIXES.has(token));
  return tokens.join(' ');
}

function normalizeLocationText(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function containsWordSequence(haystackNorm: string, needleNorm: string): boolean {
  if (!haystackNorm || !needleNorm) return false;
  return ` ${haystackNorm} `.includes(` ${needleNorm} `);
}

/**
 * Matches a document consignee string against the shipment customer/consignee.
 * Passes ONLY IF:
 *  - `shipmentNorm` is fully contained as a word-bounded sequence in `docNorm`
 *    (ONE direction only: `shipmentNorm` inside `docNorm`, never `docNorm` inside `shipmentNorm`), OR
 *  - Token-set Jaccard similarity between `shipmentNorm` and `docNorm` is >= 0.9.
 */
function matchesConsigneeAgainstShipment(docConsignee: string, shipmentConsignee: string): boolean {
  const docNorm = normalizePartyName(docConsignee);
  const shipmentNorm = normalizePartyName(shipmentConsignee);
  if (!docNorm || !shipmentNorm) {
    return false;
  }

  if (containsWordSequence(docNorm, shipmentNorm)) {
    return true;
  }

  return computeTokenOverlap(docNorm, shipmentNorm) >= CONSIGNEE_JACCARD_THRESHOLD;
}

function getCountryVariants(rawCountry: string): string[] {
  const norm = normalizeLocationText(rawCountry);
  if (!norm) return [];

  const variants = new Set<string>([norm]);

  if (ISO2_TO_COUNTRY_NAME[norm]) {
    const fullName = ISO2_TO_COUNTRY_NAME[norm];
    variants.add(fullName);
    for (const [code, name] of Object.entries(ISO2_TO_COUNTRY_NAME)) {
      if (name === fullName) {
        variants.add(code);
      }
    }
  } else {
    for (const [code, name] of Object.entries(ISO2_TO_COUNTRY_NAME)) {
      if (name === norm) {
        variants.add(code);
      }
    }
  }

  const aliasTargets = COUNTRY_ALIASES[norm];
  if (aliasTargets) {
    for (const target of aliasTargets) {
      variants.add(target);
    }
  }

  return Array.from(variants);
}

const UNIT_CANONICAL_MAP: Record<string, string> = {
  units: 'units',
  unit: 'units',
  pcs: 'units',
  pc: 'units',
  pieces: 'units',
  piece: 'units',
  ea: 'units',
  each: 'units',
  cartons: 'cartons',
  carton: 'cartons',
  ctn: 'cartons',
  ctns: 'cartons',
  boxes: 'cartons',
  box: 'cartons',
  pallets: 'pallets',
  pallet: 'pallets',
  plt: 'pallets',
  plts: 'pallets',
  crates: 'crates',
  crate: 'crates',
  kg: 'kg',
  kgs: 'kg',
  kilogram: 'kg',
  kilograms: 'kg',
};

export function normalizeUnit(raw: string): string {
  const cleaned = raw.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!cleaned) return '';
  return UNIT_CANONICAL_MAP[cleaned] ?? cleaned;
}

const CURRENCY_SYMBOL_MAP: Record<string, string> = {
  $: 'USD',
  'us$': 'USD',
  '€': 'EUR',
  '£': 'GBP',
  '₹': 'INR',
  '¥': 'JPY',
};

export function normalizeCurrency(raw: string): string {
  const trimmed = raw.trim();
  const lower = trimmed.toLowerCase();
  if (CURRENCY_SYMBOL_MAP[lower]) {
    return CURRENCY_SYMBOL_MAP[lower];
  }
  const lettersOnly = trimmed.toUpperCase().replace(/[^A-Z]/g, '');
  return lettersOnly || trimmed.toUpperCase();
}

function countriesMatch(countryA: string, countryB: string): boolean {
  const variantsA = getCountryVariants(countryA);
  const variantsB = getCountryVariants(countryB);
  if (variantsA.length === 0 || variantsB.length === 0) return false;
  const setB = new Set(variantsB);
  if (variantsA.some((v) => setB.has(v))) {
    return true;
  }
  const normA = normalizeLocationText(countryA);
  const normB = normalizeLocationText(countryB);
  return (
    variantsB.some((v) => containsWordSequence(normA, v)) ||
    variantsA.some((v) => containsWordSequence(normB, v))
  );
}

interface ShipmentDestinationTarget {
  hasTarget: boolean;
  useStructured: boolean;
  cityNorm: string;
  countryVariants: string[];
  unLocodeNorm: string;
  fallbackText: string | null;
  expectedLabel: string | null;
}

/**
 * Resolves the shipment destination matching target.
 * `model Location` in `prisma/schema/core.prisma` exposes `city`, `state`, `country`, and `name`
 * (no dedicated UN/LOCODE or code column). When structured `destinationCity`, `destinationCountry`,
 * or `destinationUnLocode` are populated, we compare against those rather than `Location.name`.
 */
function resolveShipmentDestinationTarget(shipment: ShipmentContext): ShipmentDestinationTarget {
  const cityRaw = stringifyValue(shipment.destinationCity);
  const countryRaw = stringifyValue(shipment.destinationCountry);
  const unLocodeRaw = stringifyValue(shipment.destinationUnLocode);
  const fallbackText = stringifyValue(shipment.destination);

  const useStructured = Boolean(cityRaw || countryRaw || unLocodeRaw);
  if (useStructured) {
    const labelParts = [cityRaw, countryRaw].filter((p): p is string => Boolean(p));
    const baseLabel = labelParts.join(', ');
    const expectedLabel = unLocodeRaw
      ? baseLabel
        ? `${baseLabel} (${unLocodeRaw})`
        : unLocodeRaw
      : baseLabel;

    return {
      hasTarget: true,
      useStructured: true,
      cityNorm: cityRaw ? normalizeLocationText(cityRaw) : '',
      countryVariants: countryRaw ? getCountryVariants(countryRaw) : [],
      unLocodeNorm: unLocodeRaw ? normalizeLocationText(unLocodeRaw) : '',
      fallbackText: null,
      expectedLabel,
    };
  }

  return {
    hasTarget: fallbackText !== null,
    useStructured: false,
    cityNorm: '',
    countryVariants: [],
    unLocodeNorm: '',
    fallbackText,
    expectedLabel: fallbackText,
  };
}

function compareDestinationAgainstShipment(
  docDestination: string,
  target: ShipmentDestinationTarget,
): { matched: boolean; severity: DiscrepancySeverity } {
  if (!target.hasTarget) {
    return { matched: true, severity: 'MEDIUM' };
  }

  if (target.useStructured) {
    const docNorm = normalizeLocationText(docDestination);
    if (!docNorm) {
      return { matched: false, severity: 'MEDIUM' };
    }

    if (target.unLocodeNorm && containsWordSequence(docNorm, target.unLocodeNorm)) {
      return { matched: true, severity: 'MEDIUM' };
    }

    const hasCity = target.cityNorm.length > 0;
    const hasCountry = target.countryVariants.length > 0;
    if (!hasCity && !hasCountry) {
      return { matched: false, severity: 'MEDIUM' };
    }

    const cityMatched = hasCity ? containsWordSequence(docNorm, target.cityNorm) : true;
    const countryMatched = hasCountry
      ? target.countryVariants.some((variant) => containsWordSequence(docNorm, variant))
      : true;

    return { matched: cityMatched && countryMatched, severity: 'MEDIUM' };
  }

  const cmp = compareTextValues(docDestination, target.fallbackText!, 'MEDIUM');
  return { matched: cmp.matched, severity: cmp.severity };
}

function normalizeDateString(value: unknown): string | null {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString().slice(0, 10);
  }
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;

  const isoMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) {
    return `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;
  }
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString().slice(0, 10);
}

function computePercentDiff(a: number, b: number): number {
  if (a === b) return 0;
  const maxAbs = Math.max(Math.abs(a), Math.abs(b));
  if (maxAbs === 0) return 0;
  return (Math.abs(a - b) / maxAbs) * 100;
}

function makeCandidate(
  params: Omit<DiscrepancyCandidate, 'dedupeKey' | 'documentIds'> & { documentIds: string[] },
): DiscrepancyCandidate {
  const sortedDocumentIds = [...params.documentIds].sort();
  return {
    ...params,
    documentIds: sortedDocumentIds,
    dedupeKey: buildDiscrepancyDedupeKey(sortedDocumentIds, params.fieldName, params.discrepancyType),
  };
}

function compareTextValues(
  valA: string,
  valB: string,
  baseSeverity: DiscrepancySeverity,
): { matched: boolean; severity: DiscrepancySeverity; isMinorFormatDiff: boolean } {
  const normA = normalizeText(valA);
  const normB = normalizeText(valB);
  if (normA === normB) {
    return { matched: true, severity: baseSeverity, isMinorFormatDiff: false };
  }
  if (stripNonAlnum(normA) === stripNonAlnum(normB) && stripNonAlnum(normA).length > 0) {
    return { matched: false, severity: 'LOW', isMinorFormatDiff: true };
  }
  return { matched: false, severity: baseSeverity, isMinorFormatDiff: false };
}

/**
 * Pure deterministic cross-document comparison engine.
 */
export function compareShipmentDocuments(
  input: CompareShipmentDocumentsInput,
): DiscrepancyCandidate[] {
  const tolerancePct = input.weightTolerancePercent ?? getDefaultWeightTolerancePercent();
  const candidates: DiscrepancyCandidate[] = [];
  const seenKeys = new Set<string>();

  const pushCandidate = (candidate: DiscrepancyCandidate) => {
    if (!seenKeys.has(candidate.dedupeKey)) {
      seenKeys.add(candidate.dedupeKey);
      candidates.push(candidate);
    }
  };

  const docByType = new Map<string, ComparisonDocument>();
  for (const doc of input.documents) {
    if (!docByType.has(doc.documentType)) {
      docByType.set(doc.documentType, doc);
    }
  }

  const invoice = docByType.get('COMMERCIAL_INVOICE');
  const packingList = docByType.get('PACKING_LIST');
  const bol = docByType.get('BILL_OF_LADING');
  const shipment = input.shipment ?? null;

  // -------------------------------------------------------------------------
  // 1. Missing Required Fields
  // -------------------------------------------------------------------------
  for (const doc of input.documents) {
    const requiredRules = REQUIRED_FIELDS_BY_DOC_TYPE[doc.documentType];
    if (!requiredRules) continue;

    for (const { field, severity } of requiredRules) {
      const extracted = getField(doc.fields, field);
      if (!extracted || isMissingValue(extracted.value)) {
        pushCandidate(
          makeCandidate({
            documentIds: [doc.documentVersionId],
            fieldName: field,
            discrepancyType: 'MISSING',
            valueA: null,
            valueB: null,
            valueShipment: null,
            severity,
            explanation: `Required field "${field}" is missing or empty on ${doc.documentType}.`,
            recommendedAction: `Request an updated ${doc.documentType} containing a valid "${field}" value or manually verify and enter it.`,
          }),
        );
      }
    }
  }

  // -------------------------------------------------------------------------
  // 2. Invoice vs Packing List
  // -------------------------------------------------------------------------
  if (invoice && packingList) {
    const pairDocIds = [invoice.documentVersionId, packingList.documentVersionId];

    // quantity: exact numeric match -> HIGH; when quantities match numerically, compare unit -> MEDIUM
    {
      const fA = getField(invoice.fields, 'quantity');
      const fB = getField(packingList.fields, 'quantity');
      const numA = parseNumber(fA?.value);
      const numB = parseNumber(fB?.value);
      if (numA !== null && numB !== null && numA !== numB) {
        pushCandidate(
          makeCandidate({
            documentIds: pairDocIds,
            fieldName: 'quantity',
            discrepancyType: 'MISMATCH',
            valueA: String(numA),
            valueB: String(numB),
            valueShipment: null,
            severity: 'HIGH',
            explanation:
              `Quantity mismatch between Commercial Invoice (${numA}${formatSnippetSuffix(fA)}) ` +
              `and Packing List (${numB}${formatSnippetSuffix(fB)}).`,
            recommendedAction:
              'Reconcile unit/package counts between the Commercial Invoice and Packing List before customs filing.',
          }),
        );
      } else if (numA !== null && numB !== null && numA === numB) {
        const uA = getField(invoice.fields, 'unit');
        const uB = getField(packingList.fields, 'unit');
        const valA = stringifyValue(uA?.value);
        const valB = stringifyValue(uB?.value);
        if (valA !== null && valB !== null) {
          const normA = normalizeUnit(valA);
          const normB = normalizeUnit(valB);
          if (normA && normB && normA !== normB) {
            pushCandidate(
              makeCandidate({
                documentIds: pairDocIds,
                fieldName: 'unit',
                discrepancyType: 'MISMATCH',
                valueA: valA,
                valueB: valB,
                valueShipment: null,
                severity: 'MEDIUM',
                explanation:
                  `Unit of measure mismatch for matching quantity (${numA}): Commercial Invoice ("${valA}"${formatSnippetSuffix(uA)}) ` +
                  `vs Packing List ("${valB}"${formatSnippetSuffix(uB)}).`,
                recommendedAction:
                  'Align packaging/quantity units (e.g., units vs cartons/pallets) between the Commercial Invoice and Packing List.',
              }),
            );
          }
        }
      }
    }

    // currency: normalized ISO-4217 match when both documents specify currency -> HIGH
    {
      const fA = getField(invoice.fields, 'currency');
      const fB = getField(packingList.fields, 'currency');
      const valA = stringifyValue(fA?.value);
      const valB = stringifyValue(fB?.value);
      if (valA !== null && valB !== null) {
        const normA = normalizeCurrency(valA);
        const normB = normalizeCurrency(valB);
        if (normA !== normB) {
          pushCandidate(
            makeCandidate({
              documentIds: pairDocIds,
              fieldName: 'currency',
              discrepancyType: 'MISMATCH',
              valueA: valA,
              valueB: valB,
              valueShipment: null,
              severity: 'HIGH',
              explanation:
                `Currency mismatch between Commercial Invoice ("${valA}"${formatSnippetSuffix(fA)}) ` +
                `and Packing List ("${valB}"${formatSnippetSuffix(fB)}).`,
              recommendedAction:
                'Ensure the ISO-4217 currency code matches across the Commercial Invoice and Packing List.',
            }),
          );
        }
      }
    }

    // grossWeight & netWeight: within tolerancePct -> MEDIUM
    for (const weightField of ['grossWeight', 'netWeight'] as const) {
      const fA = getField(invoice.fields, weightField);
      const fB = getField(packingList.fields, weightField);
      const numA = parseNumber(fA?.value, true);
      const numB = parseNumber(fB?.value, true);
      if (numA !== null && numB !== null) {
        const pctDiff = computePercentDiff(numA, numB);
        if (pctDiff > tolerancePct) {
          pushCandidate(
            makeCandidate({
              documentIds: pairDocIds,
              fieldName: weightField,
              discrepancyType: 'MISMATCH',
              valueA: String(numA),
              valueB: String(numB),
              valueShipment: null,
              severity: 'MEDIUM',
              explanation:
                `${weightField} variance of ${pctDiff.toFixed(2)}% exceeds ${tolerancePct}% tolerance: ` +
                `Commercial Invoice (${numA}${formatSnippetSuffix(fA)}) vs Packing List (${numB}${formatSnippetSuffix(fB)}).`,
              recommendedAction:
                `Verify certified scale weights and align ${weightField} across the Commercial Invoice and Packing List.`,
            }),
          );
        }
      }
    }

    // cargoDescription: normalized fuzzy match (token overlap >= 0.75) -> MEDIUM
    {
      const fA = getField(invoice.fields, 'cargoDescription');
      const fB = getField(packingList.fields, 'cargoDescription');
      const valA = stringifyValue(fA?.value);
      const valB = stringifyValue(fB?.value);
      if (valA !== null && valB !== null) {
        const overlap = computeTokenOverlap(valA, valB);
        if (overlap < CARGO_FUZZY_THRESHOLD) {
          pushCandidate(
            makeCandidate({
              documentIds: pairDocIds,
              fieldName: 'cargoDescription',
              discrepancyType: 'MISMATCH',
              valueA: valA,
              valueB: valB,
              valueShipment: null,
              severity: 'MEDIUM',
              explanation:
                `Cargo description mismatch (token similarity ${(overlap * 100).toFixed(0)}% < 75%): ` +
                `Commercial Invoice ("${valA}"${formatSnippetSuffix(fA)}) vs Packing List ("${valB}"${formatSnippetSuffix(fB)}).`,
              recommendedAction:
                'Align goods descriptions between the Commercial Invoice and Packing List to avoid customs holds.',
            }),
          );
        }
      }
    }

    // shipmentReference, exporter, consignee: normalized exact match -> HIGH (minor punctuation diff -> LOW)
    for (const textField of ['shipmentReference', 'exporter', 'consignee'] as const) {
      const fA = getField(invoice.fields, textField);
      const fB = getField(packingList.fields, textField);
      const valA = stringifyValue(fA?.value);
      const valB = stringifyValue(fB?.value);
      if (valA !== null && valB !== null) {
        const cmp = compareTextValues(valA, valB, 'HIGH');
        if (!cmp.matched) {
          pushCandidate(
            makeCandidate({
              documentIds: pairDocIds,
              fieldName: textField,
              discrepancyType: 'MISMATCH',
              valueA: valA,
              valueB: valB,
              valueShipment: null,
              severity: cmp.severity,
              explanation:
                `${cmp.isMinorFormatDiff ? 'Minor formatting difference' : 'Mismatch'} in ${textField}: ` +
                `Commercial Invoice ("${valA}"${formatSnippetSuffix(fA)}) vs Packing List ("${valB}"${formatSnippetSuffix(fB)}).`,
              recommendedAction:
                `Confirm and standardize ${textField} on both the Commercial Invoice and Packing List.`,
            }),
          );
        }
      }
    }
  }

  // -------------------------------------------------------------------------
  // 3. Invoice vs Shipment
  // -------------------------------------------------------------------------
  if (invoice && shipment) {
    const docIds = [invoice.documentVersionId];

    // quantity -> HIGH
    if (shipment.quantity !== null && shipment.quantity !== undefined) {
      const fA = getField(invoice.fields, 'quantity');
      const numA = parseNumber(fA?.value);
      if (numA !== null && numA !== shipment.quantity) {
        pushCandidate(
          makeCandidate({
            documentIds: docIds,
            fieldName: 'quantity',
            discrepancyType: 'MISMATCH',
            valueA: String(numA),
            valueB: null,
            valueShipment: String(shipment.quantity),
            severity: 'HIGH',
            explanation:
              `Commercial Invoice quantity (${numA}${formatSnippetSuffix(fA)}) does not match Shipment record (${shipment.quantity}).`,
            recommendedAction: 'Confirm booked shipment quantity against the Commercial Invoice.',
          }),
        );
      }
    }

    // currency -> HIGH
    if (!isMissingValue(shipment.currency)) {
      const fA = getField(invoice.fields, 'currency');
      const valA = stringifyValue(fA?.value);
      const valS = stringifyValue(shipment.currency)!;
      if (valA !== null) {
        const cmp = compareTextValues(valA, valS, 'HIGH');
        if (!cmp.matched) {
          pushCandidate(
            makeCandidate({
              documentIds: docIds,
              fieldName: 'currency',
              discrepancyType: 'MISMATCH',
              valueA: valA,
              valueB: null,
              valueShipment: valS,
              severity: cmp.severity,
              explanation:
                `Commercial Invoice currency ("${valA}"${formatSnippetSuffix(fA)}) does not match Shipment record ("${valS}").`,
              recommendedAction: 'Verify currency code on the Commercial Invoice and Shipment record.',
            }),
          );
        }
      }
    }

    // declaredValue -> HIGH
    if (shipment.declaredValue !== null && shipment.declaredValue !== undefined) {
      const fA = getField(invoice.fields, 'declaredValue');
      const numA = parseNumber(fA?.value);
      if (numA !== null && Math.abs(numA - shipment.declaredValue) > 0.01) {
        pushCandidate(
          makeCandidate({
            documentIds: docIds,
            fieldName: 'declaredValue',
            discrepancyType: 'MISMATCH',
            valueA: String(numA),
            valueB: null,
            valueShipment: String(shipment.declaredValue),
            severity: 'HIGH',
            explanation:
              `Commercial Invoice declaredValue (${numA}${formatSnippetSuffix(fA)}) does not match Shipment record (${shipment.declaredValue}).`,
            recommendedAction: 'Reconcile declared customs value between the Commercial Invoice and Shipment.',
          }),
        );
      }
    }

    // exporter -> HIGH
    if (!isMissingValue(shipment.exporter)) {
      const fA = getField(invoice.fields, 'exporter');
      const valA = stringifyValue(fA?.value);
      const valS = stringifyValue(shipment.exporter)!;
      if (valA !== null) {
        const cmp = compareTextValues(valA, valS, 'HIGH');
        if (!cmp.matched) {
          pushCandidate(
            makeCandidate({
              documentIds: docIds,
              fieldName: 'exporter',
              discrepancyType: 'MISMATCH',
              valueA: valA,
              valueB: null,
              valueShipment: valS,
              severity: cmp.severity,
              explanation:
                `Commercial Invoice exporter ("${valA}"${formatSnippetSuffix(fA)}) does not match Shipment record ("${valS}").`,
              recommendedAction: 'Verify exporter on the Commercial Invoice against the Shipment record.',
            }),
          );
        }
      }
    }

    // consignee -> HIGH (normalized legal party name: one-way containment or Jaccard >= 0.9)
    if (!isMissingValue(shipment.consignee)) {
      const fA = getField(invoice.fields, 'consignee');
      const valA = stringifyValue(fA?.value);
      const valS = stringifyValue(shipment.consignee)!;
      if (valA !== null && !matchesConsigneeAgainstShipment(valA, valS)) {
        pushCandidate(
          makeCandidate({
            documentIds: docIds,
            fieldName: 'consignee',
            discrepancyType: 'MISMATCH',
            valueA: valA,
            valueB: null,
            valueShipment: valS,
            severity: 'HIGH',
            explanation:
              `Commercial Invoice consignee ("${valA}"${formatSnippetSuffix(fA)}) does not match Shipment record ("${valS}").`,
            recommendedAction: 'Verify consignee on the Commercial Invoice against the Shipment record.',
          }),
        );
      }
    }

    // destination -> MEDIUM (structured city + country/ISO-2 or UN/LOCODE; fallback to destination string)
    const destTarget = resolveShipmentDestinationTarget(shipment);
    if (destTarget.hasTarget) {
      const fA = getField(invoice.fields, 'destination');
      const valA = stringifyValue(fA?.value);
      if (valA === null) {
        pushCandidate(
          makeCandidate({
            documentIds: docIds,
            fieldName: 'destination',
            discrepancyType: 'MISSING',
            valueA: null,
            valueB: null,
            valueShipment: destTarget.expectedLabel,
            severity: 'MEDIUM',
            explanation:
              `Commercial Invoice destination is missing or empty, expected Shipment destination ("${destTarget.expectedLabel}").`,
            recommendedAction: 'Verify destination on the Commercial Invoice against the Shipment record.',
          }),
        );
      } else {
        const cmp = compareDestinationAgainstShipment(valA, destTarget);
        if (!cmp.matched) {
          pushCandidate(
            makeCandidate({
              documentIds: docIds,
              fieldName: 'destination',
              discrepancyType: 'MISMATCH',
              valueA: valA,
              valueB: null,
              valueShipment: destTarget.expectedLabel,
              severity: cmp.severity,
              explanation:
                `Commercial Invoice destination ("${valA}"${formatSnippetSuffix(fA)}) does not match Shipment record ("${destTarget.expectedLabel}").`,
              recommendedAction: 'Verify destination on the Commercial Invoice against the Shipment record.',
            }),
          );
        }
      }
    }

    // countryOfOrigin vs shipment.originCountry -> MEDIUM
    if (!isMissingValue(shipment.originCountry)) {
      const fA = getField(invoice.fields, 'countryOfOrigin');
      const valA = stringifyValue(fA?.value);
      const valS = stringifyValue(shipment.originCountry)!;
      if (valA !== null && !countriesMatch(valA, valS)) {
        pushCandidate(
          makeCandidate({
            documentIds: docIds,
            fieldName: 'countryOfOrigin',
            discrepancyType: 'MISMATCH',
            valueA: valA,
            valueB: null,
            valueShipment: valS,
            severity: 'MEDIUM',
            explanation:
              `Commercial Invoice countryOfOrigin ("${valA}"${formatSnippetSuffix(fA)}) conflicts with Shipment origin country ("${valS}").`,
            recommendedAction: 'Confirm country of origin on the Commercial Invoice against the Shipment origin location.',
          }),
        );
      }
    }
  }

  // -------------------------------------------------------------------------
  // 4. Packing List vs Shipment
  // -------------------------------------------------------------------------
  if (packingList && shipment) {
    const docIds = [packingList.documentVersionId];

    // quantity -> HIGH
    if (shipment.quantity !== null && shipment.quantity !== undefined) {
      const fA = getField(packingList.fields, 'quantity');
      const numA = parseNumber(fA?.value);
      if (numA !== null && numA !== shipment.quantity) {
        pushCandidate(
          makeCandidate({
            documentIds: docIds,
            fieldName: 'quantity',
            discrepancyType: 'MISMATCH',
            valueA: String(numA),
            valueB: null,
            valueShipment: String(shipment.quantity),
            severity: 'HIGH',
            explanation:
              `Packing List quantity (${numA}${formatSnippetSuffix(fA)}) does not match Shipment record (${shipment.quantity}).`,
            recommendedAction: 'Confirm package/unit quantity between the Packing List and Shipment record.',
          }),
        );
      }
    }

    // grossWeight & netWeight (with tolerance) -> MEDIUM
    for (const weightField of ['grossWeight', 'netWeight'] as const) {
      const shipWeight = shipment[weightField];
      if (shipWeight === null || shipWeight === undefined) continue;
      const fA = getField(packingList.fields, weightField);
      const numA = parseNumber(fA?.value, true);
      if (numA !== null) {
        const pctDiff = computePercentDiff(numA, shipWeight);
        if (pctDiff > tolerancePct) {
          pushCandidate(
            makeCandidate({
              documentIds: docIds,
              fieldName: weightField,
              discrepancyType: 'MISMATCH',
              valueA: String(numA),
              valueB: null,
              valueShipment: String(shipWeight),
              severity: 'MEDIUM',
              explanation:
                `Packing List ${weightField} (${numA}${formatSnippetSuffix(fA)}) differs from Shipment record (${shipWeight}) ` +
                `by ${pctDiff.toFixed(2)}%, exceeding ${tolerancePct}% tolerance.`,
              recommendedAction: `Update ${weightField} on the Packing List or Shipment record after verifying scale tickets.`,
            }),
          );
        }
      }
    }

    // countryOfOrigin vs shipment.originCountry -> MEDIUM
    if (!isMissingValue(shipment.originCountry)) {
      const fA = getField(packingList.fields, 'countryOfOrigin');
      const valA = stringifyValue(fA?.value);
      const valS = stringifyValue(shipment.originCountry)!;
      if (valA !== null && !countriesMatch(valA, valS)) {
        pushCandidate(
          makeCandidate({
            documentIds: docIds,
            fieldName: 'countryOfOrigin',
            discrepancyType: 'MISMATCH',
            valueA: valA,
            valueB: null,
            valueShipment: valS,
            severity: 'MEDIUM',
            explanation:
              `Packing List countryOfOrigin ("${valA}"${formatSnippetSuffix(fA)}) conflicts with Shipment origin country ("${valS}").`,
            recommendedAction: 'Confirm country of origin on the Packing List against the Shipment origin location.',
          }),
        );
      }
    }
  }

  // -------------------------------------------------------------------------
  // 5. Bill of Lading vs Shipment
  // -------------------------------------------------------------------------
  if (bol && shipment) {
    const docIds = [bol.documentVersionId];

    // shipmentReference -> HIGH
    if (!isMissingValue(shipment.reference)) {
      const fA = getField(bol.fields, 'shipmentReference');
      const valA = stringifyValue(fA?.value);
      const valS = stringifyValue(shipment.reference)!;
      if (valA !== null) {
        const cmp = compareTextValues(valA, valS, 'HIGH');
        if (!cmp.matched) {
          pushCandidate(
            makeCandidate({
              documentIds: docIds,
              fieldName: 'shipmentReference',
              discrepancyType: 'MISMATCH',
              valueA: valA,
              valueB: null,
              valueShipment: valS,
              severity: cmp.severity,
              explanation:
                `Bill of Lading shipmentReference ("${valA}"${formatSnippetSuffix(fA)}) does not match Shipment record ("${valS}").`,
              recommendedAction: 'Reconcile shipmentReference between the Bill of Lading and Shipment record with the carrier.',
            }),
          );
        }
      }
    }

    // consignee -> HIGH (normalized legal party name: one-way containment or Jaccard >= 0.9)
    if (!isMissingValue(shipment.consignee)) {
      const fA = getField(bol.fields, 'consignee');
      const valA = stringifyValue(fA?.value);
      const valS = stringifyValue(shipment.consignee)!;
      if (valA === null) {
        pushCandidate(
          makeCandidate({
            documentIds: docIds,
            fieldName: 'consignee',
            discrepancyType: 'MISSING',
            valueA: null,
            valueB: null,
            valueShipment: valS,
            severity: 'HIGH',
            explanation:
              `Bill of Lading consignee is missing or empty, expected Shipment consignee ("${valS}").`,
            recommendedAction: 'Reconcile consignee between the Bill of Lading and Shipment record with the carrier.',
          }),
        );
      } else if (!matchesConsigneeAgainstShipment(valA, valS)) {
        pushCandidate(
          makeCandidate({
            documentIds: docIds,
            fieldName: 'consignee',
            discrepancyType: 'MISMATCH',
            valueA: valA,
            valueB: null,
            valueShipment: valS,
            severity: 'HIGH',
            explanation:
              `Bill of Lading consignee ("${valA}"${formatSnippetSuffix(fA)}) does not match Shipment record ("${valS}").`,
            recommendedAction: 'Reconcile consignee between the Bill of Lading and Shipment record with the carrier.',
          }),
        );
      }
    }

    // destination -> MEDIUM (structured city + country/ISO-2 or UN/LOCODE; fallback to destination string)
    const destTarget = resolveShipmentDestinationTarget(shipment);
    if (destTarget.hasTarget) {
      const fA = getField(bol.fields, 'destination');
      const valA = stringifyValue(fA?.value);
      if (valA === null) {
        pushCandidate(
          makeCandidate({
            documentIds: docIds,
            fieldName: 'destination',
            discrepancyType: 'MISSING',
            valueA: null,
            valueB: null,
            valueShipment: destTarget.expectedLabel,
            severity: 'MEDIUM',
            explanation:
              `Bill of Lading destination is missing or empty, expected Shipment destination ("${destTarget.expectedLabel}").`,
            recommendedAction: 'Reconcile destination between the Bill of Lading and Shipment record with the carrier.',
          }),
        );
      } else {
        const cmp = compareDestinationAgainstShipment(valA, destTarget);
        if (!cmp.matched) {
          pushCandidate(
            makeCandidate({
              documentIds: docIds,
              fieldName: 'destination',
              discrepancyType: 'MISMATCH',
              valueA: valA,
              valueB: null,
              valueShipment: destTarget.expectedLabel,
              severity: cmp.severity,
              explanation:
                `Bill of Lading destination ("${valA}"${formatSnippetSuffix(fA)}) does not match Shipment record ("${destTarget.expectedLabel}").`,
              recommendedAction: 'Reconcile destination between the Bill of Lading and Shipment record with the carrier.',
            }),
          );
        }
      }
    }

    // dates -> LOW
    const shipDateRaw = shipment.pickupDate ?? shipment.deliveryDate;
    if (shipDateRaw !== null && shipDateRaw !== undefined) {
      const fA = getField(bol.fields, 'dates');
      const docDate = normalizeDateString(fA?.value);
      const shipDate = normalizeDateString(shipDateRaw);
      if (docDate !== null && shipDate !== null && docDate !== shipDate) {
        pushCandidate(
          makeCandidate({
            documentIds: docIds,
            fieldName: 'dates',
            discrepancyType: 'MISMATCH',
            valueA: docDate,
            valueB: null,
            valueShipment: shipDate,
            severity: 'LOW',
            explanation:
              `Bill of Lading date (${docDate}${formatSnippetSuffix(fA)}) differs from Shipment date (${shipDate}).`,
            recommendedAction: 'Verify vessel/pickup schedule dates between the Bill of Lading and Shipment record.',
          }),
        );
      }
    }
  }

  return candidates;
}
