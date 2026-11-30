export type OneShipDocumentType =
  | 'COMMERCIAL_INVOICE'
  | 'PACKING_LIST'
  | 'BILL_OF_LADING'
  | 'CUSTOMS_DECLARATION'
  | 'OTHER';

export const ONESHIP_DOCUMENT_TYPE_OPTIONS: Array<{
  value: OneShipDocumentType;
  label: string;
}> = [
  { value: 'COMMERCIAL_INVOICE', label: 'Commercial Invoice' },
  { value: 'PACKING_LIST', label: 'Packing List' },
  { value: 'BILL_OF_LADING', label: 'Bill of Lading' },
  { value: 'CUSTOMS_DECLARATION', label: 'Customs Declaration' },
  { value: 'OTHER', label: 'Other' },
];

export type OneShipPartnerRole =
  | 'FREIGHT_FORWARDER'
  | 'CUSTOMS_BROKER'
  | 'TRANSPORTER'
  | 'EXPORTER'
  | 'VIEWER';

export const ONESHIP_PARTNER_ROLE_OPTIONS: Array<{
  value: OneShipPartnerRole;
  label: string;
}> = [
  { value: 'FREIGHT_FORWARDER', label: 'Freight Forwarder' },
  { value: 'CUSTOMS_BROKER', label: 'Customs Broker' },
  { value: 'TRANSPORTER', label: 'Transporter' },
  { value: 'EXPORTER', label: 'Exporter' },
  { value: 'VIEWER', label: 'Viewer (Read-only)' },
];

export interface OneShipExtractedField {
  value: unknown;
  confidence: number;
  sourcePage?: number | null;
  sourceSnippet?: string | null;
}

export interface OneShipExtractionResult {
  id: string;
  fields: Record<string, OneShipExtractedField>;
  warnings?: string[] | null;
  model?: string | null;
  durationMs?: number | null;
  isCachedFallback?: boolean;
  verificationStatus?: string | null;
  verifiedBy?: string | null;
  verifiedAt?: string | null;
  createdAt?: string;
}

