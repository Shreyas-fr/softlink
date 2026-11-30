import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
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
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  OneShipDigitalTwinResponse,
  OneShipTwinCheckpointItem,
  OneShipTwinDiffResponse,
  OneShipTwinExtractionRecord,
  formatDocumentType,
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

  // Version Diff State
  const [fromVersion, setFromVersion] = useState<number | ''>('');
  const [toVersion, setToVersion] = useState<number | ''>('');
  const [diffResult, setDiffResult] = useState<OneShipTwinDiffResponse | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);

  // Selected immutable checkpoint inspection
  const [inspectedVersion, setInspectedVersion] = useState<number | null>(null);
  const [inspectedDetail, setInspectedDetail] = useState<any | null>(null);
  const [inspectLoading, setInspectLoading] = useState(false);

  // Monotonic sequence guard against out-of-order concurrent refreshes (B5)
  const loadSeqRef = useRef(0);

  const loadTwinAndCheckpoints = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    try {
      const [twinRes, cpRes] = await Promise.all([
        fetch(`${API_URL}/api/v1/oneship/shipments/${shipmentId}/twin`),
        fetch(`${API_URL}/api/v1/oneship/shipments/${shipmentId}/twin/checkpoints?limit=10`),
      ]);
      const [twinJson, cpJson] = await Promise.all([twinRes.json(), cpRes.json()]);

      if (seq !== loadSeqRef.current) return; // Discard stale concurrent response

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
          setToVersion((prev) => (prev === '' ? items[0].twinVersion : prev));
          setFromVersion((prev) => (prev === '' ? items[1].twinVersion : prev));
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
      setCheckpoints((prev) => [...prev, ...more]);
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
        toast.success(`Digital Twin reconciled to v${d.twinVersion} (new immutable checkpoint created)`);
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

  if (loading) {
    return (
      <Card>
        <CardContent className="flex items-center justify-center gap-2 py-10 text-muted-foreground">
          <Loader2 className="h-5 w-5 animate-spin" />
          <span>Loading Shipment Digital Twin projection...</span>
        </CardContent>
      </Card>
    );
  }

  if (error || !twinResp) {
    return (
      <Card>
        <CardContent className="flex items-center justify-between gap-2 py-6 text-sm text-destructive">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4" />
            <span>{error || 'Shipment Digital Twin unavailable'}</span>
          </div>
          <Button variant="outline" size="sm" onClick={loadTwinAndCheckpoints}>
            Retry
          </Button>
        </CardContent>
      </Card>
    );
  }

  const { twin } = twinResp;
  const openDiscrepancies = (twin.discrepancies?.items || []).filter(
    (d) => d.reviewStatus === 'OPEN' || d.reviewStatus === 'ACKNOWLEDGED',
  );
  const openTasks = (twin.tasks?.items || []).filter(
    (t) => t.status !== 'resolved' && t.status !== 'closed',
  );

  return (
    <div className="space-y-4" data-testid="oneship-digital-twin-tab">
      {/* 1. Projection Integrity & Governance Bar */}
      <Card className="border-primary/20 bg-muted/20">
        <CardContent className="flex flex-col gap-3 p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <Layers className="h-4 w-4 text-primary" />
              <span className="text-sm font-semibold">
                Shipment Digital Twin v{twinResp.twinVersion}
              </span>
              <Badge
                variant={twinResp.projectionStatus === 'UP_TO_DATE' ? 'success' : 'warning'}
                data-testid="twin-projection-status"
              >
                {twinResp.projectionStatus === 'UP_TO_DATE' ? 'UP TO DATE' : 'STALE'}
              </Badge>
              <Badge variant="outline" className="font-mono text-[11px]">
                {twinResp.twinSchemaVersion}
              </Badge>
              {twinResp.stateHashSha256 && (
                <button
                  type="button"
                  onClick={() => handleCopyHash(twinResp.stateHashSha256)}
                  className="inline-flex items-center gap-1 rounded border border-border bg-background px-2 py-0.5 font-mono text-[11px] text-muted-foreground hover:text-foreground"
                  title={`Copy full SHA-256: ${twinResp.stateHashSha256}`}
                >
                  <span>sha256:{twinResp.stateHashSha256.slice(0, 12)}</span>
                  <Copy className="h-3 w-3" />
                </button>
              )}
              {twinResp.redactionApplied && (
                <Badge variant="warning" className="gap-1">
                  <Lock className="h-3 w-3" />
                  Commercial Redaction Active ({formatPartnerRole(twinResp.accessRole)})
                </Badge>
              )}
            </div>

            <div className="flex items-center gap-2">
              <Button variant="outline" size="sm" onClick={loadTwinAndCheckpoints} className="gap-1.5">
                <RefreshCw className="h-3.5 w-3.5" />
                Refresh
              </Button>
              {isOwner && (
                <Button
                  size="sm"
                  onClick={handleReconcile}
                  disabled={reconciling}
                  className="gap-1.5"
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

          <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-muted-foreground">
            <span>
              Projected: <strong className="text-foreground">{formatTimestamp(twinResp.projectedAt)}</strong>
            </span>
            <span>
              Last Source Update:{' '}
              <strong className="text-foreground">{formatTimestamp(twinResp.lastSourceUpdatedAt)}</strong>
            </span>
            <span>
              Last Trigger:{' '}
              <code className="rounded bg-muted px-1 py-0.5 text-[11px] text-foreground">
                {twinResp.lastTriggerType || 'twin.lazy_build'}
              </code>
            </span>
            <span>
              Derived read-only projection &bull; Open TMS remains the sole system of record
            </span>
          </div>
        </CardContent>
      </Card>

      {/* 2. Operational Pulse & Corridor Summary */}
      <div className="grid gap-4 md:grid-cols-3">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center justify-between text-sm">
              <span>Corridor &amp; Identity</span>
              <Badge variant="secondary">{twin.identity.corridor || 'N/A'}</Badge>
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-xs">
            <div className="flex items-center gap-1.5 font-medium text-foreground">
              <span>{twin.identity.origin?.city || twin.identity.origin?.name || 'Origin'}</span>
              <ArrowRight className="h-3.5 w-3.5 text-muted-foreground" />
              <span>{twin.identity.destination?.city || twin.identity.destination?.name || 'Destination'}</span>
            </div>
            <div className="text-muted-foreground">
              Ref: <span className="font-mono text-foreground">{twin.identity.reference}</span> &bull; Status:{' '}
              <Badge variant="outline" className="ml-1 text-[10px] uppercase">
                {twin.identity.status}
              </Badge>
            </div>
            {twin.identity.externalReferences?.length > 0 && (
              <div className="flex flex-wrap gap-1 pt-1">
                {twin.identity.externalReferences.map((ref) => (
                  <Badge key={ref.id} variant="secondary" className="font-mono text-[10px]">
                    {ref.refType}: {ref.refValue}
                  </Badge>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center justify-between text-sm">
              <span>Readiness &amp; Trade Compliance</span>
              <Badge variant={twinComplianceVariant(twin.compliance?.overallStatus)}>
                {twin.compliance?.overallStatus || 'UNASSESSED'}
              </Badge>
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-xs">
            <div className="flex items-center justify-between">
              <span className="text-muted-foreground">Shipment Readiness</span>
              <div className="flex items-center gap-1.5">
                <span className="font-semibold text-foreground">
                  {twin.operationsAndAudit?.readinessScore ?? 0}%
                </span>
                <Badge variant={readinessStatusVariant(twin.operationsAndAudit?.readinessStatus)}>
                  {formatReadinessStatus(twin.operationsAndAudit?.readinessStatus)}
                </Badge>
              </div>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-muted-foreground">Compliance Score</span>
              <span className="font-semibold text-foreground">
                {twin.compliance?.complianceScore ?? 0}% ({twin.compliance?.rulePackId || 'DEFAULT'})
              </span>
            </div>
            {twin.compliance?.disclaimer && (
              <p className="rounded bg-muted/50 p-1.5 text-[10px] leading-snug text-muted-foreground">
                {twin.compliance.disclaimer}
              </p>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center justify-between text-sm">
              <span>Milestones &amp; Conflict Guard</span>
              <Badge
                variant={
                  (twin.milestonesAndEvents?.conflictingEventCount ?? 0) > 0
                    ? 'warning'
                    : 'success'
                }
              >
                {(twin.milestonesAndEvents?.conflictingEventCount ?? 0) > 0
                  ? `${twin.milestonesAndEvents.conflictingEventCount} Conflict(s)`
                  : 'No Conflicts'}
              </Badge>
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-xs">
            <div className="flex items-center justify-between">
              <span className="text-muted-foreground">Current Milestone</span>
              <span className="font-medium text-foreground">
                {twin.milestonesAndEvents?.currentMilestone || 'No milestone recorded'}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-muted-foreground">Last External Event</span>
              <span className="text-foreground">
                {formatTimestamp(twin.milestonesAndEvents?.lastExternalEventAt)}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-muted-foreground">Audit Trail Entries</span>
              <span className="font-medium text-foreground">
                {twin.operationsAndAudit?.auditEventCount ?? 0}
              </span>
            </div>
            {(twin.milestonesAndEvents?.conflicts?.length ?? 0) > 0 && (
              <div className="mt-1 space-y-1 rounded border border-amber-500/30 bg-amber-500/10 p-2 text-[11px]">
                <div className="font-medium text-amber-700 dark:text-amber-300">
                  Non-destructive milestone conflicts detected (authoritative TMS status preserved):
                </div>
                {twin.milestonesAndEvents.conflicts.slice(0, 3).map((c, idx) => (
                  <div key={c.eventId || idx} className="text-muted-foreground">
                    &bull; {c.eventType || 'external_event'}: {c.reason || 'Conflicting sequence'}
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* 3. Document & AI Evidence Matrix */}
      <Card>
        <CardHeader className="flex flex-row items-center justify-between pb-2">
          <div className="flex items-center gap-2">
            <FileCheck2 className="h-4 w-4 text-primary" />
            <CardTitle className="text-sm">
              Document &amp; AI Evidence Matrix ({twin.documents?.slots?.length ?? 0} active slot
              {(twin.documents?.slots?.length ?? 0) === 1 ? '' : 's'})
            </CardTitle>
          </div>
          {onOpenDocumentsTab && (
            <Button variant="ghost" size="sm" onClick={onOpenDocumentsTab} className="h-7 text-xs">
              Manage in Documents tab
            </Button>
          )}
        </CardHeader>
        <CardContent>
          {(twin.documents?.slots?.length ?? 0) === 0 ? (
            <p className="text-xs text-muted-foreground">
              No shipment documents uploaded yet. Upload a Commercial Invoice, Packing List, or Bill of Lading to populate evidence.
            </p>
          ) : (
            <div className="divide-y divide-border rounded-md border">
              {twin.documents.slots.map((slot) => {
                const extraction = extractionsByDocVersionId.get(slot.latestVersionId);
                const isQuarantined = slot.approvalStatus === 'QUARANTINED';
                return (
                  <div
                    key={slot.documentGroupId}
                    className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <FileText className="h-3.5 w-3.5 text-muted-foreground" />
                      <span className="font-medium text-foreground">
                        {formatDocumentType(slot.documentType)}
                      </span>
                      <Badge variant="outline" className="text-[10px]">
                        v{slot.latestVersion}
                      </Badge>
                      {slot.fileName && (
                        <span className="text-muted-foreground">{slot.fileName}</span>
                      )}
                      {slot.sha256 && (
                        <span className="font-mono text-[10px] text-muted-foreground">
                          sha256:{slot.sha256.slice(0, 8)}
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {isQuarantined ? (
                        <Badge variant="destructive" className="gap-1">
                          <Lock className="h-3 w-3" />
                          QUARANTINED
                        </Badge>
                      ) : (
                        <Badge
                          variant={slot.approvalStatus === 'APPROVED' ? 'success' : 'secondary'}
                        >
                          {slot.approvalStatus}
                        </Badge>
                      )}
                      {extraction && (
                        <Badge variant={originBadgeVariant(extraction.dataOrigin)}>
                          {extraction.dataOrigin}
                        </Badge>
                      )}
                      {slot.latestJobStatus && (
                        <Badge variant="outline" className="text-[10px]">
                          AI: {slot.latestJobStatus}
                        </Badge>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

      {/* 4. Collaboration, Open Discrepancies & Corrective Tasks */}
      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <div className="flex items-center gap-2">
              <ShieldAlert className="h-4 w-4 text-primary" />
              <CardTitle className="text-sm">
                Discrepancies &amp; Corrective Tasks
              </CardTitle>
            </div>
            <div className="flex items-center gap-1">
              {onOpenDiscrepanciesTab && (
                <Button variant="ghost" size="sm" onClick={onOpenDiscrepanciesTab} className="h-7 text-xs">
                  Discrepancies
                </Button>
              )}
              {onOpenTasksTab && (
                <Button variant="ghost" size="sm" onClick={onOpenTasksTab} className="h-7 text-xs">
                  Tasks
                </Button>
              )}
            </div>
          </CardHeader>
          <CardContent className="space-y-2 text-xs">
            {openDiscrepancies.length === 0 ? (
              <div className="flex items-center gap-1.5 text-emerald-600 dark:text-emerald-400">
                <CheckCircle2 className="h-3.5 w-3.5" />
                <span>No open cross-document discrepancies</span>
              </div>
            ) : (
              <div className="space-y-1.5">
                {openDiscrepancies.map((d) => (
                  <div
                    key={d.id}
                    className="flex items-center justify-between rounded border border-border px-2.5 py-1.5"
                  >
                    <div>
                      <span className="font-medium text-foreground">{d.fieldName}</span>{' '}
                      <span className="text-muted-foreground">
                        ({d.valueA ?? '—'} vs {d.valueB ?? '—'})
                      </span>
                    </div>
                    <Badge variant={d.severity === 'HIGH' ? 'destructive' : 'warning'}>
                      {d.severity} &bull; {d.reviewStatus}
                    </Badge>
                  </div>
                ))}
              </div>
            )}

            {openTasks.length > 0 && (
              <div className="space-y-1 border-t border-border pt-2">
                <div className="text-[11px] font-medium text-muted-foreground">
                  Open Corrective Tasks ({openTasks.length})
                </div>
                {openTasks.slice(0, 4).map((t) => (
                  <div key={t.id} className="flex items-center justify-between text-xs">
                    <span className="truncate pr-2 text-foreground">{t.title}</span>
                    <Badge variant="outline" className="shrink-0 text-[10px]">
                      {t.assigneeName || 'Unassigned'}
                    </Badge>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <div className="flex items-center gap-2">
              <Handshake className="h-4 w-4 text-primary" />
              <CardTitle className="text-sm">
                Active Participants ({twin.participants?.partners?.length ?? 0})
              </CardTitle>
            </div>
          </CardHeader>
          <CardContent className="space-y-1.5 text-xs">
            {(twin.participants?.partners?.length ?? 0) === 0 ? (
              <p className="text-muted-foreground">No external partners invited yet.</p>
            ) : (
              twin.participants.partners.map((p) => (
                <div
                  key={p.id}
                  className="flex items-center justify-between rounded border border-border px-2.5 py-1.5"
                >
                  <div>
                    <span className="font-medium text-foreground">
                      {p.partnerOrgName || p.partnerOrgId.slice(0, 8)}
                    </span>
                    <span className="ml-2 text-muted-foreground">{formatPartnerRole(p.role)}</span>
                  </div>
                  <Badge variant={p.status === 'ACCEPTED' ? 'success' : 'secondary'}>
                    {p.status}
                  </Badge>
                </div>
              ))
            )}
          </CardContent>
        </Card>
      </div>

      {/* 5. Temporal Checkpoints & 2-Click Version Diff Viewer */}
      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <History className="h-4 w-4 text-primary" />
              <CardTitle className="text-sm">
                Immutable Checkpoints &amp; Structural Diff ({checkpoints.length})
              </CardTitle>
              <Badge variant="outline" className="gap-1 text-[10px]">
                <ShieldCheck className="h-3 w-3" />
                Append-Only (DB Trigger Protected)
              </Badge>
            </div>

            {checkpoints.length >= 2 && (
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <select
                  aria-label="From checkpoint version"
                  value={fromVersion}
                  onChange={(e) => setFromVersion(Number(e.target.value))}
                  className="h-8 rounded-md border border-input bg-background px-2 text-xs"
                  data-testid="twin-diff-from"
                >
                  {checkpoints.map((cp) => (
                    <option key={`from-${cp.twinVersion}`} value={cp.twinVersion}>
                      From v{cp.twinVersion}
                    </option>
                  ))}
                </select>
                <ArrowRight className="h-3.5 w-3.5 text-muted-foreground" />
                <select
                  aria-label="To checkpoint version"
                  value={toVersion}
                  onChange={(e) => setToVersion(Number(e.target.value))}
                  className="h-8 rounded-md border border-input bg-background px-2 text-xs"
                  data-testid="twin-diff-to"
                >
                  {checkpoints.map((cp) => (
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
                  className="h-8 gap-1.5"
                  data-testid="twin-compare-btn"
                >
                  {diffLoading ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <GitCompare className="h-3.5 w-3.5" />
                  )}
                  Compare Versions
                </Button>
              </div>
            )}
          </div>
        </CardHeader>

        <CardContent className="space-y-3">
          {diffResult && (
            <div
              className="rounded-lg border border-primary/30 bg-primary/5 p-3 text-xs"
              data-testid="twin-diff-panel"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 pb-2">
                <div className="flex items-center gap-2 font-semibold text-foreground">
                  <GitCompare className="h-3.5 w-3.5 text-primary" />
                  <span>
                    Diff: v{diffResult.fromVersion} &rarr; v{diffResult.toVersion}
                  </span>
                  <Badge variant={diffResult.identical ? 'secondary' : 'info'}>
                    {diffResult.identical
                      ? 'Identical State'
                      : `${diffResult.changedDomains.length} Domain(s) Changed`}
                  </Badge>
                </div>
                <span className="font-mono text-[10px] text-muted-foreground">
                  {(diffResult.fromHash || 'redacted').slice(0, 10)} &rarr; {(diffResult.toHash || 'redacted').slice(0, 10)}
                </span>
              </div>
              {diffResult.changes.length === 0 ? (
                <p className="text-muted-foreground">
                  No structural domain changes between v{diffResult.fromVersion} and v{diffResult.toVersion}.
                </p>
              ) : (
                <div className="space-y-1.5">
                  {diffResult.changes.map((c) => (
                    <div
                      key={c.domain}
                      className="flex flex-wrap items-center justify-between gap-2 rounded bg-background px-2.5 py-1.5"
                    >
                      <div>
                        <Badge variant="outline" className="mr-2 font-mono text-[10px]">
                          {c.domain}
                        </Badge>
                        <span className="text-foreground">{c.summary}</span>
                      </div>
                      <span className="font-mono text-[10px] text-muted-foreground">
                        {c.beforeHash} &rarr; {c.afterHash}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {checkpoints.length === 0 ? (
            <p className="rounded-md border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
              No immutable checkpoints recorded yet. Reconcile or trigger a shipment mutation to capture v1.
            </p>
          ) : (
            <div className="divide-y divide-border rounded-md border">
              {checkpoints.map((cp) => (
              <div key={cp.id} className="p-2.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="default" className="font-mono">
                      v{cp.twinVersion}
                    </Badge>
                    <code className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-foreground">
                      {cp.triggerEventType}
                    </code>
                    <span className="font-mono text-[10px] text-muted-foreground">
                      {cp.stateHashSha256 ? `sha256:${cp.stateHashSha256.slice(0, 12)}` : 'sha256:redacted'}
                    </span>
                    {cp.diffSummary?.changedDomains && cp.diffSummary.changedDomains.length > 0 && (
                      <span className="text-muted-foreground">
                        Changed: {cp.diffSummary.changedDomains.join(', ')}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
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
                  <div className="mt-2 rounded bg-muted/40 p-2.5 text-[11px]">
                    {inspectLoading ? (
                      <div className="flex items-center gap-1.5 text-muted-foreground">
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        Loading checkpoint v{cp.twinVersion}...
                      </div>
                    ) : inspectedDetail ? (
                      <div className="space-y-1">
                        <div>
                          <strong>Full SHA-256:</strong>{' '}
                          <span className="font-mono">{inspectedDetail.stateHashSha256}</span>
                        </div>
                        <div>
                          <strong>Retention Until:</strong>{' '}
                          {formatTimestamp(inspectedDetail.retentionUntil)} &bull;{' '}
                          <strong>Role View:</strong> {formatPartnerRole(inspectedDetail.accessRole)}
                          {inspectedDetail.redactionApplied ? ' (Redacted)' : ''}
                        </div>
                        <pre className="mt-1 max-h-48 overflow-auto rounded bg-background p-2 font-mono text-[10px]">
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
              <Button
                variant="outline"
                size="sm"
                onClick={handleLoadMoreCheckpoints}
                disabled={loadingMore}
              >
                {loadingMore && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
                Load older checkpoints
              </Button>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
