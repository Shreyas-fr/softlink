import React from 'react';
import { type LucideIcon } from 'lucide-react';
import { cn } from '@/lib/utils';

export function PageHeader({
  title,
  subtitle,
  eyebrow,
  actions,
  className,
}: {
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  eyebrow?: React.ReactNode;
  actions?: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'flex flex-col gap-3 border-b border-border/70 pb-5 sm:flex-row sm:items-end sm:justify-between',
        className,
      )}
    >
      <div className="min-w-0 space-y-1">
        {eyebrow && (
          <div className="flex items-center gap-2 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
            {eyebrow}
          </div>
        )}
        <h1 className="text-[26px] font-semibold leading-tight tracking-tight text-foreground sm:text-[28px]">
          {title}
        </h1>
        {subtitle && (
          <p className="text-[13px] leading-relaxed text-muted-foreground">{subtitle}</p>
        )}
      </div>
      {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function KpiMetricTile({
  label,
  value,
  sublabel,
  icon: Icon,
  tone = 'neutral',
  onClick,
}: {
  label: string;
  value: React.ReactNode;
  sublabel?: string;
  icon?: LucideIcon;
  tone?: 'neutral' | 'primary' | 'success' | 'warning' | 'critical';
  onClick?: () => void;
}) {
  const dotClass =
    tone === 'critical'
      ? 'bg-destructive'
      : tone === 'warning'
        ? 'bg-warning'
        : tone === 'success'
          ? 'bg-success'
          : tone === 'primary'
            ? 'bg-primary'
            : 'bg-muted-foreground/50';

  const valueClass =
    tone === 'critical'
      ? 'text-destructive'
      : tone === 'warning'
        ? 'text-warning'
        : 'text-foreground';

  const Wrapper = onClick ? 'button' : 'div';
  return (
    <Wrapper
      {...(onClick ? { type: 'button', onClick } : {})}
      className={cn(
        'group flex flex-col justify-between rounded-lg border border-border bg-card p-4 text-left transition-colors',
        onClick && 'cursor-pointer hover:border-primary/40 hover:bg-elevated/60',
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className={cn('h-1.5 w-1.5 rounded-full', dotClass)} />
          <span className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
            {label}
          </span>
        </div>
        {Icon && (
          <Icon className="h-3.5 w-3.5 text-muted-foreground/70 transition-colors group-hover:text-foreground" />
        )}
      </div>
      <div className="mt-3 flex items-baseline justify-between gap-2">
        <span className={cn('text-[28px] font-semibold leading-none tracking-tight tabular-nums-strict', valueClass)}>
          {value}
        </span>
      </div>
      {sublabel && (
        <span className="mt-2 truncate text-[11px] text-muted-foreground">{sublabel}</span>
      )}
    </Wrapper>
  );
}

export function SectionPanel({
  title,
  description,
  icon: Icon,
  actions,
  children,
  className,
  contentClassName,
}: {
  title: React.ReactNode;
  description?: React.ReactNode;
  icon?: LucideIcon;
  actions?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  contentClassName?: string;
}) {
  return (
    <section
      className={cn(
        'overflow-hidden rounded-lg border border-border bg-card',
        className,
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 px-4 py-3">
        <div className="flex min-w-0 items-center gap-2">
          {Icon && <Icon className="h-4 w-4 shrink-0 text-primary" />}
          <div className="min-w-0">
            <h2 className="text-[14px] font-semibold tracking-tight text-foreground">{title}</h2>
            {description && (
              <p className="text-[12px] text-muted-foreground">{description}</p>
            )}
          </div>
        </div>
        {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
      </div>
      <div className={cn('p-4', contentClassName)}>{children}</div>
    </section>
  );
}

export function EmptyStatePanel({
  icon: Icon,
  title,
  description,
  action,
}: {
  icon: LucideIcon;
  title: string;
  description: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center rounded-lg border border-dashed border-border bg-elevated/30 px-6 py-10 text-center">
      <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-lg border border-border bg-card text-muted-foreground">
        <Icon className="h-5 w-5" />
      </div>
      <p className="text-[13px] font-semibold text-foreground">{title}</p>
      <p className="mt-1 max-w-md text-[12px] leading-relaxed text-muted-foreground">
        {description}
      </p>
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function SkeletonRows({ count = 4 }: { count?: number }) {
  return (
    <div className="space-y-2.5" aria-busy="true" aria-label="Loading">
      {Array.from({ length: count }).map((_, i) => (
        <div
          key={i}
          className="h-11 w-full animate-pulse rounded-md border border-border/50 bg-elevated/60"
        />
      ))}
    </div>
  );
}
