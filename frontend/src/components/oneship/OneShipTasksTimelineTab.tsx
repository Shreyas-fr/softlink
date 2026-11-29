import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  ClipboardList,
  Clock,
  ExternalLink,
  Loader2,
  RefreshCw,
} from 'lucide-react';
import { toast } from 'sonner';

import { API_URL } from '../../api';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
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
  OneShipCorrectionTask,
  OneShipTimelineEvent,
  formatTimestamp,
} from './types';

interface OneShipTasksTimelineTabProps {
  shipmentId: string;
  refreshKey?: number;
  canResolve?: boolean;
  onTaskUpdated?: () => void;
}

function taskStatusVariant(status?: string | null): BadgeTone {
  switch (status?.toLowerCase()) {
    case 'resolved':
    case 'closed':
      return 'success';
    case 'in_progress':
      return 'info';
    case 'open':
      return 'warning';
    default:
      return 'muted';
  }
}

function taskPriorityVariant(priority?: string | null): BadgeTone {
  switch (priority?.toLowerCase()) {
    case 'critical':
    case 'high':
      return 'destructive';
    case 'medium':
      return 'warning';
    case 'low':
      return 'info';
    default:
      return 'muted';
  }
}

function isSimulatedTransporterEvent(ev: OneShipTimelineEvent): boolean {
  if (ev.eventType?.startsWith('oneship.webhook.')) return true;
  if (ev.source?.toLowerCase().includes('simulated')) return true;
  if (ev.rawPayload && ev.rawPayload.simulated === true) return true;
  return false;
}

