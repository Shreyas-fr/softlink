/**
 * ReadinessEngine — pure, deterministic shipment readiness assessment for OneShip.
 *
 * Evaluates 5 deterministic checks across latest document versions, extraction
 * completion, cross-document discrepancies, document verification/approvals,
 * and outstanding correction tasks. Contains zero I/O.
 */

export const MANDATORY_DOCUMENT_TYPES = ['COMMERCIAL_INVOICE', 'PACKING_LIST'] as const;

export type ReadinessOverallStatus = 'READY' | 'ACTION_REQUIRED' | 'BLOCKED';

export type ReadinessCheckCode =
  | 'MANDATORY_DOCUMENTS'
  | 'EXTRACTION_COMPLETED'
  | 'NO_OPEN_DISCREPANCIES'
  | 'DOCUMENTS_VERIFIED'
  | 'NO_OPEN_TASKS';

export interface ReadinessDocumentInput {
  id: string;
  documentType: string;
  version: number;
  isLatest: boolean;
  approvalStatus: string;
  fileName?: string | null;
  extractionCompleted: boolean;
  verificationStatus: string | null;
}

export interface ReadinessDiscrepancyInput {
  id: string;
  fieldName: string;
  discrepancyType: string;
  severity: string;
  reviewStatus: string;
  explanation?: string | null;
}

export interface ReadinessTaskInput {
  id: string;
  title: string;
  status: string;
  priority?: string | null;
  assigneeName?: string | null;
}

export interface AssessShipmentReadinessInput {
  documents: ReadinessDocumentInput[];
  discrepancies: ReadinessDiscrepancyInput[];
  tasks: ReadinessTaskInput[];
  mandatoryDocumentTypes?: readonly string[];
}

export interface ReadinessCheckResult {
  code: ReadinessCheckCode;
  label: string;
  passed: boolean;
  details: string;
}

export interface VerificationProgress {
  verifiedCount: number;
  totalCount: number;
  percentage: number;
}

export interface ShipmentReadinessAssessment {
  overallStatus: ReadinessOverallStatus;
  readinessScore: number;
  fullyVerified: boolean;
  missingMandatoryDocuments: string[];
  unverifiedDocuments: Array<{
    id: string;
    documentType: string;
    version: number;
    fileName: string | null;
    approvalStatus: string;
    verificationStatus: string | null;
  }>;
  openDiscrepancies: Array<{
    id: string;
    fieldName: string;
    discrepancyType: string;
    severity: string;
    explanation: string | null;
  }>;
  pendingApprovals: Array<{
    id: string;
    documentType: string;
    version: number;
    fileName: string | null;
    approvalStatus: string;
  }>;
  outstandingTasks: Array<{
    id: string;
    title: string;
    status: string;
    priority: string | null;
    assigneeName: string | null;
  }>;
  verificationProgress: VerificationProgress;
  checks: ReadinessCheckResult[];
}

