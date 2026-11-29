import {
  getReferenceDataVersions,
  HS_REFERENCE_DISCLAIMER,
  INCOTERMS_2020_SET,
  ISO_4217_CURRENCY_SET,
  isValidWcoHs2022Chapter,
  normalizeCountryIso2,
} from './referenceData.js';
import {
  selectActiveRulePack,
  type ComplianceRulePack,
  type ComplianceRuleSeverity,
  type GovernedComplianceRule,
} from './rulePacks.js';

/**
 * OneShip Phase 4 Trade Compliance Evaluator — Pure, Deterministic Engine.
 *
 * Three explicit classification states:
 * - PASS: Deterministic rule passed with sufficient verified evidence.
 * - REVIEW_REQUIRED: Evidence is missing, ambiguous, unverified, conflicting,
 *   or requires human interpretation.
 * - FAIL: Confirmed deterministic rule violation on verified evidence (or a
 *   quarantined malicious document submitted in place of a mandatory document).
 *
 * INVARIANT: Missing information or unverified AI extraction is NEVER classified
 * as FAIL (confirmed compliance failure).
 */

export const EVALUATOR_VERSION = 'oneship-compliance-evaluator@4.0.0' as const;

export const PHASE4_COMPLIANCE_DISCLAIMER =
  'Automated pre-shipment compliance assessment — advisory only and not an official customs determination or binding tariff ruling.' as const;

export type ComplianceResultStatus = 'PASS' | 'REVIEW_REQUIRED' | 'FAIL';

export interface ComplianceDocumentEvidenceInput {
  id: string; // DocumentVersion.id
  documentType: string;
  version: number;
  isLatest: boolean;
  approvalStatus?: string | null;
  verificationStatus?: string | null; // VERIFIED | UNVERIFIED | null
  fileName?: string | null;
  sha256?: string | null;
  sourcePage?: number | null;
  extractedFields?: Record<string, unknown> | null;
}

export interface ComplianceOverrideReference {
  id: string;
  ruleId: string;
  ruleVersion: string;
  overrideDecision: 'WAIVED' | 'ACKNOWLEDGED' | 'ACCEPTED_RISK' | string;
  justification: string;
  reviewerId: string;
  reviewerRole: string;
  createdAt: string;
  expiresAt?: string | null;
}

export interface EvaluateComplianceInput {
  shipmentId: string;
  originCountry?: string | null;
  destinationCountry?: string | null;
  cargoDescription?: string | null;
  documents: ComplianceDocumentEvidenceInput[];
  overrides?: ComplianceOverrideReference[];
  asOfDate?: Date;
}

export interface ComplianceFinding {
  ruleId: string;
  ruleVersion: string;
  label: string;
  severity: ComplianceRuleSeverity;
  status: ComplianceResultStatus; // Original immutable finding status
  effectiveStatus: ComplianceResultStatus; // Status after active human override (if any)
  detail: string;
  sourceReference: string;
  requiredEvidence: string;
  humanReviewRequired: boolean;
  documentVersionIds: string[];
  documentSha256s: string[];
  sourcePage: number | null;
  evidence: Record<string, unknown> | null;
  verificationStatus: 'VERIFIED' | 'UNVERIFIED' | 'MIXED' | 'MISSING';
  overrideRefs: ComplianceOverrideReference[];
}

export interface DocumentManifestEntry {
  documentVersionId: string;
  documentType: string;
  version: number;
  fileName: string | null;
  sha256: string | null;
  approvalStatus: string | null;
  verificationStatus: string | null;
  excludedReason?: string;
}

export interface Phase4ComplianceEvaluation {
  shipmentId: string;
  corridor: string;
  originCountry: string;
  destinationCountry: string;
  rulePackId: string;
  rulePackVersion: string;
  rulePackSourceAuthority: string;
  evaluatorVersion: typeof EVALUATOR_VERSION;
  evaluatedAt: string;
  overallStatus: ComplianceResultStatus;
  complianceScore: number;
  hsCodeDetected: string | null;
  missingMandatoryDocs: string[];
  missingRecommendedDocs: string[];
  findings: ComplianceFinding[];
  documentManifest: DocumentManifestEntry[];
  referenceDataVersions: ReturnType<typeof getReferenceDataVersions>;
  disclaimer: typeof PHASE4_COMPLIANCE_DISCLAIMER;
}

function isDocVerified(doc: ComplianceDocumentEvidenceInput): boolean {
  const vs = (doc.verificationStatus ?? '').toUpperCase();
  const ap = (doc.approvalStatus ?? '').toUpperCase();
  return vs === 'VERIFIED' || ap === 'APPROVED';
}

function unwrapFieldValue(raw: unknown): unknown {
  if (raw && typeof raw === 'object' && 'value' in (raw as Record<string, unknown>)) {
    return (raw as Record<string, unknown>).value;
  }
  return raw;
}