export function OneShipTasksTimelineTab({
  shipmentId,
  refreshKey = 0,
  canResolve = false,
  onTaskUpdated,
}: OneShipTasksTimelineTabProps) {
  const [tasks, setTasks] = useState<OneShipCorrectionTask[]>([]);
  const [events, setEvents] = useState<OneShipTimelineEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [resolvingTaskId, setResolvingTaskId] = useState<string | null>(null);

  const loadData = useCallback(
    async (showSpinner = false) => {
      if (showSpinner) setLoading(true);
      try {
        const [tasksRes, timelineRes] = await Promise.all([
          fetch(`${API_URL}/api/v1/oneship/shipments/${shipmentId}/tasks`),
          fetch(`${API_URL}/api/v1/oneship/shipments/${shipmentId}/timeline`),
        ]);
        const [tasksJson, timelineJson] = await Promise.all([
          tasksRes.json(),
          timelineRes.json(),
        ]);

        if (!tasksRes.ok || tasksJson.error) {
          throw new Error(tasksJson.error || 'Failed to load tasks');
        }
        if (!timelineRes.ok || timelineJson.error) {
          throw new Error(timelineJson.error || 'Failed to load timeline');
        }

        setTasks(tasksJson.data || []);
        setEvents(timelineJson.data || []);
        setError(null);
      } catch (err: any) {
        setError(err?.message || 'Failed to load tasks and timeline');
      } finally {
        if (showSpinner) setLoading(false);
      }
    },
    [shipmentId],
  );

  useEffect(() => {
    loadData(true);
  }, [loadData, refreshKey]);

  const handleMarkResolved = async (taskId: string) => {
    setResolvingTaskId(taskId);
    try {
      const res = await fetch(`${API_URL}/api/v1/oneship/tasks/${taskId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          status: 'resolved',
          resolution: 'Marked resolved in OneShip Hub',
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.error) {
        throw new Error(json.error || 'Failed to resolve task');
      }
      toast.success('Task marked resolved');
      await loadData(false);
      onTaskUpdated?.();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to resolve task');
    } finally {
      setResolvingTaskId(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-end">
        <Button variant="outline" size="sm" onClick={() => loadData(true)}>
          <RefreshCw className="h-3.5 w-3.5" />
          Refresh
        </Button>
      </div>

      {loading ? (
        <Card>
          <CardContent className="flex items-center justify-center gap-2 py-10 text-muted-foreground">
            <Loader2 className="h-5 w-5 animate-spin" />
            <span>Loading tasks and timeline...</span>
          </CardContent>
        </Card>
      ) : error ? (
        <Card>
          <CardContent className="flex items-center gap-2 py-6 text-sm text-destructive">
            <AlertTriangle className="h-4 w-4" />
            <span>{error}</span>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-4">
          {/* Correction Tasks */}
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2 text-base">
                <ClipboardList className="h-4 w-4 text-primary" />
                Correction Tasks ({tasks.length})
              </CardTitle>
            </CardHeader>
            <CardContent>
              {tasks.length === 0 ? (
                <div className="flex flex-col items-center gap-1.5 py-8 text-center text-muted-foreground">
                  <CheckCircle2 className="h-8 w-8 opacity-40" />
                  <p className="text-sm">No correction tasks for this shipment.</p>
                </div>
              ) : (
                <div className="overflow-x-auto rounded-md border border-border">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Task</TableHead>
                        <TableHead className="w-[110px]">Status</TableHead>
                        <TableHead className="w-[110px]">Priority</TableHead>
                        <TableHead className="w-[150px]">Assignee</TableHead>
                        <TableHead>Resolution Notes</TableHead>
                        {canResolve && <TableHead className="w-[140px] text-right">Action</TableHead>}
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {tasks.map((task) => {
                        const statusLower = task.status?.toLowerCase();
                        const canMarkResolved =
                          canResolve && (statusLower === 'open' || statusLower === 'in_progress');
                        return (
                          <TableRow key={task.id}>
                            <TableCell>
                              <Link
                                to={`/issues/${task.id}`}
                                className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
                              >
                                {task.title}
                                <ExternalLink className="h-3 w-3 shrink-0" />
                              </Link>
                              {task.createdAt && (
                                <div className="text-xs text-muted-foreground">
                                  Created {formatTimestamp(task.createdAt)}
                                </div>
                              )}
                            </TableCell>
                            <TableCell>
                              <Badge variant={taskStatusVariant(task.status)}>
                                {task.status.replace(/_/g, ' ')}
                              </Badge>
                            </TableCell>
                            <TableCell>
                              <Badge variant={taskPriorityVariant(task.priority)}>
                                {task.priority}
                              </Badge>
                            </TableCell>
                            <TableCell className="text-sm">
                              {task.assigneeName || <span className="text-muted-foreground">Unassigned</span>}
                            </TableCell>
                            <TableCell className="max-w-xs text-xs text-muted-foreground">
                              {task.resolution || '—'}
                            </TableCell>
                            {canResolve && (
                              <TableCell className="text-right">
                                {canMarkResolved ? (
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    disabled={resolvingTaskId === task.id}
                                    onClick={() => handleMarkResolved(task.id)}
                                  >
                                    {resolvingTaskId === task.id ? (
                                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                    ) : (
                                      <CheckCircle2 className="h-3.5 w-3.5 text-success" />
                                    )}
                                    Mark Resolved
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

          {/* Shared Timeline */}
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2 text-base">
                <Activity className="h-4 w-4 text-primary" />
                Shared Shipment Timeline ({events.length})
              </CardTitle>
            </CardHeader>
            <CardContent>
              {events.length === 0 ? (
                <div className="flex flex-col items-center gap-1.5 py-8 text-center text-muted-foreground">
                  <Clock className="h-8 w-8 opacity-40" />
                  <p className="text-sm">No timeline events recorded yet.</p>
                </div>
              ) : (
                <div className="space-y-3">
                  {events.map((ev) => {
                    const simulated = isSimulatedTransporterEvent(ev);
                    return (
                      <div
                        key={ev.id}
                        className="flex flex-wrap items-start justify-between gap-2 rounded-md border border-border bg-card/50 px-3.5 py-2.5"
                      >
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <Badge variant="outline" className="font-mono text-xs">
                              {ev.eventType}
                            </Badge>
                            {simulated ? (
                              <Badge variant="info" className="text-xs">
                                Simulated transporter system
                              </Badge>
                            ) : (
                              ev.source && (
                                <Badge variant="muted" className="text-xs">
                                  {ev.source}
                                </Badge>
                              )
                            )}
                          </div>
                          <p className="text-sm text-foreground">
                            {ev.description || ev.eventType}
                          </p>
                        </div>
                        <span className="flex items-center gap-1 text-xs text-muted-foreground">
                          <Clock className="h-3 w-3" />
                          {formatTimestamp(ev.eventTime || ev.createdAt)}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  );
}
