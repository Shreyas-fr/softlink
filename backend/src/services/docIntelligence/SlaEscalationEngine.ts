/**
 * SlaEscalationEngine — pure, deterministic SLA & escalation assessment for OneShip.
 *
 * Computes per-discrepancy and per-task deadlines, overdue state, average
 * resolution time, SLA compliance percentage, and escalation flags.
 * Contains zero I/O.
 */

export type SlaSeverity = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';

export interface SlaThresholdsHours {
  CRITICAL: number;
  HIGH: number;
  MEDIUM: number;
  LOW: number;
}

export interface SlaDiscrepancyInput {
  id: string;
  fieldName: string;
  severity: string;
  reviewStatus: string;
  createdAt: Date | string;
  resolvedAt?: Date | string | null;
}

export interface SlaTaskInput {
  id: string;
  title: string;
  priority?: string | null;
  status: string;
  assigneeName?: string | null;
  createdAt: Date | string;
  resolvedAt?: Date | string | null;
}

export interface AssessShipmentSlaInput {
  discrepancies: SlaDiscrepancyInput[];
  tasks: SlaTaskInput[];
  now?: Date;
  slaThresholdsHours?: Partial<SlaThresholdsHours>;
}

export interface DiscrepancySlaStatus {
  id: string;
  fieldName: string;
  severity: SlaSeverity;
  reviewStatus: string;
  slaHours: number;
  createdAt: string;
  deadline: string;
  resolvedAt: string | null;
  isResolved: boolean;
  isOverdue: boolean;
  metSla: boolean;
  hoursRemaining: number;
  hoursOverdue: number;
  resolutionMinutes: number | null;
}

export interface TaskSlaStatus {
  id: string;
  title: string;
  priority: SlaSeverity;
  status: string;
  assigneeName: string | null;
  slaHours: number;
  createdAt: string;
  deadline: string;
  resolvedAt: string | null;
  isResolved: boolean;
  isOverdue: boolean;
  metSla: boolean;
  hoursRemaining: number;
  hoursOverdue: number;
  resolutionMinutes: number | null;
}

export interface ShipmentSlaAssessment {
  evaluatedAt: string;
  slaThresholdsHours: SlaThresholdsHours;
  overdueCount: number;
  overdueDiscrepancyCount: number;
  overdueTaskCount: number;
  totalTrackedItems: number;
  avgResolutionMinutes: number | null;
  slaCompliancePercent: number;
  escalationRequired: boolean;
  discrepancies: DiscrepancySlaStatus[];
  tasks: TaskSlaStatus[];
}

function parsePositiveHours(envValue: string | undefined, fallback: number): number {
  if (envValue !== undefined && envValue.trim() !== '') {
    const parsed = Number(envValue);
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }
  }
  return fallback;
}

export function getSlaHoursBySeverity(): SlaThresholdsHours {
  return {
    CRITICAL: parsePositiveHours(process.env.ONESHIP_SLA_CRITICAL_HOURS, 4),
    HIGH: parsePositiveHours(process.env.ONESHIP_SLA_HIGH_HOURS, 24),
    MEDIUM: parsePositiveHours(process.env.ONESHIP_SLA_MEDIUM_HOURS, 48),
    LOW: parsePositiveHours(process.env.ONESHIP_SLA_LOW_HOURS, 72),
  };
}

function normalizeSeverity(raw?: string | null): SlaSeverity {
  const upper = (raw || '').trim().toUpperCase();
  if (upper === 'CRITICAL' || upper === 'URGENT') return 'CRITICAL';
  if (upper === 'HIGH') return 'HIGH';
  if (upper === 'LOW') return 'LOW';
  return 'MEDIUM';
}

