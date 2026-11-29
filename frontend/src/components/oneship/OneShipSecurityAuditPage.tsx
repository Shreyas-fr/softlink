import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Download,
  FileCheck2,
  Key,
  Loader2,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Users,
  X,
} from 'lucide-react';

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

  // Debounce typing in action filter input so server-side ?action= filter stays in sync
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setAppliedActionFilter(actionFilter.trim());
    }, 300);
    return () => window.clearTimeout(timer);
  }, [actionFilter]);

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
          onClick={() => loadOverview(appliedActionFilter, false)}
        >
          <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          Refresh
        </Button>
      </div>

      {error && (
        <Card>
          <CardContent className="flex items-center gap-2 py-5 text-sm text-destructive">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>{error}</span>
          </CardContent>
        </Card>
      )}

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
