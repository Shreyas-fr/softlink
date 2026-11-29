import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Download,
  FileText,
  Fingerprint,
  GitCompare,
  Loader2,
  MessageSquareWarning,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Upload,
  XCircle,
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
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  ONESHIP_DOCUMENT_TYPE_OPTIONS,
  OneShipDocumentDiff,
  OneShipDocumentDiffField,
  OneShipDocumentType,
  OneShipDocumentVersion,
  approvalStatusVariant,
  diffChangeTypeVariant,
  formatApprovalStatus,
  formatDocumentType,
  formatFieldValue,
  formatFileSize,
  formatTimestamp,
  jobStatusVariant,
} from './types';

function normalizeDiffPayload(
  diff: OneShipDocumentDiff,
  fallbackFrom: number,
  fallbackTo: number,
): {
  fromVersion: number;
  toVersion: number;
  fields: OneShipDocumentDiffField[];
  resolvedDiscrepanciesCount: number;
} {
  const extractVer = (v: any, fb: number): number =>
    typeof v === 'number' ? v : typeof v?.version === 'number' ? v.version : fb;
  const fromVersion = extractVer(diff.fromVersion ?? diff.from, fallbackFrom);
  const toVersion = extractVer(diff.toVersion ?? diff.to, fallbackTo);
  const allFields = diff.changes ?? diff.changedFields ?? diff.diffs ?? [];
  const fields = allFields.filter((f: any) => (f.changeType ?? 'CHANGED') !== 'UNCHANGED');
  const resolvedDiscrepanciesCount =
    typeof diff.resolvedDiscrepanciesCount === 'number'
      ? diff.resolvedDiscrepanciesCount
      : typeof diff.resolvedDiscrepancies === 'number'
        ? diff.resolvedDiscrepancies
        : Array.isArray(diff.resolvedDiscrepancies)
          ? diff.resolvedDiscrepancies.length
          : (diff.summary?.resolvedDiscrepanciesCount ?? 0);

  return { fromVersion, toVersion, fields, resolvedDiscrepanciesCount };
}

interface OneShipDocumentsTabProps {
  shipmentId: string;
  canUpload?: boolean;
  canVerify?: boolean;
  onDocumentsChanged?: () => void;
}

const ACTIVE_JOB_STATUSES = new Set(['QUEUED', 'PROCESSING']);

function formatElapsedSeconds(startIso?: string | null, nowMs?: number): string {
  if (!startIso) return '0s';
  const startMs = Date.parse(startIso);
  if (Number.isNaN(startMs)) return '0s';
  const elapsedSec = Math.max(0, Math.floor(((nowMs ?? Date.now()) - startMs) / 1000));
  if (elapsedSec < 60) return `${elapsedSec}s`;
  const mins = Math.floor(elapsedSec / 60);
  const secs = elapsedSec % 60;
  return `${mins}m ${secs}s`;
}

function confidenceVariant(confidence: number): 'success' | 'warning' | 'destructive' {
  if (confidence >= 0.85) return 'success';
  if (confidence >= 0.6) return 'warning';
  return 'destructive';
}

