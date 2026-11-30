import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  Eye,
  FileCheck2,
  FileText,
  GitCompare,
  Handshake,
  History,
  Layers,
  Loader2,
  Lock,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { toast } from 'sonner';

import { API_URL } from '../../api';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  EmptyStatePanel,
  SectionPanel,
  SkeletonRows,
} from './ui/EnterprisePrimitives';
import {
  OneShipDigitalTwinResponse,
  OneShipTwinCheckpointItem,
  OneShipTwinDiffResponse,
  OneShipTwinExtractionRecord,
  formatDocumentType,
  formatFieldValue,
  formatPartnerRole,
  formatReadinessStatus,
  formatTimestamp,
  readinessStatusVariant,
} from './types';

interface OneShipDigitalTwinTabProps {
  shipmentId: string;
  isOwner: boolean;
  refreshKey?: number;
  onOpenDocumentsTab?: () => void;
  onOpenDiscrepanciesTab?: () => void;
  onOpenTasksTab?: () => void;
  onTwinReconciled?: () => void;
}

function twinComplianceVariant(status?: string | null) {
  switch (status?.toUpperCase()) {
    case 'PASS':
    case 'COMPLIANT':
      return 'success' as const;
    case 'REVIEW_REQUIRED':
    case 'WARNINGS':
      return 'warning' as const;
    case 'FAIL':
    case 'NON_COMPLIANT':
      return 'destructive' as const;
    default:
      return 'secondary' as const;
  }
}

function originBadgeVariant(origin?: string | null) {
  switch (origin) {
    case 'HUMAN_VERIFIED':
      return 'success' as const;
    case 'CACHED_FALLBACK':
      return 'warning' as const;
    case 'AI_UNVERIFIED':
    default:
      return 'info' as const;
  }
}

interface ExtractedFieldEntry {
  key: string;
  value: unknown;
  confidence?: number;
  sourcePage?: number;
  sourceSnippet?: string;
}

function extractFieldEntries(fields: Record<string, unknown> | undefined): ExtractedFieldEntry[] {
  if (!fields || typeof fields !== 'object') return [];
  return Object.entries(fields).map(([key, raw]) => {
    if (raw && typeof raw === 'object' && !Array.isArray(raw) && 'value' in (raw as any)) {
      const obj = raw as Record<string, unknown>;
      return {
        key,
        value: obj.value,
        confidence: typeof obj.confidence === 'number' ? obj.confidence : undefined,
        sourcePage: typeof obj.sourcePage === 'number' ? obj.sourcePage : undefined,
        sourceSnippet: typeof obj.sourceSnippet === 'string' ? obj.sourceSnippet : undefined,
      };
    }
    return { key, value: raw };
  });
}