function toDate(value: Date | string): Date {
  return value instanceof Date ? value : new Date(value);
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function assessShipmentSla(input: AssessShipmentSlaInput): ShipmentSlaAssessment {
  const now = input.now ?? new Date();
  const nowMs = now.getTime();
  const defaults = getSlaHoursBySeverity();
  const thresholds: SlaThresholdsHours = {
    CRITICAL: input.slaThresholdsHours?.CRITICAL ?? defaults.CRITICAL,
    HIGH: input.slaThresholdsHours?.HIGH ?? defaults.HIGH,
    MEDIUM: input.slaThresholdsHours?.MEDIUM ?? defaults.MEDIUM,
    LOW: input.slaThresholdsHours?.LOW ?? defaults.LOW,
  };

  const resolutionMinutesList: number[] = [];
  let compliantCount = 0;

  const discrepancySlas: DiscrepancySlaStatus[] = input.discrepancies.map((d) => {
    const severity = normalizeSeverity(d.severity);
    const slaHours = thresholds[severity];
    const createdAtDate = toDate(d.createdAt);
    const deadlineDate = new Date(createdAtDate.getTime() + slaHours * 3600_000);
    const resolvedAtDate = d.resolvedAt ? toDate(d.resolvedAt) : null;
    const isResolved = d.reviewStatus === 'CORRECTED' || d.reviewStatus === 'DISMISSED';

    let isOverdue = false;
    let hoursRemaining = 0;
    let hoursOverdue = 0;
    let resolutionMinutes: number | null = null;
    let metSla = true;

    if (isResolved) {
      if (resolvedAtDate) {
        resolutionMinutes = Math.max(
          0,
          Math.round((resolvedAtDate.getTime() - createdAtDate.getTime()) / 60_000),
        );
        resolutionMinutesList.push(resolutionMinutes);
        metSla = resolvedAtDate.getTime() <= deadlineDate.getTime();
      }
    } else {
      const diffHours = (deadlineDate.getTime() - nowMs) / 3600_000;
      if (diffHours < 0) {
        isOverdue = true;
        hoursOverdue = round2(Math.abs(diffHours));
        metSla = false;
      } else {
        hoursRemaining = round2(diffHours);
        metSla = true;
      }
    }

    if (metSla) {
      compliantCount += 1;
    }

    return {
      id: d.id,
      fieldName: d.fieldName,
      severity,
      reviewStatus: d.reviewStatus,
      slaHours,
      createdAt: createdAtDate.toISOString(),
      deadline: deadlineDate.toISOString(),
      resolvedAt: resolvedAtDate ? resolvedAtDate.toISOString() : null,
      isResolved,
      isOverdue,
      metSla,
      hoursRemaining,
      hoursOverdue,
      resolutionMinutes,
    };
  });

  const taskSlas: TaskSlaStatus[] = input.tasks.map((t) => {
    const priority = normalizeSeverity(t.priority);
    const slaHours = thresholds[priority];
    const createdAtDate = toDate(t.createdAt);
    const deadlineDate = new Date(createdAtDate.getTime() + slaHours * 3600_000);
    const resolvedAtDate = t.resolvedAt ? toDate(t.resolvedAt) : null;
    const isResolved = t.status === 'resolved' || t.status === 'closed';

    let isOverdue = false;
    let hoursRemaining = 0;
    let hoursOverdue = 0;
    let resolutionMinutes: number | null = null;
    let metSla = true;

    if (isResolved) {
      if (resolvedAtDate) {
        resolutionMinutes = Math.max(
          0,
          Math.round((resolvedAtDate.getTime() - createdAtDate.getTime()) / 60_000),
        );
        resolutionMinutesList.push(resolutionMinutes);
        metSla = resolvedAtDate.getTime() <= deadlineDate.getTime();
      }
    } else {
      const diffHours = (deadlineDate.getTime() - nowMs) / 3600_000;
      if (diffHours < 0) {
        isOverdue = true;
        hoursOverdue = round2(Math.abs(diffHours));
        metSla = false;
      } else {
        hoursRemaining = round2(diffHours);
        metSla = true;
      }
    }

    if (metSla) {
      compliantCount += 1;
    }

    return {
      id: t.id,
      title: t.title,
      priority,
      status: t.status,
      assigneeName: t.assigneeName ?? null,
      slaHours,
      createdAt: createdAtDate.toISOString(),
      deadline: deadlineDate.toISOString(),
      resolvedAt: resolvedAtDate ? resolvedAtDate.toISOString() : null,
      isResolved,
      isOverdue,
      metSla,
      hoursRemaining,
      hoursOverdue,
      resolutionMinutes,
    };
  });

  const overdueDiscrepancyCount = discrepancySlas.filter((d) => d.isOverdue).length;
  const overdueTaskCount = taskSlas.filter((t) => t.isOverdue).length;
  const overdueCount = overdueDiscrepancyCount + overdueTaskCount;
  const totalTrackedItems = discrepancySlas.length + taskSlas.length;

  const avgResolutionMinutes =
    resolutionMinutesList.length > 0
      ? Math.round(
          resolutionMinutesList.reduce((sum, mins) => sum + mins, 0) / resolutionMinutesList.length,
        )
      : null;

  const slaCompliancePercent =
    totalTrackedItems === 0 ? 100 : Math.round((compliantCount / totalTrackedItems) * 100);

  return {
    evaluatedAt: now.toISOString(),
    slaThresholdsHours: thresholds,
    overdueCount,
    overdueDiscrepancyCount,
    overdueTaskCount,
    totalTrackedItems,
    avgResolutionMinutes,
    slaCompliancePercent,
    escalationRequired: overdueCount > 0,
    discrepancies: discrepancySlas,
    tasks: taskSlas,
  };
}
