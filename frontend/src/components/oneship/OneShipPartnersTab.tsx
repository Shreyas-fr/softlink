import React, { useState } from 'react';
import {
  Building2,
  CheckCircle2,
  Clock,
  Handshake,
  Loader2,
  Mail,
  UserMinus,
  UserPlus,
} from 'lucide-react';
import { toast } from 'sonner';

import { API_URL } from '../../api';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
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
  ONESHIP_PARTNER_ROLE_OPTIONS,
  OneShipPartner,
  OneShipPartnerRole,
  formatPartnerRole,
  formatTimestamp,
} from './types';

interface OneShipPartnersTabProps {
  shipmentId: string;
  isOwner: boolean;
  ownerOrgName?: string | null;
  partners: OneShipPartner[];
  onPartnerInvited?: () => void;
  onPartnerRevoked?: () => void;
}

interface DemoPartnerPreset {
  id: string;
  name: string;
  role: OneShipPartnerRole;
  email: string;
}

const CUSTOM_ORG_PRESET = 'custom';

const DEMO_PARTNER_PRESETS: DemoPartnerPreset[] = [
  {
    id: 'edb27f76-e6b0-401a-99ea-f7244f1f241e',
    name: 'Demo Freight Forwarder',
    role: 'FREIGHT_FORWARDER',
    email: 'forwarder@oneship.demo',
  },
  {
    id: '524bad7b-1681-4a02-9b31-acc938bbe101',
    name: 'Demo Customs Broker',
    role: 'CUSTOMS_BROKER',
    email: 'broker@oneship.demo',
  },
  {
    id: '5b6c0a27-312a-4956-a2e3-8054018f14a5',
    name: 'Demo Transporter',
    role: 'TRANSPORTER',
    email: 'transporter@oneship.demo',
  },
];

function partnerStatusVariant(status?: string | null): BadgeTone {
  switch (status?.toUpperCase()) {
    case 'ACCEPTED':
      return 'success';
    case 'INVITED':
      return 'warning';
    case 'REVOKED':
      return 'destructive';
    default:
      return 'muted';
  }
}

