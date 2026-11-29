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
  createdAt?: string;
}

export interface OneShipDocumentVersion {
  id: string;
  shipmentId: string;
  documentGroupId: string;
  documentType: OneShipDocumentType | string;
  version: number;
  isLatest: boolean;
  approvalStatus: 'UNVERIFIED' | 'APPROVED' | 'REJECTED' | string;
  approvedBy?: string | null;
  approvedAt?: string | null;
  uploadedByOrgId?: string | null;
  uploadedBy?: string | null;
  createdAt: string;
  attachment?: OneShipAttachment | null;
  job?: OneShipProcessingJob | null;
  extractionResult?: OneShipExtractionResult | null;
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
  createdAt: string;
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
  switch (status) {
    case 'APPROVED':
      return 'success';
    case 'REJECTED':
      return 'destructive';
    case 'UNVERIFIED':
    default:
      return 'warning';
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
