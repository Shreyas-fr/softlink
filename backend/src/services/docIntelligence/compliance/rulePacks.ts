import { isEuMemberState, isGccMemberState } from './referenceData.js';

/**
 * Versioned, Effective-Dated Trade Compliance Rule Packs for OneShip Phase 4.
 *
 * Supports:
 * - Stable rule IDs, semantic versions, effectiveFrom / effectiveUntil dates
 * - Corridor applicability across: IN->EU, IN->US, IN->GB, IN->AE/GCC, EU->US,
 *   CN/SG->EU/US, and GLOBAL_BASELINE
 * - Explicit source references, required evidence, and human-review metadata
 */

export type ComplianceRuleSeverity = 'BLOCKING' | 'WARNING' | 'ADVISORY';

export type CompliancePredicateType =
  | 'DOCUMENT_PRESENT'
  | 'HS_CODE_FORMAT'
  | 'ISO_4217_CURRENCY'
  | 'GROSS_WEIGHT_POSITIVE'
  | 'WEIGHT_CONSISTENCY'
  | 'INCOTERMS_VALID'
  | 'CORRIDOR_ADVISORY_DOC';

export interface GovernedComplianceRule {
  ruleId: string;
  version: string;
  label: string;
  effectiveFrom: string; // ISO-8601 UTC timestamp
  effectiveUntil: string | null; // null = currently open-ended
  corridorApplicability: readonly string[];
  severity: ComplianceRuleSeverity;
  sourceReference: string;
  requiredEvidence: string;
  humanReviewRequired: boolean;
  predicateType: CompliancePredicateType;
  predicateConfig: Readonly<Record<string, unknown>>;
}

export interface ComplianceRulePack {
  rulePackId: string;
  version: string;
  corridorGroup: string;
  effectiveFrom: string;
  effectiveUntil: string | null;
  sourceAuthority: string;
  rules: readonly GovernedComplianceRule[];
}

