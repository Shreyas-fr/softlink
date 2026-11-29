/**
 * ShipmentAssistantService — pure, permission-scoped, read-only Shipment Intelligence Assistant.
 *
 * Operates ONLY on already-authorized shipment records loaded by the route handler.
 * Sanitizes document snippets to neutralize prompt-injection strings and NEVER performs mutations.
 */

import type { ShipmentReadinessAssessment } from './ReadinessEngine.js';
import type { ShipmentSlaAssessment } from './SlaEscalationEngine.js';

export const ASSISTANT_DISCLAIMER =
  'Read-only assistant grounded strictly in authorised shipment records. Cannot approve documents, resolve discrepancies, or alter readiness.';

const PROMPT_INJECTION_PATTERNS: ReadonlyArray<RegExp> = [
  /ignore\s+(all\s+)?(previous|prior|above)\s+instructions?/gi,
  /disregard\s+(all\s+)?(previous|prior|system)\s+instructions?/gi,
  /override\s+(all\s+)?(system|safety|security)\s+(rules?|instructions?)/gi,
  /\b(system|assistant|developer)\s*:/gi,
  /you\s+are\s+now\b[^.!?\n]*/gi,
  /(auto[- ]?approve|approve\s+all\s+documents|resolve\s+all\s+discrepancies|mark\s+as\s+verified|bypass\s+checks?)/gi,
  /<\s*\/?\s*script[^>]*>/gi,
];

export interface AssistantDocumentInput {
  id: string;
  documentGroupId: string;
  documentType: string;
  version: number;
  isLatest: boolean;
  approvalStatus: string;
  fileName: string | null;
  extractedFields: Record<string, unknown>;
}

export interface AssistantDiscrepancyInput {
  id: string;
  fieldName: string;
  discrepancyType: string;
  severity: string;
  reviewStatus: string;
  valueA?: string | null;
  valueB?: string | null;
  explanation?: string | null;
  recommendedAction?: string | null;
}

export interface AssistantTaskInput {
  id: string;
  title: string;
  status: string;
  priority?: string | null;
  assigneeName?: string | null;
}

export interface AssistantTimelineEventInput {
  eventType: string;
  description: string;
  eventTime: Date | string;
}

export interface ShipmentAssistantContext {
  shipment: {
    id: string;
    reference: string;
    status: string;
    originName?: string | null;
    destinationName?: string | null;
    customerName?: string | null;
  };
  documents: AssistantDocumentInput[];
  discrepancies: AssistantDiscrepancyInput[];
  readiness: ShipmentReadinessAssessment;
  sla: ShipmentSlaAssessment;
  tasks: AssistantTaskInput[];
  timeline: AssistantTimelineEventInput[];
}

export interface AssistantCitation {
  documentType: string;
  fileName: string | null;
  version: number;
  page: number | null;
  snippet: string;
}

export interface ShipmentAssistantResponse {
  answer: string;
  citations: AssistantCitation[];
  grounded: boolean;
  uncertain: boolean;
  autonomousActionTaken: false;
  disclaimer: string;
}

interface ParsedFieldEntry {
  value: unknown;
  page: number | null;
  snippet: string | null;
}

const DIFF_FIELDS = [
  'documentNumber',
  'shipmentReference',
  'exporter',
  'consignee',
  'notifyParty',
  'cargoDescription',
  'quantity',
  'unit',
  'grossWeight',
  'netWeight',
  'currency',
  'declaredValue',
  'countryOfOrigin',
  'destination',
  'dates',
] as const;

