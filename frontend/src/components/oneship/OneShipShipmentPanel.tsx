import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Bot,
  Download,
  FileText,
  Handshake,
  Layers,
  Loader2,
  ShieldAlert,
  Sparkles,
} from 'lucide-react';
import { toast } from 'sonner';

import { API_URL } from '../../api';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { OneShipDocumentsTab } from './OneShipDocumentsTab';
import { OneShipDiscrepanciesTab } from './OneShipDiscrepanciesTab';
import { OneShipTasksTimelineTab } from './OneShipTasksTimelineTab';
import { OneShipPartnersTab } from './OneShipPartnersTab';
import { OneShipReadinessCard } from './OneShipReadinessCard';
import { OneShipAssistantTab } from './OneShipAssistantTab';
import { OneShipDigitalTwinTab } from './OneShipDigitalTwinTab';
import { OneShipShipmentSummary, formatPartnerRole } from './types';

interface OneShipShipmentPanelProps {
  shipmentId: string;
}

const FULL_COLLAB_ROLES = new Set(['OWNER', 'EXPORTER', 'FREIGHT_FORWARDER', 'CUSTOMS_BROKER']);
const UPLOAD_ROLES = new Set([...FULL_COLLAB_ROLES, 'TRANSPORTER']);

export function OneShipShipmentPanel({ shipmentId }: OneShipShipmentPanelProps) {
  const [subTab, setSubTab] = useState<
    'twin' | 'documents' | 'discrepancies' | 'tasks' | 'partners' | 'assistant'
  >('documents');
  const [summary, setSummary] = useState<OneShipShipmentSummary | null>(null);
  const [twinPulse, setTwinPulse] = useState<{
    twinVersion: number;
    isStale: boolean;
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [exporting, setExporting] = useState(false);

  const loadSummary = useCallback(async () => {
    try {
      const [res, twinRes] = await Promise.all([
        fetch(`${API_URL}/api/v1/oneship/shipments/${shipmentId}`),
        fetch(`${API_URL}/api/v1/oneship/shipments/${shipmentId}/twin`).catch(() => null),
      ]);
      const json = await res.json();
      if (!res.ok || json.error) {
        throw new Error(json.error || 'Failed to load OneShip shipment context');
      }
      setSummary(json.data);
      if (twinRes && twinRes.ok) {
        const twinJson = await twinRes.json().catch(() => null);
        if (twinJson?.data?.twinVersion) {
          setTwinPulse({
            twinVersion: twinJson.data.twinVersion,
            isStale: Boolean(twinJson.data.isStale),
          });
        }
      }
      setError(null);
    } catch (err: any) {
      setError(err?.message || 'Failed to load OneShip shipment context');
    } finally {
      setLoading(false);
    }
  }, [shipmentId]);

  useEffect(() => {
    setLoading(true);
    loadSummary();
  }, [loadSummary]);

  const triggerRefresh = useCallback(() => {
    setRefreshKey((k) => k + 1);
    loadSummary();
  }, [loadSummary]);

  const handleExportPacket = async () => {
    setExporting(true);
    try {
      const res = await fetch(`${API_URL}/api/v1/oneship/shipments/${shipmentId}/export`);
      const json = await res.json();
      if (!res.ok || json.error) {
        throw new Error(json.error || 'Failed to export shipment packet');
      }
      const packet = json.data;
      const rawRef = summary?.reference?.trim();
      const safeRef = rawRef
        ? rawRef.replace(/[^a-zA-Z0-9._-]+/g, '-')
        : shipmentId.slice(0, 8);
      const filename = `oneship-packet-${safeRef}.json`;

      const blob = new Blob([JSON.stringify(packet, null, 2)], {
        type: 'application/json',
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);

      const fullyVerified = Boolean(
        packet?.fullyVerified ??
        packet?.verificationSummary?.fullyVerified ??
        packet?.verification?.fullyVerified,
      );
      if (fullyVerified) {
        toast.success(`Exported ${filename} — all documents verified (fullyVerified: true)`);
      } else {
        toast.warning(
          `Exported ${filename} — shipment still has unverified documents (fullyVerified: false)`,
        );
      }
    } catch (err: any) {
      toast.error(err?.message || 'Failed to export shipment packet');
    } finally {
      setExporting(false);
    }
  };

  if (loading) {
    return (
      <Card>
        <CardContent className="flex items-center justify-center gap-2 py-10 text-muted-foreground">
          <Loader2 className="h-5 w-5 animate-spin" />
          <span>Loading OneShip collaboration hub...</span>
        </CardContent>
      </Card>
    );
  }

  if (error) {
    return (
      <Card>
        <CardContent className="flex items-center gap-2 py-6 text-sm text-destructive">
          <AlertTriangle className="h-4 w-4" />
          <span>{error}</span>
        </CardContent>
      </Card>
    );
  }

  const accessRole = summary?.accessRole || 'OWNER';
  const isOwner = Boolean(summary?.isOwner);
  const canUpload = UPLOAD_ROLES.has(accessRole);
  const canFullCollab = FULL_COLLAB_ROLES.has(accessRole);
  const docCount = summary?._count?.documentVersions ?? 0;
  const openDiscrepancyCount = summary?._count?.documentDiscrepancies ?? 0;
  const partnerCount = summary?.partners?.length ?? 0;

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-2 rounded-lg border border-border bg-card px-4 py-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="flex h-7 w-7 items-center justify-center rounded-md border border-primary/30 bg-primary/15 text-primary">
              <Sparkles className="h-3.5 w-3.5" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[14px] font-semibold tracking-tight text-foreground">
                  OneShip Shipment Intelligence
                </span>
                <Badge variant={isOwner ? 'default' : 'info'} className="text-[10px]">
                  {formatPartnerRole(accessRole)}
                </Badge>
                {twinPulse && (
                  <button
                    type="button"
                    onClick={() => setSubTab('twin')}
                    className="inline-flex items-center"
                    title="Open Shipment Digital Twin console"
                  >
                    <Badge
                      variant={twinPulse.isStale ? 'warning' : 'success'}
                      className="cursor-pointer gap-1 font-mono text-[10px]"
                      data-testid="twin-pulse-badge"
                    >
                      <Layers className="h-3 w-3" />
                      Twin v{twinPulse.twinVersion} • {twinPulse.isStale ? 'Stale' : 'Live'}
                    </Badge>
                  </button>
                )}
              </div>
              {summary?.ownerOrgName && (
                <div className="text-[11px] text-muted-foreground">
                  Owning Org: <span className="font-medium text-foreground">{summary.ownerOrgName}</span>
                  {' '}• Export packet format is for downstream systems (not a live Logi-Sys / Live IMPEX connector)
                </div>
              )}
            </div>
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={handleExportPacket}
            disabled={exporting}
            className="h-8 gap-1.5 text-[12px]"
          >
            {exporting ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Download className="h-3.5 w-3.5" />
            )}
            Verified Packet (JSON)
          </Button>
        </div>
      </div>

      <OneShipReadinessCard
        shipmentId={shipmentId}
        refreshKey={refreshKey}
        onSlaEscalated={triggerRefresh}
      />

      <Tabs
        value={subTab}
        onValueChange={(v) =>
          setSubTab(v as 'twin' | 'documents' | 'discrepancies' | 'tasks' | 'partners' | 'assistant')
        }
      >
        <TabsList className="flex w-full justify-start overflow-x-auto">
          <TabsTrigger value="twin" className="gap-1.5" data-testid="oneship-tab-twin">
            <Layers className="h-3.5 w-3.5" />
            Digital Twin
            {twinPulse && (
              <Badge variant="secondary" className="ml-1 px-1.5 py-0 text-[10px]">
                v{twinPulse.twinVersion}
              </Badge>
            )}
          </TabsTrigger>
          <TabsTrigger value="documents" className="gap-1.5">
            <FileText className="h-3.5 w-3.5" />
            Documents &amp; AI
            {docCount > 0 && (
              <Badge variant="secondary" className="ml-1 px-1.5 py-0 text-[10px]">
                {docCount}
              </Badge>
            )}
          </TabsTrigger>
          <TabsTrigger value="discrepancies" className="gap-1.5">
            <ShieldAlert className="h-3.5 w-3.5" />
            Discrepancies
            {openDiscrepancyCount > 0 && (
              <Badge variant="destructive" className="ml-1 px-1.5 py-0 text-[10px]">
                {openDiscrepancyCount}
              </Badge>
            )}
          </TabsTrigger>
          <TabsTrigger value="tasks" className="gap-1.5">
            <Activity className="h-3.5 w-3.5" />
            Tasks &amp; Timeline
          </TabsTrigger>
          <TabsTrigger value="partners" className="gap-1.5">
            <Handshake className="h-3.5 w-3.5" />
            Partners
            {partnerCount > 0 && (
              <Badge variant="secondary" className="ml-1 px-1.5 py-0 text-[10px]">
                {partnerCount}
              </Badge>
            )}
          </TabsTrigger>
          <TabsTrigger value="assistant" className="gap-1.5">
            <Bot className="h-3.5 w-3.5" />
            AI Assistant
          </TabsTrigger>
        </TabsList>

        <TabsContent value="twin" className="mt-4">
          <OneShipDigitalTwinTab
            shipmentId={shipmentId}
            isOwner={isOwner}
            refreshKey={refreshKey}
            onOpenDocumentsTab={() => setSubTab('documents')}
            onOpenDiscrepanciesTab={() => setSubTab('discrepancies')}
            onOpenTasksTab={() => setSubTab('tasks')}
            onTwinReconciled={triggerRefresh}
          />
        </TabsContent>

        <TabsContent value="documents" className="mt-4">
          <OneShipDocumentsTab
            shipmentId={shipmentId}
            canUpload={canUpload}
            canVerify={canFullCollab}
            onDocumentsChanged={triggerRefresh}
          />
        </TabsContent>

        <TabsContent value="discrepancies" className="mt-4">
          <OneShipDiscrepanciesTab
            shipmentId={shipmentId}
            refreshKey={refreshKey}
            canCompare={canFullCollab}
            canResolve={canFullCollab}
            onOpenTasksTab={() => setSubTab('tasks')}
            onDiscrepanciesChanged={triggerRefresh}
          />
        </TabsContent>

        <TabsContent value="tasks" className="mt-4">
          <OneShipTasksTimelineTab
            shipmentId={shipmentId}
            refreshKey={refreshKey}
            canResolve={canFullCollab}
            onTaskUpdated={triggerRefresh}
          />
        </TabsContent>

        <TabsContent value="partners" className="mt-4">
          <OneShipPartnersTab
            shipmentId={shipmentId}
            isOwner={isOwner}
            ownerOrgName={summary?.ownerOrgName}
            partners={summary?.partners || []}
            onPartnerInvited={triggerRefresh}
            onPartnerRevoked={triggerRefresh}
          />
        </TabsContent>

        <TabsContent value="assistant" className="mt-4">
          <OneShipAssistantTab shipmentId={shipmentId} />
        </TabsContent>
      </Tabs>
    </div>
  );
}