function extractString(fields: Record<string, unknown> | null | undefined, keys: string[]): string | null {
  if (!fields) return null;
  for (const k of keys) {
    const val = unwrapFieldValue(fields[k]);
    if (typeof val === 'string' && val.trim().length > 0) return val.trim();
    if (typeof val === 'number' && Number.isFinite(val)) return String(val);
  }
  return null;
}

function extractNumber(fields: Record<string, unknown> | null | undefined, keys: string[]): number | null {
  if (!fields) return null;
  for (const k of keys) {
    const raw = unwrapFieldValue(fields[k]);
    if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
    if (typeof raw === 'string') {
      const cleaned = raw.replace(/,/g, '').match(/-?\d+(?:\.\d+)?/);
      if (cleaned) {
        const parsed = Number(cleaned[0]);
        if (Number.isFinite(parsed)) return parsed;
      }
    }
  }
  return null;
}

function extractHsCandidate(raw: string): { formatted: string; digits: string } | null {
  const dotted = raw.match(/\b(\d{4}\.\d{2}(?:\.\d{2,4})?)\b/);
  if (dotted) {
    const formatted = dotted[1];
    return { formatted, digits: formatted.replace(/\./g, '') };
  }
  const plain = raw.match(/\b(\d{6,10})\b/);
  if (plain) {
    return { formatted: plain[1], digits: plain[1] };
  }
  return null;
}