export function OneShipDigitalTwinTab({
  shipmentId,
  isOwner,
  refreshKey = 0,
  onOpenDocumentsTab,
  onOpenDiscrepanciesTab,
  onOpenTasksTab,
  onTwinReconciled,
}: OneShipDigitalTwinTabProps) {
  const [twinResp, setTwinResp] = useState<OneShipDigitalTwinResponse | null>(null);
  const [checkpoints, setCheckpoints] = useState<OneShipTwinCheckpointItem[]>([]);
  const [nextCursor, setNextCursor] = useState<number | null>(null);
  const [hasMoreCheckpoints, setHasMoreCheckpoints] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [reconciling, setReconciling] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Evidence matrix expandable rows
  const [expandedDocGroupId, setExpandedDocGroupId] = useState<string | null>(null);

  // Version Diff State
  const [fromVersion, setFromVersion] = useState<number | ''>('');
  const [toVersion, setToVersion] = useState<number | ''>('');
  const [diffResult, setDiffResult] = useState<OneShipTwinDiffResponse | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);

  // Selected immutable checkpoint inspection
  const [inspectedVersion, setInspectedVersion] = useState<number | null>(null);
  const [inspectedDetail, setInspectedDetail] = useState<any | null>(null);
  const [inspectLoading, setInspectLoading] = useState(false);

  // Monotonic sequence guard against out-of-order concurrent refreshes
  const loadSeqRef = useRef(0);

  const loadTwinAndCheckpoints = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    try {
      const [twinRes, cpRes] = await Promise.all([
        fetch(`${API_URL}/api/v1/oneship/shipments/${shipmentId}/twin`),
        fetch(`${API_URL}/api/v1/oneship/shipments/${shipmentId}/twin/checkpoints?limit=10`),
      ]);
      const [twinJson, cpJson] = await Promise.all([twinRes.json(), cpRes.json()]);

      if (seq !== loadSeqRef.current) return;

      if (!twinRes.ok || twinJson.error) {
        throw new Error(twinJson.error || 'Failed to load Shipment Digital Twin');
      }
      setTwinResp(twinJson.data);

      if (cpRes.ok && !cpJson.error && cpJson.data) {
        const items: OneShipTwinCheckpointItem[] = cpJson.data.items || [];
        setCheckpoints(items);
        setHasMoreCheckpoints(Boolean(cpJson.data.pagination?.hasMore));
        setNextCursor(cpJson.data.pagination?.nextCursor ?? null);

        if (items.length >= 2) {
          setToVersion(prev => (prev === '' ? items[0].twinVersion : prev));
          setFromVersion(prev => (prev === '' ? items[1].twinVersion : prev));
        } else if (items.length === 1) {
          setToVersion(items[0].twinVersion);
          setFromVersion(items[0].twinVersion);
        }
      }
      setError(null);
    } catch (err: any) {
      if (seq !== loadSeqRef.current) return;
      setError(err?.message || 'Failed to load Shipment Digital Twin');
    } finally {
      if (seq === loadSeqRef.current) {
        setLoading(false);
      }
    }
  }, [shipmentId]);

  useEffect(() => {
    setLoading(true);
    loadTwinAndCheckpoints();
  }, [loadTwinAndCheckpoints, refreshKey]);

  const handleLoadMoreCheckpoints = async () => {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const res = await fetch(
        `${API_URL}/api/v1/oneship/shipments/${shipmentId}/twin/checkpoints?limit=10&cursor=${nextCursor}`,
      );
      const json = await res.json();
      if (!res.ok || json.error) {
        throw new Error(json.error || 'Failed to load older checkpoints');
      }
      const more: OneShipTwinCheckpointItem[] = json.data?.items || [];
      setCheckpoints(prev => [...prev, ...more]);
      setHasMoreCheckpoints(Boolean(json.data?.pagination?.hasMore));
      setNextCursor(json.data?.pagination?.nextCursor ?? null);
    } catch (err: any) {
      toast.error(err?.message || 'Failed to load older checkpoints');
    } finally {
      setLoadingMore(false);
    }
  };

  const handleReconcile = async () => {
    setReconciling(true);
    try {
      const res = await fetch(`${API_URL}/api/v1/oneship/shipments/${shipmentId}/twin/reconcile`, {
        method: 'POST',
      });
      const json = await res.json();
      if (!res.ok || json.error) {
        throw new Error(json.error || 'Failed to reconcile Digital Twin');
      }
      const d = json.data;
      if (d?.createdCheckpoint) {
        toast.success(`Digital Twin reconciled to v${d.twinVersion} (immutable checkpoint recorded)`);
      } else {
        toast.info(`Digital Twin v${d?.twinVersion ?? ''} is already up to date (hash unchanged)`);
      }
      await loadTwinAndCheckpoints();
      onTwinReconciled?.();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to reconcile Digital Twin');
    } finally {
      setReconciling(false);
    }
  };

  const handleCompareVersions = async () => {
    if (fromVersion === '' || toVersion === '') return;
    setDiffLoading(true);
    try {
      const res = await fetch(
        `${API_URL}/api/v1/oneship/shipments/${shipmentId}/twin/diff?from=${fromVersion}&to=${toVersion}`,
      );
      const json = await res.json();
      if (!res.ok || json.error) {
        throw new Error(json.error || 'Failed to compute checkpoint diff');
      }
      setDiffResult(json.data);
    } catch (err: any) {
      toast.error(err?.message || 'Failed to compute checkpoint diff');
    } finally {
      setDiffLoading(false);
    }
  };

  const handleInspectCheckpoint = async (version: number) => {
    if (inspectedVersion === version) {
      setInspectedVersion(null);
      setInspectedDetail(null);
      return;
    }
    setInspectedVersion(version);
    setInspectLoading(true);
    try {
      const res = await fetch(
        `${API_URL}/api/v1/oneship/shipments/${shipmentId}/twin/checkpoints/${version}`,
      );
      const json = await res.json();
      if (!res.ok || json.error) {
        throw new Error(json.error || `Failed to load checkpoint v${version}`);
      }
      setInspectedDetail(json.data);
    } catch (err: any) {
      toast.error(err?.message || `Failed to load checkpoint v${version}`);
      setInspectedVersion(null);
    } finally {
      setInspectLoading(false);
    }
  };

  const handleCopyHash = (hash: string) => {
    navigator.clipboard?.writeText(hash).then(
      () => toast.success('Canonical SHA-256 hash copied'),
      () => toast.error('Could not copy hash'),
    );
  };

  const extractionsByDocVersionId = useMemo(() => {
    const map = new Map<string, OneShipTwinExtractionRecord>();
    for (const rec of twinResp?.twin?.extractions?.records || []) {
      map.set(rec.documentVersionId, rec);
    }
    return map;
  }, [twinResp]);

  const conflictingFields = useMemo(() => {
    const set = new Set<string>();
    for (const d of twinResp?.twin?.discrepancies?.items || []) {
      if (d.reviewStatus === 'OPEN' || d.reviewStatus === 'ACKNOWLEDGED') {
        set.add(d.fieldName.toLowerCase());
      }
    }
    return set;
  }, [twinResp]);

  if (loading) {
    return (
      <div className="space-y-4">
        <SkeletonRows count={4} />
      </div>
    );
  }

  if (error || !twinResp) {
    return (
      <div className="flex items-center justify-between gap-3 rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-4 text-[13px] text-destructive">
        <div className="flex items-center gap-2">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>{error || 'Shipment Digital Twin unavailable'}</span>
        </div>
        <Button variant="outline" size="sm" onClick={loadTwinAndCheckpoints}>
          Retry
        </Button>
      </div>
    );
  }

  const { twin } = twinResp;
  const openDiscrepancies = (twin.discrepancies?.items || []).filter(
    d => d.reviewStatus === 'OPEN' || d.reviewStatus === 'ACKNOWLEDGED',
  );
  const openTasks = (twin.tasks?.items || []).filter(
    t => t.status !== 'resolved' && t.status !== 'closed',
  );

  return (
    <div className="space-y-5" data-testid="oneship-digital-twin-tab">
      {/* 1. Integrity & Governance Command Header */}
      <div className="rounded-lg border border-primary/25 bg-gradient-to-r from-card via-card to-elevated/90 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-md border border-primary/30 bg-primary/15 text-primary">
              <Layers className="h-4 w-4" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-[16px] font-semibold tracking-tight text-foreground">
                  Shipment Digital Twin
                </h2>
                <Badge variant="default" className="font-mono text-[11px]">
                  v{twinResp.twinVersion}
                </Badge>
                <Badge
                  variant={twinResp.projectionStatus === 'UP_TO_DATE' ? 'success' : 'warning'}
                  className="gap-1.5 text-[10px]"
                  data-testid="twin-projection-status"
                >
                  <span
                    className={
                      twinResp.projectionStatus === 'UP_TO_DATE'
                        ? 'h-1.5 w-1.5 rounded-full bg-current'
                        : 'h-1.5 w-1.5 animate-pulse rounded-full bg-current'
                    }
                  />
                  {twinResp.projectionStatus === 'UP_TO_DATE' ? 'UP TO DATE' : 'STALE'}
                </Badge>
                <Badge variant="outline" className="font-mono text-[10px]">
                  {twinResp.twinSchemaVersion}
                </Badge>
                {twinResp.stateHashSha256 && (
                  <button
                    type="button"
                    onClick={() => handleCopyHash(twinResp.stateHashSha256)}
                    className="inline-flex items-center gap-1 rounded border border-border bg-background/80 px-2 py-0.5 font-mono text-[11px] text-muted-foreground transition-colors hover:border-primary/40 hover:text-foreground"
                    title={`Copy full SHA-256: ${twinResp.stateHashSha256}`}
                  >
                    <span>sha256:{twinResp.stateHashSha256.slice(0, 12)}</span>
                    <Copy className="h-3 w-3" />
                  </button>
                )}
                {twinResp.redactionApplied && (
                  <Badge variant="warning" className="gap-1 text-[10px]">
                    <Lock className="h-3 w-3" />
                    Commercial Redaction Active ({formatPartnerRole(twinResp.accessRole)})
                  </Badge>
                )}
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-0.5 text-[11px] text-muted-foreground">
                <span>
                  Projected: <strong className="font-mono text-foreground">{formatTimestamp(twinResp.projectedAt)}</strong>
                </span>
                <span>
                  Source Updated:{' '}
                  <strong className="font-mono text-foreground">{formatTimestamp(twinResp.lastSourceUpdatedAt)}</strong>
                </span>
                <span>
                  Trigger:{' '}
                  <code className="rounded bg-elevated px-1.5 py-0.5 font-mono text-[10px] text-accent">
                    {twinResp.lastTriggerType || 'twin.lazy_build'}
                  </code>
                </span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" onClick={loadTwinAndCheckpoints} className="h-8 gap-1.5 text-[12px]">
              <RefreshCw className="h-3.5 w-3.5" />
              Refresh
            </Button>
            {isOwner && (
              <Button
                size="sm"
                onClick={handleReconcile}
                disabled={reconciling}
                className="h-8 gap-1.5 text-[12px]"
                data-testid="twin-reconcile-btn"
              >
                {reconciling ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5" />
                )}
                Reconcile Twin
              </Button>
            )}
          </div>
        </div>
      </div>

      {/* 2. Shipment State & Operational Telemetry Strip */}
      <div className="grid gap-3 md:grid-cols-3">
        <SectionPanel
          title="Corridor & Identity"
          actions={<Badge variant="secondary" className="font-mono text-[10px]">{twin.identity.corridor || 'N/A'}</Badge>}
          contentClassName="space-y-2.5 text-[12px]"
        >
          <div className="flex items-center gap-2 text-[14px] font-semibold text-foreground">
            <span>{twin.identity.origin?.city || twin.identity.origin?.name || 'Origin'}</span>
            <ArrowRight className="h-3.5 w-3.5 text-primary" />
            <span>{twin.identity.destination?.city || twin.identity.destination?.name || 'Destination'}</span>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-muted-foreground">
            <span>
              Ref: <span className="font-mono font-medium text-foreground">{twin.identity.reference}</span>
            </span>
            <span>&bull;</span>
            <Badge variant="outline" className="text-[10px] uppercase">
              {twin.identity.status}
            </Badge>
          </div>
          {twin.identity.externalReferences?.length > 0 && (
            <div className="flex flex-wrap gap-1.5 pt-1">
              {twin.identity.externalReferences.map(ref => (
                <Badge key={ref.id} variant="secondary" className="font-mono text-[10px]">
                  {ref.refType}: {ref.refValue}
                </Badge>
              ))}
            </div>
          )}
        </SectionPanel>

        <SectionPanel
          title="Readiness & Compliance"
          actions={
            <Badge variant={twinComplianceVariant(twin.compliance?.overallStatus)} className="text-[10px]">
              {twin.compliance?.overallStatus || 'UNASSESSED'}
            </Badge>
          }
          contentClassName="space-y-2 text-[12px]"
        >
          <div className="flex items-center justify-between">
            <span className="text-muted-foreground">Shipment Readiness</span>
            <div className="flex items-center gap-1.5">
              <span className="font-mono font-semibold text-foreground">
                {twin.operationsAndAudit?.readinessScore ?? 0}%
              </span>
              <Badge variant={readinessStatusVariant(twin.operationsAndAudit?.readinessStatus)} className="text-[10px]">
                {formatReadinessStatus(twin.operationsAndAudit?.readinessStatus)}
              </Badge>
            </div>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-muted-foreground">Compliance Rule Pack</span>
            <span className="font-mono font-medium text-foreground">
              {twin.compliance?.complianceScore ?? 0}% · {twin.compliance?.rulePackId || 'DEFAULT'}
            </span>
          </div>
          {twin.compliance?.disclaimer && (
            <p className="rounded border border-border/60 bg-elevated/50 px-2 py-1.5 text-[10px] leading-snug text-muted-foreground">
              {twin.compliance.disclaimer}
            </p>
          )}
        </SectionPanel>

        <SectionPanel
          title="Milestones & Conflict Guard"
          actions={
            <Badge
              variant={(twin.milestonesAndEvents?.conflictingEventCount ?? 0) > 0 ? 'warning' : 'success'}
              className="text-[10px]"
            >
              {(twin.milestonesAndEvents?.conflictingEventCount ?? 0) > 0
                ? `${twin.milestonesAndEvents.conflictingEventCount} Conflict(s)`
                : 'No Conflicts'}
            </Badge>
          }
          contentClassName="space-y-2 text-[12px]"
        >
          <div className="flex items-center justify-between">
            <span className="text-muted-foreground">Current Milestone</span>
            <span className="font-medium text-foreground">
              {twin.milestonesAndEvents?.currentMilestone || 'No milestone recorded'}
            </span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-muted-foreground">Last External Event</span>
            <span className="font-mono text-[11px] text-foreground">
              {formatTimestamp(twin.milestonesAndEvents?.lastExternalEventAt)}
            </span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-muted-foreground">Audit Trail Entries</span>
            <span className="font-mono font-semibold text-foreground">
              {twin.operationsAndAudit?.auditEventCount ?? 0}
            </span>
          </div>
          {(twin.milestonesAndEvents?.conflicts?.length ?? 0) > 0 && (
            <div className="mt-1 space-y-1 rounded border border-warning/35 bg-warning/10 p-2 text-[11px]">
              <div className="font-medium text-warning">
                Non-destructive milestone conflicts detected (authoritative TMS status preserved):
              </div>
              {twin.milestonesAndEvents.conflicts.slice(0, 3).map((c, idx) => (
                <div key={c.eventId || idx} className="text-muted-foreground">
                  &bull; {c.eventType || 'external_event'}: {c.reason || 'Conflicting sequence'}
                </div>
              ))}
            </div>
          )}
        </SectionPanel>
      </div>

      {/* 3. Document & AI Evidence Matrix */}
      <SectionPanel
        title={`Document & AI Evidence Matrix (${twin.documents?.slots?.length ?? 0})`}
        description="Click any document row to inspect extracted fields, page provenance, and conflict flags. AI extractions are never marked verified without human approval."
        icon={FileCheck2}
        contentClassName="p-0"
        actions={
          onOpenDocumentsTab && (
            <Button variant="ghost" size="sm" onClick={onOpenDocumentsTab} className="h-7 text-[12px]">
              Manage in Documents
            </Button>
          )
        }
      >
        {(twin.documents?.slots?.length ?? 0) === 0 ? (
          <div className="p-4">
            <EmptyStatePanel
              icon={FileText}
              title="No shipment documents uploaded"
              description="Upload a Commercial Invoice, Packing List, or Bill of Lading to populate structured AI evidence."
            />
          </div>
        ) : (
          <Table>
            <TableHeader>
              <TableRow className="border-border/70 bg-elevated/40 hover:bg-elevated/40">
                <TableHead className="h-8 w-8" />
                <TableHead className="h-8 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                  Document / File
                </TableHead>
                <TableHead className="h-8 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                  Version &amp; Digest
                </TableHead>
                <TableHead className="h-8 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                  Approval
                </TableHead>
                <TableHead className="h-8 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                  AI Evidence Origin
                </TableHead>
                <TableHead className="h-8 text-right text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                  Fields
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {twin.documents.slots.map(slot => {
                const extraction = extractionsByDocVersionId.get(slot.latestVersionId);
                const entries = extractFieldEntries(extraction?.fields);
                const isQuarantined = slot.approvalStatus === 'QUARANTINED';
                const isExpanded = expandedDocGroupId === slot.documentGroupId;

                return (
                  <React.Fragment key={slot.documentGroupId}>
                    <TableRow
                      onClick={() =>
                        setExpandedDocGroupId(isExpanded ? null : slot.documentGroupId)
                      }
                      className="cursor-pointer border-border/60 transition-colors hover:bg-elevated/60"
                    >
                      <TableCell className="py-2.5 pl-3 pr-0 text-muted-foreground">
                        {isExpanded ? (
                          <ChevronDown className="h-3.5 w-3.5" />
                        ) : (
                          <ChevronRight className="h-3.5 w-3.5" />
                        )}
                      </TableCell>
                      <TableCell className="py-2.5">
                        <div className="text-[13px] font-medium text-foreground">
                          {formatDocumentType(slot.documentType)}
                        </div>
                        {slot.fileName && (
                          <div className="text-[11px] text-muted-foreground">{slot.fileName}</div>
                        )}
                      </TableCell>
                      <TableCell className="py-2.5 font-mono text-[11px]">
                        <Badge variant="outline" className="mr-1.5 text-[10px]">
                          v{slot.latestVersion}
                        </Badge>
                        {slot.sha256 ? (
                          <span className="text-muted-foreground">sha256:{slot.sha256.slice(0, 8)}</span>
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </TableCell>
                      <TableCell className="py-2.5">
                        {isQuarantined ? (
                          <Badge variant="destructive" className="gap-1 text-[10px]">
                            <Lock className="h-3 w-3" />
                            QUARANTINED
                          </Badge>
                        ) : (
                          <Badge
                            variant={slot.approvalStatus === 'APPROVED' ? 'success' : 'secondary'}
                            className="text-[10px]"
                          >
                            {slot.approvalStatus}
                          </Badge>
                        )}
                      </TableCell>
                      <TableCell className="py-2.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          {extraction ? (
                            <Badge variant={originBadgeVariant(extraction.dataOrigin)} className="text-[10px]">
                              {extraction.dataOrigin}
                            </Badge>
                          ) : (
                            <span className="text-[11px] text-muted-foreground">Pending extraction</span>
                          )}
                          {slot.latestJobStatus && (
                            <Badge variant="outline" className="text-[10px]">
                              {slot.latestJobStatus}
                            </Badge>
                          )}
                        </div>
                      </TableCell>
                      <TableCell className="py-2.5 text-right font-mono text-[12px] text-muted-foreground">
                        {entries.length}
                      </TableCell>
                    </TableRow>

                    {isExpanded && (
                      <TableRow className="bg-elevated/30 hover:bg-elevated/30">
                        <TableCell colSpan={6} className="p-3">
                          {entries.length === 0 ? (
                            <p className="text-[12px] text-muted-foreground">
                              No structured fields available for this document version.
                            </p>
                          ) : (
                            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                              {entries.map(entry => {
                                const isConflicting = conflictingFields.has(entry.key.toLowerCase());
                                return (
                                  <div
                                    key={entry.key}
                                    className={`rounded-md border px-2.5 py-2 text-[11px] ${
                                      isConflicting
                                        ? 'border-destructive/40 bg-destructive/10'
                                        : 'border-border/70 bg-card'
                                    }`}
                                  >
                                    <div className="flex items-center justify-between gap-1">
                                      <span className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
                                        {entry.key}
                                      </span>
                                      <div className="flex items-center gap-1">
                                        {isConflicting && (
                                          <Badge variant="destructive" className="px-1 py-0 text-[9px]">
                                            CONFLICTING
                                          </Badge>
                                        )}
                                        {entry.sourcePage !== undefined && (
                                          <span className="font-mono text-[10px] text-muted-foreground">
                                            p.{entry.sourcePage}
                                          </span>
                                        )}
                                        {entry.confidence !== undefined && (
                                          <span className="font-mono text-[10px] text-accent">
                                            {Math.round(entry.confidence * 100)}%
                                          </span>
                                        )}
                                      </div>
                                    </div>
                                    <div className="mt-1 font-medium text-foreground">
                                      {formatFieldValue(entry.value)}
                                    </div>
                                    {entry.sourceSnippet && (
                                      <div className="mt-1 truncate font-mono text-[10px] text-muted-foreground">
                                        “{entry.sourceSnippet}”
                                      </div>
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </TableCell>
                      </TableRow>
                    )}
                  </React.Fragment>
                );
              })}
            </TableBody>
          </Table>
        )}
      </SectionPanel>

      {/* 4. Collaboration, Discrepancies, Tasks & Milestone Timeline */}
      <div className="grid gap-4 lg:grid-cols-3">
        <SectionPanel
          title="Discrepancies & Tasks"
          icon={ShieldAlert}
          actions={
            <div className="flex items-center gap-1">
              {onOpenDiscrepanciesTab && (
                <Button variant="ghost" size="sm" onClick={onOpenDiscrepanciesTab} className="h-7 text-[11px]">
                  Discrepancies
                </Button>
              )}
              {onOpenTasksTab && (
                <Button variant="ghost" size="sm" onClick={onOpenTasksTab} className="h-7 text-[11px]">
                  Tasks
                </Button>
              )}
            </div>
          }
          contentClassName="space-y-2.5 text-[12px]"
        >
          {openDiscrepancies.length === 0 ? (
            <div className="flex items-center gap-1.5 text-success">
              <CheckCircle2 className="h-3.5 w-3.5" />
              <span>No open cross-document discrepancies</span>
            </div>
          ) : (
            <div className="space-y-1.5">
              {openDiscrepancies.map(d => (
                <div
                  key={d.id}
                  className="flex items-center justify-between gap-2 rounded-md border border-border/70 bg-elevated/40 px-2.5 py-1.5"
                >
                  <div className="min-w-0">
                    <span className="font-mono font-medium text-foreground">{d.fieldName}</span>{' '}
                    <span className="font-mono text-[11px] text-muted-foreground">
                      ({d.valueA ?? '—'} vs {d.valueB ?? '—'})
                    </span>
                  </div>
                  <Badge variant={d.severity === 'HIGH' ? 'destructive' : 'warning'} className="shrink-0 text-[10px]">
                    {d.severity}
                  </Badge>
                </div>
              ))}
            </div>
          )}

          {openTasks.length > 0 && (
            <div className="space-y-1.5 border-t border-border/70 pt-2">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                Open Corrective Tasks ({openTasks.length})
              </div>
              {openTasks.slice(0, 4).map(t => (
                <div key={t.id} className="flex items-center justify-between gap-2 text-[12px]">
                  <span className="truncate text-foreground">{t.title}</span>
                  <Badge variant="outline" className="shrink-0 text-[10px]">
                    {t.assigneeName || 'Unassigned'}
                  </Badge>
                </div>
              ))}
            </div>
          )}
        </SectionPanel>

        <SectionPanel
          title={`Participants (${twin.participants?.partners?.length ?? 0})`}
          icon={Handshake}
          contentClassName="space-y-1.5 text-[12px]"
        >
          {(twin.participants?.partners?.length ?? 0) === 0 ? (
            <p className="text-muted-foreground">No external partner organizations connected yet.</p>
          ) : (
            twin.participants.partners.map(p => (
              <div
                key={p.id}
                className="flex items-center justify-between gap-2 rounded-md border border-border/70 bg-elevated/40 px-2.5 py-1.5"
              >
                <div className="min-w-0">
                  <div className="truncate font-medium text-foreground">
                    {p.partnerOrgName || p.partnerOrgId.slice(0, 8)}
                  </div>
                  <div className="text-[11px] text-muted-foreground">{formatPartnerRole(p.role)}</div>
                </div>
                <Badge variant={p.status === 'ACCEPTED' ? 'success' : 'secondary'} className="shrink-0 text-[10px]">
                  {p.status}
                </Badge>
              </div>
            ))
          )}
        </SectionPanel>

        <SectionPanel
          title="Milestone Timeline"
          icon={Activity}
          contentClassName="space-y-2 text-[12px]"
        >
          {(twin.milestonesAndEvents?.recentEvents?.length ?? 0) === 0 ? (
            <p className="text-muted-foreground">No shipment milestones recorded yet.</p>
          ) : (
            <div className="relative space-y-2.5 pl-4 before:absolute before:bottom-1 before:left-1.5 before:top-1 before:w-px before:bg-border">
              {twin.milestonesAndEvents.recentEvents.slice(0, 5).map(ev => (
                <div key={ev.id} className="relative">
                  <span className="absolute -left-[13px] top-1.5 h-2 w-2 rounded-full border border-primary bg-background" />
                  <div className="flex items-center justify-between gap-2">
                    <code className="text-[10px] font-medium text-primary">{ev.eventType}</code>
                    <span className="font-mono text-[10px] text-muted-foreground">
                      {formatTimestamp(ev.eventTime)}
                    </span>
                  </div>
                  {ev.description && (
                    <p className="mt-0.5 truncate text-[11px] text-muted-foreground">{ev.description}</p>
                  )}
                </div>
              ))}
            </div>
          )}
        </SectionPanel>
      </div>

      {/* 5. Immutable Checkpoints & Side-by-Side Structural Diff */}
      <SectionPanel
        title={`Immutable Checkpoints & Version Comparison (${checkpoints.length})`}
        description="Append-only PostgreSQL trigger-protected snapshots. Compare any two versions to audit exact domain mutations."
        icon={History}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="outline" className="gap-1 text-[10px]">
              <ShieldCheck className="h-3 w-3 text-success" />
              Append-Only (DB Trigger Protected)
            </Badge>
            {checkpoints.length >= 2 && (
              <div className="flex flex-wrap items-center gap-1.5 text-[12px]">
                <select
                  aria-label="From checkpoint version"
                  value={fromVersion}
                  onChange={e => setFromVersion(Number(e.target.value))}
                  className="h-7 rounded-md border border-input bg-background px-2 font-mono text-[11px]"
                  data-testid="twin-diff-from"
                >
                  {checkpoints.map(cp => (
                    <option key={`from-${cp.twinVersion}`} value={cp.twinVersion}>
                      From v{cp.twinVersion}
                    </option>
                  ))}
                </select>
                <ArrowRight className="h-3 w-3 text-muted-foreground" />
                <select
                  aria-label="To checkpoint version"
                  value={toVersion}
                  onChange={e => setToVersion(Number(e.target.value))}
                  className="h-7 rounded-md border border-input bg-background px-2 font-mono text-[11px]"
                  data-testid="twin-diff-to"
                >
                  {checkpoints.map(cp => (
                    <option key={`to-${cp.twinVersion}`} value={cp.twinVersion}>
                      To v{cp.twinVersion}
                    </option>
                  ))}
                </select>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={handleCompareVersions}
                  disabled={diffLoading}
                  className="h-7 gap-1 text-[11px]"
                  data-testid="twin-compare-btn"
                >
                  {diffLoading ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <GitCompare className="h-3 w-3" />
                  )}
                  Compare Versions
                </Button>
              </div>
            )}
          </div>
        }
        contentClassName="space-y-3"
      >
        {diffResult && (
          <div
            className="rounded-lg border border-primary/35 bg-primary/5 p-3.5 text-[12px]"
            data-testid="twin-diff-panel"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5">
              <div className="flex items-center gap-2 font-semibold text-foreground">
                <GitCompare className="h-3.5 w-3.5 text-primary" />
                <span className="font-mono">
                  Diff: v{diffResult.fromVersion} &rarr; v{diffResult.toVersion}
                </span>
                <Badge variant={diffResult.identical ? 'secondary' : 'info'} className="text-[10px]">
                  {diffResult.identical
                    ? 'Identical State'
                    : `${diffResult.changedDomains.length} Domain(s) Changed`}
                </Badge>
              </div>
              <span className="font-mono text-[11px] text-muted-foreground">
                {(diffResult.fromHash || 'redacted').slice(0, 10)} &rarr;{' '}
                {(diffResult.toHash || 'redacted').slice(0, 10)}
              </span>
            </div>
            {diffResult.changes.length === 0 ? (
              <p className="text-muted-foreground">
                No structural domain changes between v{diffResult.fromVersion} and v{diffResult.toVersion}.
              </p>
            ) : (
              <div className="space-y-1.5">
                {diffResult.changes.map(c => (
                  <div
                    key={c.domain}
                    className="grid gap-2 rounded-md border border-border/70 bg-card px-3 py-2 sm:grid-cols-12 sm:items-center"
                  >
                    <div className="sm:col-span-3">
                      <Badge variant="outline" className="font-mono text-[10px]">
                        {c.domain}
                      </Badge>
                    </div>
                    <div className="text-foreground sm:col-span-6">{c.summary}</div>
                    <div className="font-mono text-[10px] text-muted-foreground sm:col-span-3 sm:text-right">
                      {c.beforeHash} &rarr; {c.afterHash}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {checkpoints.length === 0 ? (
          <EmptyStatePanel
            icon={History}
            title="No immutable checkpoints recorded yet"
            description="Reconcile or trigger a shipment mutation to capture checkpoint v1."
          />
        ) : (
          <div className="divide-y divide-border/70 rounded-md border border-border/80">
            {checkpoints.map(cp => (
              <div key={cp.id} className="px-3 py-2.5 text-[12px] transition-colors hover:bg-elevated/40">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="default" className="font-mono text-[10px]">
                      v{cp.twinVersion}
                    </Badge>
                    <code className="rounded bg-elevated px-1.5 py-0.5 font-mono text-[11px] text-foreground">
                      {cp.triggerEventType}
                    </code>
                    <span className="font-mono text-[11px] text-muted-foreground">
                      {cp.stateHashSha256 ? `sha256:${cp.stateHashSha256.slice(0, 12)}` : 'sha256:redacted'}
                    </span>
                    {cp.diffSummary?.changedDomains && cp.diffSummary.changedDomains.length > 0 && (
                      <span className="text-[11px] text-muted-foreground">
                        Changed: <strong className="text-foreground">{cp.diffSummary.changedDomains.join(', ')}</strong>
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2.5">
                    <span className="inline-flex items-center gap-1 font-mono text-[11px] text-muted-foreground">
                      <Clock className="h-3 w-3" />
                      {formatTimestamp(cp.createdAt)}
                    </span>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-6 gap-1 px-2 text-[11px]"
                      onClick={() => handleInspectCheckpoint(cp.twinVersion)}
                    >
                      <Eye className="h-3 w-3" />
                      {inspectedVersion === cp.twinVersion ? 'Hide' : 'Inspect'}
                    </Button>
                  </div>
                </div>

                {inspectedVersion === cp.twinVersion && (
                  <div className="mt-2.5 rounded-md border border-border/70 bg-background/80 p-3 text-[11px]">
                    {inspectLoading ? (
                      <div className="flex items-center gap-1.5 text-muted-foreground">
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        Loading checkpoint v{cp.twinVersion}...
                      </div>
                    ) : inspectedDetail ? (
                      <div className="space-y-1.5">
                        <div className="flex flex-wrap gap-x-4 gap-y-1">
                          <span>
                            <strong className="text-muted-foreground">SHA-256:</strong>{' '}
                            <span className="font-mono text-foreground">{inspectedDetail.stateHashSha256}</span>
                          </span>
                          <span>
                            <strong className="text-muted-foreground">Retention:</strong>{' '}
                            <span className="font-mono text-foreground">
                              {formatTimestamp(inspectedDetail.retentionUntil)}
                            </span>
                          </span>
                          <span>
                            <strong className="text-muted-foreground">Role View:</strong>{' '}
                            <span className="text-foreground">
                              {formatPartnerRole(inspectedDetail.accessRole)}
                              {inspectedDetail.redactionApplied ? ' (Redacted)' : ''}
                            </span>
                          </span>
                        </div>
                        <pre className="mt-1 max-h-48 overflow-auto rounded border border-border/60 bg-card p-2.5 font-mono text-[10px] text-muted-foreground">
                          {JSON.stringify(inspectedDetail.provenance, null, 2)}
                        </pre>
                      </div>
                    ) : null}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}

        {hasMoreCheckpoints && (
          <div className="flex justify-center pt-1">
            <Button variant="outline" size="sm" onClick={handleLoadMoreCheckpoints} disabled={loadingMore}>
              {loadingMore && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
              Load older checkpoints
            </Button>
          </div>
        )}
      </SectionPanel>
    </div>
  );
}