function buildBaselineRules(effectiveFrom: string, effectiveUntil: string | null, version: string, corridors: readonly string[]): GovernedComplianceRule[] {
  return [
    {
      ruleId: 'BASE_DOC_COMMERCIAL_INVOICE',
      version,
      label: 'Commercial Invoice Present',
      effectiveFrom,
      effectiveUntil,
      corridorApplicability: corridors,
      severity: 'BLOCKING',
      sourceReference: 'WCO SAFE Framework / Standard International Export Documentation',
      requiredEvidence: 'Latest non-quarantined COMMERCIAL_INVOICE document version (verified/approved)',
      humanReviewRequired: true,
      predicateType: 'DOCUMENT_PRESENT',
      predicateConfig: { documentType: 'COMMERCIAL_INVOICE', mandatory: true },
    },
    {
      ruleId: 'BASE_DOC_PACKING_LIST',
      version,
      label: 'Packing List Present',
      effectiveFrom,
      effectiveUntil,
      corridorApplicability: corridors,
      severity: 'BLOCKING',
      sourceReference: 'WCO SAFE Framework / Standard International Export Documentation',
      requiredEvidence: 'Latest non-quarantined PACKING_LIST document version (verified/approved)',
      humanReviewRequired: true,
      predicateType: 'DOCUMENT_PRESENT',
      predicateConfig: { documentType: 'PACKING_LIST', mandatory: true },
    },
    {
      ruleId: 'BASE_DOC_TRANSPORT',
      version,
      label: 'Bill of Lading / Air Waybill Present',
      effectiveFrom,
      effectiveUntil,
      corridorApplicability: corridors,
      severity: 'ADVISORY',
      sourceReference: 'UN/CEFACT Multimodal Transport Documentation',
      requiredEvidence: 'Latest non-quarantined BILL_OF_LADING or AIR_WAYBILL document version',
      humanReviewRequired: true,
      predicateType: 'DOCUMENT_PRESENT',
      predicateConfig: { documentType: 'BILL_OF_LADING', alternateTypes: ['AIR_WAYBILL'], mandatory: false },
    },
    {
      ruleId: 'BASE_HS_CODE_FORMAT',
      version,
      label: 'HS / Tariff Code Pattern (6–10 digits, WCO Ch. 01–97)',
      effectiveFrom,
      effectiveUntil,
      corridorApplicability: corridors,
      severity: 'WARNING',
      sourceReference: 'WCO Harmonized System 2022 Nomenclature (format/chapter check only; not official tariff validation)',
      requiredEvidence: 'Verified hsCode or cargo description containing a 6–10 digit HS code in valid WCO chapter',
      humanReviewRequired: true,
      predicateType: 'HS_CODE_FORMAT',
      predicateConfig: { minDigits: 6, maxDigits: 10 },
    },
    {
      ruleId: 'BASE_ISO_4217_CURRENCY',
      version,
      label: 'ISO-4217 Currency Declared',
      effectiveFrom,
      effectiveUntil,
      corridorApplicability: corridors,
      severity: 'WARNING',
      sourceReference: 'ISO 4217 Active Currency Code List',
      requiredEvidence: 'Verified 3-letter ISO-4217 currency code on Commercial Invoice',
      humanReviewRequired: false,
      predicateType: 'ISO_4217_CURRENCY',
      predicateConfig: {},
    },
    {
      ruleId: 'BASE_GROSS_WEIGHT_POSITIVE',
      version,
      label: 'Positive Gross Weight Declared',
      effectiveFrom,
      effectiveUntil,
      corridorApplicability: corridors,
      severity: 'WARNING',
      sourceReference: 'SOLAS VGM / International Shipping Weight Declaration Standards',
      requiredEvidence: 'Verified positive grossWeight (> 0) on Packing List or Commercial Invoice',
      humanReviewRequired: false,
      predicateType: 'GROSS_WEIGHT_POSITIVE',
      predicateConfig: {},
    },
    {
      ruleId: 'BASE_WEIGHT_NET_LE_GROSS',
      version,
      label: 'Net Weight Does Not Exceed Gross Weight',
      effectiveFrom,
      effectiveUntil,
      corridorApplicability: corridors,
      severity: 'WARNING',
      sourceReference: 'International Freight Weight Consistency Check',
      requiredEvidence: 'Verified netWeight <= grossWeight when both are declared',
      humanReviewRequired: false,
      predicateType: 'WEIGHT_CONSISTENCY',
      predicateConfig: {},
    },
    {
      ruleId: 'BASE_INCOTERMS_2020',
      version,
      label: 'ICC Incoterms® 2020 Trade Term Valid',
      effectiveFrom,
      effectiveUntil,
      corridorApplicability: corridors,
      severity: 'ADVISORY',
      sourceReference: 'ICC Publication No. 723E (Incoterms® 2020)',
      requiredEvidence: 'Verified 3-letter Incoterms 2020 code on Commercial Invoice',
      humanReviewRequired: false,
      predicateType: 'INCOTERMS_VALID',
      predicateConfig: {},
    },
  ];
}