export interface OneShipProcessingJob {
  id: string;
  status: 'QUEUED' | 'PROCESSING' | 'COMPLETED' | 'NEEDS_REVIEW' | 'FAILED' | string;
  attempts?: number;
  errorMessage?: string | null;
  startedAt?: string | null;
  completedAt?: string | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface OneShipAttachment {
  id: string;
  fileName: string;
  mimeType: string;
  fileSize: number;
  sha256?: string | null;
  createdAt?: string;
}

export interface OneShipDocumentVersion {
  id: string;
  shipmentId: string;
  documentGroupId: string;
  documentType: OneShipDocumentType | string;
  version: number;
  isLatest: boolean;
  approvalStatus:
    | 'UNVERIFIED'
    | 'APPROVED'
    | 'REJECTED'
    | 'CHANGES_REQUESTED'
    | 'QUARANTINED'
    | string;
  approvalNotes?: string | null;
  approvedBy?: string | null;
  approvedAt?: string | null;
  uploadedByOrgId?: string | null;
  uploadedBy?: string | null;
  sha256?: string | null;
  createdAt: string;
  attachment?: OneShipAttachment | null;
  job?: OneShipProcessingJob | null;
  extractionResult?: OneShipExtractionResult | null;
}

export interface OneShipDocumentDiffField {
  fieldName: string;
  previousValue?: unknown;
  currentValue?: unknown;
  changeType: 'ADDED' | 'REMOVED' | 'MODIFIED' | 'CHANGED' | 'UNCHANGED' | string;
  previousConfidence?: number | null;
  currentConfidence?: number | null;
}

export interface OneShipDocumentDiff {
  documentGroupId?: string;
  documentType?: string;
  fromVersion?: number;
  toVersion?: number;
  from?: number;
  to?: number;
  fromSha256?: string | null;
  toSha256?: string | null;
  changes?: OneShipDocumentDiffField[];
  changedFields?: OneShipDocumentDiffField[];
  diffs?: OneShipDocumentDiffField[];
  resolvedDiscrepanciesCount?: number;
  resolvedDiscrepancies?: number | Array<unknown>;
  summary?: {
    changedCount?: number;
    addedCount?: number;
    removedCount?: number;
    modifiedCount?: number;
    resolvedDiscrepanciesCount?: number;
  };
}

export interface OneShipDiscrepancyComment {
  id: string;
  discrepancyId?: string;
  authorId?: string | null;
  authorName?: string | null;
  authorEmail?: string | null;
  authorRole?: string | null;
  orgId?: string | null;
  body: string;
  createdAt: string;
}

export interface OneShipCorrectionTask {
  id: string;
  title: string;
  description?: string | null;
  status: string;
  priority: string;
  assigneeName?: string | null;
  resolution?: string | null;
  resolvedAt?: string | null;
  createdAt?: string;
}

export interface OneShipDiscrepancy {
  id: string;
  shipmentId: string;
  fieldName: string;
  discrepancyType: string;
  valueA?: unknown;
  valueB?: unknown;
  valueShipment?: unknown;
  severity: 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW' | string;
  explanation?: string | null;
  recommendedAction?: string | null;
  reviewStatus: 'OPEN' | 'ACKNOWLEDGED' | 'CORRECTED' | 'DISMISSED' | string;
  documentIds?: string[] | null;
  correctionTaskId?: string | null;
  correctionTask?: OneShipCorrectionTask | null;
  resolvedBy?: string | null;
  resolvedAt?: string | null;
  commentCount?: number;
  _count?: {
    comments?: number;
  };
  createdAt: string;
}

export interface OneShipSecurityAuditLog {
  id: string;
  action: string;
  entityType?: string | null;
  entityId?: string | null;
  actorId?: string | null;
  actorName?: string | null;
  actorEmail?: string | null;
  description?: string | null;
  createdAt: string;
  timestamp?: string;
}

export interface OneShipRejectedWebhook {
  id: string;
  source: string;
  externalShipmentId?: string | null;
  externalRef?: string | null;
  eventType?: string | null;
  status: string;
  errorMessage?: string | null;
  receivedAt?: string;
  createdAt?: string;
}

export interface OneShipPartnerAccessGrant {
  id: string;
  shipmentId?: string;
  shipmentReference?: string | null;
  partnerOrgId: string;
  partnerOrgName?: string | null;
  partnerRole: OneShipPartnerRole | string;
  status: 'ACCEPTED' | 'INVITED' | 'REVOKED' | string;
  invitedEmail?: string | null;
  acceptedAt?: string | null;
  createdAt?: string;
}

export interface OneShipSecurityKpis {
  documentDownloads?: number;
  partnerChanges?: number;
  rejectedWebhooks?: number;
  activeApiKeys?: number;
  verifiedDocs?: number;
  unverifiedDocs?: number;
  verifiedDocumentCount?: number;
  unverifiedDocumentCount?: number;
}

export interface OneShipSecurityOverview {
  status?: 'HEALTHY' | 'ATTENTION' | 'WARNING' | string;
  healthStatus?: 'HEALTHY' | 'ATTENTION' | 'WARNING' | string;
  kpis?: OneShipSecurityKpis;
  summary?: OneShipSecurityKpis;
  metrics?: OneShipSecurityKpis;
  documentDownloads?: number;
  partnerChanges?: number;
  rejectedWebhooks?: number;
  activeApiKeys?: number;
  verifiedDocs?: number;
  unverifiedDocs?: number;
  recentAuditLogs?: OneShipSecurityAuditLog[];
  auditLogs?: OneShipSecurityAuditLog[];
  auditTrail?: OneShipSecurityAuditLog[];
  rejectedWebhookAttempts?: OneShipRejectedWebhook[];
  rejectedWebhookEvents?: OneShipRejectedWebhook[];
  partnerAccessGrants?: OneShipPartnerAccessGrant[];
  partnerGrants?: OneShipPartnerAccessGrant[];
}

export interface OneShipTimelineEvent {
  id: string;
  shipmentId: string;
  eventType: string;
  description?: string | null;
  source?: string | null;
  rawPayload?: Record<string, unknown> | null;
  eventTime: string;
  createdAt?: string;
}

export interface OneShipIntegrationEvent {
  id: string;
  orgId: string;
  apiKeyId?: string | null;
  source: string;
  externalShipmentId?: string | null;
  shipmentId?: string | null;
  eventType: string;
  idempotencyKey?: string | null;
  normalizedPayload?: Record<string, unknown> | null;
  status: string;
  errorMessage?: string | null;
  receivedAt: string;
  shipment?: {
    id: string;
    reference?: string | null;
  } | null;
}

export interface OneShipApiKey {
  id: string;
  name: string;
  keyPrefix: string;
  active: boolean;
  lastUsedAt?: string | null;
  createdAt: string;
}

export interface OneShipCreatedApiKey extends OneShipApiKey {
  apiKey: string;
}

export interface OneShipPartner {
  id: string;
  shipmentId: string;
  partnerOrgId: string;
  partnerOrgName?: string | null;
  partnerRole: OneShipPartnerRole | string;
  status: 'INVITED' | 'ACCEPTED' | 'REVOKED' | string;
  invitedEmail?: string | null;
  invitedBy?: string | null;
  acceptedAt?: string | null;
  createdAt: string;
}

export interface OneShipShipmentSummary {
  id: string;
  reference?: string | null;
  status: string;
  orgId: string;
  ownerOrgName?: string | null;
  isOwner?: boolean;
  accessRole?: string | null;
  origin?: { id?: string; name?: string; city?: string; country?: string } | null;
  destination?: { id?: string; name?: string; city?: string; country?: string } | null;
  customer?: { id?: string; name?: string } | null;
  partners?: OneShipPartner[];
  externalReferences?: Array<{
    id: string;
    refType: string;
    refValue: string;
    source?: string | null;
  }>;
  _count?: {
    documentVersions?: number;
    documentDiscrepancies?: number;
  };
}

export interface OneShipPendingInvitation {
  id: string;
  orgId: string;
  shipmentId: string;
  partnerOrgId: string;
  partnerRole: string;
  status: string;
  invitedEmail?: string | null;
  ownerOrgName?: string | null;
  createdAt: string;
  shipment: {
    id: string;
    reference?: string | null;
    status: string;
    origin?: { id?: string; name?: string; city?: string; country?: string } | null;
    destination?: { id?: string; name?: string; city?: string; country?: string } | null;
    customer?: { id?: string; name?: string } | null;
  };
}

export type OneShipReadinessStatus = 'READY' | 'ACTION_REQUIRED' | 'BLOCKED' | string;

export interface OneShipReadinessCheck {
  key?: string;
  id?: string;
  label: string;
  passed: boolean;
  detail?: string | null;
}

export interface OneShipReadinessSummaryCounts {
  verifiedDocumentCount?: number;
  totalDocumentCount?: number;
  verifiedDocs?: number;
  totalDocs?: number;
  openDiscrepancyCount?: number;
  openDiscrepancies?: number;
  pendingApprovalCount?: number;
  pendingApprovals?: number;
  openTaskCount?: number;
  openTasks?: number;
  missingMandatoryDocs?: string[];
  missingMandatoryDocumentTypes?: string[];
}

export interface OneShipShipmentReadiness extends OneShipReadinessSummaryCounts {
  shipmentId?: string;
  status: OneShipReadinessStatus;
  score: number;
  checks: OneShipReadinessCheck[];
  summary?: OneShipReadinessSummaryCounts;
}

export interface OneShipShipmentSla {
  shipmentId?: string;
  compliancePercent?: number | null;
  slaCompliancePercent?: number | null;
  complianceRate?: number | null;
  overdueCount?: number;
  overdueTasks?: number;
  avgResolutionMinutes?: number | null;
  averageResolutionMinutes?: number | null;
  avgResolutionMins?: number | null;
  totalTracked?: number;
  escalatedCount?: number;
}

export type OneShipComplianceStatus = 'COMPLIANT' | 'WARNINGS' | 'NON_COMPLIANT' | string;
export type OneShipComplianceSeverity = 'REQUIRED' | 'RECOMMENDED' | 'WARNING' | string;

export interface OneShipComplianceCheck {
  id?: string;
  key?: string;
  code?: string;
  ruleId?: string;
  label?: string;
  title?: string;
  name?: string;
  severity?: OneShipComplianceSeverity;
  level?: OneShipComplianceSeverity;
  passed: boolean;
  detail?: string | null;
  message?: string | null;
  recommendation?: string | null;
}

export interface OneShipShipmentCompliance {
  shipmentId?: string;
  corridor?:
    | string
    | {
        originCountry?: string | null;
        destinationCountry?: string | null;
        label?: string | null;
      }
    | null;
  originCountry?: string | null;
  destinationCountry?: string | null;
  complianceScore?: number | null;
  score?: number | null;
  status?: OneShipComplianceStatus;
  overallStatus?: OneShipComplianceStatus;
  checks?: OneShipComplianceCheck[];
  disclaimer?: string | null;
  evaluatedAt?: string | null;
}

export interface OneShipMfaStatus {
  enabled?: boolean;
  mfaEnabled?: boolean;
  enrolled?: boolean;
  enrolledAt?: string | null;
  verifiedAt?: string | null;
}

export interface OneShipMfaEnrollment {
  secret?: string;
  base32Secret?: string;
  setupKey?: string;
  otpauthUri?: string;
  otpauthUrl?: string;
  uri?: string;
}

export interface OneShipAssistantCitation {
  id?: string;
  documentId?: string;
  documentVersionId?: string;
  documentType?: string | null;
  fileName?: string | null;
  version?: number | null;
  page?: number | null;
  sourcePage?: number | null;
  snippet?: string | null;
  sourceSnippet?: string | null;
}

export interface OneShipAssistantResponse {
  question?: string;
  answer: string;
  uncertain?: boolean;
  citations?: OneShipAssistantCitation[];
  sources?: OneShipAssistantCitation[];
  model?: string | null;
  durationMs?: number | null;
  answeredAt?: string;
}

export type BadgeTone =
  | 'default'
  | 'secondary'
  | 'destructive'
  | 'outline'
  | 'success'
  | 'warning'
  | 'info'
  | 'muted';

export function readinessStatusVariant(status?: string | null): BadgeTone {
  switch (status?.toUpperCase()) {
    case 'READY':
      return 'success';
    case 'ACTION_REQUIRED':
      return 'warning';
    case 'BLOCKED':
      return 'destructive';
    default:
      return 'muted';
  }
}

export function formatReadinessStatus(status?: string | null): string {
  switch (status?.toUpperCase()) {
    case 'READY':
      return 'Ready';
    case 'ACTION_REQUIRED':
      return 'Action Required';
    case 'BLOCKED':
      return 'Blocked';
    default:
      return status ? status.replace(/_/g, ' ') : 'Unknown';
  }
}

export function complianceStatusVariant(status?: string | null): BadgeTone {
  switch (status?.toUpperCase()) {
    case 'COMPLIANT':
      return 'success';
    case 'WARNINGS':
      return 'warning';
    case 'NON_COMPLIANT':
      return 'destructive';
    default:
      return 'muted';
  }
}

export function formatComplianceStatus(status?: string | null): string {
  switch (status?.toUpperCase()) {
    case 'COMPLIANT':
      return 'COMPLIANT';
    case 'WARNINGS':
      return 'WARNINGS';
    case 'NON_COMPLIANT':
      return 'NON_COMPLIANT';
    default:
      return status ? status.replace(/_/g, ' ').toUpperCase() : 'UNKNOWN';
  }
}

export function complianceSeverityVariant(severity?: string | null): BadgeTone {
  switch (severity?.toUpperCase()) {
    case 'REQUIRED':
      return 'destructive';
    case 'WARNING':
      return 'warning';
    case 'RECOMMENDED':
      return 'info';
    default:
      return 'secondary';
  }
}

export function formatDocumentType(docType: string): string {
  const found = ONESHIP_DOCUMENT_TYPE_OPTIONS.find((o) => o.value === docType);
  return found ? found.label : docType.replace(/_/g, ' ');
}

export function formatPartnerRole(role: string): string {
  if (role === 'OWNER') return 'Owner';
  const found = ONESHIP_PARTNER_ROLE_OPTIONS.find((o) => o.value === role);
  return found ? found.label : role.replace(/_/g, ' ');
}

export function jobStatusVariant(status?: string | null): BadgeTone {
  switch (status) {
    case 'COMPLETED':
      return 'success';
    case 'NEEDS_REVIEW':
      return 'warning';
    case 'FAILED':
      return 'destructive';
    case 'PROCESSING':
      return 'info';
    case 'QUEUED':
    default:
      return 'muted';
  }
}

export function approvalStatusVariant(status?: string | null): BadgeTone {
  switch (status?.toUpperCase()) {
    case 'APPROVED':
      return 'success';
    case 'REJECTED':
    case 'QUARANTINED':
      return 'destructive';
    case 'CHANGES_REQUESTED':
    case 'UNVERIFIED':
    default:
      return 'warning';
  }
}

export function formatApprovalStatus(status?: string | null): string {
  switch (status?.toUpperCase()) {
    case 'APPROVED':
      return 'Approved';
    case 'REJECTED':
      return 'Rejected';
    case 'CHANGES_REQUESTED':
      return 'Changes Requested';
    case 'QUARANTINED':
      return 'Quarantined';
    case 'UNVERIFIED':
      return 'Unverified';
    default:
      return status ? status.replace(/_/g, ' ') : 'Unverified';
  }
}

export function severityVariant(severity?: string | null): BadgeTone {
  switch (severity?.toUpperCase()) {
    case 'CRITICAL':
    case 'HIGH':
      return 'destructive';
    case 'MEDIUM':
      return 'warning';
    case 'LOW':
      return 'info';
    default:
      return 'muted';
  }
}

export function discrepancyStatusVariant(status?: string | null): BadgeTone {
  switch (status?.toUpperCase()) {
    case 'OPEN':
      return 'warning';
    case 'ACKNOWLEDGED':
      return 'info';
    case 'CORRECTED':
      return 'success';
    case 'DISMISSED':
    default:
      return 'muted';
  }
}

export function diffChangeTypeVariant(changeType?: string | null): BadgeTone {
  switch (changeType?.toUpperCase()) {
    case 'ADDED':
      return 'success';
    case 'REMOVED':
      return 'destructive';
    case 'MODIFIED':
    case 'CHANGED':
      return 'warning';
    default:
      return 'muted';
  }
}

export function partnerStatusVariant(status?: string | null): BadgeTone {
  switch (status?.toUpperCase()) {
    case 'ACCEPTED':
      return 'success';
    case 'INVITED':
      return 'warning';
    case 'REVOKED':
      return 'destructive';
    default:
      return 'muted';
  }
}

export function auditActionVariant(action?: string | null): BadgeTone {
  const normalized = action?.toUpperCase() || '';
  if (
    normalized.includes('REJECT') ||
    normalized.includes('REVOKE') ||
    normalized.includes('FAIL') ||
    normalized.includes('DENIED')
  ) {
    return 'destructive';
  }
  if (
    normalized.includes('APPROV') ||
    normalized.includes('VERIF') ||
    normalized.includes('ACCEPT') ||
    normalized.includes('RESOLV')
  ) {
    return 'success';
  }
  if (normalized.includes('INVITE') || normalized.includes('WARN') || normalized.includes('DISCREPANCY')) {
    return 'warning';
  }
  if (normalized.includes('DOWNLOAD') || normalized.includes('UPLOAD') || normalized.includes('COMMENT')) {
    return 'info';
  }
  return 'secondary';
}

export function formatFieldValue(val: unknown): string {
  if (val === null || val === undefined) return '—';
  if (typeof val === 'string') return val || '—';
  if (typeof val === 'number' || typeof val === 'boolean') return String(val);
  try {
    return JSON.stringify(val);
  } catch {
    return String(val);
  }
}

export function formatFileSize(bytes?: number | null): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatTimestamp(ts?: string | null): string {
  if (!ts) return '—';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return ts;
  return d.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

// ============================================================================
// Phase 5 — Shipment Digital Twin Types
// ============================================================================

export interface OneShipTwinProvenance {
  sourceEntity: string;
  sourceRecordIds: string[];
  sourceRevision: string | null;
  sourceUpdatedAt: string | null;
  verificationStatus: string;
  derivationMethod: string;
  dataClass: string;
}

export interface OneShipTwinExternalRef {
  id: string;
  refType: string;
  refValue: string;
  source: string | null;
}

export interface OneShipTwinDocumentSlot {
  documentGroupId: string;
  documentType: string;
  latestVersionId: string;
  latestVersion: number;
  versionCount: number;
  fileName: string | null;
  sha256: string | null;
  approvalStatus: string;
  verificationStatus: string;
  latestJobStatus: string | null;
  uploadedByOrgId: string;
  updatedAt: string;
}

export interface OneShipTwinExtractionRecord {
  extractionId: string;
  documentVersionId: string;
  documentType: string;
  version: number;
  schemaVersion: string;
  model: string | null;
  isCachedFallback: boolean;
  dataOrigin: 'HUMAN_VERIFIED' | 'AI_UNVERIFIED' | 'CACHED_FALLBACK' | string;
  verificationStatus: string;
  verifiedBy: string | null;
  verifiedAt: string | null;
  fields: Record<string, unknown>;
}

export interface OneShipTwinPartner {
  id: string;
  partnerOrgId: string;
  partnerOrgName: string | null;
  role: string;
  status: string;
  acceptedAt: string | null;
  hasInvitedEmail?: boolean;
}

export interface OneShipTwinDiscrepancy {
  id: string;
  fieldName: string;
  discrepancyType: string;
  severity: string;
  reviewStatus: string;
  valueA: string | null;
  valueB: string | null;
  valueShipment: string | null;
  correctionTaskId: string | null;
  resolvedBy: string | null;
  resolvedAt: string | null;
}

export interface OneShipTwinTask {
  id: string;
  title: string;
  status: string;
  priority: string;
  assigneeName: string | null;
  dueDate: string | null;
  updatedAt: string;
}

export interface OneShipTwinMilestoneConflict {
  eventId?: string;
  eventType?: string;
  source?: string;
  reason?: string;
  occurredAt?: string;
}

export interface OneShipCanonicalDigitalTwin {
  orgId: string;
  shipmentId: string;
  twinSchemaVersion: string;
  lastSourceUpdatedAt: string | null;
  identity: {
    reference: string;
    status: string;
    corridor: string;
    trackingNumber: string | null;
    pickupDate: string | null;
    deliveryDate: string | null;
    origin: { name?: string | null; city?: string | null; country?: string | null; iso2?: string | null } | null;
    destination: { name?: string | null; city?: string | null; country?: string | null; iso2?: string | null } | null;
    externalReferences: OneShipTwinExternalRef[];
    provenance: OneShipTwinProvenance;
  };
  participants: {
    ownerOrgId?: string;
    ownerOrgName?: string | null;
    partners: OneShipTwinPartner[];
    provenance: OneShipTwinProvenance;
  };
  documents: {
    totalVersions: number;
    activeCount: number;
    verifiedCount: number;
    quarantinedCount: number;
    slots: OneShipTwinDocumentSlot[];
    provenance: OneShipTwinProvenance;
  };
  extractions: {
    completedCount: number;
    aiUnverifiedCount: number;
    humanVerifiedCount: number;
    cachedFallbackCount: number;
    records: OneShipTwinExtractionRecord[];
    provenance: OneShipTwinProvenance;
  };
  approvals: {
    approvedCount: number;
    pendingCount: number;
    rejectedCount: number;
    changesRequestedCount: number;
    quarantinedCount: number;
    decisions: Array<{
      documentVersionId: string;
      documentType: string;
      version: number;
      approvalStatus: string;
      approvedBy: string | null;
      approvedAt: string | null;
    }>;
    provenance: OneShipTwinProvenance;
  };
  discrepancies: {
    openCount?: number;
    resolvedCount?: number;
    items: OneShipTwinDiscrepancy[];
    provenance: OneShipTwinProvenance;
  };
  compliance: {
    overallStatus: string;
    complianceScore: number;
    rulePackId: string | null;
    rulePackVersion?: string | null;
    disclaimer?: string | null;
    overrideCount?: number;
    snapshots?: Array<{
      id: string;
      rulePackId: string;
      rulePackVersion: string;
      overallStatus: string;
      complianceScore: number;
      evaluatedAt: string;
    }>;
    overrides?: Array<{
      id: string;
      ruleCode: string;
      justification: string;
      actorId?: string | null;
      createdAt: string;
    }>;
    provenance: OneShipTwinProvenance;
  };
  tasks: {
    openCount?: number;
    resolvedCount?: number;
    items: OneShipTwinTask[];
    provenance: OneShipTwinProvenance;
  };
  milestonesAndEvents: {
    currentMilestone: string | null;
    conflictStatus: string;
    conflictingEventCount: number;
    lastExternalEventAt: string | null;
    conflicts: OneShipTwinMilestoneConflict[];
    recentEvents: Array<{
      id: string;
      eventType: string;
      description: string | null;
      source: string;
      eventTime: string;
    }>;
    provenance: OneShipTwinProvenance;
  };
  operationsAndAudit: {
    readinessScore: number;
    readinessStatus: string;
    operationalHealth: string;
    auditEventCount: number;
    recentAuditSummary: Array<{
      id: string;
      action: string;
      entityType: string;
      createdAt: string;
    }>;
    provenance: OneShipTwinProvenance;
  };
}

export interface OneShipDigitalTwinResponse {
  shipmentId: string;
  twinVersion: number;
  twinSchemaVersion: string;
  stateHashSha256: string;
  lastEventId: string | null;
  lastTriggerType: string | null;
  projectedAt: string;
  lastSourceUpdatedAt: string | null;
  isStale: boolean;
  projectionStatus: 'UP_TO_DATE' | 'STALE';
  accessRole: string;
  redactionApplied: boolean;
  redactedFields: string[];
  twin: OneShipCanonicalDigitalTwin;
}

export interface OneShipTwinCheckpointItem {
  id: string;
  twinVersion: number;
  twinSchemaVersion: string;
  triggerEventId: string | null;
  triggerEventType: string;
  provenance: Record<string, unknown> | null;
  stateHashSha256: string | null;
  diffSummary: { changedDomains?: string[]; identical?: boolean } | null;
  retentionUntil: string | null;
  createdAt: string;
}

export interface OneShipTwinDiffResponse {
  shipmentId: string;
  accessRole: string;
  redactionApplied: boolean;
  fromVersion: number;
  toVersion: number;
  fromHash: string;
  toHash: string;
  identical: boolean;
  changedDomains: string[];
  changes: Array<{
    domain: string;
    beforeHash: string;
    afterHash: string;
    summary: string;
  }>;
}

// ============================================================================
// Phase 5 — Shipment Digital Twin Types
// ============================================================================

export interface OneShipTwinProvenance {
  sourceEntity: string;
  sourceRecordIds: string[];
  sourceRevision: string | null;
  sourceUpdatedAt: string | null;
  verificationStatus: string;
  derivationMethod: string;
  dataClass: string;
}

export interface OneShipTwinExternalRef {
  id: string;
  refType: string;
  refValue: string;
  source: string | null;
}

export interface OneShipTwinDocumentSlot {
  documentGroupId: string;
  documentType: string;
  latestVersionId: string;
  latestVersion: number;
  versionCount: number;
  fileName: string | null;
  sha256: string | null;
  approvalStatus: string;
  verificationStatus: string;
  latestJobStatus: string | null;
  uploadedByOrgId: string;
  updatedAt: string;
}

export interface OneShipTwinExtractionRecord {
  extractionId: string;
  documentVersionId: string;
  documentType: string;
  version: number;
  schemaVersion: string;
  model: string | null;
  isCachedFallback: boolean;
  dataOrigin: 'HUMAN_VERIFIED' | 'AI_UNVERIFIED' | 'CACHED_FALLBACK' | string;
  verificationStatus: string;
  verifiedBy: string | null;
  verifiedAt: string | null;
  fields: Record<string, unknown>;
}

export interface OneShipTwinPartner {
  id: string;
  partnerOrgId: string;
  partnerOrgName: string | null;
  role: string;
  status: string;
  acceptedAt: string | null;
  hasInvitedEmail?: boolean;
}

export interface OneShipTwinDiscrepancy {
  id: string;
  fieldName: string;
  discrepancyType: string;
  severity: string;
  reviewStatus: string;
  valueA: string | null;
  valueB: string | null;
  valueShipment: string | null;
  correctionTaskId: string | null;
  resolvedBy: string | null;
  resolvedAt: string | null;
}

export interface OneShipTwinTask {
  id: string;
  title: string;
  status: string;
  priority: string;
  assigneeName: string | null;
  dueDate: string | null;
  updatedAt: string;
}

export interface OneShipTwinMilestoneConflict {
  eventId?: string;
  eventType?: string;
  source?: string;
  reason?: string;
  occurredAt?: string;
}

export interface OneShipCanonicalDigitalTwin {
  orgId: string;
  shipmentId: string;
  twinSchemaVersion: string;
  lastSourceUpdatedAt: string | null;
  identity: {
    reference: string;
    status: string;
    corridor: string;
    trackingNumber: string | null;
    pickupDate: string | null;
    deliveryDate: string | null;
    origin: { name?: string | null; city?: string | null; country?: string | null; iso2?: string | null } | null;
    destination: { name?: string | null; city?: string | null; country?: string | null; iso2?: string | null } | null;
    externalReferences: OneShipTwinExternalRef[];
    provenance: OneShipTwinProvenance;
  };
  participants: {
    ownerOrgId?: string;
    ownerOrgName?: string | null;
    partners: OneShipTwinPartner[];
    provenance: OneShipTwinProvenance;
  };
  documents: {
    totalVersions: number;
    activeCount: number;
    verifiedCount: number;
    quarantinedCount: number;
    slots: OneShipTwinDocumentSlot[];
    provenance: OneShipTwinProvenance;
  };
  extractions: {
    completedCount: number;
    aiUnverifiedCount: number;
    humanVerifiedCount: number;
    cachedFallbackCount: number;
    records: OneShipTwinExtractionRecord[];
    provenance: OneShipTwinProvenance;
  };
  approvals: {
    approvedCount: number;
    pendingCount: number;
    rejectedCount: number;
    changesRequestedCount: number;
    quarantinedCount: number;
    decisions: Array<{
      documentVersionId: string;
      documentType: string;
      version: number;
      approvalStatus: string;
      approvedBy: string | null;
      approvedAt: string | null;
    }>;
    provenance: OneShipTwinProvenance;
  };
  discrepancies: {
    openCount?: number;
    resolvedCount?: number;
    items: OneShipTwinDiscrepancy[];
    provenance: OneShipTwinProvenance;
  };
  compliance: {
    overallStatus: string;
    complianceScore: number;
    rulePackId: string | null;
    rulePackVersion?: string | null;
    disclaimer?: string | null;
    overrideCount?: number;
    snapshots?: Array<{
      id: string;
      rulePackId: string;
      rulePackVersion: string;
      overallStatus: string;
      complianceScore: number;
      evaluatedAt: string;
    }>;
    overrides?: Array<{
      id: string;
      ruleCode: string;
      justification: string;
      actorId?: string | null;
      createdAt: string;
    }>;
    provenance: OneShipTwinProvenance;
  };
  tasks: {
    openCount?: number;
    resolvedCount?: number;
    items: OneShipTwinTask[];
    provenance: OneShipTwinProvenance;
  };
  milestonesAndEvents: {
    currentMilestone: string | null;
    conflictStatus: string;
    conflictingEventCount: number;
    lastExternalEventAt: string | null;
    conflicts: OneShipTwinMilestoneConflict[];
    recentEvents: Array<{
      id: string;
      eventType: string;
      description: string | null;
      source: string;
      eventTime: string;
    }>;
    provenance: OneShipTwinProvenance;
  };
  operationsAndAudit: {
    readinessScore: number;
    readinessStatus: string;
    operationalHealth: string;
    auditEventCount: number;
    recentAuditSummary: Array<{
      id: string;
      action: string;
      entityType: string;
      createdAt: string;
    }>;
    provenance: OneShipTwinProvenance;
  };
}

export interface OneShipDigitalTwinResponse {
  shipmentId: string;
  twinVersion: number;
  twinSchemaVersion: string;
  stateHashSha256: string;
  lastEventId: string | null;
  lastTriggerType: string | null;
  projectedAt: string;
  lastSourceUpdatedAt: string | null;
  isStale: boolean;
  projectionStatus: 'UP_TO_DATE' | 'STALE';
  accessRole: string;
  redactionApplied: boolean;
  redactedFields: string[];
  twin: OneShipCanonicalDigitalTwin;
}

export interface OneShipTwinCheckpointItem {
  id: string;
  twinVersion: number;
  twinSchemaVersion: string;
  triggerEventId: string | null;
  triggerEventType: string;
  provenance: Record<string, unknown> | null;
  stateHashSha256: string | null;
  diffSummary: { changedDomains?: string[]; identical?: boolean } | null;
  retentionUntil: string | null;
  createdAt: string;
}

export interface OneShipTwinDiffResponse {
  shipmentId: string;
  accessRole: string;
  redactionApplied: boolean;
  fromVersion: number;
  toVersion: number;
  fromHash: string;
  toHash: string;
  identical: boolean;
  changedDomains: string[];
  changes: Array<{
    domain: string;
    beforeHash: string;
    afterHash: string;
    summary: string;
  }>;
}

