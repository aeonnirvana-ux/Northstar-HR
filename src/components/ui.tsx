import React, { useEffect } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { X, CheckCircle2, AlertCircle, Info } from 'lucide-react';
import type { ToastMessage } from '../types/hris';
import { formatEnumLabel } from '../lib/api';

type Tone = 'emerald' | 'amber' | 'red' | 'blue' | 'slate';

const STATUS_TONE_MAP: Record<string, Tone> = {
  ACTIVE: 'emerald',
  VERIFIED: 'emerald',
  APPROVED: 'emerald',
  PAID: 'emerald',
  PRESENT: 'emerald',
  FINALIZED: 'emerald',
  COMPLETED: 'emerald',
  EXCELLENT: 'emerald',
  GOOD: 'emerald',
  ACCEPTED: 'emerald',
  CONVERTED_TO_EMPLOYEE: 'emerald',
  PENNY_DROP_VERIFIED: 'emerald',

  PENDING: 'amber',
  PENDING_APPROVAL: 'amber',
  QUEUED: 'amber',
  UNVERIFIED: 'amber',
  ON_NOTICE: 'amber',
  LATE: 'amber',
  HALF_DAY: 'amber',
  DRAFT: 'amber',
  IN_PROGRESS: 'amber',
  FAIR: 'amber',
  MAINTENANCE: 'amber',

  EXITED: 'red',
  REJECTED: 'red',
  DECLINED: 'red',
  ABSENT: 'red',
  REVOKED: 'red',
  NEEDS_REPAIR: 'red',
  TERMINATION: 'red',
  FAILED: 'red',
  REVERSED: 'red',

  PROCESSED: 'blue',
  PROCESSING: 'blue',
  RUNNING: 'blue',
  SUBMITTED: 'blue',
  SENT: 'blue',
  ASSIGNED: 'blue',
  HYBRID: 'blue',
  REMOTE: 'blue',
  ADMIN: 'blue',
  SUPER_ADMIN: 'blue',
  HR_MANAGER: 'blue',
  REPORTING_MANAGER: 'blue',

  CANCELLED: 'slate',
  AVAILABLE: 'slate',
  RETURNED: 'slate',
  RETIRED: 'slate',
  ONSITE: 'slate',
  TEAM_LEAD: 'slate',
  EMPLOYEE: 'slate',
  RESIGNATION: 'slate',
};

const TONE_CLASSES: Record<Tone, { pill: string; dot: string }> = {
  emerald: {
    pill: 'bg-emerald-500/12 text-emerald-700 border-emerald-500/25',
    dot: 'bg-emerald-500',
  },
  amber: {
    pill: 'bg-amber-500/12 text-amber-800 border-amber-500/25',
    dot: 'bg-amber-500',
  },
  red: {
    pill: 'bg-rose-500/12 text-rose-700 border-rose-500/25',
    dot: 'bg-rose-500',
  },
  blue: {
    pill: 'bg-sky-500/12 text-sky-700 border-sky-500/25',
    dot: 'bg-sky-500',
  },
  slate: {
    pill: 'bg-slate-500/10 text-slate-700 border-slate-400/25',
    dot: 'bg-slate-400',
  },
};