export const COMPLIANCE_RULE_PACKS: readonly ComplianceRulePack[] = Object.freeze([
  // --- Historical 2025 pack for IN->EU (demonstrates effective-date rule versioning) ---
  {
    rulePackId: 'IN_EU_EXPORT',
    version: '2025.1.0',
    corridorGroup: 'IN_EU',
    effectiveFrom: '2025-01-01T00:00:00Z',
    effectiveUntil: '2026-01-01T00:00:00Z',
    sourceAuthority: 'European Commission DG TAXUD / CBIC India (Pre-ICS2-R3 baseline)',
    rules: [
      ...buildBaselineRules('2025-01-01T00:00:00Z', '2026-01-01T00:00:00Z', '2025.1.0', ['IN->EU']),
      {
        ruleId: 'IN_EU_DOC_COO',
        version: '2025.1.0',
        label: 'Certificate of Origin (REX / GSP)',
        effectiveFrom: '2025-01-01T00:00:00Z',
        effectiveUntil: '2026-01-01T00:00:00Z',
        corridorApplicability: ['IN->EU'],
        severity: 'ADVISORY',
        sourceReference: 'EU Union Customs Code (Reg. 952/2013) — Registered Exporter (REX) System',
        requiredEvidence: 'CERTIFICATE_OF_ORIGIN document version if claiming preferential tariff',
        humanReviewRequired: true,
        predicateType: 'DOCUMENT_PRESENT',
        predicateConfig: { documentType: 'CERTIFICATE_OF_ORIGIN', mandatory: false },
      },
    ],
  },
  // --- Current 2026 pack for IN->EU (adds EU ICS2 Release 3 ENS advisory) ---
  {
    rulePackId: 'IN_EU_EXPORT',
    version: '2026.1.0',
    corridorGroup: 'IN_EU',
    effectiveFrom: '2026-01-01T00:00:00Z',
    effectiveUntil: null,
    sourceAuthority: 'European Commission DG TAXUD (UCC & ICS2 Release 3) / CBIC India',
    rules: [
      ...buildBaselineRules('2026-01-01T00:00:00Z', null, '2026.1.0', ['IN->EU']),
      {
        ruleId: 'IN_EU_DOC_COO',
        version: '2026.1.0',
        label: 'Certificate of Origin (REX / GSP)',
        effectiveFrom: '2026-01-01T00:00:00Z',
        effectiveUntil: null,
        corridorApplicability: ['IN->EU'],
        severity: 'ADVISORY',
        sourceReference: 'EU Union Customs Code (Reg. 952/2013) — Registered Exporter (REX) System',
        requiredEvidence: 'CERTIFICATE_OF_ORIGIN document version if claiming preferential tariff',
        humanReviewRequired: true,
        predicateType: 'DOCUMENT_PRESENT',
        predicateConfig: { documentType: 'CERTIFICATE_OF_ORIGIN', mandatory: false },
      },
      {
        ruleId: 'EU_ICS2_ENS_ADVISORY',
        version: '2026.1.0',
        label: 'EU ICS2 Entry Summary Declaration (ENS) Advisory',
        effectiveFrom: '2026-01-01T00:00:00Z',
        effectiveUntil: null,
        corridorApplicability: ['IN->EU'],
        severity: 'ADVISORY',
        sourceReference: 'EU Commission Implementing Regulation (EU) 2023/1070 — ICS2 Release 3',
        requiredEvidence: 'ICS2 / ENS pre-arrival filing reference or 6-digit HS + consignee EORI confirmation',
        humanReviewRequired: true,
        predicateType: 'CORRIDOR_ADVISORY_DOC',
        predicateConfig: {
          documentTypes: ['ICS2_ENS', 'CUSTOMS_DECLARATION'],
          fileNameKeywords: ['ICS2', 'ENS'],
          advisoryMessage: 'EU ICS2 Release 3 requires Entry Summary Declaration (ENS) with 6-digit HS code & EORI prior to arrival.',
        },
      },
    ],
  },
  // --- IN -> US ---
  {
    rulePackId: 'IN_US_EXPORT',
    version: '2026.1.0',
    corridorGroup: 'IN_US',
    effectiveFrom: '2026-01-01T00:00:00Z',
    effectiveUntil: null,
    sourceAuthority: 'US Customs and Border Protection (19 CFR Part 149) / CBIC India',
    rules: [
      ...buildBaselineRules('2026-01-01T00:00:00Z', null, '2026.1.0', ['IN->US']),
      {
        ruleId: 'US_ISF_10_PLUS_2',
        version: '2026.1.0',
        label: 'US CBP ISF 10+2 Filing (24h Pre-Lading)',
        effectiveFrom: '2026-01-01T00:00:00Z',
        effectiveUntil: null,
        corridorApplicability: ['IN->US'],
        severity: 'ADVISORY',
        sourceReference: '19 CFR Part 149 — Importer Security Filing (ISF 10+2)',
        requiredEvidence: 'ISF_10_PLUS_2 filing confirmation submitted >= 24h before vessel lading',
        humanReviewRequired: true,
        predicateType: 'CORRIDOR_ADVISORY_DOC',
        predicateConfig: {
          documentTypes: ['ISF_10_PLUS_2'],
          fileNameKeywords: ['ISF'],
          advisoryMessage: 'ISF 10+2 filing must be submitted to US CBP at least 24 hours prior to vessel lading for ocean shipments.',
        },
      },
    ],
  },
  // --- IN -> GB (Post-Brexit UK) ---
  {
    rulePackId: 'IN_GB_EXPORT',
    version: '2026.1.0',
    corridorGroup: 'IN_GB',
    effectiveFrom: '2026-01-01T00:00:00Z',
    effectiveUntil: null,
    sourceAuthority: 'HM Revenue & Customs (HMRC CDS & UK Global Tariff) / CBIC India',
    rules: [
      ...buildBaselineRules('2026-01-01T00:00:00Z', null, '2026.1.0', ['IN->GB']),
      {
        ruleId: 'IN_GB_DOC_COO',
        version: '2026.1.0',
        label: 'UK DCTS / Certificate of Origin Advisory',
        effectiveFrom: '2026-01-01T00:00:00Z',
        effectiveUntil: null,
        corridorApplicability: ['IN->GB'],
        severity: 'ADVISORY',
        sourceReference: 'UK Developing Countries Trading Scheme (DCTS) / HMRC CDS Guidance',
        requiredEvidence: 'CERTIFICATE_OF_ORIGIN document version when claiming DCTS preference',
        humanReviewRequired: true,
        predicateType: 'DOCUMENT_PRESENT',
        predicateConfig: { documentType: 'CERTIFICATE_OF_ORIGIN', mandatory: false },
      },
      {
        ruleId: 'UK_GB_EORI_ADVISORY',
        version: '2026.1.0',
        label: 'UK GB-EORI & CDS Entry Readiness',
        effectiveFrom: '2026-01-01T00:00:00Z',
        effectiveUntil: null,
        corridorApplicability: ['IN->GB'],
        severity: 'ADVISORY',
        sourceReference: 'HMRC Customs Declaration Service (CDS) — GB EORI Requirement',
        requiredEvidence: 'Importer GB-EORI reference confirmed on customs declaration or commercial invoice',
        humanReviewRequired: true,
        predicateType: 'CORRIDOR_ADVISORY_DOC',
        predicateConfig: {
          documentTypes: ['CUSTOMS_DECLARATION'],
          fileNameKeywords: ['CDS', 'EORI', 'UKGT'],
          advisoryMessage: 'UK imports require a GB-prefixed EORI number and UK Global Tariff (UKGT) commodity code in HMRC CDS.',
        },
      },
    ],
  },
  // --- IN -> AE / GCC ---
  {
    rulePackId: 'IN_GCC_EXPORT',
    version: '2026.1.0',
    corridorGroup: 'IN_GCC',
    effectiveFrom: '2026-01-01T00:00:00Z',
    effectiveUntil: null,
    sourceAuthority: 'GCC Common Customs Law / Dubai Customs / CBIC India (India-UAE CEPA)',
    rules: [
      ...buildBaselineRules('2026-01-01T00:00:00Z', null, '2026.1.0', ['IN->AE', 'IN->GCC']),
      {
        ruleId: 'IN_GCC_DOC_COO_MANDATORY',
        version: '2026.1.0',
        label: 'Certificate of Origin (GCC / India-UAE CEPA)',
        effectiveFrom: '2026-01-01T00:00:00Z',
        effectiveUntil: null,
        corridorApplicability: ['IN->AE', 'IN->GCC'],
        severity: 'BLOCKING',
        sourceReference: 'GCC Common Customs Law Art. 47 / India-UAE CEPA Rules of Origin',
        requiredEvidence: 'Verified CERTIFICATE_OF_ORIGIN document version (chamber-attested / CEPA CoO)',
        humanReviewRequired: true,
        predicateType: 'DOCUMENT_PRESENT',
        predicateConfig: { documentType: 'CERTIFICATE_OF_ORIGIN', mandatory: true },
      },
    ],
  },
  // --- EU -> US ---
  {
    rulePackId: 'EU_US_EXPORT',
    version: '2026.1.0',
    corridorGroup: 'EU_US',
    effectiveFrom: '2026-01-01T00:00:00Z',
    effectiveUntil: null,
    sourceAuthority: 'US CBP (19 CFR Part 149) / European Commission DG TAXUD',
    rules: [
      ...buildBaselineRules('2026-01-01T00:00:00Z', null, '2026.1.0', ['EU->US']),
      {
        ruleId: 'EU_US_ISF_10_PLUS_2',
        version: '2026.1.0',
        label: 'US CBP ISF 10+2 Filing (Transatlantic Ocean)',
        effectiveFrom: '2026-01-01T00:00:00Z',
        effectiveUntil: null,
        corridorApplicability: ['EU->US'],
        severity: 'ADVISORY',
        sourceReference: '19 CFR Part 149 — US CBP Importer Security Filing',
        requiredEvidence: 'ISF_10_PLUS_2 filing confirmation prior to vessel lading',
        humanReviewRequired: true,
        predicateType: 'CORRIDOR_ADVISORY_DOC',
        predicateConfig: {
          documentTypes: ['ISF_10_PLUS_2'],
          fileNameKeywords: ['ISF'],
          advisoryMessage: 'Ocean shipments from EU to US require ISF 10+2 filing >= 24h before lading and exporter EU EORI.',
        },
      },
    ],
  },
  // --- CN / SG -> EU / US ---
  {
    rulePackId: 'APAC_WEST_EXPORT',
    version: '2026.1.0',
    corridorGroup: 'APAC_WEST',
    effectiveFrom: '2026-01-01T00:00:00Z',
    effectiveUntil: null,
    sourceAuthority: 'DG TAXUD ICS2 / US CBP 19 CFR Part 149 / Singapore Customs / GACC',
    rules: [
      ...buildBaselineRules('2026-01-01T00:00:00Z', null, '2026.1.0', ['CN->EU', 'CN->US', 'SG->EU', 'SG->US']),
      {
        ruleId: 'APAC_WEST_SECURITY_FILING',
        version: '2026.1.0',
        label: 'Destination Advance Security Filing (ICS2 ENS / US ISF)',
        effectiveFrom: '2026-01-01T00:00:00Z',
        effectiveUntil: null,
        corridorApplicability: ['CN->EU', 'CN->US', 'SG->EU', 'SG->US'],
        severity: 'ADVISORY',
        sourceReference: 'EU ICS2 Release 3 / US CBP 19 CFR Part 149',
        requiredEvidence: 'Advance security filing document (ICS2_ENS for EU or ISF_10_PLUS_2 for US)',
        humanReviewRequired: true,
        predicateType: 'CORRIDOR_ADVISORY_DOC',
        predicateConfig: {
          documentTypes: ['ICS2_ENS', 'ISF_10_PLUS_2'],
          fileNameKeywords: ['ICS2', 'ENS', 'ISF'],
          advisoryMessage: 'CN/SG shipments to EU or US require destination advance security filing (ICS2 ENS or US ISF 10+2).',
        },
      },
    ],
  },
  // --- Global Baseline Fallback ---
  {
    rulePackId: 'GLOBAL_BASELINE',
    version: '2026.1.0',
    corridorGroup: 'GENERIC',
    effectiveFrom: '2026-01-01T00:00:00Z',
    effectiveUntil: null,
    sourceAuthority: 'WCO SAFE Framework / Standard International Trade Documentation',
    rules: buildBaselineRules('2026-01-01T00:00:00Z', null, '2026.1.0', ['*']),
  },
]);

