import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Loader2,
  ShieldCheck,
} from 'lucide-react';

import { API_URL } from '../../api';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import {
  OneShipShipmentReadiness,
  formatDocumentType,
  formatReadinessStatus,
  readinessStatusVariant,
} from './types';

interface OneShipReadinessCardProps {
  shipmentId: string;
  refreshKey?: number;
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

export function OneShipReadinessCard({
  shipmentId,
  refreshKey = 0,
}: OneShipReadinessCardProps) {
  const [readiness, setReadiness] = useState<OneShipShipmentReadiness | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [checklistOpen, setChecklistOpen] = useState(true);

  const loadReadiness = useCallback(
    async (isInitial = false) => {
      if (isInitial) setLoading(true);
      try {
        const res = await fetch(`${API_URL}/api/v1/oneship/shipments/${shipmentId}/readiness`);
        const json = await res.json();
        if (!res.ok || json.error) {
          throw new Error(json.error || 'Failed to load shipment readiness');
        }
        setReadiness(json.data);
        setError(null);
      } catch (err: any) {
        setError(err?.message || 'Failed to load shipment readiness');
      } finally {
        if (isInitial) setLoading(false);
      }
    },
    [shipmentId],
  );

  useEffect(() => {
    loadReadiness(readiness === null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadReadiness, refreshKey]);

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

  const score = Math.max(0, Math.min(100, Math.round(readiness.score ?? 0)));
  const status = readiness.status || 'BLOCKED';
  const checks = Array.isArray(readiness.checks) ? readiness.checks : [];
  const passedCount = checks.filter((c) => c.passed).length;

  const counts = readiness.summary ?? readiness;
  const verifiedDocs =
    counts.verifiedDocumentCount ??
    counts.verifiedDocs ??
    readiness.verifiedDocumentCount ??
    readiness.verifiedDocs ??
    0;
  const totalDocs =
    counts.totalDocumentCount ??
    counts.totalDocs ??
    readiness.totalDocumentCount ??
    readiness.totalDocs ??
    0;
  const openDiscrepancies =
    counts.openDiscrepancyCount ??
    counts.openDiscrepancies ??
    readiness.openDiscrepancyCount ??
    readiness.openDiscrepancies ??
    0;
  const pendingApprovals =
    counts.pendingApprovalCount ??
    counts.pendingApprovals ??
    readiness.pendingApprovalCount ??
    readiness.pendingApprovals ??
    0;
  const openTasks =
    counts.openTaskCount ??
    counts.openTasks ??
    readiness.openTaskCount ??
    readiness.openTasks ??
    0;
  const missingMandatoryDocs =
    counts.missingMandatoryDocs ??
    counts.missingMandatoryDocumentTypes ??
    readiness.missingMandatoryDocs ??
    readiness.missingMandatoryDocumentTypes ??
    [];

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
