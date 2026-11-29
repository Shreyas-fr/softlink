import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  BellRing,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Globe,
  Info,
  Loader2,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { toast } from 'sonner';

import { API_URL } from '../../api';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import {
  OneShipComplianceCheck,
  OneShipReadinessCheck,
  OneShipReadinessStatus,
  OneShipShipmentCompliance,
  OneShipShipmentReadiness,
  OneShipShipmentSla,
  complianceSeverityVariant,
  complianceStatusVariant,
  formatComplianceStatus,
  formatDocumentType,
  formatReadinessStatus,
  readinessStatusVariant,
} from './types';

interface OneShipReadinessCardProps {
  shipmentId: string;
  refreshKey?: number;
  onSlaEscalated?: () => void;
}

function progressBarColorClass(status?: string | null): string {
  switch (status?.toUpperCase()) {
    case 'READY':
      return 'bg-success';
    case 'ACTION_REQUIRED':
      return 'bg-warning';
    case 'BLOCKED':
      return 'bg-destructive';
    default:
      return 'bg-primary';
  }
}

function formatCorridorLabel(compliance: OneShipShipmentCompliance | null): string | null {
  if (!compliance) return null;
  if (typeof compliance.corridor === 'string' && compliance.corridor.trim()) {
    return compliance.corridor.replace(/\s*->\s*/g, ' → ').trim();
  }
  if (compliance.corridor && typeof compliance.corridor === 'object') {
    if (compliance.corridor.label?.trim()) {
      return compliance.corridor.label.replace(/\s*->\s*/g, ' → ').trim();
    }
    const orig = compliance.corridor.originCountry?.trim();
    const dest = compliance.corridor.destinationCountry?.trim();
    if (orig || dest) return `${orig || '—'} → ${dest || '—'}`;
  }
  const orig = compliance.originCountry?.trim();
  const dest = compliance.destinationCountry?.trim();
  if (orig || dest) return `${orig || '—'} → ${dest || '—'}`;
  return null;
}