export function resolveCorridorGroup(originIso2: string, destIso2: string): string {
  if (originIso2 === 'IN' && isEuMemberState(destIso2)) return 'IN_EU';
  if (originIso2 === 'IN' && destIso2 === 'US') return 'IN_US';
  if (originIso2 === 'IN' && destIso2 === 'GB') return 'IN_GB';
  if (originIso2 === 'IN' && isGccMemberState(destIso2)) return 'IN_GCC';
  if (isEuMemberState(originIso2) && destIso2 === 'US') return 'EU_US';
  if ((originIso2 === 'CN' || originIso2 === 'SG') && (isEuMemberState(destIso2) || destIso2 === 'US')) {
    return 'APAC_WEST';
  }
  return 'GENERIC';
}

export function selectActiveRulePack(
  originIso2: string,
  destIso2: string,
  asOfDate: Date = new Date(),
): ComplianceRulePack {
  const group = resolveCorridorGroup(originIso2, destIso2);
  const ts = asOfDate.getTime();

  const matching = COMPLIANCE_RULE_PACKS.filter((pack) => {
    if (pack.corridorGroup !== group) return false;
    const fromTs = Date.parse(pack.effectiveFrom);
    const untilTs = pack.effectiveUntil ? Date.parse(pack.effectiveUntil) : Number.POSITIVE_INFINITY;
    return ts >= fromTs && ts < untilTs;
  });

  if (matching.length > 0) {
    // Prefer latest effectiveFrom if multiple match
    matching.sort((a, b) => Date.parse(b.effectiveFrom) - Date.parse(a.effectiveFrom));
    return matching[0];
  }

  // Fallback to latest pack in corridorGroup, or GLOBAL_BASELINE
  const sameGroup = COMPLIANCE_RULE_PACKS.filter((p) => p.corridorGroup === group);
  if (sameGroup.length > 0) {
    sameGroup.sort((a, b) => Date.parse(b.effectiveFrom) - Date.parse(a.effectiveFrom));
    return sameGroup[0];
  }

  return COMPLIANCE_RULE_PACKS.find((p) => p.rulePackId === 'GLOBAL_BASELINE')!;
}
