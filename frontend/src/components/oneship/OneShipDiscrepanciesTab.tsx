import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  GitCompare,
  Loader2,
  MessageSquare,
  RefreshCw,
  Send,
  ShieldAlert,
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
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  OneShipDiscrepancy,
  OneShipDiscrepancyComment,
  discrepancyStatusVariant,
  formatFieldValue,
  formatTimestamp,
  severityVariant,
} from './types';

interface OneShipDiscrepanciesTabProps {
  shipmentId: string;
  refreshKey?: number;
  canCompare?: boolean;
  canResolve?: boolean;
  onOpenTasksTab?: () => void;
  onDiscrepanciesChanged?: () => void;
}

type ResolutionAction = 'ACKNOWLEDGED' | 'CORRECTED' | 'DISMISSED';

export function OneShipDiscrepanciesTab({
  shipmentId,
  refreshKey = 0,
  canCompare = true,
  canResolve = true,
  onOpenTasksTab,
  onDiscrepanciesChanged,
}: OneShipDiscrepanciesTabProps) {
  const [discrepancies, setDiscrepancies] = useState<OneShipDiscrepancy[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [comparing, setComparing] = useState(false);

  // Resolution dialog state
  const [dialogState, setDialogState] = useState<{
    discrepancy: OneShipDiscrepancy;
    action: ResolutionAction;
  } | null>(null);
  const [resolutionNotes, setResolutionNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Discussion Room state keyed by discrepancy ID
  const [openDiscussions, setOpenDiscussions] = useState<Set<string>>(new Set());
  const [commentsById, setCommentsById] = useState<Record<string, OneShipDiscrepancyComment[]>>({});
  const [commentsLoadingById, setCommentsLoadingById] = useState<Record<string, boolean>>({});
  const [commentsErrorById, setCommentsErrorById] = useState<Record<string, string | null>>({});
  const [commentDraftById, setCommentDraftById] = useState<Record<string, string>>({});
  const [postingCommentById, setPostingCommentById] = useState<Record<string, boolean>>({});

  const loadDiscrepancies = useCallback(
    async (showSpinner = false) => {
      if (showSpinner) setLoading(true);
      try {
        const res = await fetch(`${API_URL}/api/v1/oneship/shipments/${shipmentId}/discrepancies`);
        const json = await res.json();
        if (!res.ok || json.error) {
          throw new Error(json.error || 'Failed to load discrepancies');
        }
        setDiscrepancies(json.data || []);
        setError(null);
      } catch (err: any) {
        setError(err?.message || 'Failed to load discrepancies');
      } finally {
        if (showSpinner) setLoading(false);
      }
    },
    [shipmentId],
  );

  useEffect(() => {
    loadDiscrepancies(true);
  }, [loadDiscrepancies, refreshKey]);

  const handleRunCompare = async () => {
    setComparing(true);
    try {
      const res = await fetch(`${API_URL}/api/v1/oneship/shipments/${shipmentId}/compare`, {
        method: 'POST',
      });
      const json = await res.json();
      if (!res.ok || json.error) {
        throw new Error(json.error || 'Comparison failed');
      }
      toast.success('Cross-document comparison complete');
      await loadDiscrepancies(false);
      onDiscrepanciesChanged?.();
    } catch (err: any) {
      toast.error(err?.message || 'Comparison failed');
    } finally {
      setComparing(false);
    }
  };

  const openResolutionDialog = (discrepancy: OneShipDiscrepancy, action: ResolutionAction) => {
    setDialogState({ discrepancy, action });
    setResolutionNotes('');
  };

  const isReasonRequired =
    dialogState?.action === 'ACKNOWLEDGED' || dialogState?.action === 'DISMISSED';

  const handleSubmitResolution = async () => {
    if (!dialogState) return;
    const trimmed = resolutionNotes.trim();
    if (isReasonRequired && !trimmed) {
      toast.error(`A reason is required to mark a discrepancy as ${dialogState.action}.`);
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch(
        `${API_URL}/api/v1/oneship/discrepancies/${dialogState.discrepancy.id}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            reviewStatus: dialogState.action,
            resolutionNotes: trimmed,
          }),
        },
      );
      const json = await res.json();
      if (!res.ok || json.error) {
        throw new Error(json.error || 'Failed to update discrepancy');
      }
      toast.success(`Discrepancy on ${dialogState.discrepancy.fieldName} marked ${dialogState.action}`);
      setDialogState(null);
      setResolutionNotes('');
      await loadDiscrepancies(false);
      onDiscrepanciesChanged?.();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to update discrepancy');
    } finally {
      setSubmitting(false);
    }
  };

  const loadComments = useCallback(async (discrepancyId: string) => {
    setCommentsLoadingById((prev) => ({ ...prev, [discrepancyId]: true }));
    setCommentsErrorById((prev) => ({ ...prev, [discrepancyId]: null }));
    try {
      const res = await fetch(`${API_URL}/api/v1/oneship/discrepancies/${discrepancyId}/comments`);
      const json = await res.json();
      if (!res.ok || json.error) {
        throw new Error(json.error || 'Failed to load discussion comments');
      }
      const rows: OneShipDiscrepancyComment[] = Array.isArray(json.data)
        ? json.data
        : Array.isArray(json)
          ? json
          : [];
      const chronological = [...rows].sort(
        (a, b) => Date.parse(a.createdAt || '') - Date.parse(b.createdAt || ''),
      );
      setCommentsById((prev) => ({ ...prev, [discrepancyId]: chronological }));
    } catch (err: any) {
      setCommentsErrorById((prev) => ({
        ...prev,
        [discrepancyId]: err?.message || 'Failed to load discussion comments',
      }));
    } finally {
      setCommentsLoadingById((prev) => ({ ...prev, [discrepancyId]: false }));
    }
  }, []);

  const toggleDiscussion = (discrepancyId: string) => {
    const isCurrentlyOpen = openDiscussions.has(discrepancyId);
    setOpenDiscussions((prev) => {
      const next = new Set(prev);
      if (next.has(discrepancyId)) next.delete(discrepancyId);
      else next.add(discrepancyId);
      return next;
    });
    if (!isCurrentlyOpen && !commentsById[discrepancyId] && !commentsLoadingById[discrepancyId]) {
      void loadComments(discrepancyId);
    }
  };

  const handlePostComment = async (discrepancyId: string, e: React.FormEvent) => {
    e.preventDefault();
    const body = (commentDraftById[discrepancyId] || '').trim();
    if (!body) return;

    setPostingCommentById((prev) => ({ ...prev, [discrepancyId]: true }));
    try {
      const res = await fetch(`${API_URL}/api/v1/oneship/discrepancies/${discrepancyId}/comments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ body }),
      });
      const json = await res.json();
      if (!res.ok || json.error) {
        throw new Error(json.error || 'Failed to post comment');
      }
      const created: OneShipDiscrepancyComment | undefined = json.data;
      if (created && created.id) {
        setCommentsById((prev) => {
          const existing = prev[discrepancyId] || [];
          if (existing.some((c) => c.id === created.id)) return prev;
          return { ...prev, [discrepancyId]: [...existing, created] };
        });
      } else {
        await loadComments(discrepancyId);
      }
      setCommentDraftById((prev) => ({ ...prev, [discrepancyId]: '' }));
      toast.success('Comment posted');
    } catch (err: any) {
      toast.error(err?.message || 'Failed to post comment');
    } finally {
      setPostingCommentById((prev) => ({ ...prev, [discrepancyId]: false }));
    }
  };

  const openCount = discrepancies.filter((d) => d.reviewStatus === 'OPEN').length;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <span>
            {discrepancies.length} discrepanc{discrepancies.length === 1 ? 'y' : 'ies'} found
          </span>
          {openCount > 0 ? (
            <Badge variant="destructive">{openCount} Open</Badge>
          ) : (
            <Badge variant="success">All Resolved</Badge>
          )}
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => loadDiscrepancies(true)}>
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </Button>
          {canCompare && (
            <Button size="sm" onClick={handleRunCompare} disabled={comparing}>
              {comparing ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  Comparing...
                </>
              ) : (
                <>
                  <GitCompare className="h-3.5 w-3.5" />
                  Re-run Comparison
                </>
              )}
            </Button>
          )}
        </div>
      </div>

      {loading ? (
        <Card>
          <CardContent className="flex items-center justify-center gap-2 py-10 text-muted-foreground">
            <Loader2 className="h-5 w-5 animate-spin" />
            <span>Loading discrepancies...</span>
          </CardContent>
        </Card>
      ) : error ? (
        <Card>
          <CardContent className="flex items-center gap-2 py-6 text-sm text-destructive">
            <AlertTriangle className="h-4 w-4" />
            <span>{error}</span>
          </CardContent>
        </Card>
      ) : discrepancies.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center gap-2 py-10 text-center text-muted-foreground">
            <CheckCircle2 className="h-10 w-10 text-success opacity-70" />
            <p className="text-sm font-medium text-foreground">No discrepancies detected</p>
            <p className="max-w-md text-xs">
              Upload at least two documents (e.g. Commercial Invoice &amp; Packing List or Bill of Lading) and run comparison to detect cross-document mismatches.
            </p>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-3">
          {discrepancies.map((d) => {
            const docCount = Array.isArray(d.documentIds) ? d.documentIds.length : 0;
            const isActionable = d.reviewStatus === 'OPEN' || d.reviewStatus === 'ACKNOWLEDGED';
            const isDiscussionOpen = openDiscussions.has(d.id);
            const comments = commentsById[d.id];
            const commentsLoading = Boolean(commentsLoadingById[d.id]);
            const commentsError = commentsErrorById[d.id];
            const commentCount =
              comments !== undefined
                ? comments.length
                : (d.commentCount ?? d._count?.comments);
            const draft = commentDraftById[d.id] || '';
            const posting = Boolean(postingCommentById[d.id]);

            return (
              <Card key={d.id}>
                <CardHeader className="pb-2">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <ShieldAlert className="h-4 w-4 text-destructive" />
                      <CardTitle className="font-mono text-sm">{d.fieldName}</CardTitle>
                      <Badge variant={severityVariant(d.severity)}>{d.severity}</Badge>
                      <Badge variant={discrepancyStatusVariant(d.reviewStatus)}>
                        {d.reviewStatus}
                      </Badge>
                      <Badge variant="outline" className="text-xs">
                        {d.discrepancyType.replace(/_/g, ' ')}
                      </Badge>
                      {docCount > 0 && (
                        <Badge variant="muted" className="text-xs">
                          {docCount} document{docCount === 1 ? '' : 's'}
                        </Badge>
                      )}
                    </div>
                    <span className="text-xs text-muted-foreground">
                      {formatTimestamp(d.createdAt)}
                    </span>
                  </div>
                </CardHeader>
                <CardContent className="space-y-3">
                  <div className="grid gap-3 rounded-md border border-border bg-muted/30 p-3 text-sm sm:grid-cols-3">
                    <div>
                      <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                        Document A Value
                      </div>
                      <div className="mt-0.5 font-mono text-sm font-semibold">
                        {formatFieldValue(d.valueA)}
                      </div>
                    </div>
                    <div>
                      <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                        Document B Value
                      </div>
                      <div className="mt-0.5 font-mono text-sm font-semibold">
                        {formatFieldValue(d.valueB)}
                      </div>
                    </div>
                    {d.valueShipment !== null && d.valueShipment !== undefined && (
                      <div>
                        <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                          Shipment Value
                        </div>
                        <div className="mt-0.5 font-mono text-sm font-semibold">
                          {formatFieldValue(d.valueShipment)}
                        </div>
                      </div>
                    )}
                  </div>

                  {d.explanation && <p className="text-sm text-foreground">{d.explanation}</p>}

                  {d.recommendedAction && (
                    <p className="text-xs text-muted-foreground">
                      <span className="font-semibold text-foreground">Recommended action:</span>{' '}
                      {d.recommendedAction}
                    </p>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-2.5">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      {d.correctionTaskId && (
                        <>
                          <span className="text-muted-foreground">Correction Task:</span>
                          <Link
                            to={`/issues/${d.correctionTaskId}`}
                            className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
                          >
                            {d.correctionTask?.title || `Issue ${d.correctionTaskId.slice(0, 8)}`}
                            <ExternalLink className="h-3 w-3" />
                          </Link>
                          {d.correctionTask?.status && (
                            <Badge variant="outline" className="text-xs">
                              {d.correctionTask.status}
                            </Badge>
                          )}
                          {onOpenTasksTab && (
                            <Button
                              variant="ghost"
                              size="sm"
                              className="h-6 px-2 text-xs"
                              onClick={onOpenTasksTab}
                            >
                              View in Tasks
                            </Button>
                          )}
                        </>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        size="sm"
                        variant={isDiscussionOpen ? 'secondary' : 'outline'}
                        onClick={() => toggleDiscussion(d.id)}
                      >
                        <MessageSquare className="h-3.5 w-3.5" />
                        Discussion
                        {typeof commentCount === 'number' && (
                          <Badge variant="muted" className="ml-0.5 px-1.5 py-0 text-[10px]">
                            {commentCount}
                          </Badge>
                        )}
                        {isDiscussionOpen ? (
                          <ChevronUp className="h-3.5 w-3.5" />
                        ) : (
                          <ChevronDown className="h-3.5 w-3.5" />
                        )}
                      </Button>

                      {canResolve && isActionable && (
                        <>
                          {d.reviewStatus === 'OPEN' && (
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => openResolutionDialog(d, 'ACKNOWLEDGED')}
                            >
                              Acknowledge
                            </Button>
                          )}
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => openResolutionDialog(d, 'CORRECTED')}
                          >
                            <CheckCircle2 className="h-3.5 w-3.5 text-success" />
                            Mark Corrected
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => openResolutionDialog(d, 'DISMISSED')}
                          >
                            <XCircle className="h-3.5 w-3.5 text-muted-foreground" />
                            Dismiss
                          </Button>
                        </>
                      )}
                    </div>
                  </div>

                  {isDiscussionOpen && (
                    <div className="space-y-3 rounded-lg border border-border bg-muted/20 p-3">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                          <MessageSquare className="h-3.5 w-3.5 text-primary" />
                          Discrepancy Discussion
                        </div>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="h-6 px-2 text-xs"
                          disabled={commentsLoading}
                          onClick={() => loadComments(d.id)}
                        >
                          <RefreshCw
                            className={`h-3 w-3 ${commentsLoading ? 'animate-spin' : ''}`}
                          />
                          Refresh
                        </Button>
                      </div>

                      {commentsLoading && !comments ? (
                        <div className="flex items-center justify-center gap-2 py-4 text-xs text-muted-foreground">
                          <Loader2 className="h-4 w-4 animate-spin" />
                          <span>Loading discussion...</span>
                        </div>
                      ) : commentsError ? (
                        <div className="flex items-center gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                          <span>{commentsError}</span>
                        </div>
                      ) : !comments || comments.length === 0 ? (
                        <p className="py-2 text-center text-xs text-muted-foreground">
                          No comments yet. Start the discussion below.
                        </p>
                      ) : (
                        <div className="space-y-2">
                          {comments.map((c) => (
                            <div
                              key={c.id}
                              className="rounded-md border border-border bg-card px-3 py-2 text-sm"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                                <div className="flex items-center gap-2">
                                  <span className="font-semibold text-foreground">
                                    {c.authorName || c.authorEmail || 'Team Member'}
                                  </span>
                                  {c.authorRole && (
                                    <Badge variant="outline" className="px-1.5 py-0 text-[10px]">
                                      {c.authorRole.replace(/_/g, ' ')}
                                    </Badge>
                                  )}
                                </div>
                                <span className="text-muted-foreground">
                                  {formatTimestamp(c.createdAt)}
                                </span>
                              </div>
                              <p className="mt-1 whitespace-pre-wrap text-sm text-foreground">
                                {c.body}
                              </p>
                            </div>
                          ))}
                        </div>
                      )}

                      <form
                        onSubmit={(e) => handlePostComment(d.id, e)}
                        className="flex items-center gap-2 pt-1"
                      >
                        <Input
                          value={draft}
                          onChange={(e) =>
                            setCommentDraftById((prev) => ({
                              ...prev,
                              [d.id]: e.target.value,
                            }))
                          }
                          placeholder="Write a reply on this discrepancy..."
                          disabled={posting}
                          className="h-9 text-sm"
                        />
                        <Button
                          type="submit"
                          size="sm"
                          disabled={posting || !draft.trim()}
                          className="shrink-0"
                        >
                          {posting ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Send className="h-3.5 w-3.5" />
                          )}
                          Post
                        </Button>
                      </form>
                    </div>
                  )}
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      {/* Reason Prompt Dialog */}
      <Dialog
        open={Boolean(dialogState)}
        onOpenChange={(open) => {
          if (!open) {
            setDialogState(null);
            setResolutionNotes('');
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {dialogState?.action === 'ACKNOWLEDGED'
                ? 'Acknowledge Discrepancy'
                : dialogState?.action === 'DISMISSED'
                  ? 'Dismiss Discrepancy'
                  : 'Mark Discrepancy Corrected'}
            </DialogTitle>
            <DialogDescription>
              Field:{' '}
              <span className="font-mono font-medium text-foreground">
                {dialogState?.discrepancy.fieldName}
              </span>
              .{' '}
              {isReasonRequired
                ? 'A reason is required and will be recorded in the audit log and shared shipment timeline.'
                : 'Optionally include notes describing how this discrepancy was corrected.'}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2 py-2">
            <Label htmlFor="oneship-resolution-notes">
              Resolution Reason {isReasonRequired ? '*' : '(optional)'}
            </Label>
            <Input
              id="oneship-resolution-notes"
              placeholder={
                dialogState?.action === 'DISMISSED'
                  ? 'e.g., Minor rounding variance accepted by customs broker'
                  : 'e.g., Shipper notified to issue revised Commercial Invoice'
              }
              value={resolutionNotes}
              onChange={(e) => setResolutionNotes(e.target.value)}
            />
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                setDialogState(null);
                setResolutionNotes('');
              }}
            >
              Cancel
            </Button>
            <Button
              onClick={handleSubmitResolution}
              disabled={submitting || (isReasonRequired && !resolutionNotes.trim())}
            >
              {submitting ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Saving...
                </>
              ) : (
                'Confirm'
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