export function OneShipPartnersTab({
  shipmentId,
  isOwner,
  ownerOrgName,
  partners,
  onPartnerInvited,
  onPartnerRevoked,
}: OneShipPartnersTabProps) {
  const [selectedPreset, setSelectedPreset] = useState<string>(CUSTOM_ORG_PRESET);
  const [partnerOrgId, setPartnerOrgId] = useState('');
  const [partnerRole, setPartnerRole] = useState<OneShipPartnerRole>('FREIGHT_FORWARDER');
  const [invitedEmail, setInvitedEmail] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  const partnerStatusByOrgId = new Map(partners.map((p) => [p.partnerOrgId, p.status]));

  const handlePresetChange = (value: string) => {
    setSelectedPreset(value);
    if (value === CUSTOM_ORG_PRESET) {
      setPartnerOrgId('');
      setInvitedEmail('');
      return;
    }
    const preset = DEMO_PARTNER_PRESETS.find((p) => p.id === value);
    if (preset) {
      setPartnerOrgId(preset.id);
      setPartnerRole(preset.role);
      setInvitedEmail(preset.email);
    }
  };

  const handleInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedOrgId = partnerOrgId.trim();
    if (!trimmedOrgId) {
      toast.error('Partner Organization UUID is required.');
      return;
    }

    setSubmitting(true);
    try {
      const payload: Record<string, string> = {
        partnerOrgId: trimmedOrgId,
        partnerRole,
      };
      if (invitedEmail.trim()) {
        payload.invitedEmail = invitedEmail.trim();
      }

      const res = await fetch(`${API_URL}/api/v1/oneship/shipments/${shipmentId}/partners`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok || json.error) {
        throw new Error(json.error || 'Failed to invite partner');
      }

      toast.success(
        `Invited ${json.data?.partnerOrgName || trimmedOrgId} as ${formatPartnerRole(partnerRole)}`,
      );
      setSelectedPreset(CUSTOM_ORG_PRESET);
      setPartnerOrgId('');
      setInvitedEmail('');
      onPartnerInvited?.();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to invite partner');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRevoke = async (partner: OneShipPartner) => {
    setRevokingId(partner.id);
    try {
      const res = await fetch(
        `${API_URL}/api/v1/oneship/shipments/${shipmentId}/partners/${partner.id}`,
        { method: 'DELETE' },
      );
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.error) {
        throw new Error(json.error || 'Failed to revoke partner access');
      }
      toast.success(
        `Revoked access for ${partner.partnerOrgName || partner.partnerOrgId}`,
      );
      if (onPartnerRevoked) {
        onPartnerRevoked();
      } else {
        onPartnerInvited?.();
      }
    } catch (err: any) {
      toast.error(err?.message || 'Failed to revoke partner access');
    } finally {
      setRevokingId(null);
    }
  };

  return (
    <div className="space-y-4">
      {ownerOrgName && (
        <div className="flex items-center gap-2 rounded-md border border-border bg-muted/30 px-3.5 py-2.5 text-sm">
          <Building2 className="h-4 w-4 text-primary" />
          <span className="text-muted-foreground">Shipment Owner Organization:</span>
          <span className="font-medium text-foreground">{ownerOrgName}</span>
          {isOwner && <Badge variant="default">You</Badge>}
        </div>
      )}

      {isOwner ? (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-base">
              <UserPlus className="h-4 w-4 text-primary" />
              Invite Partner Organization
            </CardTitle>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleInvite} className="space-y-4">
              <div className="grid gap-4 sm:grid-cols-12 sm:items-end">
                <div className="space-y-1.5 sm:col-span-4">
                  <Label htmlFor="oneship-partner-preset">Partner Organization *</Label>
                  <Select value={selectedPreset} onValueChange={handlePresetChange}>
                    <SelectTrigger id="oneship-partner-preset">
                      <SelectValue placeholder="Choose demo partner or Custom Org ID" />
                    </SelectTrigger>
                    <SelectContent>
                      {DEMO_PARTNER_PRESETS.map((preset) => {
                        const existingStatus = partnerStatusByOrgId.get(preset.id);
                        return (
                          <SelectItem key={preset.id} value={preset.id}>
                            {preset.name}
                            {existingStatus ? ` (${existingStatus})` : ''}
                          </SelectItem>
                        );
                      })}
                      <SelectItem value={CUSTOM_ORG_PRESET}>Custom Org ID (UUID)</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5 sm:col-span-3">
                  <Label htmlFor="oneship-partner-role">Partner Role</Label>
                  <Select
                    value={partnerRole}
                    onValueChange={(v) => setPartnerRole(v as OneShipPartnerRole)}
                  >
                    <SelectTrigger id="oneship-partner-role">
                      <SelectValue placeholder="Select role" />
                    </SelectTrigger>
                    <SelectContent>
                      {ONESHIP_PARTNER_ROLE_OPTIONS.map((opt) => (
                        <SelectItem key={opt.value} value={opt.value}>
                          {opt.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5 sm:col-span-3">
                  <Label htmlFor="oneship-partner-email">Contact Email (optional)</Label>
                  <Input
                    id="oneship-partner-email"
                    type="email"
                    placeholder="partner@company.com"
                    value={invitedEmail}
                    onChange={(e) => setInvitedEmail(e.target.value)}
                  />
                </div>
                <div className="sm:col-span-2">
                  <Button type="submit" disabled={submitting || !partnerOrgId.trim()} className="w-full">
                    {submitting ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        Inviting...
                      </>
                    ) : (
                      <>
                        <UserPlus className="h-4 w-4" />
                        Invite
                      </>
                    )}
                  </Button>
                </div>
              </div>

              {selectedPreset === CUSTOM_ORG_PRESET ? (
                <div className="space-y-1.5">
                  <Label htmlFor="oneship-partner-org-id">Partner Organization ID (UUID) *</Label>
                  <Input
                    id="oneship-partner-org-id"
                    placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
                    value={partnerOrgId}
                    onChange={(e) => setPartnerOrgId(e.target.value)}
                    className="font-mono text-xs"
                  />
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-2 rounded-md border border-border bg-muted/30 px-3 py-1.5 text-xs text-muted-foreground">
                  <span>Selected Org ID:</span>
                  <span className="font-mono text-foreground">{partnerOrgId}</span>
                </div>
              )}
            </form>
          </CardContent>
        </Card>
      ) : (
        <div className="rounded-md border border-border bg-muted/30 px-3.5 py-2.5 text-xs text-muted-foreground">
          You are collaborating on this shipment as an accepted partner. Only the owning organization can invite additional partners.
        </div>
      )}

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-base">
            <Handshake className="h-4 w-4 text-primary" />
            Shipment Partners ({partners.length})
          </CardTitle>
        </CardHeader>
        <CardContent>
          {partners.length === 0 ? (
            <div className="flex flex-col items-center gap-1.5 py-8 text-center text-muted-foreground">
              <Handshake className="h-8 w-8 opacity-40" />
              <p className="text-sm">No partner organizations invited yet.</p>
            </div>
          ) : (
            <div className="overflow-x-auto rounded-md border border-border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Organization</TableHead>
                    <TableHead>Role</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Contact Email</TableHead>
                    <TableHead>Invited / Accepted</TableHead>
                    {isOwner && <TableHead className="w-[110px] text-right">Actions</TableHead>}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {partners.map((p) => {
                    const statusUpper = p.status?.toUpperCase();
                    const canRevoke =
                      isOwner && (statusUpper === 'INVITED' || statusUpper === 'ACCEPTED');
                    return (
                      <TableRow key={p.id}>
                        <TableCell>
                          <div className="font-medium text-foreground">
                            {p.partnerOrgName || 'Partner Organization'}
                          </div>
                          <div className="font-mono text-xs text-muted-foreground">
                            {p.partnerOrgId}
                          </div>
                        </TableCell>
                        <TableCell>
                          <Badge variant="outline">{formatPartnerRole(p.partnerRole)}</Badge>
                        </TableCell>
                        <TableCell>
                          <Badge variant={partnerStatusVariant(p.status)} className="gap-1">
                            {p.status === 'ACCEPTED' ? (
                              <CheckCircle2 className="h-3 w-3" />
                            ) : (
                              <Clock className="h-3 w-3" />
                            )}
                            {p.status}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground">
                          {p.invitedEmail ? (
                            <span className="inline-flex items-center gap-1">
                              <Mail className="h-3 w-3" />
                              {p.invitedEmail}
                            </span>
                          ) : (
                            '—'
                          )}
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground">
                          <div>Invited: {formatTimestamp(p.createdAt)}</div>
                          {p.acceptedAt && (
                            <div className="text-success">
                              Accepted: {formatTimestamp(p.acceptedAt)}
                            </div>
                          )}
                        </TableCell>
                        {isOwner && (
                          <TableCell className="text-right">
                            {canRevoke ? (
                              <Button
                                size="sm"
                                variant="ghost"
                                className="text-destructive hover:text-destructive"
                                disabled={revokingId === p.id}
                                onClick={() => handleRevoke(p)}
                              >
                                {revokingId === p.id ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                  <UserMinus className="h-3.5 w-3.5" />
                                )}
                                Revoke
                              </Button>
                            ) : (
                              <span className="text-xs text-muted-foreground">—</span>
                            )}
                          </TableCell>
                        )}
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