export function assessShipmentReadiness(
  input: AssessShipmentReadinessInput,
): ShipmentReadinessAssessment {
  const mandatoryTypes = input.mandatoryDocumentTypes ?? MANDATORY_DOCUMENT_TYPES;
  const latestDocs = input.documents.filter((d) => d.isLatest);

  // 1. MANDATORY_DOCUMENTS
  const presentDocTypes = new Set(latestDocs.map((d) => d.documentType));
  const missingMandatoryDocuments = mandatoryTypes.filter((docType) => !presentDocTypes.has(docType));
  const mandatoryDocsPassed = missingMandatoryDocuments.length === 0;

  // 2. EXTRACTION_COMPLETED
  const unextractedDocs = latestDocs.filter((d) => !d.extractionCompleted);
  const extractionCompletedPassed = latestDocs.length > 0 && unextractedDocs.length === 0;

  // 3. NO_OPEN_DISCREPANCIES
  const openDiscrepancies = input.discrepancies
    .filter((d) => d.reviewStatus === 'OPEN')
    .map((d) => ({
      id: d.id,
      fieldName: d.fieldName,
      discrepancyType: d.discrepancyType,
      severity: d.severity,
      explanation: d.explanation ?? null,
    }));
  const noOpenDiscrepanciesPassed = openDiscrepancies.length === 0;

  // 4. DOCUMENTS_VERIFIED
  const unverifiedDocuments = latestDocs
    .filter((d) => d.approvalStatus !== 'APPROVED' || d.verificationStatus !== 'VERIFIED')
    .map((d) => ({
      id: d.id,
      documentType: d.documentType,
      version: d.version,
      fileName: d.fileName ?? null,
      approvalStatus: d.approvalStatus,
      verificationStatus: d.verificationStatus ?? null,
    }));

  const pendingApprovals = latestDocs
    .filter((d) => d.approvalStatus !== 'APPROVED')
    .map((d) => ({
      id: d.id,
      documentType: d.documentType,
      version: d.version,
      fileName: d.fileName ?? null,
      approvalStatus: d.approvalStatus,
    }));

  const documentsVerifiedPassed = latestDocs.length > 0 && unverifiedDocuments.length === 0;

  // 5. NO_OPEN_TASKS
  const outstandingTasks = input.tasks
    .filter((t) => t.status !== 'resolved' && t.status !== 'closed')
    .map((t) => ({
      id: t.id,
      title: t.title,
      status: t.status,
      priority: t.priority ?? null,
      assigneeName: t.assigneeName ?? null,
    }));
  const noOpenTasksPassed = outstandingTasks.length === 0;

  const checks: ReadinessCheckResult[] = [
    {
      code: 'MANDATORY_DOCUMENTS',
      label: 'Mandatory Documents Uploaded',
      passed: mandatoryDocsPassed,
      details: mandatoryDocsPassed
        ? `All mandatory documents present (${mandatoryTypes.join(', ')}).`
        : `Missing mandatory documents: ${missingMandatoryDocuments.join(', ')}.`,
    },
    {
      code: 'EXTRACTION_COMPLETED',
      label: 'AI Extraction Completed',
      passed: extractionCompletedPassed,
      details:
        latestDocs.length === 0
          ? 'No documents uploaded yet.'
          : extractionCompletedPassed
            ? `Extraction completed for all ${latestDocs.length} latest document(s).`
            : `${unextractedDocs.length} of ${latestDocs.length} latest document(s) pending extraction.`,
    },
    {
      code: 'NO_OPEN_DISCREPANCIES',
      label: 'No Open Discrepancies',
      passed: noOpenDiscrepanciesPassed,
      details: noOpenDiscrepanciesPassed
        ? 'No open cross-document discrepancies.'
        : `${openDiscrepancies.length} open discrepancy(ies) require resolution.`,
    },
    {
      code: 'DOCUMENTS_VERIFIED',
      label: 'Documents Approved & Verified',
      passed: documentsVerifiedPassed,
      details:
        latestDocs.length === 0
          ? 'No documents uploaded to verify.'
          : documentsVerifiedPassed
            ? `All ${latestDocs.length} latest document(s) are APPROVED and VERIFIED.`
            : `${unverifiedDocuments.length} of ${latestDocs.length} latest document(s) are unverified or awaiting approval.`,
    },
    {
      code: 'NO_OPEN_TASKS',
      label: 'No Outstanding Tasks',
      passed: noOpenTasksPassed,
      details: noOpenTasksPassed
        ? 'All shipment correction tasks are resolved.'
        : `${outstandingTasks.length} outstanding task(s) remain open.`,
    },
  ];

  const totalChecks = checks.length;
  const passedChecks = checks.filter((c) => c.passed).length;
  const readinessScore = Math.round((passedChecks / totalChecks) * 100);

  const fullyVerified =
    mandatoryDocsPassed &&
    extractionCompletedPassed &&
    noOpenDiscrepanciesPassed &&
    documentsVerifiedPassed &&
    noOpenTasksPassed;

  const hasHighOrCriticalOpenDiscrepancy = openDiscrepancies.some(
    (d) => d.severity === 'HIGH' || d.severity === 'CRITICAL',
  );

  const overallStatus: ReadinessOverallStatus = fullyVerified
    ? 'READY'
    : missingMandatoryDocuments.length > 0 || hasHighOrCriticalOpenDiscrepancy
      ? 'BLOCKED'
      : 'ACTION_REQUIRED';

  const totalCount = latestDocs.length;
  const verifiedCount = totalCount - unverifiedDocuments.length;
  const verificationProgress: VerificationProgress = {
    verifiedCount,
    totalCount,
    percentage: totalCount === 0 ? 0 : Math.round((verifiedCount / totalCount) * 100),
  };

  return {
    overallStatus,
    readinessScore,
    fullyVerified,
    missingMandatoryDocuments,
    unverifiedDocuments,
    openDiscrepancies,
    pendingApprovals,
    outstandingTasks,
    verificationProgress,
    checks,
  };
}