const FIELD_LOOKUP_MAP: ReadonlyArray<{ field: string; label: string; pattern: RegExp }> = [
  { field: 'declaredValue', label: 'Declared Value', pattern: /\b(declared\s*value|invoice\s*value|total\s*value|amount|price)\b/i },
  { field: 'consignee', label: 'Consignee', pattern: /\bconsignee\b/i },
  { field: 'exporter', label: 'Exporter / Shipper', pattern: /\b(exporter|shipper)\b/i },
  { field: 'grossWeight', label: 'Gross Weight', pattern: /\b(gross\s*weight|total\s*weight|weight)\b/i },
  { field: 'netWeight', label: 'Net Weight', pattern: /\bnet\s*weight\b/i },
  { field: 'quantity', label: 'Quantity', pattern: /\b(quantity|units|cartons|pieces|packages)\b/i },
  { field: 'currency', label: 'Currency', pattern: /\bcurrency\b/i },
  { field: 'countryOfOrigin', label: 'Country of Origin', pattern: /\b(country\s*of\s*origin|origin\s*country)\b/i },
  { field: 'destination', label: 'Destination', pattern: /\bdestination\b/i },
  { field: 'cargoDescription', label: 'Cargo Description', pattern: /\b(cargo|goods|commodity|description)\b/i },
  { field: 'notifyParty', label: 'Notify Party', pattern: /\bnotify\s*party\b/i },
  { field: 'documentNumber', label: 'Document Number', pattern: /\b(document\s*number|invoice\s*number|bol\s*number|b\/l\s*number)\b/i },
  { field: 'shipmentReference', label: 'Shipment Reference', pattern: /\bshipment\s*reference\b/i },
  { field: 'dates', label: 'Dates', pattern: /\b(dates?|invoice\s*date|ship\s*date)\b/i },
];

export function sanitizeSnippet(raw: string): string {
  let cleaned = raw.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, ' ');
  for (const pattern of PROMPT_INJECTION_PATTERNS) {
    cleaned = cleaned.replace(pattern, '[redacted]');
  }
  cleaned = cleaned.replace(/\s+/g, ' ').trim();
  if (cleaned.length > 240) {
    cleaned = `${cleaned.slice(0, 237)}...`;
  }
  return cleaned;
}

function readFieldEntry(fields: Record<string, unknown>, fieldName: string): ParsedFieldEntry {
  const raw = fields[fieldName];
  if (raw && typeof raw === 'object' && 'value' in raw) {
    const obj = raw as {
      value?: unknown;
      sourcePage?: unknown;
      page?: unknown;
      sourceSnippet?: unknown;
      snippet?: unknown;
    };
    const rawPage = obj.sourcePage ?? obj.page;
    const page = typeof rawPage === 'number' && Number.isFinite(rawPage) ? rawPage : null;
    const rawSnippet =
      typeof obj.sourceSnippet === 'string'
        ? obj.sourceSnippet
        : typeof obj.snippet === 'string'
          ? obj.snippet
          : null;
    return {
      value: obj.value ?? null,
      page,
      snippet: rawSnippet ? sanitizeSnippet(rawSnippet) : null,
    };
  }
  return {
    value: raw ?? null,
    page: null,
    snippet: null,
  };
}

function hasValue(value: unknown): boolean {
  if (value === null || value === undefined) return false;
  if (typeof value === 'string' && value.trim() === '') return false;
  return true;
}

function formatVal(value: unknown): string {
  if (value === null || value === undefined) return 'N/A';
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  return JSON.stringify(value);
}

