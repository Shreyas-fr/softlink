import React from 'react';
import { cn } from '@/lib/utils';

interface OneShipMarkProps {
  collapsed?: boolean;
  className?: string;
}

/**
 * Minimal geometric OneShip logistics/network brand mark.
 * Interlocking corridor nodes + shipment container geometry in #4F8CFF and #35C6B0.
 */
export function OneShipMark({ collapsed = false, className }: OneShipMarkProps) {
  return (
    <div className={cn('flex items-center gap-2.5 select-none', className)}>
      <div className="relative flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-primary/30 bg-gradient-to-br from-primary/20 via-primary/10 to-accent/15 shadow-sm">
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
          aria-hidden="true"
        >
          <path
            d="M4 8.5L12 4L20 8.5V15.5L12 20L4 15.5V8.5Z"
            stroke="#4F8CFF"
            strokeWidth="1.75"
            strokeLinejoin="round"
          />
          <path
            d="M4 8.5L12 13L20 8.5"
            stroke="#35C6B0"
            strokeWidth="1.75"
            strokeLinejoin="round"
          />
          <path d="M12 13V20" stroke="#4F8CFF" strokeWidth="1.75" strokeLinecap="round" />
          <circle cx="12" cy="4" r="1.8" fill="#35C6B0" />
          <circle cx="4" cy="15.5" r="1.5" fill="#4F8CFF" />
          <circle cx="20" cy="15.5" r="1.5" fill="#4F8CFF" />
        </svg>
      </div>
      {!collapsed && (
        <div className="flex min-w-0 flex-col">
          <div className="flex items-center gap-1.5">
            <span className="text-[15px] font-semibold tracking-tight text-foreground">
              OneShip
            </span>
            <span className="rounded border border-border bg-elevated px-1.5 py-0.5 text-[9px] font-medium uppercase tracking-wider text-muted-foreground">
              OS
            </span>
          </div>
          <span className="truncate text-[10px] tracking-wide text-muted-foreground">
            Logistics Intelligence
          </span>
        </div>
      )}
    </div>
  );
}
