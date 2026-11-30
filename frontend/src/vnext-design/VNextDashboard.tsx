import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Clock,
  FileCheck2,
  Handshake,
  Layers,
  Plus,
  ShieldAlert,
  ShieldCheck,
  Truck,
} from 'lucide-react';

import { API_URL } from '../api';
import { useCurrentUser } from '../hooks/useCurrentUser';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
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
  KpiMetricTile,
  PageHeader,
  SectionPanel,
  SkeletonRows,
} from '@/components/oneship/ui/EnterprisePrimitives';

interface Shipment {
  id: string;
  status?: string;
  referenceNumber?: string;
  reference?: string;
  originCity?: string;
  originState?: string;
  destinationCity?: string;
  destinationState?: string;
  origin?: { city?: string; country?: string; name?: string };
  destination?: { city?: string; country?: string; name?: string };
  customer?: { name?: string };
  updatedAt?: string;
  createdAt?: string;
}

interface OneShipShipmentRow {
  id: string;
  reference?: string;
  status?: string;
  accessRole?: string;
  isOwner?: boolean;
  origin?: { city?: string; country?: string; name?: string };
  destination?: { city?: string; country?: string; name?: string };
  customer?: { name?: string };
  partners?: Array<{ id: string; status: string; partnerRole: string }>;
  _count?: { documentVersions?: number; documentDiscrepancies?: number };
  updatedAt?: string;
  createdAt?: string;
}

interface Issue {
  id: string;
  title?: string;
  status?: string;
  priority?: string;
  category?: string;
  sourceEntityId?: string;
  assigneeName?: string | null;
  createdAt?: string;
}

interface SlaSummary {
  active: number;
  warning: number;
  breached: number;
  met: number;
  total: number;
}

interface AuditEntry {
  id: string;
  action: string;
  entityType: string;
  description?: string | null;
  userName?: string | null;
  createdAt: string;
}

function statusToBadge(status?: string) {
  switch (status?.toLowerCase()) {
    case 'complete':
    case 'delivered':
      return { label: 'Completed', variant: 'success' as const };
    case 'in_progress':
    case 'in_transit':
      return { label: 'In Transit', variant: 'info' as const };
    case 'ready':
    case 'booked':
      return { label: 'Ready', variant: 'warning' as const };
    case 'draft':
      return { label: 'Draft', variant: 'secondary' as const };
    default:
      return { label: status ? status.replace(/_/g, ' ') : 'Active', variant: 'outline' as const };
  }
}

function relativeTime(iso?: string): string {
  if (!iso) return '—';
  const diff = Date.now() - new Date(iso).getTime();
  if (Number.isNaN(diff)) return '—';
  const mins = Math.max(0, Math.floor(diff / 60000));
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return `${days}d ago`;
}

function greetingForHour(): string {
  const h = new Date().getHours();
  if (h < 12) return 'Good morning';
  if (h < 18) return 'Good afternoon';
  return 'Good evening';
}