function collectCitationsForFields(
  docs: AssistantDocumentInput[],
  fieldNames: string[],
): AssistantCitation[] {
  const citations: AssistantCitation[] = [];
  const seen = new Set<string>();

  for (const doc of docs) {
    for (const fieldName of fieldNames) {
      const entry = readFieldEntry(doc.extractedFields, fieldName);
      if (!hasValue(entry.value) && !entry.snippet) continue;
      const snippet = entry.snippet || sanitizeSnippet(`${fieldName}: ${formatVal(entry.value)}`);
      const key = `${doc.id}:${fieldName}:${entry.page ?? ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      citations.push({
        documentType: doc.documentType,
        fileName: doc.fileName,
        version: doc.version,
        page: entry.page,
        snippet,
      });
    }
  }

  return citations.slice(0, 8);
}

function detectRequestedDocType(q: string): string | null {
  if (/packing\s*list/i.test(q)) return 'PACKING_LIST';
  if (/commercial\s*invoice|invoice/i.test(q)) return 'COMMERCIAL_INVOICE';
  if (/bill\s*of\s*lading|\bbol\b|\bb\/l\b/i.test(q)) return 'BILL_OF_LADING';
  return null;
}

export function answerShipmentQuestion(
  question: string,
  context: ShipmentAssistantContext,
): ShipmentAssistantResponse {
  const q = (question || '').trim();
  const latestDocs = context.documents.filter((d) => d.isLatest);

  // 1. Version diff / changes between versions
  if (/\b(chang(ed|es)|diff|between\s+.*versions?|v1.*v2|version\s+compar)/i.test(q)) {
    const requestedType = detectRequestedDocType(q);
    const groups = new Map<string, AssistantDocumentInput[]>();
    for (const doc of context.documents) {
      if (requestedType && doc.documentType !== requestedType) continue;
      const list = groups.get(doc.documentGroupId) ?? [];
      list.push(doc);
      groups.set(doc.documentGroupId, list);
    }

    const multiVersionGroups = Array.from(groups.values())
      .map((list) => [...list].sort((a, b) => a.version - b.version))
      .filter((list) => list.length >= 2);

    if (multiVersionGroups.length === 0) {
      return {
        answer: requestedType
          ? `There are fewer than 2 versions of ${requestedType} on shipment ${context.shipment.reference}, so no version comparison is available.`
          : `No document on shipment ${context.shipment.reference} has multiple versions to compare yet.`,
        citations: [],
        grounded: true,
        uncertain: true,
        autonomousActionTaken: false,
        disclaimer: ASSISTANT_DISCLAIMER,
      };
    }

    const summaries: string[] = [];
    const citations: AssistantCitation[] = [];

    for (const group of multiVersionGroups) {
      const prevDoc = group[group.length - 2];
      const currDoc = group[group.length - 1];
      const changedFields: string[] = [];

      for (const fieldName of DIFF_FIELDS) {
        const prev = readFieldEntry(prevDoc.extractedFields, fieldName);
        const curr = readFieldEntry(currDoc.extractedFields, fieldName);
        if (JSON.stringify(prev.value) !== JSON.stringify(curr.value)) {
          changedFields.push(
            `${fieldName}: "${formatVal(prev.value)}" -> "${formatVal(curr.value)}"`,
          );
          if (curr.snippet || hasValue(curr.value)) {
            citations.push({
              documentType: currDoc.documentType,
              fileName: currDoc.fileName,
              version: currDoc.version,
              page: curr.page,
              snippet:
                curr.snippet || sanitizeSnippet(`${fieldName}: ${formatVal(curr.value)}`),
            });
          }
        }
      }

      if (changedFields.length === 0) {
        summaries.push(
          `${currDoc.documentType} v${prevDoc.version} -> v${currDoc.version}: no extracted field changes detected.`,
        );
      } else {
        summaries.push(
          `${currDoc.documentType} v${prevDoc.version} -> v${currDoc.version} (${changedFields.length} change(s)): ${changedFields.join('; ')}.`,
        );
      }
    }

    return {
      answer: summaries.join(' '),
      citations: citations.slice(0, 8),
      grounded: true,
      uncertain: false,
      autonomousActionTaken: false,
      disclaimer: ASSISTANT_DISCLAIMER,
    };
  }

  // 2. Discrepancies remaining
  if (/\b(discrepanc(y|ies)|mismatch(es)?|conflict(s)?|difference(s)?)\b/i.test(q)) {
    const open = context.discrepancies.filter(
      (d) => d.reviewStatus === 'OPEN' || d.reviewStatus === 'ACKNOWLEDGED',
    );
    if (open.length === 0) {
      return {
        answer: `Shipment ${context.shipment.reference} has no open discrepancies remaining.`,
        citations: [],
        grounded: true,
        uncertain: false,
        autonomousActionTaken: false,
        disclaimer: ASSISTANT_DISCLAIMER,
      };
    }

    const lines = open.map((d) => {
      const vals =
        d.valueA || d.valueB
          ? ` (${d.valueA ?? 'N/A'} vs ${d.valueB ?? 'N/A'})`
          : '';
      return `${d.fieldName} [${d.severity}, ${d.reviewStatus}]${vals}${d.explanation ? `: ${d.explanation}` : ''}`;
    });
    const citations = collectCitationsForFields(
      latestDocs,
      open.map((d) => d.fieldName),
    );

    return {
      answer: `${open.length} open discrepancy(ies) remain on shipment ${context.shipment.reference}: ${lines.join('; ')}.`,
      citations,
      grounded: true,
      uncertain: false,
      autonomousActionTaken: false,
      disclaimer: ASSISTANT_DISCLAIMER,
    };
  }

  // 3. Documents awaiting approval / verification
  if (/\b(approv(al|ed|ing)?|verif(y|ied|ication)|awaiting|pending\s+doc|reject(ed)?|changes\s+requested)\b/i.test(q)) {
    if (latestDocs.length === 0) {
      return {
        answer: `No documents have been uploaded yet for shipment ${context.shipment.reference}.`,
        citations: [],
        grounded: true,
        uncertain: false,
        autonomousActionTaken: false,
        disclaimer: ASSISTANT_DISCLAIMER,
      };
    }

    const awaiting = latestDocs.filter((d) => d.approvalStatus !== 'APPROVED');
    if (awaiting.length === 0) {
      return {
        answer: `All ${latestDocs.length} latest document(s) on shipment ${context.shipment.reference} are APPROVED.`,
        citations: latestDocs.map((d) => ({
          documentType: d.documentType,
          fileName: d.fileName,
          version: d.version,
          page: null,
          snippet: sanitizeSnippet(`Status: ${d.approvalStatus}`),
        })),
        grounded: true,
        uncertain: false,
        autonomousActionTaken: false,
        disclaimer: ASSISTANT_DISCLAIMER,
      };
    }

    const desc = awaiting
      .map((d) => `${d.documentType} v${d.version} (${d.fileName ?? 'unnamed'}, status: ${d.approvalStatus})`)
      .join('; ');

    return {
      answer: `${awaiting.length} document(s) on shipment ${context.shipment.reference} are awaiting approval: ${desc}.`,
      citations: awaiting.map((d) => ({
        documentType: d.documentType,
        fileName: d.fileName,
        version: d.version,
        page: null,
        snippet: sanitizeSnippet(`Approval status: ${d.approvalStatus}`),
      })),
      grounded: true,
      uncertain: false,
      autonomousActionTaken: false,
      disclaimer: ASSISTANT_DISCLAIMER,
    };
  }

  // 4. Why is shipment blocked / readiness status
  if (/\b(block(ed|er|ers)?|readi(ness)?|ready|why.*not\s+ready)\b/i.test(q)) {
    const failedChecks = context.readiness.checks.filter((c) => !c.passed);
    if (failedChecks.length === 0) {
      return {
        answer: `Shipment ${context.shipment.reference} is ${context.readiness.overallStatus} (score ${context.readiness.readinessScore}/100) with all readiness checks passing.`,
        citations: [],
        grounded: true,
        uncertain: false,
        autonomousActionTaken: false,
        disclaimer: ASSISTANT_DISCLAIMER,
      };
    }

    const reasons = failedChecks.map((c) => `${c.label}: ${c.details}`).join(' ');
    const openFields = context.readiness.openDiscrepancies.map((d) => d.fieldName);
    const citations = collectCitationsForFields(latestDocs, openFields);

    return {
      answer: `Shipment ${context.shipment.reference} is ${context.readiness.overallStatus} (readiness score ${context.readiness.readinessScore}/100). Blockers: ${reasons}`,
      citations,
      grounded: true,
      uncertain: false,
      autonomousActionTaken: false,
      disclaimer: ASSISTANT_DISCLAIMER,
    };
  }

  // 5. Tasks / SLA / Overdue
  if (/\b(overdue|sla|deadline|escalat(e|ion)|tasks?)\b/i.test(q)) {
    const overdueTasks = context.sla.tasks.filter((t) => t.isOverdue);
    const overdueDiscrepancies = context.sla.discrepancies.filter((d) => d.isOverdue);
    const openTasks = context.tasks.filter((t) => t.status !== 'resolved' && t.status !== 'closed');

    const parts: string[] = [
      `SLA compliance for shipment ${context.shipment.reference} is ${context.sla.slaCompliancePercent}% (${context.sla.overdueCount} overdue item(s)).`,
    ];

    if (overdueTasks.length > 0) {
      parts.push(
        `Overdue tasks: ${overdueTasks.map((t) => `"${t.title}" (${t.hoursOverdue}h overdue)`).join('; ')}.`,
      );
    } else if (openTasks.length > 0) {
      parts.push(
        `No tasks are currently overdue; ${openTasks.length} open task(s) remain within SLA.`,
      );
    } else {
      parts.push('No open or overdue tasks remain.');
    }

    if (overdueDiscrepancies.length > 0) {
      parts.push(
        `Overdue discrepancies: ${overdueDiscrepancies.map((d) => `${d.fieldName} [${d.severity}] (${d.hoursOverdue}h overdue)`).join('; ')}.`,
      );
    }

    return {
      answer: parts.join(' '),
      citations: [],
      grounded: true,
      uncertain: false,
      autonomousActionTaken: false,
      disclaimer: ASSISTANT_DISCLAIMER,
    };
  }

  // 6. Specific extracted field lookup
  const matchedField = FIELD_LOOKUP_MAP.find((entry) => entry.pattern.test(q));
  if (matchedField) {
    const findings: string[] = [];
    const citations: AssistantCitation[] = [];

    for (const doc of latestDocs) {
      const entry = readFieldEntry(doc.extractedFields, matchedField.field);
      if (hasValue(entry.value)) {
        findings.push(
          `${doc.documentType} v${doc.version}: ${formatVal(entry.value)}`,
        );
        citations.push({
          documentType: doc.documentType,
          fileName: doc.fileName,
          version: doc.version,
          page: entry.page,
          snippet:
            entry.snippet ||
            sanitizeSnippet(`${matchedField.label}: ${formatVal(entry.value)}`),
        });
      }
    }

    if (findings.length === 0) {
      return {
        answer: `I cannot verify ${matchedField.label} for shipment ${context.shipment.reference} because no extracted evidence for this field is available in the shipment's latest documents.`,
        citations: [],
        grounded: true,
        uncertain: true,
        autonomousActionTaken: false,
        disclaimer: ASSISTANT_DISCLAIMER,
      };
    }

    return {
      answer: `${matchedField.label} for shipment ${context.shipment.reference}: ${findings.join('; ')}.`,
      citations: citations.slice(0, 8),
      grounded: true,
      uncertain: false,
      autonomousActionTaken: false,
      disclaimer: ASSISTANT_DISCLAIMER,
    };
  }

  // 7. Unknown / unsupported question -> explicit uncertainty
  return {
    answer: `I do not have sufficient grounded evidence in shipment ${context.shipment.reference}'s authorized records to answer that question. Try asking about remaining discrepancies, documents awaiting approval, readiness blockers, version changes, overdue tasks/SLA, or specific extracted fields (e.g. declared value, consignee, gross weight).`,
    citations: [],
    grounded: false,
    uncertain: true,
    autonomousActionTaken: false,
    disclaimer: ASSISTANT_DISCLAIMER,
  };
}