export function OneShipDocumentsTab({
  shipmentId,
  canUpload = true,
  canVerify = true,
  onDocumentsChanged,
}: OneShipDocumentsTabProps) {
  const [documents, setDocuments] = useState<OneShipDocumentVersion[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // New document upload form
  const [documentType, setDocumentType] = useState<OneShipDocumentType>('COMMERCIAL_INVOICE');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // New version upload dialog
  const [versionDialogTarget, setVersionDialogTarget] = useState<{
    documentGroupId: string;
    documentType: string;
    currentVersion: number;
  } | null>(null);
  const [versionFile, setVersionFile] = useState<File | null>(null);
  const [uploadingVersion, setUploadingVersion] = useState(false);

  // Expanded extraction views (default: expand latest versions)
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());

  // Version diff collapsible panels keyed by documentGroupId
  const [openDiffGroups, setOpenDiffGroups] = useState<Set<string>>(new Set());
  const [diffByGroupId, setDiffByGroupId] = useState<Record<string, OneShipDocumentDiff>>({});
  const [diffLoadingByGroupId, setDiffLoadingByGroupId] = useState<Record<string, boolean>>({});
  const [diffErrorByGroupId, setDiffErrorByGroupId] = useState<Record<string, string | null>>({});

  // Verification & download busy state
  const [verifyingId, setVerifyingId] = useState<string | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);

  // Reject / Request Changes reason modal
  const [reviewDialogTarget, setReviewDialogTarget] = useState<{
    docId: string;
    status: 'REJECTED' | 'CHANGES_REQUESTED';
    fileName: string;
    version: number;
  } | null>(null);
  const [reviewNotes, setReviewNotes] = useState('');

  // Live 1-second clock for active job elapsed timers
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  const loadDocuments = useCallback(
    async (showSpinner = false) => {
      if (showSpinner) setLoading(true);
      try {
        const res = await fetch(`${API_URL}/api/v1/oneship/shipments/${shipmentId}/documents`);
        const json = await res.json();
        if (!res.ok || json.error) {
          throw new Error(json.error || 'Failed to load documents');
        }
        const rows: OneShipDocumentVersion[] = json.data || [];
        setDocuments(rows);
        setError(null);
        // Auto-expand latest versions on initial load if nothing is expanded yet
        setExpandedIds((prev) => {
          if (prev.size > 0) return prev;
          const next = new Set<string>();
          rows.filter((d) => d.isLatest).forEach((d) => next.add(d.id));
          return next;
        });
      } catch (err: any) {
        setError(err?.message || 'Failed to load documents');
      } finally {
        if (showSpinner) setLoading(false);
      }
    },
    [shipmentId],
  );

  useEffect(() => {
    loadDocuments(true);
  }, [loadDocuments]);

  // Poll active QUEUED / PROCESSING jobs every 3 seconds
  const activeJobIds = useMemo(
    () =>
      documents
        .map((d) => d.job)
        .filter((j): j is NonNullable<typeof j> => Boolean(j && ACTIVE_JOB_STATUSES.has(j.status)))
        .map((j) => j.id),
    [documents],
  );

  // 1-second tick for live elapsed timer whenever any job is QUEUED or PROCESSING
  useEffect(() => {
    if (activeJobIds.length === 0) return;
    setNowMs(Date.now());
    const tick = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(tick);
  }, [activeJobIds.length]);

  useEffect(() => {
    if (activeJobIds.length === 0) return;
    const timer = window.setInterval(async () => {
      try {
        const results = await Promise.all(
          activeJobIds.map(async (jobId) => {
            const res = await fetch(`${API_URL}/api/v1/oneship/jobs/${jobId}`);
            if (!res.ok) return null;
            const json = await res.json();
            return json.data;
          }),
        );
        const anyTerminal = results.some((j) => j && !ACTIVE_JOB_STATUSES.has(j.status));
        if (anyTerminal) {
          await loadDocuments(false);
          onDocumentsChanged?.();
        } else {
          // Still update job statuses in place if e.g. QUEUED -> PROCESSING
          const byId = new Map(results.filter(Boolean).map((j: any) => [j.id, j]));
          setDocuments((prev) =>
            prev.map((doc) => {
              if (!doc.job || !byId.has(doc.job.id)) return doc;
              const updated = byId.get(doc.job.id);
              return {
                ...doc,
                job: {
                  ...doc.job,
                  status: updated.status,
                  attempts: updated.attempts,
                  errorMessage: updated.errorMessage,
                  startedAt: updated.startedAt ?? doc.job.startedAt,
                  updatedAt: updated.updatedAt ?? doc.job.updatedAt,
                },
              };
            }),
          );
        }
      } catch {
        // Ignore transient poll errors
      }
    }, 3000);

    return () => window.clearInterval(timer);
  }, [activeJobIds, loadDocuments, onDocumentsChanged]);

  const handleUploadNewDocument = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedFile) {
      toast.error('Please select a file to upload.');
      return;
    }
    setUploading(true);
    try {
      const formData = new FormData();
      formData.append('documentType', documentType);
      formData.append('file', selectedFile);

      const res = await fetch(`${API_URL}/api/v1/oneship/shipments/${shipmentId}/documents`, {
        method: 'POST',
        body: formData,
      });
      const json = await res.json();
      if (!res.ok || json.error) {
        throw new Error(json.error || 'Upload failed');
      }

      toast.success(
        `Uploaded ${formatDocumentType(documentType)} v${json.data?.documentVersion?.version ?? 1} — AI extraction queued`,
      );
      setSelectedFile(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
      if (json.data?.documentVersion?.id) {
        setExpandedIds((prev) => new Set(prev).add(json.data.documentVersion.id));
      }
      setNowMs(Date.now());
      await loadDocuments(false);
      onDocumentsChanged?.();
    } catch (err: any) {
      toast.error(err?.message || 'Document upload failed');
    } finally {
      setUploading(false);
    }
  };

  const handleUploadNewVersion = async () => {
    if (!versionDialogTarget || !versionFile) {
      toast.error('Please choose a file for the new version.');
      return;
    }
    setUploadingVersion(true);
    try {
      const formData = new FormData();
      formData.append('documentType', versionDialogTarget.documentType);
      formData.append('documentGroupId', versionDialogTarget.documentGroupId);
      formData.append('file', versionFile);

      const res = await fetch(`${API_URL}/api/v1/oneship/shipments/${shipmentId}/documents`, {
        method: 'POST',
        body: formData,
      });
      const json = await res.json();
      if (!res.ok || json.error) {
        throw new Error(json.error || 'Version upload failed');
      }

      toast.success(
        `Uploaded ${formatDocumentType(versionDialogTarget.documentType)} v${json.data?.documentVersion?.version ?? versionDialogTarget.currentVersion + 1} — AI extraction queued`,
      );
      if (json.data?.documentVersion?.id) {
        setExpandedIds((prev) => new Set(prev).add(json.data.documentVersion.id));
      }
      setVersionDialogTarget(null);
      setVersionFile(null);
      setNowMs(Date.now());
      await loadDocuments(false);
      onDocumentsChanged?.();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to upload new version');
    } finally {
      setUploadingVersion(false);
    }
  };

  const handleVerify = async (
    docVersionId: string,
    status: 'APPROVED' | 'REJECTED' | 'CHANGES_REQUESTED',
    notes?: string,
  ): Promise<boolean> => {
    setVerifyingId(docVersionId);
    try {
      const payload: { status: 'APPROVED' | 'REJECTED' | 'CHANGES_REQUESTED'; notes?: string } = {
        status,
      };
      if (notes && notes.trim().length > 0) {
        payload.notes = notes.trim();
      }
      const res = await fetch(`${API_URL}/api/v1/oneship/documents/${docVersionId}/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok || json.error) {
        throw new Error(json.error || 'Verification failed');
      }
      toast.success(
        status === 'APPROVED'
          ? 'Document verified and approved'
          : status === 'CHANGES_REQUESTED'
            ? 'Changes requested on document'
            : 'Document marked rejected',
      );
      await loadDocuments(false);
      onDocumentsChanged?.();
      return true;
    } catch (err: any) {
      toast.error(err?.message || 'Verification failed');
      return false;
    } finally {
      setVerifyingId(null);
    }
  };

  const handleSubmitReviewDecision = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reviewDialogTarget) return;
    const trimmed = reviewNotes.trim();
    if (trimmed.length < 5) {
      toast.error('Please enter a reason of at least 5 characters.');
      return;
    }
    const ok = await handleVerify(reviewDialogTarget.docId, reviewDialogTarget.status, trimmed);
    if (ok) {
      setReviewDialogTarget(null);
      setReviewNotes('');
    }
  };

  const handleDownloadDocument = async (doc: OneShipDocumentVersion) => {
    if (doc.approvalStatus?.toUpperCase() === 'QUARANTINED') {
      toast.error('Quarantined documents cannot be downloaded.');
      return;
    }
    setDownloadingId(doc.id);
    try {
      const res = await fetch(`${API_URL}/api/v1/oneship/documents/${doc.id}/download`);
      if (!res.ok) {
        const errJson = await res.json().catch(() => null);
        throw new Error(errJson?.error || 'Failed to download document');
      }
      const blob = await res.blob();
      const fileName = doc.attachment?.fileName || `${doc.documentType.toLowerCase()}-v${doc.version}`;
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = fileName;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
    } catch (err: any) {
      toast.error(err?.message || 'Failed to download document');
    } finally {
      setDownloadingId(null);
    }
  };

  const toggleExpanded = (id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const fetchGroupDiff = useCallback(
    async (groupId: string) => {
      setDiffLoadingByGroupId((prev) => ({ ...prev, [groupId]: true }));
      setDiffErrorByGroupId((prev) => ({ ...prev, [groupId]: null }));
      try {
        const res = await fetch(
          `${API_URL}/api/v1/oneship/shipments/${shipmentId}/documents/${groupId}/diff`,
        );
        const json = await res.json();
        if (!res.ok || json.error) {
          throw new Error(json.error || 'Failed to compare document versions');
        }
        setDiffByGroupId((prev) => ({
          ...prev,
          [groupId]: (json.data ?? json) as OneShipDocumentDiff,
        }));
      } catch (err: any) {
        const msg = err?.message || 'Failed to compare document versions';
        setDiffErrorByGroupId((prev) => ({ ...prev, [groupId]: msg }));
        toast.error(msg);
      } finally {
        setDiffLoadingByGroupId((prev) => ({ ...prev, [groupId]: false }));
      }
    },
    [shipmentId],
  );

  const handleToggleGroupDiff = (groupId: string) => {
    const isCurrentlyOpen = openDiffGroups.has(groupId);
    setOpenDiffGroups((prev) => {
      const next = new Set(prev);
      if (next.has(groupId)) next.delete(groupId);
      else next.add(groupId);
      return next;
    });
    if (!isCurrentlyOpen && !diffByGroupId[groupId] && !diffLoadingByGroupId[groupId]) {
      void fetchGroupDiff(groupId);
    }
  };

  // Group documents by documentGroupId so v1/v2 versions appear together cleanly
  const groupedDocs = useMemo(() => {
    const groups = new Map<string, OneShipDocumentVersion[]>();
    for (const doc of documents) {
      const list = groups.get(doc.documentGroupId) || [];
      list.push(doc);
      groups.set(doc.documentGroupId, list);
    }
    return Array.from(groups.entries()).map(([groupId, versions]) => {
      const sorted = [...versions].sort((a, b) => b.version - a.version);
      return {
        groupId,
        documentType: sorted[0]?.documentType || 'OTHER',
        latestVersion: sorted[0]?.version ?? 1,
        versions: sorted,
      };
    });
  }, [documents]);

  return (
    <div className="space-y-4">
      {canUpload && (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-base">
              <Upload className="h-4 w-4 text-primary" />
              Upload Logistics Document for AI Extraction
            </CardTitle>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleUploadNewDocument} className="grid gap-4 sm:grid-cols-12 sm:items-end">
              <div className="space-y-1.5 sm:col-span-4">
                <Label htmlFor="oneship-doc-type">Document Type</Label>
                <Select
                  value={documentType}
                  onValueChange={(v) => setDocumentType(v as OneShipDocumentType)}
                >
                  <SelectTrigger id="oneship-doc-type">
                    <SelectValue placeholder="Select document type" />
                  </SelectTrigger>
                  <SelectContent>
                    {ONESHIP_DOCUMENT_TYPE_OPTIONS.map((opt) => (
                      <SelectItem key={opt.value} value={opt.value}>
                        {opt.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5 sm:col-span-5">
                <Label htmlFor="oneship-doc-file">File (PDF, PNG, JPEG, TXT, DOCX, XLSX)</Label>
                <Input
                  id="oneship-doc-file"
                  ref={fileInputRef}
                  type="file"
                  accept=".pdf,.png,.jpg,.jpeg,.txt,.docx,.xlsx,.zip"
                  onChange={(e) => setSelectedFile(e.target.files?.[0] ?? null)}
                />
              </div>
              <div className="sm:col-span-3">
                <Button type="submit" disabled={uploading || !selectedFile} className="w-full">
                  {uploading ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      Uploading &amp; Queuing...
                    </>
                  ) : (
                    <>
                      <Sparkles className="h-4 w-4" />
                      Upload &amp; Extract
                    </>
                  )}
                </Button>
              </div>
            </form>
            {uploading && (
              <div className="mt-3 flex items-center gap-2 rounded-md border border-info/30 bg-info/10 px-3 py-2 text-xs text-info">
                <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
                <span>Uploading document and queuing AI extraction with Ollama…</span>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <span>
            {documents.length} document version{documents.length === 1 ? '' : 's'} across{' '}
            {groupedDocs.length} group{groupedDocs.length === 1 ? '' : 's'}
          </span>
          {activeJobIds.length > 0 && (
            <Badge variant="info" className="gap-1">
              <Loader2 className="h-3 w-3 animate-spin" />
              Extracting ({activeJobIds.length})
            </Badge>
          )}
        </div>
        <Button variant="outline" size="sm" onClick={() => loadDocuments(true)}>
          <RefreshCw className="h-3.5 w-3.5" />
          Refresh
        </Button>
      </div>

      {loading ? (
        <Card>
          <CardContent className="flex items-center justify-center gap-2 py-10 text-muted-foreground">
            <Loader2 className="h-5 w-5 animate-spin" />
            <span>Loading documents...</span>
          </CardContent>
        </Card>
      ) : error ? (
        <Card>
          <CardContent className="flex items-center gap-2 py-6 text-sm text-destructive">
            <AlertTriangle className="h-4 w-4" />
            <span>{error}</span>
          </CardContent>
        </Card>
      ) : groupedDocs.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center gap-2 py-10 text-center text-muted-foreground">
            <FileText className="h-10 w-10 opacity-40" />
            <p className="text-sm font-medium text-foreground">No OneShip documents uploaded yet</p>
            <p className="max-w-md text-xs">
              Upload a Commercial Invoice, Packing List, or Bill of Lading above to run AI extraction and cross-document discrepancy checks.
            </p>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-4">
          {groupedDocs.map((group) => {
            const isDiffOpen = openDiffGroups.has(group.groupId);
            const rawDiff = diffByGroupId[group.groupId];
            const isDiffLoading = Boolean(diffLoadingByGroupId[group.groupId]);
            const diffError = diffErrorByGroupId[group.groupId];
            const normalizedDiff = rawDiff
              ? normalizeDiffPayload(
                  rawDiff,
                  group.versions[1]?.version ?? 1,
                  group.latestVersion,
                )
              : null;

            return (
            <Card key={group.groupId}>
              <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 pb-3">
                <div className="flex items-center gap-2">
                  <FileText className="h-4 w-4 text-primary" />
                  <CardTitle className="text-base">{formatDocumentType(group.documentType)}</CardTitle>
                  <Badge variant="outline" className="font-mono text-xs">
                    {group.versions.length} version{group.versions.length === 1 ? '' : 's'}
                  </Badge>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {group.versions.length >= 2 && (
                    <Button
                      variant={isDiffOpen ? 'secondary' : 'outline'}
                      size="sm"
                      onClick={() => handleToggleGroupDiff(group.groupId)}
                    >
                      <GitCompare className="h-3.5 w-3.5" />
                      Compare Versions
                      {isDiffOpen ? (
                        <ChevronUp className="h-3.5 w-3.5" />
                      ) : (
                        <ChevronDown className="h-3.5 w-3.5" />
                      )}
                    </Button>
                  )}
                  {canUpload && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setVersionDialogTarget({
                          documentGroupId: group.groupId,
                          documentType: group.documentType,
                          currentVersion: group.latestVersion,
                        });
                        setVersionFile(null);
                      }}
                    >
                      <Upload className="h-3.5 w-3.5" />
                      Upload New Version
                    </Button>
                  )}
                </div>
              </CardHeader>
              <CardContent className="space-y-3">
                {group.versions.length >= 2 && isDiffOpen && (
                  <div className="rounded-lg border border-border bg-muted/30 p-3.5 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <GitCompare className="h-4 w-4 text-primary" />
                        <span className="text-sm font-semibold">
                          Version Diff:{' '}
                          <span className="font-mono">
                            v{normalizedDiff?.fromVersion ?? group.versions[1]?.version ?? 1}
                          </span>{' '}
                          <ArrowRight className="inline h-3.5 w-3.5 text-muted-foreground" />{' '}
                          <span className="font-mono">
                            v{normalizedDiff?.toVersion ?? group.latestVersion}
                          </span>
                        </span>
                        {normalizedDiff && (
                          <>
                            <Badge variant="outline" className="text-xs">
                              {normalizedDiff.fields.length} changed field
                              {normalizedDiff.fields.length === 1 ? '' : 's'}
                            </Badge>
                            <Badge
                              variant={
                                normalizedDiff.resolvedDiscrepanciesCount > 0 ? 'success' : 'muted'
                              }
                              className="gap-1 text-xs"
                            >
                              <CheckCircle2 className="h-3 w-3" />
                              {normalizedDiff.resolvedDiscrepanciesCount} discrepanc
                              {normalizedDiff.resolvedDiscrepanciesCount === 1 ? 'y' : 'ies'}{' '}
                              resolved
                            </Badge>
                          </>
                        )}
                      </div>
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={isDiffLoading}
                        onClick={() => fetchGroupDiff(group.groupId)}
                      >
                        <RefreshCw
                          className={`h-3.5 w-3.5 ${isDiffLoading ? 'animate-spin' : ''}`}
                        />
                        Refresh Diff
                      </Button>
                    </div>

                    {isDiffLoading ? (
                      <div className="flex items-center justify-center gap-2 py-6 text-xs text-muted-foreground">
                        <Loader2 className="h-4 w-4 animate-spin" />
                        <span>Comparing document versions…</span>
                      </div>
                    ) : diffError ? (
                      <div className="flex items-center gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                        <span>{diffError}</span>
                      </div>
                    ) : normalizedDiff && normalizedDiff.fields.length === 0 ? (
                      <p className="py-3 text-center text-xs text-muted-foreground">
                        No extracted field differences detected between v{normalizedDiff.fromVersion}{' '}
                        and v{normalizedDiff.toVersion}.
                      </p>
                    ) : normalizedDiff ? (
                      <div className="overflow-x-auto rounded-md border border-border bg-card">
                        <Table>
                          <TableHeader>
                            <TableRow>
                              <TableHead className="w-[200px]">Field</TableHead>
                              <TableHead>
                                Previous (v{normalizedDiff.fromVersion})
                              </TableHead>
                              <TableHead>
                                Current (v{normalizedDiff.toVersion})
                              </TableHead>
                              <TableHead className="w-[130px]">Change</TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {normalizedDiff.fields.map((row) => (
                              <TableRow key={row.fieldName}>
                                <TableCell className="font-mono text-xs font-medium">
                                  {row.fieldName}
                                </TableCell>
                                <TableCell className="font-mono text-xs text-muted-foreground">
                                  <span
                                    className={
                                      row.changeType?.toUpperCase() === 'REMOVED' ||
                                      row.changeType?.toUpperCase() === 'MODIFIED' ||
                                      row.changeType?.toUpperCase() === 'CHANGED'
                                        ? 'line-through opacity-80'
                                        : ''
                                    }
                                  >
                                    {formatFieldValue(row.previousValue)}
                                  </span>
                                </TableCell>
                                <TableCell className="font-mono text-xs font-medium text-foreground">
                                  {formatFieldValue(row.currentValue)}
                                </TableCell>
                                <TableCell>
                                  <Badge
                                    variant={diffChangeTypeVariant(row.changeType)}
                                    className="text-xs uppercase"
                                  >
                                    {row.changeType}
                                  </Badge>
                                </TableCell>
                              </TableRow>
                            ))}
                          </TableBody>
                        </Table>
                      </div>
                    ) : null}
                  </div>
                )}

                {group.versions.map((doc) => {
                  const isExpanded = expandedIds.has(doc.id);
                  const extraction = doc.extractionResult;
                  const fieldsEntries = extraction?.fields ? Object.entries(extraction.fields) : [];
                  const normalizedApproval = doc.approvalStatus?.toUpperCase() || 'UNVERIFIED';
                  const isQuarantined = normalizedApproval === 'QUARANTINED';
                  const isApprovedAndVerified =
                    !isQuarantined &&
                    normalizedApproval === 'APPROVED' &&
                    (!extraction || extraction.verificationStatus === 'VERIFIED');
                  const isVerified =
                    !isQuarantined &&
                    (isApprovedAndVerified ||
                      normalizedApproval === 'APPROVED' ||
                      extraction?.verificationStatus === 'VERIFIED');
                  const verifiedByLabel = extraction?.verifiedBy || doc.approvedBy;
                  const sha256 = doc.sha256 || doc.attachment?.sha256 || null;
                  const docFileName = doc.attachment?.fileName || 'Document';

                  return (
                    <div
                      key={doc.id}
                      className={`rounded-lg border p-3.5 transition-colors ${
                        isQuarantined
                          ? 'border-destructive/40 bg-destructive/5'
                          : 'border-border bg-card/50'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge variant="secondary" className="font-mono">
                            v{doc.version}
                          </Badge>
                          {doc.isLatest && <Badge variant="default">Latest</Badge>}
                          <span className="text-sm font-medium">{docFileName}</span>
                          {doc.attachment?.fileSize ? (
                            <span className="text-xs text-muted-foreground">
                              ({formatFileSize(doc.attachment.fileSize)})
                            </span>
                          ) : null}
                          {sha256 && (
                            <Badge
                              variant="outline"
                              className="gap-1 font-mono text-[11px] font-normal text-muted-foreground"
                              title={`SHA-256: ${sha256}`}
                            >
                              <Fingerprint className="h-3 w-3 opacity-70" />
                              SHA-256: {sha256.slice(0, 12)}…
                            </Badge>
                          )}
                          {isQuarantined ? (
                            <Badge variant="destructive" className="gap-1 font-medium">
                              <ShieldAlert className="h-3 w-3" />
                              Quarantined
                            </Badge>
                          ) : (
                            !isApprovedAndVerified && (
                              <Badge variant={approvalStatusVariant(doc.approvalStatus)}>
                                {formatApprovalStatus(doc.approvalStatus)}
                              </Badge>
                            )
                          )}
                          {doc.job && (
                            <Badge variant={jobStatusVariant(doc.job.status)} className="gap-1">
                              {ACTIVE_JOB_STATUSES.has(doc.job.status) && (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              )}
                              Job: {doc.job.status}
                            </Badge>
                          )}
                          {extraction?.isCachedFallback === true && (
                            <Badge variant="warning" className="gap-1 font-medium">
                              <AlertTriangle className="h-3 w-3" />
                              Cached fallback
                            </Badge>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          <span className="flex items-center gap-1 text-xs text-muted-foreground">
                            <Clock className="h-3 w-3" />
                            {formatTimestamp(doc.createdAt)}
                          </span>
                          {!isQuarantined &&
                            (isApprovedAndVerified ? (
                              <Badge variant="success" className="gap-1">
                                <ShieldCheck className="h-3.5 w-3.5" />
                                {verifiedByLabel ? `Verified by ${verifiedByLabel}` : 'Verified'}
                              </Badge>
                            ) : (
                              canVerify && (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  disabled={verifyingId === doc.id}
                                  onClick={() => handleVerify(doc.id, 'APPROVED')}
                                >
                                  {verifyingId === doc.id ? (
                                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                  ) : (
                                    <CheckCircle2 className="h-3.5 w-3.5 text-success" />
                                  )}
                                  Verify &amp; Approve
                                </Button>
                              )
                            ))}
                          {!isQuarantined &&
                            canVerify &&
                            normalizedApproval !== 'CHANGES_REQUESTED' && (
                              <Button
                                size="sm"
                                variant="ghost"
                                disabled={verifyingId === doc.id}
                                onClick={() => {
                                  setReviewDialogTarget({
                                    docId: doc.id,
                                    status: 'CHANGES_REQUESTED',
                                    fileName: docFileName,
                                    version: doc.version,
                                  });
                                  setReviewNotes('');
                                }}
                              >
                                <MessageSquareWarning className="h-3.5 w-3.5 text-warning" />
                                Request Changes
                              </Button>
                            )}
                          {!isQuarantined && canVerify && normalizedApproval !== 'REJECTED' && (
                            <Button
                              size="sm"
                              variant="ghost"
                              disabled={verifyingId === doc.id}
                              onClick={() => {
                                setReviewDialogTarget({
                                  docId: doc.id,
                                  status: 'REJECTED',
                                  fileName: docFileName,
                                  version: doc.version,
                                });
                                setReviewNotes('');
                              }}
                            >
                              <XCircle className="h-3.5 w-3.5 text-destructive" />
                              Reject
                            </Button>
                          )}
                          {!isQuarantined ? (
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={downloadingId === doc.id}
                              onClick={() => handleDownloadDocument(doc)}
                            >
                              {downloadingId === doc.id ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <Download className="h-3.5 w-3.5" />
                              )}
                              Download
                            </Button>
                          ) : (
                            <Button
                              size="sm"
                              variant="outline"
                              disabled
                              title="Download disabled: document is quarantined for security review"
                            >
                              <ShieldAlert className="h-3.5 w-3.5 text-destructive" />
                              Download Disabled
                            </Button>
                          )}
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => toggleExpanded(doc.id)}
                          >
                            {isExpanded ? (
                              <>
                                Hide Fields <ChevronUp className="h-3.5 w-3.5" />
                              </>
                            ) : (
                              <>
                                Extracted Fields ({fieldsEntries.length}){' '}
                                <ChevronDown className="h-3.5 w-3.5" />
                              </>
                            )}
                          </Button>
                        </div>
                      </div>

                      {isQuarantined && (
                        <div className="mt-2.5 flex items-center gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                          <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
                          <span>
                            Security quarantine active — download and approval are disabled for this
                            document version.
                            {doc.approvalNotes ? ` Reason: ${doc.approvalNotes}` : ''}
                          </span>
                        </div>
                      )}

                      {!isQuarantined &&
                        doc.approvalNotes &&
                        (normalizedApproval === 'REJECTED' ||
                          normalizedApproval === 'CHANGES_REQUESTED') && (
                          <div
                            className={`mt-2.5 flex items-center gap-2 rounded-md border px-3 py-2 text-xs ${
                              normalizedApproval === 'REJECTED'
                                ? 'border-destructive/30 bg-destructive/10 text-destructive'
                                : 'border-warning/30 bg-warning/10 text-warning'
                            }`}
                          >
                            <MessageSquareWarning className="h-3.5 w-3.5 shrink-0" />
                            <span>
                              <span className="font-semibold">
                                {normalizedApproval === 'REJECTED'
                                  ? 'Rejection reason:'
                                  : 'Requested changes:'}
                              </span>{' '}
                              {doc.approvalNotes}
                            </span>
                          </div>
                        )}

                      {doc.job && ACTIVE_JOB_STATUSES.has(doc.job.status) && (
                        <div
                          className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-md border border-info/30 bg-info/10 px-3 py-2.5 text-xs"
                          role="status"
                          aria-live="polite"
                        >
                          <div className="flex items-center gap-2 text-info">
                            <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
                            <span className="font-medium">
                              {doc.job.status === 'QUEUED'
                                ? 'Queued for AI extraction'
                                : 'Extracting structured fields with Ollama…'}
                            </span>
                          </div>
                          <div className="flex items-center gap-2 text-muted-foreground">
                            <span className="inline-flex items-center gap-1 rounded bg-background/80 px-2 py-0.5 font-mono text-xs font-medium text-foreground tabular-nums">
                              <Clock className="h-3 w-3 text-info" />
                              Elapsed: {formatElapsedSeconds(doc.job.startedAt || doc.job.createdAt, nowMs)}
                            </span>
                            <span className="text-xs text-muted-foreground">(typical: 45–55s)</span>
                          </div>
                        </div>
                      )}

                      {doc.job?.status === 'FAILED' && doc.job.errorMessage && (
                        <div className="mt-2.5 flex items-center gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                          <span>Extraction failed: {doc.job.errorMessage}</span>
                        </div>
                      )}

                      {isExpanded && (
                        <div className="mt-3 space-y-3 border-t border-border pt-3">
                          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                            <div className="flex flex-wrap items-center gap-2">
                              {isVerified ? (
                                <Badge variant="success" className="gap-1">
                                  <ShieldCheck className="h-3 w-3" />
                                  {verifiedByLabel ? `Verified by ${verifiedByLabel}` : 'Verified'}
                                </Badge>
                              ) : (
                                <Badge variant="warning">Unverified</Badge>
                              )}
                              {extraction?.isCachedFallback === true && (
                                <Badge variant="warning" className="gap-1 font-medium">
                                  <AlertTriangle className="h-3 w-3" />
                                  Cached fallback
                                </Badge>
                              )}
                              {extraction?.model && (
                                <span className="text-muted-foreground">
                                  Model: <span className="font-mono">{extraction.model}</span>
                                </span>
                              )}
                              {typeof extraction?.durationMs === 'number' && (
                                <span className="text-muted-foreground">
                                  ({(extraction.durationMs / 1000).toFixed(2)}s)
                                </span>
                              )}
                            </div>
                          </div>

                          {extraction?.warnings && extraction.warnings.length > 0 && (
                            <div className="rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-warning">
                              <div className="font-semibold">Extraction Warnings</div>
                              <ul className="mt-1 list-disc pl-4">
                                {extraction.warnings.map((w, idx) => (
                                  <li key={idx}>{w}</li>
                                ))}
                              </ul>
                            </div>
                          )}

                          {fieldsEntries.length === 0 ? (
                            <p className="py-3 text-center text-xs text-muted-foreground">
                              {doc.job && ACTIVE_JOB_STATUSES.has(doc.job.status)
                                ? 'AI extraction in progress — results will appear automatically...'
                                : 'No extracted fields available for this version yet.'}
                            </p>
                          ) : (
                            <div className="overflow-x-auto rounded-md border border-border">
                              <Table>
                                <TableHeader>
                                  <TableRow>
                                    <TableHead className="w-[200px]">Field</TableHead>
                                    <TableHead>Extracted Value</TableHead>
                                    <TableHead className="w-[110px]">Confidence</TableHead>
                                    <TableHead className="w-[150px]">Verification</TableHead>
                                    <TableHead>Source Page / Snippet</TableHead>
                                  </TableRow>
                                </TableHeader>
                                <TableBody>
                                  {fieldsEntries.map(([fieldName, field]) => {
                                    const pct = Math.round((field?.confidence ?? 0) * 100);
                                    return (
                                      <TableRow key={fieldName}>
                                        <TableCell className="font-mono text-xs font-medium">
                                          {fieldName}
                                        </TableCell>
                                        <TableCell className="text-sm">
                                          {formatFieldValue(field?.value)}
                                        </TableCell>
                                        <TableCell>
                                          <Badge variant={confidenceVariant(field?.confidence ?? 0)}>
                                            {pct}%
                                          </Badge>
                                        </TableCell>
                                        <TableCell>
                                          {isVerified ? (
                                            <Badge variant="success" className="text-xs">
                                              {verifiedByLabel
                                                ? `Verified by ${verifiedByLabel.slice(0, 12)}`
                                                : 'Verified'}
                                            </Badge>
                                          ) : (
                                            <Badge variant="muted" className="text-xs">
                                              Unverified
                                            </Badge>
                                          )}
                                        </TableCell>
                                        <TableCell className="max-w-xs text-xs text-muted-foreground">
                                          {field?.sourcePage ? (
                                            <span className="mr-1.5 font-medium text-foreground">
                                              p.{field.sourcePage}
                                            </span>
                                          ) : null}
                                          {field?.sourceSnippet ? (
                                            <span className="line-clamp-2" title={field.sourceSnippet}>
                                              “{field.sourceSnippet}”
                                            </span>
                                          ) : (
                                            '—'
                                          )}
                                        </TableCell>
                                      </TableRow>
                                    );
                                  })}
                                </TableBody>
                              </Table>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </CardContent>
            </Card>
            );
          })}
        </div>
      )}

      {/* Upload New Version Dialog */}
      <Dialog
        open={Boolean(versionDialogTarget)}
        onOpenChange={(open) => {
          if (!open) {
            setVersionDialogTarget(null);
            setVersionFile(null);
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              Upload New Version —{' '}
              {versionDialogTarget ? formatDocumentType(versionDialogTarget.documentType) : ''}
            </DialogTitle>
            <DialogDescription>
              This will create v{(versionDialogTarget?.currentVersion ?? 1) + 1} in the same document
              group, mark it as Latest, and trigger fresh AI extraction and comparison.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2 py-2">
            <Label htmlFor="oneship-version-file">Replacement File</Label>
            <Input
              id="oneship-version-file"
              type="file"
              accept=".pdf,.png,.jpg,.jpeg,.txt,.docx,.xlsx,.zip"
              onChange={(e) => setVersionFile(e.target.files?.[0] ?? null)}
            />
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                setVersionDialogTarget(null);
                setVersionFile(null);
              }}
            >
              Cancel
            </Button>
            <Button onClick={handleUploadNewVersion} disabled={uploadingVersion || !versionFile}>
              {uploadingVersion ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Uploading...
                </>
              ) : (
                <>
                  <Upload className="h-4 w-4" />
                  Upload v{(versionDialogTarget?.currentVersion ?? 1) + 1}
                </>
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Reject / Request Changes Reason Dialog */}
      <Dialog
        open={Boolean(reviewDialogTarget)}
        onOpenChange={(open) => {
          if (!open) {
            setReviewDialogTarget(null);
            setReviewNotes('');
          }
        }}
      >
        <DialogContent className="sm:max-w-md">
          <form onSubmit={handleSubmitReviewDecision}>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                {reviewDialogTarget?.status === 'REJECTED' ? (
                  <>
                    <XCircle className="h-4 w-4 text-destructive" />
                    Reject Document
                  </>
                ) : (
                  <>
                    <MessageSquareWarning className="h-4 w-4 text-warning" />
                    Request Changes
                  </>
                )}
              </DialogTitle>
              <DialogDescription>
                Provide a reason for{' '}
                {reviewDialogTarget?.status === 'REJECTED' ? 'rejecting' : 'requesting changes on'}{' '}
                <span className="font-medium text-foreground">
                  {reviewDialogTarget?.fileName} (v{reviewDialogTarget?.version})
                </span>
                . Minimum 5 characters required.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-2 py-3">
              <Label htmlFor="oneship-review-notes">Reason / Notes</Label>
              <textarea
                id="oneship-review-notes"
                rows={3}
                required
                minLength={5}
                value={reviewNotes}
                onChange={(e) => setReviewNotes(e.target.value)}
                placeholder={
                  reviewDialogTarget?.status === 'REJECTED'
                    ? 'Explain why this document version is rejected...'
                    : 'Describe the specific changes needed before approval...'
                }
                className="flex min-h-[84px] w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
              />
              <p className="text-xs text-muted-foreground">
                {reviewNotes.trim().length < 5
                  ? `At least 5 characters required (${reviewNotes.trim().length}/5)`
                  : 'Reason meets minimum length requirement.'}
              </p>
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setReviewDialogTarget(null);
                  setReviewNotes('');
                }}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                variant={reviewDialogTarget?.status === 'REJECTED' ? 'destructive' : 'default'}
                disabled={
                  reviewNotes.trim().length < 5 ||
                  verifyingId === reviewDialogTarget?.docId
                }
              >
                {verifyingId === reviewDialogTarget?.docId ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Submitting...
                  </>
                ) : reviewDialogTarget?.status === 'REJECTED' ? (
                  'Confirm Reject'
                ) : (
                  'Submit Request Changes'
                )}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