export default function VNextDashboard() {
  const navigate = useNavigate();
  const { user, hasPermission } = useCurrentUser();
  const [shipments, setShipments] = useState<Shipment[]>([]);
  const [oneShipShipments, setOneShipShipments] = useState<OneShipShipmentRow[]>([]);
  const [issues, setIssues] = useState<Issue[]>([]);
  const [slaSummary, setSlaSummary] = useState<SlaSummary | null>(null);
  const [recentAudits, setRecentAudits] = useState<AuditEntry[]>([]);
  const [quarantinedCount, setQuarantinedCount] = useState<number>(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const [shipRes, oneShipRes, issuesRes, slaRes, secRes] = await Promise.all([
          fetch(`${API_URL}/api/v1/shipments`),
          fetch(`${API_URL}/api/v1/oneship/shipments`).catch(() => null),
          fetch(`${API_URL}/api/v1/issues?status=open`).catch(() => null),
          fetch(`${API_URL}/api/v1/sla/summary`).catch(() => null),
          fetch(`${API_URL}/api/v1/oneship/security/overview`).catch(() => null),
        ]);

        if (!cancelled && shipRes.ok) {
          const j = await shipRes.json();
          setShipments(Array.isArray(j.data) ? j.data : []);
        }
        if (!cancelled && oneShipRes && oneShipRes.ok) {
          const j = await oneShipRes.json();
          setOneShipShipments(Array.isArray(j.data) ? j.data : []);
        }
        if (!cancelled && issuesRes && issuesRes.ok) {
          const j = await issuesRes.json();
          setIssues(Array.isArray(j.data) ? j.data : []);
        }
        if (!cancelled && slaRes && slaRes.ok) {
          const j = await slaRes.json();
          if (j.data) setSlaSummary(j.data);
        }
        if (!cancelled && secRes && secRes.ok) {
          const j = await secRes.json();
          if (j.data) {
            setRecentAudits(Array.isArray(j.data.recentAuditLogs) ? j.data.recentAuditLogs.slice(0, 8) : []);
            setQuarantinedCount(Number(j.data.summary?.quarantinedDocuments ?? 0));
          }
        }
      } catch (err: any) {
        if (!cancelled) setError(err?.message || 'Failed to load command centre metrics');
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, []);

  // Merge OneShip multi-org shipments + TMS shipments for unified portfolio visibility
  const portfolioRows = React.useMemo(() => {
    const map = new Map<
      string,
      {
        id: string;
        reference: string;
        origin: string;
        destination: string;
        counterparty: string;
        role: string;
        status: string;
        openDiscrepancies: number;
        documentVersions: number;
        updatedAt?: string;
      }
    >();

    for (const sh of oneShipShipments) {
      map.set(sh.id, {
        id: sh.id,
        reference: sh.reference || sh.id.slice(0, 8),
        origin: sh.origin?.city || sh.origin?.name || 'Origin',
        destination: sh.destination?.city || sh.destination?.name || 'Destination',
        counterparty: sh.customer?.name || 'Multi-Org Workspace',
        role: sh.accessRole || (sh.isOwner ? 'OWNER' : 'PARTNER'),
        status: sh.status || 'in_progress',
        openDiscrepancies: sh._count?.documentDiscrepancies ?? 0,
        documentVersions: sh._count?.documentVersions ?? 0,
        updatedAt: sh.updatedAt || sh.createdAt,
      });
    }

    for (const s of shipments) {
      if (map.has(s.id)) continue;
      map.set(s.id, {
        id: s.id,
        reference: s.reference || s.referenceNumber || s.id.slice(0, 8),
        origin: s.origin?.city || s.originCity || s.origin?.name || 'Origin',
        destination: s.destination?.city || s.destinationCity || s.destination?.name || 'Destination',
        counterparty: s.customer?.name || 'Owned Organization',
        role: 'OWNER',
        status: s.status || 'in_progress',
        openDiscrepancies: 0,
        documentVersions: 0,
        updatedAt: s.updatedAt || s.createdAt,
      });
    }

    return Array.from(map.values()).sort(
      (a, b) => new Date(b.updatedAt || 0).getTime() - new Date(a.updatedAt || 0).getTime(),
    );
  }, [shipments, oneShipShipments]);

  const activeCount = portfolioRows.filter(
    r => r.status !== 'complete' && r.status !== 'archived' && r.status !== 'delivered',
  ).length;
  const totalOpenDiscrepancies = portfolioRows.reduce((sum, r) => sum + r.openDiscrepancies, 0);
  const totalConnectedPartners = oneShipShipments.reduce(
    (sum, s) => sum + (s.partners?.filter(p => p.status === 'ACCEPTED').length ?? 0),
    0,
  );
  const totalExceptions = Math.max(issues.length, totalOpenDiscrepancies);
  const highPriorityIssues = issues.filter(i => i.priority === 'high' || i.priority === 'critical');
  const breachedOrWarningSla = (slaSummary?.breached ?? 0) + (slaSummary?.warning ?? 0);
  const canCreateShipment = hasPermission('shipments:write') || hasPermission('*');

  const displayName = user?.firstName
    ? `${user.firstName}${user.lastName ? ` ${user.lastName}` : ''}`
    : user?.email?.split('@')[0] || 'Operator';

  return (
    <div className="space-y-6" data-testid="oneship-overview-dashboard">
      {/* A. Command Centre Header */}
      <PageHeader
        eyebrow={
          <>
            <span className="h-1.5 w-1.5 rounded-full bg-success" />
            <span>Operational Command Centre</span>
            <span>&bull;</span>
            <span className="font-mono">{user?.email || 'Authenticated Session'}</span>
          </>
        }
        title={`${greetingForHour()}, ${displayName}`}
        subtitle="Real-time shipment collaboration, evidence-backed compliance posture, and Digital Twin integrity across connected organizations."
        actions={
          <>
            <Button
              variant="outline"
              size="sm"
              onClick={() => navigate('/oneship/security')}
              className="gap-1.5 text-[12px]"
            >
              <ShieldCheck className="h-3.5 w-3.5 text-accent" />
              Security &amp; Audit
            </Button>
            {canCreateShipment && (
              <Button
                size="sm"
                onClick={() => navigate('/shipments/create')}
                className="gap-1.5 text-[12px]"
              >
                <Plus className="h-3.5 w-3.5" />
                Create Shipment
              </Button>
            )}
          </>
        }
      />

      {error && (
        <div className="flex items-center gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3 text-[13px] text-destructive">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* B. KPI Strip */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <KpiMetricTile
          label="Active Shipments"
          value={loading ? '—' : activeCount}
          sublabel={`${portfolioRows.length} total in workspace`}
          icon={Truck}
          tone="primary"
          onClick={() => navigate('/shipments')}
        />
        <KpiMetricTile
          label="Connected Partners"
          value={loading ? '—' : totalConnectedPartners}
          sublabel="Accepted cross-org partners"
          icon={Handshake}
          tone="neutral"
          onClick={() => navigate('/shipments')}
        />
        <KpiMetricTile
          label="Open Discrepancies"
          value={loading ? '—' : totalExceptions}
          sublabel={
            totalOpenDiscrepancies > 0
              ? `${totalOpenDiscrepancies} document mismatch(es) open`
              : highPriorityIssues.length > 0
                ? `${highPriorityIssues.length} high/critical priority`
                : 'No open mismatches'
          }
          icon={ShieldAlert}
          tone={totalExceptions > 0 ? 'warning' : 'success'}
          onClick={() => navigate('/triage/board')}
        />
        <KpiMetricTile
          label="SLA At Risk"
          value={loading ? '—' : breachedOrWarningSla}
          sublabel={
            slaSummary
              ? `${slaSummary.breached} breached · ${slaSummary.warning} warning`
              : 'Live SLA posture'
          }
          icon={Clock}
          tone={breachedOrWarningSla > 0 ? 'critical' : 'success'}
          onClick={() => navigate('/sla')}
        />
        <KpiMetricTile
          label="Quarantined Docs"
          value={loading ? '—' : quarantinedCount}
          sublabel="ClamAV upload protection"
          icon={FileCheck2}
          tone={quarantinedCount > 0 ? 'critical' : 'success'}
          onClick={() => navigate('/oneship/security')}
        />
      </div>

      {/* C. Two-Column Operational Overview */}
      <div className="grid gap-5 lg:grid-cols-12">
        {/* Left: Shipment Portfolio Table (8 cols) */}
        <SectionPanel
          title="Shipment Portfolio"
          description="Click any shipment to open its Digital Twin, evidence matrix, and compliance console."
          icon={Layers}
          className="lg:col-span-8"
          contentClassName="p-0"
          actions={
            <Button
              variant="ghost"
              size="sm"
              onClick={() => navigate('/shipments')}
              className="h-7 gap-1 text-[12px] text-muted-foreground hover:text-foreground"
            >
              View all
              <ArrowRight className="h-3.5 w-3.5" />
            </Button>
          }
        >
          {loading ? (
            <div className="p-4">
              <SkeletonRows count={4} />
            </div>
          ) : portfolioRows.length === 0 ? (
            <div className="p-4">
              <EmptyStatePanel
                icon={Truck}
                title="No shipments in workspace yet"
                description="Create a shipment or accept a partner invitation to begin document verification and Digital Twin tracking."
                action={
                  canCreateShipment ? (
                    <Button size="sm" onClick={() => navigate('/shipments/create')}>
                      <Plus className="mr-1.5 h-3.5 w-3.5" />
                      Create Shipment
                    </Button>
                  ) : undefined
                }
              />
            </div>
          ) : (
            <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow className="border-border/70 bg-elevated/40 hover:bg-elevated/40">
                  <TableHead className="h-9 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                    Reference
                  </TableHead>
                  <TableHead className="h-9 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                    Corridor
                  </TableHead>
                  <TableHead className="h-9 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                    Organization / Role
                  </TableHead>
                  <TableHead className="h-9 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                    Lifecycle
                  </TableHead>
                  <TableHead className="h-9 text-right text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                    Activity
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {portfolioRows.slice(0, 8).map(row => {
                  const badge = statusToBadge(row.status);
                  return (
                    <TableRow
                      key={row.id}
                      onClick={() => navigate(`/shipments/${row.id}`)}
                      className="cursor-pointer border-border/60 transition-colors hover:bg-elevated/60"
                    >
                      <TableCell className="py-2.5 font-mono text-[13px] font-semibold text-foreground">
                        {row.reference}
                      </TableCell>
                      <TableCell className="py-2.5 text-[13px] text-foreground">
                        <span className="inline-flex items-center gap-1.5">
                          <span>{row.origin}</span>
                          <ArrowRight className="h-3 w-3 text-muted-foreground" />
                          <span>{row.destination}</span>
                        </span>
                      </TableCell>
                      <TableCell className="py-2.5">
                        <div className="flex items-center gap-2">
                          <span className="truncate text-[12px] text-muted-foreground">
                            {row.counterparty}
                          </span>
                          <Badge variant="outline" className="px-1.5 py-0 text-[10px]">
                            {row.role.replace(/_/g, ' ')}
                          </Badge>
                        </div>
                      </TableCell>
                      <TableCell className="py-2.5">
                        <Badge variant={badge.variant}>{badge.label}</Badge>
                      </TableCell>
                      <TableCell className="py-2.5 text-right font-mono text-[12px] text-muted-foreground">
                        {relativeTime(row.updatedAt)}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
            </div>
          )}
        </SectionPanel>

        {/* Right: Attention Required + Audit Activity (4 cols) */}
        <div className="space-y-5 lg:col-span-4">
          <SectionPanel
            title="Attention Required"
            description="Open discrepancies, exceptions, and corrective tasks."
            icon={AlertTriangle}
            actions={
              <Button
                variant="ghost"
                size="sm"
                onClick={() => navigate('/triage/board')}
                className="h-7 text-[12px] text-muted-foreground hover:text-foreground"
              >
                All tasks
              </Button>
            }
          >
            {loading ? (
              <SkeletonRows count={3} />
            ) : issues.length === 0 ? (
              <div className="flex items-center gap-2 rounded-md border border-success/30 bg-success/10 px-3 py-2.5 text-[12px] text-success">
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                <span>No open exceptions or unresolved discrepancies.</span>
              </div>
            ) : (
              <div className="space-y-2">
                {issues.slice(0, 5).map(issue => (
                  <button
                    key={issue.id}
                    type="button"
                    onClick={() =>
                      issue.sourceEntityId
                        ? navigate(`/shipments/${issue.sourceEntityId}`)
                        : navigate(`/issues/${issue.id}`)
                    }
                    className="flex w-full items-start justify-between gap-2 rounded-md border border-border/70 bg-elevated/40 px-3 py-2 text-left transition-colors hover:border-primary/40 hover:bg-elevated"
                  >
                    <div className="min-w-0">
                      <div className="truncate text-[12px] font-medium text-foreground">
                        {issue.title || 'Open Operational Exception'}
                      </div>
                      <div className="mt-0.5 text-[11px] text-muted-foreground">
                        {issue.assigneeName ? `Owner: ${issue.assigneeName}` : 'Unassigned'} &bull;{' '}
                        {relativeTime(issue.createdAt)}
                      </div>
                    </div>
                    <Badge
                      variant={
                        issue.priority === 'critical' || issue.priority === 'high'
                          ? 'destructive'
                          : 'warning'
                      }
                      className="shrink-0 text-[10px] uppercase"
                    >
                      {issue.priority || 'open'}
                    </Badge>
                  </button>
                ))}
              </div>
            )}
          </SectionPanel>

          <SectionPanel
            title="Recent Audit Activity"
            description="Verified system & user events for this organization."
            icon={Activity}
            actions={
              <Button
                variant="ghost"
                size="sm"
                onClick={() => navigate('/oneship/security')}
                className="h-7 text-[12px] text-muted-foreground hover:text-foreground"
              >
                Audit log
              </Button>
            }
          >
            {loading ? (
              <SkeletonRows count={3} />
            ) : recentAudits.length === 0 ? (
              <p className="text-[12px] text-muted-foreground">
                No recent audit events recorded for this organization.
              </p>
            ) : (
              <div className="space-y-2">
                {recentAudits.slice(0, 5).map(ev => (
                  <div
                    key={ev.id}
                    className="flex items-start justify-between gap-2 border-b border-border/50 pb-2 last:border-b-0 last:pb-0"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <code className="rounded bg-elevated px-1.5 py-0.5 text-[10px] font-medium text-primary">
                          {ev.action}
                        </code>
                      </div>
                      <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
                        {ev.description || ev.entityType}
                      </p>
                    </div>
                    <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
                      {relativeTime(ev.createdAt)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </SectionPanel>
        </div>
      </div>
    </div>
  );
}
