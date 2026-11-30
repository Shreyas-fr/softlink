import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import {
  AlertTriangle,
  Check,
  Copy,
  ExternalLink,
  Info,
  Key,
  Loader2,
  Plus,
  RefreshCw,
  ShieldAlert,
  Trash2,
  Webhook,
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
import { Label } from '@/components/ui/label';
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
  OneShipApiKey,
  OneShipCreatedApiKey,
  OneShipIntegrationEvent,
  formatTimestamp,
} from './types';

function integrationStatusVariant(status?: string | null): BadgeTone {
  const normalized = status?.toUpperCase() || '';
  if (normalized === 'PROCESSED') return 'success';
  if (normalized === 'REJECTED_DUPLICATE' || normalized.includes('DUPLICATE')) {
    return 'warning';
  }
  if (normalized.startsWith('REJECTED_')) return 'destructive';
  return 'muted';
}

function isSimulatedSource(ev: OneShipIntegrationEvent): boolean {
  if (ev.source === 'transporter_system') return true;
  if (ev.source?.toLowerCase().includes('simulated')) return true;
  if (ev.normalizedPayload && ev.normalizedPayload.simulated === true) return true;
  return false;
}

export default function OneShipIntegrationsPage() {
  // Integration events state
  const [events, setEvents] = useState<OneShipIntegrationEvent[]>([]);
  const [eventsLoading, setEventsLoading] = useState(true);
  const [eventsError, setEventsError] = useState<string | null>(null);

  // API keys state
  const [keys, setKeys] = useState<OneShipApiKey[]>([]);
  const [keysLoading, setKeysLoading] = useState(true);
  const [keysError, setKeysError] = useState<string | null>(null);

  // Create API key state
  const [newKeyName, setNewKeyName] = useState('');
  const [creatingKey, setCreatingKey] = useState(false);
  const [createdKey, setCreatedKey] = useState<OneShipCreatedApiKey | null>(null);
  const [copiedKey, setCopiedKey] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  const loadEvents = useCallback(async (showSpinner = false) => {
    if (showSpinner) setEventsLoading(true);
    try {
      const res = await fetch(`${API_URL}/api/v1/oneship/integration-events`);
      const json = await res.json();
      if (!res.ok || json.error) {
        throw new Error(json.error || 'Failed to load integration events');
      }
      setEvents(json.data || []);
      setEventsError(null);
    } catch (err: any) {
      setEventsError(err?.message || 'Failed to load integration events');
    } finally {
      if (showSpinner) setEventsLoading(false);
    }
  }, []);

  const loadKeys = useCallback(async (showSpinner = false) => {
    if (showSpinner) setKeysLoading(true);
    try {
      const res = await fetch(`${API_URL}/api/v1/oneship/api-keys`);
      const json = await res.json();
      if (!res.ok || json.error) {
        throw new Error(json.error || 'Failed to load API keys');
      }
      setKeys(json.data || []);
      setKeysError(null);
    } catch (err: any) {
      setKeysError(err?.message || 'Failed to load API keys');
    } finally {
      if (showSpinner) setKeysLoading(false);
    }
  }, []);

  useEffect(() => {
    loadEvents(true);
    loadKeys(true);
  }, [loadEvents, loadKeys]);

  const handleCreateKey = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newKeyName.trim();
    if (!trimmed) return;

    setCreatingKey(true);
    setCopiedKey(false);
    try {
      const res = await fetch(`${API_URL}/api/v1/oneship/api-keys`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: trimmed }),
      });
      const json = await res.json();
      if (!res.ok || json.error) {
        throw new Error(json.error || 'Failed to generate API key');
      }
      setCreatedKey(json.data);
      setNewKeyName('');
      toast.success('Webhook API key generated');
      await loadKeys(false);
    } catch (err: any) {
      toast.error(err?.message || 'Failed to generate API key');
    } finally {
      setCreatingKey(false);
    }
  };

  const handleCopyKey = async () => {
    if (!createdKey?.apiKey) return;
    try {
      await navigator.clipboard.writeText(createdKey.apiKey);
      setCopiedKey(true);
      toast.success('API key copied to clipboard');
      setTimeout(() => setCopiedKey(false), 2500);
    } catch {
      toast.error('Unable to copy to clipboard — please copy manually');
    }
  };

  const handleRevokeKey = async (key: OneShipApiKey) => {
    setRevokingId(key.id);
    try {
      const res = await fetch(`${API_URL}/api/v1/oneship/api-keys/${key.id}`, {
        method: 'DELETE',
      });
      const json = await res.json();
      if (!res.ok || json.error) {
        throw new Error(json.error || 'Failed to revoke API key');
      }
      toast.success(`Revoked API key "${key.name}"`);
      if (createdKey?.id === key.id) {
        setCreatedKey(null);
      }
      await loadKeys(false);
    } catch (err: any) {
      toast.error(err?.message || 'Failed to revoke API key');
    } finally {
      setRevokingId(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-wrap items-end justify-between gap-3 border-b border-border/70 pb-5">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
            <span className="h-1.5 w-1.5 rounded-full bg-accent" />
            <span>Governance &amp; External Connectors</span>
          </div>
          <h1 className="text-[26px] font-semibold leading-tight tracking-tight text-foreground">
            OneShip Integrations
          </h1>
          <p className="text-[13px] text-muted-foreground">
            Monitor signed webhook deliveries, idempotency deduplication, and organization webhook API keys.
          </p>
        </div>
      </div>

      {/* Simulated Gateway Banner */}
      <div
        role="status"
        className="flex items-start gap-3 rounded-lg border border-info/40 bg-info/10 px-4 py-3 text-sm text-foreground"
      >
        <Info className="mt-0.5 h-4 w-4 shrink-0 text-info" />
        <p>
          <span className="font-semibold">Simulated External Integration Gateway</span> — events
          shown below are authenticated webhook deliveries (e.g., from the simulated transporter
          system), not a live carrier EDI feed.
        </p>
      </div>

      {/* Recent Integration Events */}
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 pb-3">
          <div>
            <CardTitle className="flex items-center gap-2 text-base">
              <Webhook className="h-4 w-4 text-primary" />
              Recent Integration Events ({events.length})
            </CardTitle>
            <CardDescription>
              Latest authenticated webhook deliveries for your organization and accepted partner
              shipments.
            </CardDescription>
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={() => loadEvents(true)}
            disabled={eventsLoading}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${eventsLoading ? 'animate-spin' : ''}`} />
            Refresh
          </Button>
        </CardHeader>
        <CardContent>
          {eventsLoading ? (
            <div className="flex items-center justify-center gap-2 py-10 text-muted-foreground">
              <Loader2 className="h-5 w-5 animate-spin" />
              <span>Loading integration events...</span>
            </div>
          ) : eventsError ? (
            <div className="flex items-center gap-2 py-6 text-sm text-destructive">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>{eventsError}</span>
            </div>
          ) : events.length === 0 ? (
            <div className="flex flex-col items-center gap-1.5 py-10 text-center text-muted-foreground">
              <Webhook className="h-8 w-8 opacity-40" />
              <p className="text-sm">No webhook integration events received yet.</p>
            </div>
          ) : (
            <div className="overflow-x-auto rounded-md border border-border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-[175px]">Timestamp</TableHead>
                    <TableHead className="w-[210px]">Source</TableHead>
                    <TableHead>External Ref</TableHead>
                    <TableHead>Event Type</TableHead>
                    <TableHead className="w-[160px]">Status</TableHead>
                    <TableHead>Error Message</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {events.map((ev) => {
                    const simulated = isSimulatedSource(ev);
                    return (
                      <TableRow key={ev.id}>
                        <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
                          {formatTimestamp(ev.receivedAt)}
                        </TableCell>
                        <TableCell>
                          {simulated ? (
                            <Badge variant="info" className="text-xs">
                              Simulated transporter system
                            </Badge>
                          ) : (
                            <Badge variant="muted" className="text-xs">
                              {ev.source || 'Unknown'}
                            </Badge>
                          )}
                        </TableCell>
                        <TableCell className="text-sm">
                          <div className="font-mono text-xs">
                            {ev.externalShipmentId || '—'}
                          </div>
                          {ev.shipment?.id && (
                            <Link
                              to={`/shipments/${ev.shipment.id}`}
                              className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
                            >
                              {ev.shipment.reference || ev.shipment.id.slice(0, 8)}
                              <ExternalLink className="h-3 w-3 shrink-0" />
                            </Link>
                          )}
                        </TableCell>
                        <TableCell>
                          <Badge variant="outline" className="font-mono text-xs">
                            {ev.eventType}
                          </Badge>
                        </TableCell>
                        <TableCell>
                          <Badge variant={integrationStatusVariant(ev.status)}>
                            {ev.status}
                          </Badge>
                        </TableCell>
                        <TableCell className="max-w-xs text-xs text-muted-foreground">
                          {ev.errorMessage || '—'}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Organization Webhook API Keys */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-base">
            <Key className="h-4 w-4 text-primary" />
            Organization Webhook API Keys ({keys.length})
          </CardTitle>
          <CardDescription>
            Generate and revoke organization-scoped API keys used to authenticate incoming webhook
            deliveries.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          {/* Create Key Form */}
          <form
            onSubmit={handleCreateKey}
            className="flex flex-col gap-3 rounded-md border border-border bg-muted/20 p-4 sm:flex-row sm:items-end"
          >
            <div className="flex-1 space-y-1.5">
              <Label htmlFor="oneship-api-key-name">New API Key Name</Label>
              <Input
                id="oneship-api-key-name"
                type="text"
                placeholder="e.g. Simulated Transporter System"
                value={newKeyName}
                onChange={(e) => setNewKeyName(e.target.value)}
                disabled={creatingKey}
                maxLength={100}
              />
            </div>
            <Button type="submit" disabled={creatingKey || !newKeyName.trim()}>
              {creatingKey ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Plus className="h-4 w-4" />
              )}
              Generate Key
            </Button>
          </form>

          {/* One-time Plaintext Key Alert Box */}
          {createdKey && (
            <div
              role="alert"
              className="space-y-3 rounded-lg border border-warning/50 bg-warning/10 p-4"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-start gap-2.5">
                  <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
                  <div className="space-y-0.5">
                    <p className="text-sm font-semibold text-foreground">
                      Save your new API key for &ldquo;{createdKey.name}&rdquo;
                    </p>
                    <p className="text-xs text-muted-foreground">
                      This plaintext key is displayed only once and will not be shown again after
                      you dismiss this notice or leave the page.
                    </p>
                  </div>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setCreatedKey(null)}
                  aria-label="Dismiss API key banner"
                >
                  <X className="h-4 w-4" />
                </Button>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <code className="flex-1 break-all rounded-md border border-border bg-background px-3 py-2 font-mono text-xs text-foreground">
                  {createdKey.apiKey}
                </code>
                <Button type="button" variant="outline" size="sm" onClick={handleCopyKey}>
                  {copiedKey ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-success" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" />
                      Copy Key
                    </>
                  )}
                </Button>
              </div>
            </div>
          )}

          {/* Existing Keys Table */}
          {keysLoading ? (
            <div className="flex items-center justify-center gap-2 py-8 text-muted-foreground">
              <Loader2 className="h-5 w-5 animate-spin" />
              <span>Loading API keys...</span>
            </div>
          ) : keysError ? (
            <div className="flex items-center gap-2 py-4 text-sm text-destructive">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>{keysError}</span>
            </div>
          ) : keys.length === 0 ? (
            <div className="flex flex-col items-center gap-1.5 py-8 text-center text-muted-foreground">
              <Key className="h-8 w-8 opacity-40" />
              <p className="text-sm">No webhook API keys created for this organization yet.</p>
            </div>
          ) : (
            <div className="overflow-x-auto rounded-md border border-border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Name</TableHead>
                    <TableHead className="w-[160px]">Key Prefix</TableHead>
                    <TableHead className="w-[120px]">Status</TableHead>
                    <TableHead className="w-[190px]">Last Used</TableHead>
                    <TableHead className="w-[120px] text-right">Action</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {keys.map((k) => (
                    <TableRow key={k.id}>
                      <TableCell className="font-medium text-foreground">
                        <div>{k.name}</div>
                        <div className="text-xs text-muted-foreground">
                          Created {formatTimestamp(k.createdAt)}
                        </div>
                      </TableCell>
                      <TableCell>
                        <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-foreground">
                          {k.keyPrefix}…
                        </code>
                      </TableCell>
                      <TableCell>
                        {k.active ? (
                          <Badge variant="success">Active</Badge>
                        ) : (
                          <Badge variant="muted">Revoked</Badge>
                        )}
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {k.lastUsedAt ? formatTimestamp(k.lastUsedAt) : 'Never'}
                      </TableCell>
                      <TableCell className="text-right">
                        {k.active ? (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => handleRevokeKey(k)}
                            disabled={revokingId === k.id}
                            className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                          >
                            {revokingId === k.id ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Trash2 className="h-3.5 w-3.5" />
                            )}
                            Revoke
                          </Button>
                        ) : (
                          <span className="text-xs text-muted-foreground">—</span>
                        )}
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
  );
}