export function OneShipReadinessCard({
  shipmentId,
  refreshKey = 0,
  onSlaEscalated,
}: OneShipReadinessCardProps) {
  const [readiness, setReadiness] = useState<OneShipShipmentReadiness | null>(null);
  const [sla, setSla] = useState<OneShipShipmentSla | null>(null);
  const [compliance, setCompliance] = useState<OneShipShipmentCompliance | null>(null);
  const [escalating, setEscalating] = useState(false);
  const [savingSnapshot, setSavingSnapshot] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [checklistOpen, setChecklistOpen] = useState(true);
  const [complianceOpen, setComplianceOpen] = useState(false);

  const handleSaveComplianceSnapshot = async () => {
    setSavingSnapshot(true);
    try {
      const res = await fetch(`${API_URL}/api/v1/oneship/shipments/${shipmentId}/compliance/evaluate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.error) {
        throw new Error(json.error || 'Failed to save compliance snapshot');
      }
      const snapId = json.data?.snapshot?.id;
      toast.success(
        snapId
          ? `Immutable compliance snapshot saved (${String(snapId).slice(0, 8)}…)`
          : 'Immutable compliance snapshot saved',
      );
      await loadReadinessAndSla(false);
    } catch (err: any) {
      toast.error(err?.message || 'Failed to save compliance snapshot');
    } finally {
      setSavingSnapshot(false);
    }
  };

  const handleRecordOverride = async (ruleId: string, label: string) => {
    const justification = window.prompt(
      `Enter mandatory justification (min 15 chars) to waive/acknowledge "${label}" (${ruleId}). Original finding will be preserved in audit history:`,
    );
    if (!justification) return;
    if (justification.trim().length < 15) {
      toast.error('Justification must be at least 15 characters.');
      return;
    }
    try {
      const res = await fetch(`${API_URL}/api/v1/oneship/shipments/${shipmentId}/compliance/overrides`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ruleId,
          overrideDecision: 'WAIVED',
          justification: justification.trim(),
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.error) {
        throw new Error(json.error || 'Failed to record compliance override');
      }
      toast.success(`Compliance override recorded for ${ruleId} (original finding preserved)`);
      await loadReadinessAndSla(false);
    } catch (err: any) {
      toast.error(err?.message || 'Failed to record compliance override');
    }
  };

  const loadReadinessAndSla = useCallback(
    async (isInitial = false) => {
      if (isInitial) setLoading(true);
      try {
        const [readinessRes, slaRes, complianceRes] = await Promise.all([
          fetch(`${API_URL}/api/v1/oneship/shipments/${shipmentId}/readiness`),
          fetch(`${API_URL}/api/v1/oneship/shipments/${shipmentId}/sla`).catch(() => null),
          fetch(`${API_URL}/api/v1/oneship/shipments/${shipmentId}/compliance`).catch(() => null),
        ]);

        const readinessJson = await readinessRes.json();
        if (!readinessRes.ok || readinessJson.error) {
          throw new Error(readinessJson.error || 'Failed to load shipment readiness');
        }
        setReadiness(readinessJson.data);
        setError(null);

        if (slaRes && slaRes.ok) {
          const slaJson = await slaRes.json().catch(() => null);
          if (slaJson && !slaJson.error) {
            setSla((slaJson.data ?? slaJson) as OneShipShipmentSla);
          }
        }

        if (complianceRes && complianceRes.ok) {
          const complianceJson = await complianceRes.json().catch(() => null);
          if (complianceJson && !complianceJson.error) {
            setCompliance((complianceJson.data ?? complianceJson) as OneShipShipmentCompliance);
          }
        }
      } catch (err: any) {
        setError(err?.message || 'Failed to load shipment readiness');
      } finally {
        if (isInitial) setLoading(false);
      }
    },
    [shipmentId],
  );

  useEffect(() => {
    loadReadinessAndSla(readiness === null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadReadinessAndSla, refreshKey]);

  const handleEscalateOverdue = async () => {
    setEscalating(true);
    try {
      const res = await fetch(`${API_URL}/api/v1/oneship/shipments/${shipmentId}/sla/escalate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.error) {
        throw new Error(json.error || 'Failed to escalate overdue SLA items');
      }
      const escalatedCount =
        json.data?.escalatedCount ?? json.escalatedCount ?? json.data?.escalated?.length;
      toast.success(
        typeof escalatedCount === 'number'
          ? `Escalated ${escalatedCount} overdue SLA item${escalatedCount === 1 ? '' : 's'}`
          : 'Overdue SLA items escalated',
      );
      await loadReadinessAndSla(false);
      onSlaEscalated?.();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to escalate overdue SLA items');
    } finally {
      setEscalating(false);
    }
  };

  if (loading && !readiness) {
    return (
      <Card>
        <CardContent className="flex items-center gap-2 py-3 text-xs text-muted-foreground">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          <span>Evaluating shipment readiness...</span>
        </CardContent>
      </Card>
    );
  }

  if (error && !readiness) {
    return (
      <Card>
        <CardContent className="flex items-center gap-2 py-3 text-xs text-destructive">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          <span>{error}</span>
        </CardContent>
      </Card>
    );
  }

  if (!readiness) return null;

  const raw = readiness as any;
  const score = Math.max(0, Math.min(100, Math.round(raw.readinessScore ?? raw.score ?? 0)));
  const status: OneShipReadinessStatus = raw.overallStatus || raw.status || 'BLOCKED';
  const checks: OneShipReadinessCheck[] = Array.isArray(raw.checks) ? raw.checks : [];
  const passedCount = checks.filter((c) => c.passed).length;

  const vp = raw.verificationProgress ?? {};
  const toCount = (val: unknown): number =>
    Array.isArray(val) ? val.length : typeof val === 'number' ? val : 0;

  const verifiedDocs = toCount(vp.verifiedDocuments ?? raw.verifiedDocumentCount ?? raw.verifiedDocs);
  const totalDocs = toCount(vp.totalLatestDocuments ?? raw.totalDocumentCount ?? raw.totalDocs);
  const openDiscrepancies = toCount(raw.openDiscrepancies ?? raw.openDiscrepancyCount);
  const pendingApprovals = toCount(raw.pendingApprovals ?? raw.pendingApprovalCount);
  const openTasks = toCount(raw.outstandingTasks ?? raw.openTasks ?? raw.openTaskCount);
  const missingMandatoryDocs: string[] = Array.isArray(raw.missingMandatoryDocuments)
    ? raw.missingMandatoryDocuments
    : Array.isArray(raw.missingMandatoryDocs)
      ? raw.missingMandatoryDocs
      : [];

  const rawCompliance =
    sla?.compliancePercent ?? sla?.slaCompliancePercent ?? sla?.complianceRate ?? null;
  const slaCompliancePct =
    typeof rawCompliance === 'number' && !Number.isNaN(rawCompliance)
      ? Math.max(0, Math.min(100, Math.round(rawCompliance)))
      : null;
  const slaOverdueCount = Number(sla?.overdueCount ?? sla?.overdueTasks ?? 0);
  const rawAvgResolution =
    sla?.avgResolutionMinutes ?? sla?.averageResolutionMinutes ?? sla?.avgResolutionMins ?? null;
  const avgResolutionMinutes =
    typeof rawAvgResolution === 'number' && !Number.isNaN(rawAvgResolution)
      ? Math.max(0, Math.round(rawAvgResolution))
      : null;

  const corridorLabel = formatCorridorLabel(compliance);
  const rawComplianceScore = compliance?.complianceScore ?? compliance?.score ?? null;
  const complianceScore =
    typeof rawComplianceScore === 'number' && !Number.isNaN(rawComplianceScore)
      ? Math.max(0, Math.min(100, Math.round(rawComplianceScore)))
      : null;
  const complianceStatus = compliance?.status ?? compliance?.overallStatus ?? 'WARNINGS';
  const complianceChecks: OneShipComplianceCheck[] = Array.isArray(compliance?.checks)
    ? compliance.checks
    : [];
  const compliancePassedCount = complianceChecks.filter((c) => c.passed).length;
  const complianceDisclaimer =
    compliance?.disclaimer ||
    'Automated pre-shipment compliance check — not an official customs determination.';

  return (
    <Card>
      <CardContent className="space-y-3 py-3.5">
        {/* Header Row: Title + Status Badge + Numeric Score + Checklist Toggle */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-primary" />
            <span className="text-sm font-semibold text-foreground">Shipment Readiness</span>
            <Badge variant={readinessStatusVariant(status)}>
              {formatReadinessStatus(status)}
            </Badge>
            <span className="font-mono text-sm font-semibold text-foreground tabular-nums">
              {score}%
            </span>
          </div>

          {checks.length > 0 && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 gap-1 px-2 text-xs text-muted-foreground"
              onClick={() => setChecklistOpen((prev) => !prev)}
            >
              <span>
                Checklist ({passedCount}/{checks.length})
              </span>
              {checklistOpen ? (
                <ChevronUp className="h-3.5 w-3.5" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" />
              )}
            </Button>
          )}
        </div>

        {/* Progress Bar */}
        <div
          className="h-2 w-full overflow-hidden rounded-full bg-muted"
          role="progressbar"
          aria-label="Shipment readiness score"
          aria-valuenow={score}
          aria-valuemin={0}
          aria-valuemax={100}
        >
          <div
            className={`h-full rounded-full transition-all duration-300 ${progressBarColorClass(status)}`}
            style={{ width: `${score}%` }}
          />
        </div>

        {/* Verification Progress Summary Pills */}
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <Badge variant={totalDocs > 0 && verifiedDocs === totalDocs ? 'success' : 'secondary'}>
            Verified Docs: {verifiedDocs} / {totalDocs}
          </Badge>
          <Badge variant={openDiscrepancies > 0 ? 'destructive' : 'secondary'}>
            Open Discrepancies: {openDiscrepancies}
          </Badge>
          <Badge variant={pendingApprovals > 0 ? 'warning' : 'secondary'}>
            Pending Approvals: {pendingApprovals}
          </Badge>
          <Badge variant={openTasks > 0 ? 'warning' : 'secondary'}>
            Open Tasks: {openTasks}
          </Badge>
          {missingMandatoryDocs.length > 0 && (
            <Badge variant="destructive" className="gap-1">
              <AlertTriangle className="h-3 w-3" />
              Missing Mandatory Docs:{' '}
              {missingMandatoryDocs.map((docType) => formatDocumentType(docType)).join(', ')}
            </Badge>
          )}
        </div>

        {/* Compact SLA & Escalation Strip */}
        {sla && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-muted/20 px-3 py-2 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <span className="flex items-center gap-1 font-medium text-muted-foreground">
                <Clock className="h-3.5 w-3.5 text-primary" />
                SLA
              </span>
              <Badge
                variant={
                  slaCompliancePct === null
                    ? 'secondary'
                    : slaCompliancePct >= 90
                      ? 'success'
                      : slaCompliancePct >= 70
                        ? 'warning'
                        : 'destructive'
                }
                className="tabular-nums"
              >
                SLA Compliance: {slaCompliancePct !== null ? `${slaCompliancePct}%` : '—'}
              </Badge>
              <Badge
                variant={slaOverdueCount > 0 ? 'destructive' : 'secondary'}
                className="tabular-nums"
              >
                Overdue: {slaOverdueCount}
              </Badge>
              <Badge variant="outline" className="tabular-nums">
                Avg Resolution: {avgResolutionMinutes !== null ? `${avgResolutionMinutes}m` : '—'}
              </Badge>
            </div>
            {slaOverdueCount > 0 && (
              <Button
                type="button"
                size="sm"
                variant="destructive"
                className="h-7 gap-1.5 px-2.5 text-xs"
                disabled={escalating}
                onClick={handleEscalateOverdue}
              >
                {escalating ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    Escalating...
                  </>
                ) : (
                  <>
                    <BellRing className="h-3.5 w-3.5" />
                    Escalate Overdue
                  </>
                )}
              </Button>
            )}
          </div>
        )}

        {/* Collapsible Trade Compliance Strip */}
        {compliance && (
          <div className="space-y-2 rounded-md border border-border bg-muted/20 px-3 py-2 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="flex items-center gap-1 font-medium text-foreground">
                  <Globe className="h-3.5 w-3.5 text-primary" />
                  Trade Compliance
                </span>
                {corridorLabel && (
                  <Badge variant="outline" className="font-mono text-[11px]">
                    {corridorLabel}
                  </Badge>
                )}
                {(compliance as any)?.rulePackId && (
                  <Badge variant="secondary" className="font-mono text-[10px]">
                    {(compliance as any).rulePackId}@{(compliance as any).rulePackVersion}
                  </Badge>
                )}
                <Badge variant={complianceStatusVariant((compliance as any)?.overallStatus || complianceStatus)}>
                  {(compliance as any)?.overallStatus || formatComplianceStatus(complianceStatus)}
                </Badge>
                {complianceScore !== null && (
                  <span className="font-mono font-semibold text-foreground tabular-nums">
                    {complianceScore}%
                  </span>
                )}
              </div>

              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-7 gap-1 px-2 text-xs"
                  disabled={savingSnapshot}
                  onClick={handleSaveComplianceSnapshot}
                >
                  {savingSnapshot ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <ShieldCheck className="h-3 w-3" />
                  )}
                  <span>
                    Save Snapshot
                    {typeof (compliance as any)?.snapshotCount === 'number' &&
                    (compliance as any).snapshotCount > 0
                      ? ` (${(compliance as any).snapshotCount})`
                      : ''}
                  </span>
                </Button>
                {complianceChecks.length > 0 && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-7 gap-1 px-2 text-xs text-muted-foreground"
                    onClick={() => setComplianceOpen((prev) => !prev)}
                    aria-expanded={complianceOpen}
                  >
                    <span>
                      Checks ({compliancePassedCount}/{complianceChecks.length})
                    </span>
                    {complianceOpen ? (
                      <ChevronUp className="h-3.5 w-3.5" />
                    ) : (
                      <ChevronDown className="h-3.5 w-3.5" />
                    )}
                  </Button>
                )}
              </div>
            </div>

            {complianceOpen && complianceChecks.length > 0 && (
              <div className="grid gap-1.5 border-t border-border pt-2 sm:grid-cols-2">
                {complianceChecks.map((check, idx) => {
                  const sev = (check.severity ?? check.level ?? 'RECOMMENDED').toUpperCase();
                  const label =
                    check.label || check.title || check.name || check.code || check.key || `Check ${idx + 1}`;
                  const detail = check.detail || check.message || check.recommendation;
                  const ruleId = check.ruleId || check.code || '';
                  const findingStatus = ((check as any).status as string | undefined) || (check.passed ? 'PASS' : 'REVIEW_REQUIRED');
                  const effectiveStatus = ((check as any).effectiveStatus as string | undefined) || findingStatus;
                  const isOverridden = findingStatus !== effectiveStatus;
                  return (
                    <div
                      key={check.id || check.key || check.code || check.ruleId || `${label}-${idx}`}
                      className="flex items-start gap-2 rounded-md border border-border bg-card/60 px-2.5 py-1.5 text-xs"
                    >
                      {effectiveStatus === 'PASS' ? (
                        <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-success" />
                      ) : effectiveStatus === 'FAIL' ? (
                        <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-destructive" />
                      ) : (
                        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" />
                      )}
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex flex-wrap items-center justify-between gap-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-medium text-foreground">{label}</span>
                            <Badge
                              variant={
                                effectiveStatus === 'PASS'
                                  ? 'success'
                                  : effectiveStatus === 'FAIL'
                                    ? 'destructive'
                                    : 'warning'
                              }
                              className="px-1.5 py-0 text-[10px] leading-4"
                            >
                              {effectiveStatus}
                            </Badge>
                            {isOverridden && (
                              <Badge variant="outline" className="px-1.5 py-0 text-[10px] leading-4">
                                Orig: {findingStatus} (Waived)
                              </Badge>
                            )}
                            <Badge
                              variant={complianceSeverityVariant(sev)}
                              className="px-1.5 py-0 text-[10px] leading-4"
                            >
                              {sev}
                            </Badge>
                          </div>
                          {effectiveStatus !== 'PASS' && ruleId && (
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              className="h-5 px-1.5 text-[10px] text-primary"
                              onClick={() => handleRecordOverride(ruleId, label)}
                            >
                              Override
                            </Button>
                          )}
                        </div>
                        {detail && <div className="text-muted-foreground">{detail}</div>}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
              <Info className="h-3 w-3 shrink-0" />
              <span>{complianceDisclaimer}</span>
            </p>
          </div>
        )}

        {/* Collapsible 5-item Readiness Checklist */}
        {checklistOpen && checks.length > 0 && (
          <div className="grid gap-1.5 border-t border-border pt-2.5 sm:grid-cols-2 lg:grid-cols-3">
            {checks.map((check, idx) => (
              <div
                key={check.key || check.id || `${check.label}-${idx}`}
                className="flex items-start gap-2 rounded-md border border-border bg-muted/20 px-2.5 py-1.5 text-xs"
              >
                {check.passed ? (
                  <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-success" />
                ) : (
                  <AlertTriangle
                    className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${
                      status.toUpperCase() === 'BLOCKED' ? 'text-destructive' : 'text-warning'
                    }`}
                  />
                )}
                <div className="min-w-0">
                  <div className="font-medium text-foreground">{check.label}</div>
                  {check.detail && (
                    <div className="text-muted-foreground">{check.detail}</div>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
