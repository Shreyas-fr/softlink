import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowRight,
  CheckCircle2,
  FileText,
  Handshake,
  Loader2,
  MailOpen,
  ShieldAlert,
  Sparkles,
} from 'lucide-react';
import { toast } from 'sonner';

import { API_URL } from '../../api';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  OneShipPendingInvitation,
  OneShipShipmentSummary,
  formatPartnerRole,
} from './types';

function formatRoute(
  origin?: { name?: string; city?: string; country?: string } | null,
  destination?: { name?: string; city?: string; country?: string } | null,
): string {
  const o = origin?.city || origin?.name || 'Origin';
  const d = destination?.city || destination?.name || 'Destination';
  return `${o} → ${d}`;
}

export function OneShipSharedShipmentsBanner() {
  const [invitations, setInvitations] = useState<OneShipPendingInvitation[]>([]);
  const [sharedShipments, setSharedShipments] = useState<OneShipShipmentSummary[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [acceptingId, setAcceptingId] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    try {
      const [invRes, shipRes] = await Promise.all([
        fetch(`${API_URL}/api/v1/oneship/invitations`),
        fetch(`${API_URL}/api/v1/oneship/shipments`),
      ]);

      if (invRes.ok) {
        const invJson = await invRes.json();
        setInvitations(invJson.data || []);
      }
      if (shipRes.ok) {
        const shipJson = await shipRes.json();
        const all: OneShipShipmentSummary[] = shipJson.data || [];
        // Show shipments shared with this org (partner access) so partner orgs
        // immediately see and open them even when single-org /api/v1/shipments is empty.
        setSharedShipments(all.filter((s) => !s.isOwner));
      }
    } catch {
      // Non-blocking banner — ignore transient errors
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handleAccept = async (inv: OneShipPendingInvitation) => {
    setAcceptingId(inv.id);
    try {
      const res = await fetch(`${API_URL}/api/v1/oneship/partners/${inv.id}/accept`, {
        method: 'POST',
      });
      const json = await res.json();
      if (!res.ok || json.error) {
        throw new Error(json.error || 'Failed to accept invitation');
      }
      toast.success(
        `Accepted invitation for shipment ${inv.shipment?.reference || inv.shipmentId.slice(0, 8)}`,
      );
      await loadData();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to accept invitation');
    } finally {
      setAcceptingId(null);
    }
  };

  if (!loaded || (invitations.length === 0 && sharedShipments.length === 0)) {
    return null;
  }

  return (
    <div className="space-y-4">
      {invitations.length > 0 && (
        <Card className="border-primary/30 bg-primary/5">
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-base">
              <MailOpen className="h-4 w-4 text-primary" />
              Pending OneShip Partner Invitations ({invitations.length})
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2.5">
            {invitations.map((inv) => (
              <div
                key={inv.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border bg-background px-3.5 py-2.5"
              >
                <div className="space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-sm font-semibold">
                      {inv.shipment?.reference || inv.shipmentId.slice(0, 8)}
                    </span>
                    <Badge variant="info">{formatPartnerRole(inv.partnerRole)}</Badge>
                    {inv.ownerOrgName && (
                      <span className="text-xs text-muted-foreground">
                        from <span className="font-medium text-foreground">{inv.ownerOrgName}</span>
                      </span>
                    )}
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {formatRoute(inv.shipment?.origin, inv.shipment?.destination)}
                  </div>
                </div>
                <Button
                  size="sm"
                  disabled={acceptingId === inv.id}
                  onClick={() => handleAccept(inv)}
                >
                  {acceptingId === inv.id ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      Accepting...
                    </>
                  ) : (
                    <>
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      Accept Invitation
                    </>
                  )}
                </Button>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {sharedShipments.length > 0 && (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-base">
              <Handshake className="h-4 w-4 text-primary" />
              OneShip Shared Shipments ({sharedShipments.length})
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
              {sharedShipments.map((s) => {
                const docCount = s._count?.documentVersions ?? 0;
                const openDiscrepancies = s._count?.documentDiscrepancies ?? 0;
                return (
                  <Link
                    key={s.id}
                    to={`/shipments/${s.id}`}
                    className="group flex flex-col justify-between gap-2 rounded-lg border border-border bg-card p-3.5 transition-colors hover:border-primary/50 hover:bg-muted/30"
                  >
                    <div className="space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-sm font-semibold text-foreground group-hover:text-primary">
                          {s.reference || s.id.slice(0, 8)}
                        </span>
                        <Badge variant="info" className="text-[11px]">
                          {formatPartnerRole(s.accessRole || 'PARTNER')}
                        </Badge>
                      </div>
                      <div className="text-xs text-muted-foreground">
                        {formatRoute(s.origin, s.destination)}
                      </div>
                    </div>
                    <div className="flex items-center justify-between gap-2 border-t border-border pt-2 text-xs">
                      <div className="flex items-center gap-2">
                        <span className="inline-flex items-center gap-1 text-muted-foreground">
                          <FileText className="h-3 w-3" />
                          {docCount} doc{docCount === 1 ? '' : 's'}
                        </span>
                        {openDiscrepancies > 0 ? (
                          <span className="inline-flex items-center gap-1 font-medium text-destructive">
                            <ShieldAlert className="h-3 w-3" />
                            {openDiscrepancies} open
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-success">
                            <Sparkles className="h-3 w-3" />
                            Synced
                          </span>
                        )}
                      </div>
                      <span className="inline-flex items-center gap-1 font-medium text-primary">
                        Open <ArrowRight className="h-3 w-3" />
                      </span>
                    </div>
                  </Link>
                );
              })}
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
