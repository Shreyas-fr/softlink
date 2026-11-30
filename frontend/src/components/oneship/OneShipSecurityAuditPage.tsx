import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Copy,
  Download,
  FileCheck2,
  Key,
  KeyRound,
  Layers,
  Loader2,
  LogOut,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  ShieldOff,
  Smartphone,
  Users,
  X,
} from 'lucide-react';
import { toast } from 'sonner';

import { API_URL } from '../../api';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  BadgeTone,
  OneShipMfaEnrollment,
  OneShipMfaStatus,
  OneShipPartnerAccessGrant,
  OneShipRejectedWebhook,
  OneShipSecurityAuditLog,
  OneShipSecurityOverview,
  auditActionVariant,
  formatPartnerRole,
  formatTimestamp,
  partnerStatusVariant,
} from './types';

function webhookRejectionVariant(status?: string | null): BadgeTone {
  const normalized = status?.toUpperCase() || '';
  if (normalized.includes('DUPLICATE')) return 'warning';
  if (normalized.startsWith('REJECTED') || normalized.includes('FAIL') || normalized.includes('INVALID')) {
    return 'destructive';
  }
  return 'muted';
}

interface NormalizedSecurityOverview {
  healthStatus: 'HEALTHY' | 'ATTENTION';
  documentDownloads: number;
  partnerChanges: number;
  rejectedWebhooks: number;
  activeApiKeys: number;
  verifiedDocs: number;
  unverifiedDocs: number;
  auditLogs: OneShipSecurityAuditLog[];
  rejectedWebhookAttempts: OneShipRejectedWebhook[];
  partnerAccessGrants: OneShipPartnerAccessGrant[];
}

function normalizeOverview(raw: OneShipSecurityOverview | null): NormalizedSecurityOverview {
  const metrics = raw?.kpis ?? raw?.summary ?? raw?.metrics ?? {};
  const auditLogs = raw?.recentAuditLogs ?? raw?.auditLogs ?? raw?.auditTrail ?? [];
  const rejectedWebhookAttempts =
    raw?.rejectedWebhookAttempts ?? raw?.rejectedWebhookEvents ?? [];
  const partnerAccessGrants = raw?.partnerAccessGrants ?? raw?.partnerGrants ?? [];

  const documentDownloads = metrics.documentDownloads ?? raw?.documentDownloads ?? 0;
  const partnerChanges = metrics.partnerChanges ?? raw?.partnerChanges ?? 0;
  const rejectedWebhooks =
    metrics.rejectedWebhooks ?? raw?.rejectedWebhooks ?? rejectedWebhookAttempts.length;
  const activeApiKeys = metrics.activeApiKeys ?? raw?.activeApiKeys ?? 0;
  const verifiedDocs =
    metrics.verifiedDocs ?? metrics.verifiedDocumentCount ?? raw?.verifiedDocs ?? 0;
  const unverifiedDocs =
    metrics.unverifiedDocs ?? metrics.unverifiedDocumentCount ?? raw?.unverifiedDocs ?? 0;

  const explicitStatus = (raw?.healthStatus ?? raw?.status)?.toUpperCase();
  const healthStatus: 'HEALTHY' | 'ATTENTION' =
    explicitStatus === 'HEALTHY'
      ? 'HEALTHY'
      : explicitStatus === 'ATTENTION' || explicitStatus === 'WARNING'
        ? 'ATTENTION'
        : rejectedWebhooks > 0
          ? 'ATTENTION'
          : 'HEALTHY';

  return {
    healthStatus,
    documentDownloads,
    partnerChanges,
    rejectedWebhooks,
    activeApiKeys,
    verifiedDocs,
    unverifiedDocs,
    auditLogs,
    rejectedWebhookAttempts,
    partnerAccessGrants,
  };
}