function evaluateRule(
  rule: GovernedComplianceRule,
  activeDocs: ComplianceDocumentEvidenceInput[],
  quarantinedDocs: ComplianceDocumentEvidenceInput[],
  input: EvaluateComplianceInput,
  corridor: string,
): Omit<ComplianceFinding, 'effectiveStatus' | 'overrideRefs'> {
  const base = {
    ruleId: rule.ruleId,
    ruleVersion: rule.version,
    label: rule.label,
    severity: rule.severity,
    sourceReference: rule.sourceReference,
    requiredEvidence: rule.requiredEvidence,
    humanReviewRequired: rule.humanReviewRequired,
  };

  switch (rule.predicateType) {
    case 'DOCUMENT_PRESENT': {
      const primaryType = String(rule.predicateConfig.documentType ?? '').toUpperCase();
      const altTypes = Array.isArray(rule.predicateConfig.alternateTypes)
        ? (rule.predicateConfig.alternateTypes as string[]).map((t) => t.toUpperCase())
        : [];
      const acceptedTypes = new Set([primaryType, ...altTypes]);
      const mandatory = Boolean(rule.predicateConfig.mandatory);

      const matching = activeDocs.filter((d) => acceptedTypes.has(d.documentType.trim().toUpperCase()));
      const matchingQuarantined = quarantinedDocs.filter((d) =>
        acceptedTypes.has(d.documentType.trim().toUpperCase()),
      );

      if (matching.length === 0) {
        if (mandatory && matchingQuarantined.length > 0) {
          return {
            ...base,
            status: 'FAIL',
            detail: `Only a QUARANTINED ${primaryType} version exists (${matchingQuarantined[0].fileName ?? matchingQuarantined[0].id}); quarantined files cannot satisfy mandatory compliance requirements.`,
            documentVersionIds: matchingQuarantined.map((d) => d.id),
            documentSha256s: matchingQuarantined.map((d) => d.sha256).filter((s): s is string => Boolean(s)),
            sourcePage: null,
            evidence: { documentType: primaryType, quarantinedCount: matchingQuarantined.length },
            verificationStatus: 'MISSING',
          };
        }
        return {
          ...base,
          status: 'REVIEW_REQUIRED',
          detail: mandatory
            ? `Mandatory ${primaryType} has not yet been uploaded for ${corridor} — missing evidence requires upload and human verification.`
            : `Recommended ${primaryType} is not uploaded for ${corridor} corridor.`,
          documentVersionIds: [],
          documentSha256s: [],
          sourcePage: null,
          evidence: { expectedDocumentTypes: Array.from(acceptedTypes), present: false },
          verificationStatus: 'MISSING',
        };
      }

      const verifiedDocs = matching.filter(isDocVerified);
      const docIds = matching.map((d) => d.id);
      const shas = matching.map((d) => d.sha256).filter((s): s is string => Boolean(s));

      if (verifiedDocs.length > 0) {
        return {
          ...base,
          status: 'PASS',
          detail: `${matching[0].documentType} v${matching[0].version} (${matching[0].fileName ?? matching[0].id}) uploaded and verified.`,
          documentVersionIds: docIds,
          documentSha256s: shas,
          sourcePage: matching[0].sourcePage ?? 1,
          evidence: {
            documentType: matching[0].documentType,
            version: matching[0].version,
            fileName: matching[0].fileName ?? null,
          },
          verificationStatus: 'VERIFIED',
        };
      }

      return {
        ...base,
        status: 'REVIEW_REQUIRED',
        detail: `${matching[0].documentType} v${matching[0].version} (${matching[0].fileName ?? matching[0].id}) is uploaded, but extraction/approval is still UNVERIFIED — human review required.`,
        documentVersionIds: docIds,
        documentSha256s: shas,
        sourcePage: matching[0].sourcePage ?? 1,
        evidence: {
          documentType: matching[0].documentType,
          version: matching[0].version,
          fileName: matching[0].fileName ?? null,
          verificationStatus: matching[0].verificationStatus ?? 'UNVERIFIED',
        },
        verificationStatus: 'UNVERIFIED',
      };
    }

    case 'CORRIDOR_ADVISORY_DOC': {
      const docTypes = Array.isArray(rule.predicateConfig.documentTypes)
        ? (rule.predicateConfig.documentTypes as string[]).map((t) => t.toUpperCase())
        : [];
      const keywords = Array.isArray(rule.predicateConfig.fileNameKeywords)
        ? (rule.predicateConfig.fileNameKeywords as string[]).map((k) => k.toUpperCase())
        : [];
      const advisoryMessage = String(rule.predicateConfig.advisoryMessage ?? 'Corridor filing advisory.');

      const matched = activeDocs.filter(
        (d) =>
          docTypes.includes(d.documentType.trim().toUpperCase()) ||
          keywords.some((kw) => (d.fileName ?? '').toUpperCase().includes(kw)),
      );

      if (matched.length === 0) {
        return {
          ...base,
          status: 'REVIEW_REQUIRED',
          detail: advisoryMessage,
          documentVersionIds: [],
          documentSha256s: [],
          sourcePage: null,
          evidence: { corridor, advisoryDocFound: false },
          verificationStatus: 'MISSING',
        };
      }

      const verified = matched.some(isDocVerified);
      return {
        ...base,
        status: verified ? 'PASS' : 'REVIEW_REQUIRED',
        detail: verified
          ? `Corridor filing evidence (${matched[0].fileName ?? matched[0].documentType}) verified.`
          : `Corridor filing document (${matched[0].fileName ?? matched[0].documentType}) detected but UNVERIFIED — human review required.`,
        documentVersionIds: matched.map((d) => d.id),
        documentSha256s: matched.map((d) => d.sha256).filter((s): s is string => Boolean(s)),
        sourcePage: matched[0].sourcePage ?? 1,
        evidence: { corridor, fileName: matched[0].fileName ?? null },
        verificationStatus: verified ? 'VERIFIED' : 'UNVERIFIED',
      };
    }

    case 'HS_CODE_FORMAT': {
      const explicitCandidates: Array<{
        doc: ComplianceDocumentEvidenceInput;
        raw: string;
        parsed: { formatted: string; digits: string } | null;
        verified: boolean;
      }> = [];

      for (const doc of activeDocs) {
        const rawHs = extractString(doc.extractedFields, [
          'hsCode',
          'hs_code',
          'tariffCode',
          'harmonizedCode',
          'commodityCode',
        ]);
        if (rawHs) {
          explicitCandidates.push({
            doc,
            raw: rawHs,
            parsed: extractHsCandidate(rawHs),
            verified: isDocVerified(doc),
          });
          continue;
        }
        const cargoDesc = extractString(doc.extractedFields, ['cargoDescription', 'description', 'goodsDescription']);
        if (cargoDesc) {
          const parsed = extractHsCandidate(cargoDesc);
          if (parsed) {
            explicitCandidates.push({
              doc,
              raw: parsed.formatted,
              parsed,
              verified: isDocVerified(doc),
            });
          }
        }
      }

      if (explicitCandidates.length === 0) {
        if (input.cargoDescription) {
          const parsed = extractHsCandidate(input.cargoDescription);
          if (parsed && isValidWcoHs2022Chapter(parsed.digits)) {
            return {
              ...base,
              status: 'REVIEW_REQUIRED',
              detail: `HS pattern ${parsed.formatted} found only in shipment cargo description (not in a verified shipping document). ${HS_REFERENCE_DISCLAIMER}`,
              documentVersionIds: [],
              documentSha256s: [],
              sourcePage: null,
              evidence: { hsCode: parsed.formatted, source: 'shipment.cargoDescription' },
              verificationStatus: 'UNVERIFIED',
            };
          }
        }
        return {
          ...base,
          status: 'REVIEW_REQUIRED',
          detail: `No 6–10 digit HS / Harmonized Tariff code found in shipping documents — human entry/review required. ${HS_REFERENCE_DISCLAIMER}`,
          documentVersionIds: [],
          documentSha256s: [],
          sourcePage: null,
          evidence: null,
          verificationStatus: 'MISSING',
        };
      }

      // Check for confirmed invalid HS format or invalid WCO chapter on a VERIFIED document -> FAIL
      const verifiedInvalid = explicitCandidates.find(
        (c) => c.verified && (!c.parsed || !isValidWcoHs2022Chapter(c.parsed.digits)),
      );
      if (verifiedInvalid) {
        return {
          ...base,
          status: 'FAIL',
          detail: `Verified document ${verifiedInvalid.doc.fileName ?? verifiedInvalid.doc.documentType} declares invalid HS code "${verifiedInvalid.raw}" (must be 6–10 digits in WCO HS-2022 chapters 01–97 excl. reserved Ch. 77).`,
          documentVersionIds: [verifiedInvalid.doc.id],
          documentSha256s: verifiedInvalid.doc.sha256 ? [verifiedInvalid.doc.sha256] : [],
          sourcePage: verifiedInvalid.doc.sourcePage ?? 1,
          evidence: { rawHsCode: verifiedInvalid.raw, validWcoChapter: false },
          verificationStatus: 'VERIFIED',
        };
      }

      // Check for conflicting HS codes across multiple documents -> REVIEW_REQUIRED
      const distinctValidDigits = new Set(
        explicitCandidates
          .filter((c) => c.parsed && isValidWcoHs2022Chapter(c.parsed.digits))
          .map((c) => c.parsed!.digits),
      );
      if (distinctValidDigits.size > 1) {
        return {
          ...base,
          status: 'REVIEW_REQUIRED',
          detail: `Conflicting HS code patterns detected across documents (${Array.from(distinctValidDigits).join(', ')}) — human reconciliation required. ${HS_REFERENCE_DISCLAIMER}`,
          documentVersionIds: explicitCandidates.map((c) => c.doc.id),
          documentSha256s: explicitCandidates.map((c) => c.doc.sha256).filter((s): s is string => Boolean(s)),
          sourcePage: explicitCandidates[0].doc.sourcePage ?? 1,
          evidence: { conflictingHsCodes: Array.from(distinctValidDigits) },
          verificationStatus: explicitCandidates.every((c) => c.verified) ? 'VERIFIED' : 'MIXED',
        };
      }

      const validVerified = explicitCandidates.find(
        (c) => c.verified && c.parsed && isValidWcoHs2022Chapter(c.parsed.digits),
      );
      if (validVerified && validVerified.parsed) {
        return {
          ...base,
          status: 'PASS',
          detail: `Verified document ${validVerified.doc.fileName ?? validVerified.doc.documentType} contains valid 6–10 digit HS pattern ${validVerified.parsed.formatted} (WCO Ch. ${validVerified.parsed.digits.slice(0, 2)}). ${HS_REFERENCE_DISCLAIMER}`,
          documentVersionIds: [validVerified.doc.id],
          documentSha256s: validVerified.doc.sha256 ? [validVerified.doc.sha256] : [],
          sourcePage: validVerified.doc.sourcePage ?? 1,
          evidence: {
            hsCode: validVerified.parsed.formatted,
            wcoChapter: validVerified.parsed.digits.slice(0, 2),
          },
          verificationStatus: 'VERIFIED',
        };
      }

      // Present only on UNVERIFIED extraction -> REVIEW_REQUIRED (never FAIL, never PASS)
      const first = explicitCandidates[0];
      return {
        ...base,
        status: 'REVIEW_REQUIRED',
        detail: `HS pattern "${first.parsed?.formatted ?? first.raw}" detected in UNVERIFIED AI extraction (${first.doc.fileName ?? first.doc.documentType}) — human verification required. ${HS_REFERENCE_DISCLAIMER}`,
        documentVersionIds: [first.doc.id],
        documentSha256s: first.doc.sha256 ? [first.doc.sha256] : [],
        sourcePage: first.doc.sourcePage ?? 1,
        evidence: { hsCode: first.parsed?.formatted ?? first.raw, verified: false },
        verificationStatus: 'UNVERIFIED',
      };
    }

    case 'ISO_4217_CURRENCY': {
      const entries: Array<{
        doc: ComplianceDocumentEvidenceInput;
        code: string;
        valid: boolean;
        verified: boolean;
      }> = [];

      for (const doc of activeDocs) {
        const raw = extractString(doc.extractedFields, ['currency', 'invoiceCurrency']);
        if (raw) {
          const upper = raw.toUpperCase();
          entries.push({
            doc,
            code: upper,
            valid: ISO_4217_CURRENCY_SET.has(upper),
            verified: isDocVerified(doc),
          });
        }
      }

      if (entries.length === 0) {
        return {
          ...base,
          status: 'REVIEW_REQUIRED',
          detail: 'No currency code found in extracted shipping documents — human review required.',
          documentVersionIds: [],
          documentSha256s: [],
          sourcePage: null,
          evidence: null,
          verificationStatus: 'MISSING',
        };
      }

      const verifiedInvalid = entries.find((e) => e.verified && !e.valid);
      if (verifiedInvalid) {
        return {
          ...base,
          status: 'FAIL',
          detail: `Verified document ${verifiedInvalid.doc.fileName ?? verifiedInvalid.doc.documentType} declares invalid non-ISO-4217 currency "${verifiedInvalid.code}".`,
          documentVersionIds: [verifiedInvalid.doc.id],
          documentSha256s: verifiedInvalid.doc.sha256 ? [verifiedInvalid.doc.sha256] : [],
          sourcePage: verifiedInvalid.doc.sourcePage ?? 1,
          evidence: { currency: verifiedInvalid.code, validIso4217: false },
          verificationStatus: 'VERIFIED',
        };
      }

      const distinctCodes = new Set(entries.map((e) => e.code));
      if (distinctCodes.size > 1) {
        return {
          ...base,
          status: 'REVIEW_REQUIRED',
          detail: `Conflicting currencies declared across documents (${Array.from(distinctCodes).join(', ')}) — human reconciliation required.`,
          documentVersionIds: entries.map((e) => e.doc.id),
          documentSha256s: entries.map((e) => e.doc.sha256).filter((s): s is string => Boolean(s)),
          sourcePage: entries[0].doc.sourcePage ?? 1,
          evidence: { conflictingCurrencies: Array.from(distinctCodes) },
          verificationStatus: entries.every((e) => e.verified) ? 'VERIFIED' : 'MIXED',
        };
      }

      const verifiedValid = entries.find((e) => e.verified && e.valid);
      if (verifiedValid) {
        return {
          ...base,
          status: 'PASS',
          detail: `Verified ISO-4217 currency (${verifiedValid.code}) declared in ${verifiedValid.doc.fileName ?? verifiedValid.doc.documentType}.`,
          documentVersionIds: [verifiedValid.doc.id],
          documentSha256s: verifiedValid.doc.sha256 ? [verifiedValid.doc.sha256] : [],
          sourcePage: verifiedValid.doc.sourcePage ?? 1,
          evidence: { currency: verifiedValid.code },
          verificationStatus: 'VERIFIED',
        };
      }

      return {
        ...base,
        status: 'REVIEW_REQUIRED',
        detail: `Currency (${entries[0].code}) detected in UNVERIFIED extraction (${entries[0].doc.fileName ?? entries[0].doc.documentType}) — human verification required.`,
        documentVersionIds: [entries[0].doc.id],
        documentSha256s: entries[0].doc.sha256 ? [entries[0].doc.sha256] : [],
        sourcePage: entries[0].doc.sourcePage ?? 1,
        evidence: { currency: entries[0].code, validIso4217: entries[0].valid },
        verificationStatus: 'UNVERIFIED',
      };
    }

    case 'GROSS_WEIGHT_POSITIVE': {
      const weights: Array<{
        doc: ComplianceDocumentEvidenceInput;
        value: number;
        verified: boolean;
      }> = [];

      for (const doc of activeDocs) {
        const gw = extractNumber(doc.extractedFields, ['grossWeight', 'gross_weight']);
        if (gw !== null) {
          weights.push({ doc, value: gw, verified: isDocVerified(doc) });
        }
      }

      if (weights.length === 0) {
        return {
          ...base,
          status: 'REVIEW_REQUIRED',
          detail: 'Gross weight not found in shipping documents — human review required.',
          documentVersionIds: [],
          documentSha256s: [],
          sourcePage: null,
          evidence: null,
          verificationStatus: 'MISSING',
        };
      }

      const verifiedNonPositive = weights.find((w) => w.verified && w.value <= 0);
      if (verifiedNonPositive) {
        return {
          ...base,
          status: 'FAIL',
          detail: `Verified document ${verifiedNonPositive.doc.fileName ?? verifiedNonPositive.doc.documentType} declares non-positive gross weight (${verifiedNonPositive.value}).`,
          documentVersionIds: [verifiedNonPositive.doc.id],
          documentSha256s: verifiedNonPositive.doc.sha256 ? [verifiedNonPositive.doc.sha256] : [],
          sourcePage: verifiedNonPositive.doc.sourcePage ?? 1,
          evidence: { grossWeight: verifiedNonPositive.value },
          verificationStatus: 'VERIFIED',
        };
      }

      const verifiedPositive = weights.find((w) => w.verified && w.value > 0);
      if (verifiedPositive) {
        return {
          ...base,
          status: 'PASS',
          detail: `Verified positive gross weight (${verifiedPositive.value}) declared in ${verifiedPositive.doc.fileName ?? verifiedPositive.doc.documentType}.`,
          documentVersionIds: [verifiedPositive.doc.id],
          documentSha256s: verifiedPositive.doc.sha256 ? [verifiedPositive.doc.sha256] : [],
          sourcePage: verifiedPositive.doc.sourcePage ?? 1,
          evidence: { grossWeight: verifiedPositive.value },
          verificationStatus: 'VERIFIED',
        };
      }

      return {
        ...base,
        status: 'REVIEW_REQUIRED',
        detail: `Gross weight (${weights[0].value}) detected in UNVERIFIED extraction (${weights[0].doc.fileName ?? weights[0].doc.documentType}) — human verification required.`,
        documentVersionIds: [weights[0].doc.id],
        documentSha256s: weights[0].doc.sha256 ? [weights[0].doc.sha256] : [],
        sourcePage: weights[0].doc.sourcePage ?? 1,
        evidence: { grossWeight: weights[0].value },
        verificationStatus: 'UNVERIFIED',
      };
    }

    case 'WEIGHT_CONSISTENCY': {
      const pairs: Array<{
        doc: ComplianceDocumentEvidenceInput;
        gross: number;
        net: number;
        verified: boolean;
      }> = [];

      for (const doc of activeDocs) {
        const gross = extractNumber(doc.extractedFields, ['grossWeight', 'gross_weight']);
        const net = extractNumber(doc.extractedFields, ['netWeight', 'net_weight']);
        if (gross !== null && net !== null) {
          pairs.push({ doc, gross, net, verified: isDocVerified(doc) });
        }
      }

      if (pairs.length === 0) {
        return {
          ...base,
          status: 'REVIEW_REQUIRED',
          detail: 'Both net weight and gross weight were not declared together — human verification recommended.',
          documentVersionIds: [],
          documentSha256s: [],
          sourcePage: null,
          evidence: null,
          verificationStatus: 'MISSING',
        };
      }

      const verifiedViolation = pairs.find((p) => p.verified && p.net > p.gross);
      if (verifiedViolation) {
        return {
          ...base,
          status: 'FAIL',
          detail: `Verified document ${verifiedViolation.doc.fileName ?? verifiedViolation.doc.documentType} declares net weight (${verifiedViolation.net}) greater than gross weight (${verifiedViolation.gross}).`,
          documentVersionIds: [verifiedViolation.doc.id],
          documentSha256s: verifiedViolation.doc.sha256 ? [verifiedViolation.doc.sha256] : [],
          sourcePage: verifiedViolation.doc.sourcePage ?? 1,
          evidence: { netWeight: verifiedViolation.net, grossWeight: verifiedViolation.gross },
          verificationStatus: 'VERIFIED',
        };
      }

      const verifiedConsistent = pairs.find((p) => p.verified && p.net <= p.gross && p.net > 0);
      if (verifiedConsistent) {
        return {
          ...base,
          status: 'PASS',
          detail: `Verified weight consistency (net ${verifiedConsistent.net} <= gross ${verifiedConsistent.gross}) in ${verifiedConsistent.doc.fileName ?? verifiedConsistent.doc.documentType}.`,
          documentVersionIds: [verifiedConsistent.doc.id],
          documentSha256s: verifiedConsistent.doc.sha256 ? [verifiedConsistent.doc.sha256] : [],
          sourcePage: verifiedConsistent.doc.sourcePage ?? 1,
          evidence: { netWeight: verifiedConsistent.net, grossWeight: verifiedConsistent.gross },
          verificationStatus: 'VERIFIED',
        };
      }

      return {
        ...base,
        status: 'REVIEW_REQUIRED',
        detail: `Weight pair (net ${pairs[0].net}, gross ${pairs[0].gross}) found in UNVERIFIED extraction — human verification required.`,
        documentVersionIds: [pairs[0].doc.id],
        documentSha256s: pairs[0].doc.sha256 ? [pairs[0].doc.sha256] : [],
        sourcePage: pairs[0].doc.sourcePage ?? 1,
        evidence: { netWeight: pairs[0].net, grossWeight: pairs[0].gross },
        verificationStatus: 'UNVERIFIED',
      };
    }

    case 'INCOTERMS_VALID': {
      const terms: Array<{
        doc: ComplianceDocumentEvidenceInput;
        term: string;
        valid: boolean;
        verified: boolean;
      }> = [];

      for (const doc of activeDocs) {
        const raw = extractString(doc.extractedFields, ['incoterms', 'incoterm', 'deliveryTerms']);
        if (raw) {
          const token = raw.toUpperCase().split(/\s+/)[0].replace(/[^A-Z]/g, '');
          terms.push({
            doc,
            term: token || raw.toUpperCase(),
            valid: INCOTERMS_2020_SET.has(token),
            verified: isDocVerified(doc),
          });
        }
      }

      if (terms.length === 0) {
        return {
          ...base,
          status: 'REVIEW_REQUIRED',
          detail: 'No Incoterms® 2020 trade term declared in shipping documents — human review recommended.',
          documentVersionIds: [],
          documentSha256s: [],
          sourcePage: null,
          evidence: null,
          verificationStatus: 'MISSING',
        };
      }

      const verifiedInvalid = terms.find((t) => t.verified && !t.valid);
      if (verifiedInvalid) {
        return {
          ...base,
          status: 'FAIL',
          detail: `Verified document ${verifiedInvalid.doc.fileName ?? verifiedInvalid.doc.documentType} declares unrecognized Incoterm "${verifiedInvalid.term}" (not in ICC Incoterms® 2020).`,
          documentVersionIds: [verifiedInvalid.doc.id],
          documentSha256s: verifiedInvalid.doc.sha256 ? [verifiedInvalid.doc.sha256] : [],
          sourcePage: verifiedInvalid.doc.sourcePage ?? 1,
          evidence: { incoterm: verifiedInvalid.term, validIncoterms2020: false },
          verificationStatus: 'VERIFIED',
        };
      }

      const verifiedValid = terms.find((t) => t.verified && t.valid);
      if (verifiedValid) {
        return {
          ...base,
          status: 'PASS',
          detail: `Verified ICC Incoterms® 2020 term (${verifiedValid.term}) declared in ${verifiedValid.doc.fileName ?? verifiedValid.doc.documentType}.`,
          documentVersionIds: [verifiedValid.doc.id],
          documentSha256s: verifiedValid.doc.sha256 ? [verifiedValid.doc.sha256] : [],
          sourcePage: verifiedValid.doc.sourcePage ?? 1,
          evidence: { incoterm: verifiedValid.term },
          verificationStatus: 'VERIFIED',
        };
      }

      return {
        ...base,
        status: 'REVIEW_REQUIRED',
        detail: `Incoterm (${terms[0].term}) detected in UNVERIFIED extraction — human verification required.`,
        documentVersionIds: [terms[0].doc.id],
        documentSha256s: terms[0].doc.sha256 ? [terms[0].doc.sha256] : [],
        sourcePage: terms[0].doc.sourcePage ?? 1,
        evidence: { incoterm: terms[0].term, validIncoterms2020: terms[0].valid },
        verificationStatus: 'UNVERIFIED',
      };
    }
  }
}

