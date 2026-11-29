import React, { useState } from 'react';
import {
  AlertTriangle,
  Bot,
  ChevronDown,
  ChevronUp,
  FileText,
  Loader2,
  Lock,
  Send,
  Sparkles,
} from 'lucide-react';
import { toast } from 'sonner';

import { API_URL } from '../../api';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import {
  OneShipAssistantCitation,
  OneShipAssistantResponse,
  formatDocumentType,
  formatTimestamp,
} from './types';

interface OneShipAssistantTabProps {
  shipmentId: string;
}

const QUICK_QUESTIONS = [
  'Why is this shipment blocked?',
  'What discrepancies remain?',
  'Which documents are awaiting approval?',
  'What changed between packing list versions?',
] as const;

interface AssistantExchange {
  id: string;
  question: string;
  answer: string;
  uncertain: boolean;
  citations: OneShipAssistantCitation[];
  model?: string | null;
  durationMs?: number | null;
  answeredAt: string;
}

export function OneShipAssistantTab({ shipmentId }: OneShipAssistantTabProps) {
  const [question, setQuestion] = useState('');
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [exchanges, setExchanges] = useState<AssistantExchange[]>([]);
  const [expandedCitations, setExpandedCitations] = useState<Set<string>>(new Set());

  const runQuery = async (rawQuestion: string) => {
    const trimmed = rawQuestion.trim();
    if (!trimmed) {
      toast.error('Please enter a question to ask the assistant.');
      return;
    }

    setAsking(true);
    setError(null);
    try {
      const res = await fetch(
        `${API_URL}/api/v1/oneship/shipments/${shipmentId}/assistant/query`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ question: trimmed }),
        },
      );
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.error) {
        throw new Error(json.error || 'Failed to query shipment assistant');
      }

      const payload = (json.data ?? json) as OneShipAssistantResponse;
      const citations = Array.isArray(payload.citations)
        ? payload.citations
        : Array.isArray(payload.sources)
          ? payload.sources
          : [];

      const exchange: AssistantExchange = {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        question: trimmed,
        answer: payload.answer || 'No answer returned.',
        uncertain: Boolean(payload.uncertain),
        citations,
        model: payload.model ?? null,
        durationMs: payload.durationMs ?? null,
        answeredAt: payload.answeredAt || new Date().toISOString(),
      };

      setExchanges((prev) => [exchange, ...prev]);
      setQuestion('');
    } catch (err: any) {
      const msg = err?.message || 'Failed to query shipment assistant';
      setError(msg);
      toast.error(msg);
    } finally {
      setAsking(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void runQuery(question);
  };

  const handleChipClick = (chipQuestion: string) => {
    setQuestion(chipQuestion);
    void runQuery(chipQuestion);
  };

  const toggleCitation = (citationKey: string) => {
    setExpandedCitations((prev) => {
      const next = new Set(prev);
      if (next.has(citationKey)) next.delete(citationKey);
      else next.add(citationKey);
      return next;
    });
  };

  return (
    <div className="space-y-4">
      {/* Read-only Grounded Disclaimer Banner */}
      <div
        role="note"
        className="flex items-start gap-2.5 rounded-lg border border-info/30 bg-info/10 px-3.5 py-2.5 text-xs text-foreground"
      >
        <Lock className="mt-0.5 h-4 w-4 shrink-0 text-info" />
        <p className="leading-relaxed">
          Read-only assistant grounded strictly in authorised shipment records. Cannot approve
          documents, resolve discrepancies, or alter readiness.
        </p>
      </div>

      {/* Query Composer Card */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-base">
            <Bot className="h-4 w-4 text-primary" />
            Ask OneShip Shipment Assistant
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          {/* Quick-question Chips */}
          <div className="space-y-1.5">
            <span className="text-xs font-medium text-muted-foreground">Quick questions</span>
            <div className="flex flex-wrap gap-2">
              {QUICK_QUESTIONS.map((chip) => (
                <Button
                  key={chip}
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={asking}
                  onClick={() => handleChipClick(chip)}
                  className="h-auto whitespace-normal py-1.5 text-left text-xs"
                >
                  <Sparkles className="h-3 w-3 shrink-0 text-primary" />
                  {chip}
                </Button>
              ))}
            </div>
          </div>

          {/* Free-text Input + Ask Button */}
          <form onSubmit={handleSubmit} className="flex flex-col gap-2 sm:flex-row">
            <Input
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              disabled={asking}
              placeholder="Ask about readiness blockers, open discrepancies, document approvals, or version changes..."
              aria-label="Ask a question about this shipment"
              className="flex-1"
            />
            <Button type="submit" disabled={asking || !question.trim()} className="gap-1.5 sm:w-auto">
              {asking ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Asking...
                </>
              ) : (
                <>
                  <Send className="h-4 w-4" />
                  Ask
                </>
              )}
            </Button>
          </form>

          {error && (
            <div className="flex items-center gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              <span>{error}</span>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Empty State or Grounded Answers */}
      {exchanges.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center gap-2 py-10 text-center text-muted-foreground">
            <Bot className="h-10 w-10 opacity-40" />
            <p className="text-sm font-medium text-foreground">No questions asked yet</p>
            <p className="max-w-md text-xs">
              Select a quick question above or type your own to inspect authorised shipment
              documents, discrepancies, and readiness status with source citations.
            </p>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-4">
          {exchanges.map((entry) => (
            <Card key={entry.id}>
              <CardHeader className="pb-2.5">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="space-y-1">
                    <div className="text-xs font-medium text-muted-foreground">Question</div>
                    <CardTitle className="text-sm font-semibold text-foreground">
                      {entry.question}
                    </CardTitle>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {entry.uncertain && (
                      <Badge variant="warning" className="gap-1">
                        <AlertTriangle className="h-3 w-3" />
                        Uncertain
                      </Badge>
                    )}
                    <Badge variant="secondary" className="text-[11px]">
                      Read-only
                    </Badge>
                    <span className="text-[11px] text-muted-foreground">
                      {formatTimestamp(entry.answeredAt)}
                    </span>
                  </div>
                </div>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="rounded-md border border-border bg-muted/20 p-3.5 text-sm leading-relaxed text-foreground whitespace-pre-wrap">
                  {entry.answer}
                </div>

                {/* Source Citations */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                      <FileText className="h-3.5 w-3.5 text-primary" />
                      Source Citations ({entry.citations.length})
                    </span>
                    {(entry.model || typeof entry.durationMs === 'number') && (
                      <span className="text-[11px] text-muted-foreground">
                        {entry.model ? `Model: ${entry.model}` : ''}
                        {entry.model && typeof entry.durationMs === 'number' ? ' · ' : ''}
                        {typeof entry.durationMs === 'number'
                          ? `${(entry.durationMs / 1000).toFixed(2)}s`
                          : ''}
                      </span>
                    )}
                  </div>

                  {entry.citations.length === 0 ? (
                    <p className="text-xs text-muted-foreground">
                      No document source citations attached to this response.
                    </p>
                  ) : (
                    <div className="space-y-2">
                      {entry.citations.map((citation, idx) => {
                        const citationKey = `${entry.id}-${citation.id || citation.documentVersionId || idx}`;
                        const isExpanded = expandedCitations.has(citationKey);
                        const page = citation.page ?? citation.sourcePage;
                        const snippet = citation.snippet ?? citation.sourceSnippet;

                        return (
                          <button
                            key={citationKey}
                            type="button"
                            onClick={() => toggleCitation(citationKey)}
                            className="w-full rounded-md border border-border bg-card/60 p-2.5 text-left transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                                {citation.documentType && (
                                  <Badge variant="outline" className="text-[11px]">
                                    {formatDocumentType(citation.documentType)}
                                  </Badge>
                                )}
                                <span className="font-medium text-foreground">
                                  {citation.fileName || 'Authorised Shipment Record'}
                                </span>
                                {citation.version != null && (
                                  <Badge variant="secondary" className="font-mono text-[11px]">
                                    v{citation.version}
                                  </Badge>
                                )}
                                {page != null && (
                                  <Badge variant="muted" className="font-mono text-[11px]">
                                    p.{page}
                                  </Badge>
                                )}
                              </div>
                              {snippet && (
                                <span className="text-muted-foreground">
                                  {isExpanded ? (
                                    <ChevronUp className="h-3.5 w-3.5" />
                                  ) : (
                                    <ChevronDown className="h-3.5 w-3.5" />
                                  )}
                                </span>
                              )}
                            </div>
                            {snippet && (
                              <blockquote
                                className={`mt-2 border-l-2 border-primary/40 bg-muted/30 px-2.5 py-1.5 font-mono text-xs text-muted-foreground ${
                                  isExpanded ? 'whitespace-pre-wrap' : 'line-clamp-2'
                                }`}
                              >
                                “{snippet}”
                              </blockquote>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