export default function OneShipSecurityAuditPage() {
  const [overview, setOverview] = useState<OneShipSecurityOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [actionFilter, setActionFilter] = useState('');
  const [appliedActionFilter, setAppliedActionFilter] = useState('');

  // Account Security (TOTP MFA & Sessions) state
  const [mfaStatus, setMfaStatus] = useState<OneShipMfaStatus | null>(null);
  const [mfaLoading, setMfaLoading] = useState(true);
  const [mfaEnrollment, setMfaEnrollment] = useState<OneShipMfaEnrollment | null>(null);
  const [mfaEnrolling, setMfaEnrolling] = useState(false);
  const [verifyCode, setVerifyCode] = useState('');
  const [mfaVerifying, setMfaVerifying] = useState(false);
  const [disableCode, setDisableCode] = useState('');
  const [mfaDisabling, setMfaDisabling] = useState(false);
  const [revokingSessions, setRevokingSessions] = useState(false);

  const loadMfaStatus = useCallback(async () => {
    setMfaLoading(true);
    try {
      const res = await fetch(`${API_URL}/api/v1/oneship/security/mfa/status`);
      const json = await res.json().catch(() => null);
      if (res.ok && json && !json.error) {
        setMfaStatus((json.data ?? json) as OneShipMfaStatus);
      }
    } catch {
      // Non-blocking: keep overview usable even if MFA status endpoint fails
    } finally {
      setMfaLoading(false);
    }
  }, []);

  const loadOverview = useCallback(
    async (filterValue: string, isInitial = false) => {
      if (isInitial) setLoading(true);
      else setRefreshing(true);
      try {
        const trimmed = filterValue.trim();
        const url = trimmed
          ? `${API_URL}/api/v1/oneship/security/overview?action=${encodeURIComponent(trimmed)}`
          : `${API_URL}/api/v1/oneship/security/overview`;
        const res = await fetch(url);
        const json = await res.json();
        if (!res.ok || json.error) {
          throw new Error(json.error || 'Failed to load security overview');
        }
        setOverview((json.data ?? json) as OneShipSecurityOverview);
        setError(null);
      } catch (err: any) {
        setError(err?.message || 'Failed to load security overview');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [],
  );

  // Initial load + reload when appliedActionFilter changes
  useEffect(() => {
    loadOverview(appliedActionFilter, overview === null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [appliedActionFilter, loadOverview]);

  // Digital Twin Operational Health (F-2.4 — Admin/Owner only; gracefully hidden on 403)
  const [twinHealth, setTwinHealth] = useState<{
    status: string;
    projection: {
      processedCount: number;
      failureCount: number;
      unsupportedSchemaCount: number;
      crossTenantRejectedCount: number;
      lastErrorCategory: string | null;
      lastLatencyMs: number | null;
    };
    queue: { queuedCount: number; dlqCount: number; available: boolean };
    outbox: { pendingCount: number; oldestPendingAgeSeconds: number | null };
    twins: { totalCount: number; staleCount: number };
  } | null>(null);

  const loadTwinHealth = useCallback(async () => {
    try {
      const res = await fetch(`${API_URL}/api/v1/oneship/digital-twin/health`);
      if (!res.ok) {
        setTwinHealth(null);
        return;
      }
      const json = await res.json();
      if (json?.data) setTwinHealth(json.data);
    } catch {
      setTwinHealth(null);
    }
  }, []);

  useEffect(() => {
    loadMfaStatus();
    loadTwinHealth();
  }, [loadMfaStatus, loadTwinHealth]);

  // Debounce typing in action filter input so server-side ?action= filter stays in sync
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setAppliedActionFilter(actionFilter.trim());
    }, 300);
    return () => window.clearTimeout(timer);
  }, [actionFilter]);

  const handleCopyText = async (value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      toast.success(`${label} copied to clipboard`);
    } catch {
      toast.error(`Unable to copy ${label.toLowerCase()}`);
    }
  };

  const handleEnrollMfa = async () => {
    setMfaEnrolling(true);
    try {
      const res = await fetch(`${API_URL}/api/v1/oneship/security/mfa/enroll`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.error) {
        throw new Error(json.error || 'Failed to start TOTP MFA enrollment');
      }
      setMfaEnrollment((json.data ?? json) as OneShipMfaEnrollment);
      setVerifyCode('');
      toast.success('TOTP setup key generated. Enter a 6-digit code from your authenticator app.');
    } catch (err: any) {
      toast.error(err?.message || 'Failed to start TOTP MFA enrollment');
    } finally {
      setMfaEnrolling(false);
    }
  };

  const handleVerifyMfa = async (e: React.FormEvent) => {
    e.preventDefault();
    const code = verifyCode.trim();
    if (code.length !== 6) {
      toast.error('Please enter a 6-digit verification code');
      return;
    }
    setMfaVerifying(true);
    try {
      const res = await fetch(`${API_URL}/api/v1/oneship/security/mfa/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.error) {
        throw new Error(json.error || 'Invalid verification code');
      }
      const returnedCodes: string[] = Array.isArray(json.data?.recoveryCodes)
        ? json.data.recoveryCodes
        : [];
      setMfaEnrollment(null);
      setVerifyCode('');
      toast.success(
        returnedCodes.length > 0
          ? `TOTP MFA enabled! Save your ${returnedCodes.length} single-use recovery codes (shown once): ${returnedCodes.join(', ')}`
          : 'TOTP MFA verified and enabled',
        { duration: 15000 },
      );
      await Promise.all([loadMfaStatus(), loadOverview(appliedActionFilter, false)]);
    } catch (err: any) {
      toast.error(err?.message || 'Failed to verify MFA code');
    } finally {
      setMfaVerifying(false);
    }
  };

  const handleDisableMfa = async (e: React.FormEvent) => {
    e.preventDefault();
    const code = disableCode.trim();
    if (code.length !== 6) {
      toast.error('Please enter a 6-digit code to disable MFA');
      return;
    }
    setMfaDisabling(true);
    try {
      const res = await fetch(`${API_URL}/api/v1/oneship/security/mfa/disable`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.error) {
        throw new Error(json.error || 'Failed to disable MFA');
      }
      setDisableCode('');
      toast.success('TOTP MFA has been disabled');
      await Promise.all([loadMfaStatus(), loadOverview(appliedActionFilter, false)]);
    } catch (err: any) {
      toast.error(err?.message || 'Failed to disable MFA');
    } finally {
      setMfaDisabling(false);
    }
  };

  const handleRevokeSessions = async () => {
    setRevokingSessions(true);
    try {
      const res = await fetch(`${API_URL}/api/v1/oneship/security/revoke-sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.error) {
        throw new Error(json.error || 'Failed to revoke sessions');
      }
      const revokedCount = json.data?.revokedCount ?? json.revokedCount;
      toast.success(
        typeof revokedCount === 'number'
          ? `Revoked ${revokedCount} active session${revokedCount === 1 ? '' : 's'}`
          : 'All active sessions revoked',
      );
      await loadOverview(appliedActionFilter, false);
    } catch (err: any) {
      toast.error(err?.message || 'Failed to revoke sessions');
    } finally {
      setRevokingSessions(false);
    }
  };

  const mfaEnabled = Boolean(mfaStatus?.enabled ?? mfaStatus?.mfaEnabled ?? false);
  const setupKey =
    mfaEnrollment?.secret ?? mfaEnrollment?.base32Secret ?? mfaEnrollment?.setupKey ?? '';
  const otpauthUri =
    mfaEnrollment?.otpauthUri ?? mfaEnrollment?.otpauthUrl ?? mfaEnrollment?.uri ?? '';

  const data = useMemo(() => normalizeOverview(overview), [overview]);

  // Also apply client-side match on action filter for immediate feedback while typing
  const filteredAuditLogs = useMemo(() => {
    const term = actionFilter.trim().toLowerCase();
    if (!term) return data.auditLogs;
    return data.auditLogs.filter(
      (log) =>
        log.action?.toLowerCase().includes(term) ||
        log.entityType?.toLowerCase().includes(term) ||
        log.description?.toLowerCase().includes(term),
    );
  }, [data.auditLogs, actionFilter]);

  const isHealthy = data.healthStatus === 'HEALTHY';

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <ShieldCheck className="h-6 w-6 text-primary" />
            <h1 className="text-2xl font-bold tracking-tight">
              OneShip Security &amp; Audit Centre
            </h1>
            {!loading && !error && (
              <Badge variant={isHealthy ? 'success' : 'warning'} className="gap-1">
                {isHealthy ? (
                  <ShieldCheck className="h-3.5 w-3.5" />
                ) : (
                  <AlertTriangle className="h-3.5 w-3.5" />
                )}
                {isHealthy ? 'Healthy' : 'Attention'}
              </Badge>
            )}
          </div>
          <p className="text-sm text-muted-foreground">
            Monitor tenant-isolated document access, partner governance, rejected webhook attempts, and compliance audit logs.
          </p>
        </div>

        <Button
          variant="outline"
          size="sm"
          disabled={refreshing || loading}
          onClick={() => {
            loadOverview(appliedActionFilter, false);
            loadMfaStatus();
            loadTwinHealth();
          }}
        >
          <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          Refresh
        </Button>
      </div>

      {twinHealth && (
        <Card className="border-primary/25 bg-card" data-testid="security-twin-health-card">
          <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 pb-3">
            <div className="flex items-center gap-2">
              <Layers className="h-4 w-4 text-primary" />
              <CardTitle className="text-[14px]">
                Digital Twin Projection Pipeline Health (Org-Scoped)
              </CardTitle>
              <Badge variant={twinHealth.status === 'HEALTHY' ? 'success' : 'warning'} className="text-[10px]">
                {twinHealth.status}
              </Badge>
            </div>
            <span className="font-mono text-[11px] text-muted-foreground">
              Last Error Category: {twinHealth.projection.lastErrorCategory || 'NONE'}
            </span>
          </CardHeader>
          <CardContent>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
              <div className="rounded-md border border-border/70 bg-elevated/40 px-3 py-2">
                <div className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                  Outbox Pending
                </div>
                <div className="mt-1 font-mono text-[18px] font-semibold text-foreground">
                  {twinHealth.outbox.pendingCount}
                </div>
                <div className="text-[10px] text-muted-foreground">
                  {twinHealth.outbox.oldestPendingAgeSeconds != null
                    ? `Oldest: ${twinHealth.outbox.oldestPendingAgeSeconds}s`
                    : 'All events dispatched'}
                </div>
              </div>
              <div className="rounded-md border border-border/70 bg-elevated/40 px-3 py-2">
                <div className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                  Queue / DLQ
                </div>
                <div className="mt-1 font-mono text-[18px] font-semibold text-foreground">
                  {twinHealth.queue.queuedCount} /{' '}
                  <span className={twinHealth.queue.dlqCount > 0 ? 'text-destructive' : ''}>
                    {twinHealth.queue.dlqCount}
                  </span>
                </div>
                <div className="text-[10px] text-muted-foreground">Queued / Dead-letter</div>
              </div>
              <div className="rounded-md border border-border/70 bg-elevated/40 px-3 py-2">
                <div className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                  Org Twins / Stale
                </div>
                <div className="mt-1 font-mono text-[18px] font-semibold text-foreground">
                  {twinHealth.twins.totalCount} /{' '}
                  <span className={twinHealth.twins.staleCount > 0 ? 'text-warning' : 'text-success'}>
                    {twinHealth.twins.staleCount}
                  </span>
                </div>
                <div className="text-[10px] text-muted-foreground">Projected / Stale</div>
              </div>
              <div className="rounded-md border border-border/70 bg-elevated/40 px-3 py-2">
                <div className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                  Cross-Tenant Blocked
                </div>
                <div className="mt-1 font-mono text-[18px] font-semibold text-foreground">
                  {twinHealth.projection.crossTenantRejectedCount}
                </div>
                <div className="text-[10px] text-muted-foreground">
                  Unsupported schema: {twinHealth.projection.unsupportedSchemaCount}
                </div>
              </div>
              <div className="rounded-md border border-border/70 bg-elevated/40 px-3 py-2">
                <div className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                  Processed / Failures
                </div>
                <div className="mt-1 font-mono text-[18px] font-semibold text-foreground">
                  {twinHealth.projection.processedCount} / {twinHealth.projection.failureCount}
                </div>
                <div className="text-[10px] text-muted-foreground">
                  {twinHealth.projection.lastLatencyMs != null
                    ? `Last latency: ${twinHealth.projection.lastLatencyMs}ms`
                    : 'In-process telemetry'}
                </div>
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      {error && (
        <Card>
          <CardContent className="flex items-center gap-2 py-5 text-sm text-destructive">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>{error}</span>
          </CardContent>
        </Card>
      )}

      {/* Account Security (MFA & Sessions) Card */}
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3 pb-3">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <KeyRound className="h-4 w-4 text-primary" />
              <CardTitle className="text-base">Account Security (MFA &amp; Sessions)</CardTitle>
              {mfaLoading ? (
                <Badge variant="secondary" className="gap-1">
                  <Loader2 className="h-3 w-3 animate-spin" />
                  Checking MFA...
                </Badge>
              ) : mfaEnabled ? (
                <Badge variant="success" className="gap-1">
                  <ShieldCheck className="h-3 w-3" />
                  MFA Enabled
                </Badge>
              ) : (
                <Badge variant="warning" className="gap-1">
                  <AlertTriangle className="h-3 w-3" />
                  MFA Not Enrolled
                </Badge>
              )}
            </div>
            <CardDescription>
              Protect your account with time-based one-time passwords (TOTP) and manage active sign-in sessions.
            </CardDescription>
          </div>

          <Button
            type="button"
            variant="destructive"
            size="sm"
            className="gap-1.5"
            disabled={revokingSessions}
            onClick={handleRevokeSessions}
          >
            {revokingSessions ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                Revoking...
              </>
            ) : (
              <>
                <LogOut className="h-3.5 w-3.5" />
                Revoke All My Sessions
              </>
            )}
          </Button>
        </CardHeader>

        <CardContent className="space-y-4">
          {!mfaEnabled && !mfaEnrollment && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border bg-muted/20 px-3.5 py-3">
              <div className="flex items-start gap-2.5">
                <Smartphone className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                <div className="text-xs">
                  <p className="font-medium text-foreground">Two-Factor Authentication (TOTP)</p>
                  <p className="text-muted-foreground">
                    Enroll an authenticator app (Google Authenticator, Authy, 1Password) to require a 6-digit code.
                  </p>
                </div>
              </div>
              <Button
                type="button"
                size="sm"
                className="gap-1.5"
                disabled={mfaEnrolling || mfaLoading}
                onClick={handleEnrollMfa}
              >
                {mfaEnrolling ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    Generating...
                  </>
                ) : (
                  <>
                    <KeyRound className="h-3.5 w-3.5" />
                    Enroll TOTP MFA
                  </>
                )}
              </Button>
            </div>
          )}

          {!mfaEnabled && mfaEnrollment && (
            <div className="space-y-3 rounded-md border border-border bg-muted/20 p-3.5">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-semibold text-foreground">
                  Complete TOTP Authenticator Setup
                </p>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 px-2 text-xs text-muted-foreground"
                  onClick={() => {
                    setMfaEnrollment(null);
                    setVerifyCode('');
                  }}
                >
                  Cancel
                </Button>
              </div>

              <div className="grid gap-3 md:grid-cols-2">
                {setupKey && (
                  <div className="space-y-1">
                    <label className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                      Base32 Setup Key
                    </label>
                    <div className="flex items-center gap-1.5 rounded-md border border-border bg-card px-2.5 py-1.5">
                      <code className="flex-1 break-all font-mono text-xs text-foreground">
                        {setupKey}
                      </code>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-6 w-6 shrink-0 p-0 text-muted-foreground hover:text-foreground"
                        onClick={() => handleCopyText(setupKey, 'Setup key')}
                        aria-label="Copy Base32 setup key"
                      >
                        <Copy className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </div>
                )}

                {otpauthUri && (
                  <div className="space-y-1">
                    <label className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                      Authenticator URI (otpauth://)
                    </label>
                    <div className="flex items-center gap-1.5 rounded-md border border-border bg-card px-2.5 py-1.5">
                      <code className="flex-1 break-all font-mono text-[11px] text-muted-foreground">
                        {otpauthUri}
                      </code>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-6 w-6 shrink-0 p-0 text-muted-foreground hover:text-foreground"
                        onClick={() => handleCopyText(otpauthUri, 'otpauth URI')}
                        aria-label="Copy otpauth URI"
                      >
                        <Copy className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </div>
                )}
              </div>

              <form onSubmit={handleVerifyMfa} className="flex flex-wrap items-end gap-2 pt-1">
                <div className="w-44 space-y-1">
                  <label
                    htmlFor="oneship-mfa-verify-code"
                    className="text-xs font-medium text-muted-foreground"
                  >
                    6-Digit Authenticator Code
                  </label>
                  <Input
                    id="oneship-mfa-verify-code"
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    value={verifyCode}
                    onChange={(e) => setVerifyCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder="000000"
                    className="h-8 font-mono tracking-widest"
                  />
                </div>
                <Button
                  type="submit"
                  size="sm"
                  className="h-8 gap-1.5"
                  disabled={mfaVerifying || verifyCode.trim().length !== 6}
                >
                  {mfaVerifying ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      Verifying...
                    </>
                  ) : (
                    <>
                      <ShieldCheck className="h-3.5 w-3.5" />
                      Verify &amp; Enable MFA
                    </>
                  )}
                </Button>
              </form>
            </div>
          )}

          {mfaEnabled && (
            <form
              onSubmit={handleDisableMfa}
              className="flex flex-wrap items-end justify-between gap-3 rounded-md border border-border bg-muted/20 px-3.5 py-3"
            >
              <div className="text-xs">
                <p className="font-medium text-foreground">TOTP MFA is active on your account</p>
                <p className="text-muted-foreground">
                  Enter a current 6-digit code from your authenticator app if you need to disable MFA.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  id="oneship-mfa-disable-code"
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  value={disableCode}
                  onChange={(e) => setDisableCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  placeholder="6-digit code"
                  aria-label="6-digit code to disable MFA"
                  className="h-8 w-36 font-mono tracking-widest"
                />
                <Button
                  type="submit"
                  variant="outline"
                  size="sm"
                  className="h-8 gap-1.5 border-destructive/40 text-destructive hover:bg-destructive/10 hover:text-destructive"
                  disabled={mfaDisabling || disableCode.trim().length !== 6}
                >
                  {mfaDisabling ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      Disabling...
                    </>
                  ) : (
                    <>
                      <ShieldOff className="h-3.5 w-3.5" />
                      Disable MFA
                    </>
                  )}
                </Button>
              </div>
            </form>
          )}
        </CardContent>
      </Card>

      {/* 5 Compact KPI Cards */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
              Document Downloads
            </CardTitle>
            <Download className="h-4 w-4 text-info" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold tabular-nums">
              {loading ? '—' : data.documentDownloads}
            </div>
            <p className="mt-0.5 text-xs text-muted-foreground">Audited file retrievals</p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
              Partner Changes
            </CardTitle>
            <Users className="h-4 w-4 text-primary" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold tabular-nums">
              {loading ? '—' : data.partnerChanges}
            </div>
            <p className="mt-0.5 text-xs text-muted-foreground">Invites, accepts &amp; revokes</p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
              Rejected Webhooks
            </CardTitle>
            <ShieldAlert
              className={`h-4 w-4 ${data.rejectedWebhooks > 0 ? 'text-destructive' : 'text-muted-foreground'}`}
            />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold tabular-nums">
              {loading ? '—' : data.rejectedWebhooks}
            </div>
            <p className="mt-0.5 text-xs text-muted-foreground">Blocked or duplicate events</p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
              Active API Keys
            </CardTitle>
            <Key className="h-4 w-4 text-success" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold tabular-nums">
              {loading ? '—' : data.activeApiKeys}
            </div>
            <p className="mt-0.5 text-xs text-muted-foreground">Scoped integration keys</p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
              Verified / Unverified Docs
            </CardTitle>
            <FileCheck2 className="h-4 w-4 text-success" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold tabular-nums">
              {loading ? (
                '—'
              ) : (
                <>
                  <span className="text-success">{data.verifiedDocs}</span>
                  <span className="mx-1 text-muted-foreground">/</span>
                  <span className={data.unverifiedDocs > 0 ? 'text-warning' : 'text-foreground'}>
                    {data.unverifiedDocs}
                  </span>
                </>
              )}
            </div>
            <p className="mt-0.5 text-xs text-muted-foreground">Latest document versions</p>
          </CardContent>
        </Card>
      </div>

      {/* Recent Audit Trail */}
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3 pb-3">
          <div>
            <CardTitle className="flex items-center gap-2 text-base">
              <Activity className="h-4 w-4 text-primary" />
              Recent Audit Trail
            </CardTitle>
            <CardDescription>
              Immutable record of document, partner, and security actions within your organization.
            </CardDescription>
          </div>
          <div className="relative w-full sm:w-72">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={actionFilter}
              onChange={(e) => setActionFilter(e.target.value)}
              placeholder="Filter by action (e.g. DOWNLOAD)..."
              className="h-8 pl-8 pr-8 text-xs"
            />
            {actionFilter && (
              <button
                type="button"
                onClick={() => setActionFilter('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                aria-label="Clear action filter"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </CardHeader>
        <CardContent>
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-8 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>Loading audit trail...</span>
            </div>
          ) : filteredAuditLogs.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">
              {actionFilter.trim()
                ? `No audit events matching "${actionFilter.trim()}".`
                : 'No audit events recorded yet.'}
            </p>
          ) : (
            <div className="overflow-x-auto rounded-md border border-border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-[175px]">Timestamp</TableHead>
                    <TableHead className="w-[190px]">Action</TableHead>
                    <TableHead className="w-[180px]">Entity</TableHead>
                    <TableHead className="w-[180px]">Actor</TableHead>
                    <TableHead>Description</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredAuditLogs.map((log) => (
                    <TableRow key={log.id}>
                      <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
                        {formatTimestamp(log.createdAt || log.timestamp)}
                      </TableCell>
                      <TableCell>
                        <Badge variant={auditActionVariant(log.action)} className="font-mono text-[11px]">
                          {log.action}
                        </Badge>
                      </TableCell>
                      <TableCell className="font-mono text-xs">
                        {log.entityType ? (
                          <span>
                            {log.entityType}
                            {log.entityId ? `:${log.entityId.slice(0, 8)}` : ''}
                          </span>
                        ) : (
                          '—'
                        )}
                      </TableCell>
                      <TableCell className="text-xs">
                        {log.actorName || log.actorEmail || (log.actorId ? log.actorId.slice(0, 12) : 'System')}
                      </TableCell>
                      <TableCell className="max-w-md text-xs text-muted-foreground">
                        {log.description || '—'}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Bottom 2-column grid for Rejected Webhooks & Partner Access Grants */}
      <div className="grid gap-6 xl:grid-cols-2">
        {/* Rejected Webhook Attempts */}
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-base">
              <ShieldAlert className="h-4 w-4 text-destructive" />
              Rejected Webhook Attempts
            </CardTitle>
            <CardDescription>
              Failed, unauthorized, or duplicate inbound webhook deliveries (sanitized — no secrets stored).
            </CardDescription>
          </CardHeader>
          <CardContent>
            {loading ? (
              <div className="flex items-center justify-center gap-2 py-8 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>Loading rejected webhooks...</span>
              </div>
            ) : data.rejectedWebhookAttempts.length === 0 ? (
              <p className="py-8 text-center text-sm text-muted-foreground">
                No rejected webhook attempts recorded.
              </p>
            ) : (
              <div className="overflow-x-auto rounded-md border border-border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-[155px]">Timestamp</TableHead>
                      <TableHead>Source</TableHead>
                      <TableHead>External Ref</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead>Error Message</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.rejectedWebhookAttempts.map((ev) => (
                      <TableRow key={ev.id}>
                        <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
                          {formatTimestamp(ev.receivedAt || ev.createdAt)}
                        </TableCell>
                        <TableCell className="font-mono text-xs">{ev.source || '—'}</TableCell>
                        <TableCell className="font-mono text-xs">
                          {ev.externalShipmentId || ev.externalRef || '—'}
                        </TableCell>
                        <TableCell>
                          <Badge
                            variant={webhookRejectionVariant(ev.status)}
                            className="font-mono text-[11px]"
                          >
                            {ev.status}
                          </Badge>
                        </TableCell>
                        <TableCell className="max-w-xs text-xs text-muted-foreground">
                          {ev.errorMessage || '—'}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </CardContent>
        </Card>

        {/* Partner Access Grants */}
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-base">
              <Users className="h-4 w-4 text-primary" />
              Partner Access Grants
            </CardTitle>
            <CardDescription>
              Cross-organization shipment access grants and invitation statuses.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {loading ? (
              <div className="flex items-center justify-center gap-2 py-8 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>Loading partner access grants...</span>
              </div>
            ) : data.partnerAccessGrants.length === 0 ? (
              <p className="py-8 text-center text-sm text-muted-foreground">
                No partner access grants found.
              </p>
            ) : (
              <div className="overflow-x-auto rounded-md border border-border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Partner Org</TableHead>
                      <TableHead>Role</TableHead>
                      <TableHead className="w-[120px]">Status</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.partnerAccessGrants.map((grant) => (
                      <TableRow key={grant.id}>
                        <TableCell className="text-sm font-medium">
                          <div>{grant.partnerOrgName || grant.partnerOrgId}</div>
                          {grant.shipmentReference && (
                            <div className="font-mono text-[11px] text-muted-foreground">
                              {grant.shipmentReference}
                            </div>
                          )}
                        </TableCell>
                        <TableCell className="text-xs">
                          <Badge variant="outline">
                            {formatPartnerRole(grant.partnerRole)}
                          </Badge>
                        </TableCell>
                        <TableCell>
                          <Badge variant={partnerStatusVariant(grant.status)}>
                            {grant.status}
                          </Badge>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