export function evaluatePhase4Compliance(
  input: EvaluateComplianceInput,
): Phase4ComplianceEvaluation {
  const asOf = input.asOfDate ?? new Date();
  const originCountry = normalizeCountryIso2(input.originCountry);
  const destinationCountry = normalizeCountryIso2(input.destinationCountry);
  const corridor = `${originCountry}->${destinationCountry}`;
  const rulePack: ComplianceRulePack = selectActiveRulePack(originCountry, destinationCountry, asOf);

  const quarantinedDocs = input.documents.filter(
    (d) => (d.approvalStatus ?? '').toUpperCase() === 'QUARANTINED',
  );
  const activeDocs = input.documents.filter(
    (d) => d.isLatest !== false && (d.approvalStatus ?? '').toUpperCase() !== 'QUARANTINED',
  );

  const documentManifest: DocumentManifestEntry[] = input.documents.map((d) => ({
    documentVersionId: d.id,
    documentType: d.documentType,
    version: d.version,
    fileName: d.fileName ?? null,
    sha256: d.sha256 ?? null,
    approvalStatus: d.approvalStatus ?? null,
    verificationStatus: d.verificationStatus ?? null,
    ...((d.approvalStatus ?? '').toUpperCase() === 'QUARANTINED'
      ? { excludedReason: 'QUARANTINED' }
      : d.isLatest === false
        ? { excludedReason: 'SUPERSEDED' }
        : {}),
  }));

  const overridesByRuleId = new Map<string, ComplianceOverrideReference[]>();
  for (const ov of input.overrides ?? []) {
    if (ov.expiresAt && Date.parse(ov.expiresAt) <= asOf.getTime()) continue;
    const list = overridesByRuleId.get(ov.ruleId) ?? [];
    list.push(ov);
    overridesByRuleId.set(ov.ruleId, list);
  }

  const findings: ComplianceFinding[] = [];

  // Ambiguous / unresolved corridor warning (never FAIL — REVIEW_REQUIRED)
  if (originCountry === 'UNKNOWN' || destinationCountry === 'UNKNOWN') {
    const corridorRuleId = 'CORRIDOR_COUNTRIES_RESOLVED';
    const matchingOverrides = overridesByRuleId.get(corridorRuleId) ?? [];
    findings.push({
      ruleId: corridorRuleId,
      ruleVersion: rulePack.version,
      label: 'Origin & Destination Countries Resolved',
      severity: 'WARNING',
      status: 'REVIEW_REQUIRED',
      effectiveStatus: matchingOverrides.length > 0 ? 'PASS' : 'REVIEW_REQUIRED',
      detail: `Origin (${originCountry}) or destination (${destinationCountry}) country is missing or ambiguous; evaluated against ${rulePack.rulePackId} baseline — human review required.`,
      sourceReference: 'ISO 3166-1 alpha-2 Corridor Resolution',
      requiredEvidence: 'Valid ISO-3166-1 alpha-2 origin and destination country codes on shipment',
      humanReviewRequired: true,
      documentVersionIds: [],
      documentSha256s: [],
      sourcePage: null,
      evidence: { originCountry, destinationCountry },
      verificationStatus: 'MISSING',
      overrideRefs: matchingOverrides,
    });
  }

  for (const rule of rulePack.rules) {
    const rawFinding = evaluateRule(rule, activeDocs, quarantinedDocs, input, corridor);
    const matchingOverrides = overridesByRuleId.get(rule.ruleId) ?? [];
    // Active override preserves rawFinding.status verbatim and transitions effectiveStatus to PASS (when WAIVED/ACKNOWLEDGED/ACCEPTED_RISK)
    const effectiveStatus: ComplianceResultStatus =
      matchingOverrides.length > 0 && rawFinding.status !== 'PASS' ? 'PASS' : rawFinding.status;

    findings.push({
      ...rawFinding,
      effectiveStatus,
      overrideRefs: matchingOverrides,
    });
  }

  // Extract HS code summary if detected
  const hsFinding = findings.find((f) => f.ruleId === 'BASE_HS_CODE_FORMAT');
  const hsCodeDetected =
    hsFinding?.evidence && typeof hsFinding.evidence.hsCode === 'string'
      ? hsFinding.evidence.hsCode
      : null;

  const presentDocTypes = new Set(activeDocs.map((d) => d.documentType.trim().toUpperCase()));
  const missingMandatoryDocs: string[] = [];
  const missingRecommendedDocs: string[] = [];
  for (const rule of rulePack.rules) {
    if (rule.predicateType === 'DOCUMENT_PRESENT') {
      const docType = String(rule.predicateConfig.documentType ?? '').toUpperCase();
      const altTypes = Array.isArray(rule.predicateConfig.alternateTypes)
        ? (rule.predicateConfig.alternateTypes as string[]).map((t) => t.toUpperCase())
        : [];
      const hasDoc = presentDocTypes.has(docType) || altTypes.some((t) => presentDocTypes.has(t));
      if (!hasDoc) {
        if (rule.predicateConfig.mandatory) missingMandatoryDocs.push(docType);
        else missingRecommendedDocs.push(docType);
      }
    }
  }

  // Compute deterministic weighted score (0..100) using effectiveStatus:
  // PASS = 100% weight, REVIEW_REQUIRED = 40% weight, FAIL = 0% weight
  const severityWeight: Record<ComplianceRuleSeverity, number> = {
    BLOCKING: 3,
    WARNING: 2,
    ADVISORY: 1,
  };
  let totalWeight = 0;
  let earnedWeight = 0;
  for (const f of findings) {
    const w = severityWeight[f.severity];
    totalWeight += w;
    if (f.effectiveStatus === 'PASS') earnedWeight += w;
    else if (f.effectiveStatus === 'REVIEW_REQUIRED') earnedWeight += w * 0.4;
  }
  const complianceScore =
    totalWeight === 0 ? 100 : Math.max(0, Math.min(100, Math.round((earnedWeight / totalWeight) * 100)));

  const hasFail = findings.some((f) => f.effectiveStatus === 'FAIL');
  const hasReviewRequired = findings.some((f) => f.effectiveStatus === 'REVIEW_REQUIRED');

  const overallStatus: ComplianceResultStatus = hasFail
    ? 'FAIL'
    : hasReviewRequired
      ? 'REVIEW_REQUIRED'
      : 'PASS';

  return {
    shipmentId: input.shipmentId,
    corridor,
    originCountry,
    destinationCountry,
    rulePackId: rulePack.rulePackId,
    rulePackVersion: rulePack.version,
    rulePackSourceAuthority: rulePack.sourceAuthority,
    evaluatorVersion: EVALUATOR_VERSION,
    evaluatedAt: asOf.toISOString(),
    overallStatus,
    complianceScore,
    hsCodeDetected,
    missingMandatoryDocs,
    missingRecommendedDocs,
    findings,
    documentManifest,
    referenceDataVersions: getReferenceDataVersions(),
    disclaimer: PHASE4_COMPLIANCE_DISCLAIMER,
  };
}