export function StatusBadge({ status, label }: { status: string; label?: string }) {
  const tone = STATUS_TONE_MAP[status] ?? 'slate';
  const style = TONE_CLASSES[tone];
  return (
    <span
      className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 text-[11px] font-semibold tracking-tight rounded-full border backdrop-blur-sm whitespace-nowrap ${style.pill}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${style.dot}`} aria-hidden="true" />
      {label ?? formatEnumLabel(status)}
    </span>
  );
}

interface SlideDrawerProps {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  widthClass?: string;
  children: React.ReactNode;
}

export function SlideDrawer({
  open,
  onClose,
  title,
  subtitle,
  widthClass = 'max-w-xl',
  children,
}: SlideDrawerProps) {
  useEffect(() => {
    if (!open) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [open, onClose]);

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          key="slide-drawer-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.22, ease: 'easeOut' }}
          className="fixed inset-0 z-50 flex justify-end bg-slate-950/28 backdrop-blur-md p-0 sm:p-3"
          role="dialog"
          aria-modal="true"
          aria-labelledby="drawer-title"
          onClick={onClose}
        >
          <motion.div
            key="slide-drawer-sheet"
            initial={{ x: '100%', opacity: 0.6 }}
            animate={{ x: 0, opacity: 1 }}
            exit={{ x: '100%', opacity: 0.5 }}
            transition={{ type: 'spring', stiffness: 360, damping: 35, mass: 0.85 }}
            className={`relative flex h-full w-full ${widthClass} flex-col sm:rounded-3xl bg-white/88 backdrop-blur-3xl border border-white/90 shadow-[0_24px_80px_rgba(15,23,42,0.22),inset_0_1px_0_rgba(255,255,255,0.95)] overflow-hidden`}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-4 border-b border-slate-200/70 bg-white/50 backdrop-blur-xl px-6 py-5">
              <div>
                <h2 id="drawer-title" className="font-display text-lg font-semibold tracking-tight text-slate-900">
                  {title}
                </h2>
                {subtitle && <p className="mt-0.5 text-sm text-slate-500">{subtitle}</p>}
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close drawer"
                className="rounded-full bg-slate-100/80 p-2 text-slate-500 hover:bg-slate-200/80 hover:text-slate-800 transition-colors focus-visible:outline-2 focus-visible:outline-blue-600"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto px-6 py-5">{children}</div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

export function ToastContainer({
  toasts,
  onDismiss,
}: {
  toasts: ToastMessage[];
  onDismiss: (id: string) => void;
}) {
  return (
    <div
      className="pointer-events-none fixed top-5 right-5 z-[60] flex w-full max-w-sm flex-col gap-2.5"
      aria-live="polite"
    >
      <AnimatePresence initial={false}>
        {toasts.map((toast) => {
          const icon =
            toast.type === 'success' ? (
              <span className="flex h-7 w-7 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-600 shrink-0">
                <CheckCircle2 className="h-4 w-4" />
              </span>
            ) : toast.type === 'error' ? (
              <span className="flex h-7 w-7 items-center justify-center rounded-full bg-rose-500/15 text-rose-600 shrink-0">
                <AlertCircle className="h-4 w-4" />
              </span>
            ) : (
              <span className="flex h-7 w-7 items-center justify-center rounded-full bg-sky-500/15 text-sky-600 shrink-0">
                <Info className="h-4 w-4" />
              </span>
            );
          return (
            <motion.div
              key={toast.id}
              layout
              initial={{ opacity: 0, y: -18, scale: 0.94 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -12, scale: 0.95 }}
              transition={{ type: 'spring', stiffness: 420, damping: 32 }}
              role="status"
              className="pointer-events-auto flex items-start gap-3 rounded-2xl border border-white/90 bg-white/82 backdrop-blur-2xl px-4 py-3.5 shadow-[0_18px_44px_rgba(15,23,42,0.14),inset_0_1px_0_rgba(255,255,255,0.95)]"
            >
              {icon}
              <div className="min-w-0 flex-1 pt-0.5">
                <p className="text-sm font-semibold tracking-tight text-slate-900">{toast.title}</p>
                {toast.description && (
                  <p className="mt-0.5 text-xs text-slate-600 leading-relaxed">{toast.description}</p>
                )}
              </div>
              <button
                type="button"
                onClick={() => onDismiss(toast.id)}
                aria-label="Dismiss notification"
                className="rounded-full p-1 text-slate-400 hover:bg-slate-200/70 hover:text-slate-700"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </motion.div>
          );
        })}
      </AnimatePresence>
    </div>
  );
}

export function TableSkeleton({ rows = 5, cols = 6 }: { rows?: number; cols?: number }) {
  return (
    <div className="divide-y divide-slate-200/50">
      {Array.from({ length: rows }).map((_, rIdx) => (
        <div key={rIdx} className="flex items-center gap-4 px-5 py-4">
          {Array.from({ length: cols }).map((__, cIdx) => (
            <div key={cIdx} className="h-3.5 flex-1 rounded-full apple-shimmer" />
          ))}
        </div>
      ))}
    </div>
  );
}

export function EmptyState({
  title,
  description,
  actionLabel,
  onAction,
}: {
  title: string;
  description: string;
  actionLabel?: string;
  onAction?: () => void;
}) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.25 }}
      className="flex flex-col items-center justify-center px-6 py-12 text-center"
    >
      <p className="font-display text-sm font-semibold text-slate-900">{title}</p>
      <p className="mt-1 max-w-sm text-sm text-slate-500">{description}</p>
      {actionLabel && onAction && (
        <motion.button
          type="button"
          whileHover={{ scale: 1.02 }}
          whileTap={{ scale: 0.97 }}
          onClick={onAction}
          className="mt-4 rounded-full bg-[#0071e3] px-4 py-2 text-xs font-semibold text-white shadow-sm hover:bg-[#0077ed] whitespace-nowrap"
        >
          {actionLabel}
        </motion.button>
      )}
    </motion.div>
  );
}

export function SectionCard({
  title,
  subtitle,
  action,
  children,
}: {
  title: string;
  subtitle?: string;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <motion.section
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ type: 'spring', stiffness: 320, damping: 30 }}
      className="apple-glass rounded-2xl overflow-hidden"
    >
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200/60 bg-white/40 px-5 py-4">
        <div className="min-w-0">
          <h3 className="font-display text-sm font-semibold tracking-tight text-slate-900">{title}</h3>
          {subtitle && <p className="mt-0.5 text-xs text-slate-500">{subtitle}</p>}
        </div>
        {action && <div className="shrink-0">{action}</div>}
      </div>
      <div className="p-5">{children}</div>
    </motion.section>
  );
}
