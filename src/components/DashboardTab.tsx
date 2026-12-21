import { GlassCard } from './liquid-glass/glass-card';
import { GlassCounter } from './liquid-glass/glass-counter';
import React, { useCallback, useEffect, useState } from 'react';
import { motion } from 'motion/react';
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  AreaChart,
  Area,
  Legend,
} from 'recharts';
import { Check, XCircle, FileText, ArrowUpRight } from 'lucide-react';
import { apiRequest, formatEnumLabel } from '../lib/api';
import type { AuthUser, DashboardData, NavTabId } from '../types/hris';
import { EmptyState, StatusBadge, TableSkeleton } from './ui';

interface DashboardTabProps {
  currentUser: AuthUser;
  refreshSignal: number;
  onNotify: (type: 'success' | 'error' | 'info', title: string, description?: string) => void;
  onNavigate: (tab: NavTabId) => void;
}

const FROSTED_TOOLTIP_STYLE: React.CSSProperties = {
  backgroundColor: 'rgba(255, 255, 255, 0.88)',
  backdropFilter: 'blur(16px)',
  WebkitBackdropFilter: 'blur(16px)',
  borderColor: 'rgba(226, 232, 240, 0.9)',
  borderRadius: '14px',
  boxShadow: '0 12px 32px rgba(15, 23, 42, 0.10)',
  fontSize: '12px',
};

const MetricCard = motion.create(GlassCard);

export function DashboardTab({
  currentUser,
  refreshSignal,
  onNotify,
  onNavigate,
}: DashboardTabProps) {
  const isHrAdmin = currentUser.role === 'SUPER_ADMIN' || currentUser.role === 'HR_MANAGER';
  const canViewDirectory = isHrAdmin || currentUser.role === 'REPORTING_MANAGER';
  const [data, setData] = useState<DashboardData | null>(null);
  const [trendYear, setTrendYear] = useState<number>(() => new Date().getFullYear());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyDocId, setBusyDocId] = useState<number | null>(null);

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await apiRequest<DashboardData>(`/api/dashboard?year=${trendYear}`);
      setData(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load analytics');
    } finally {
      setLoading(false);
    }
  }, [trendYear]);

  useEffect(() => {
    void loadDashboard();
  }, [loadDashboard, refreshSignal]);

  const handleQuickVerify = async (docId: number, status: 'VERIFIED' | 'REJECTED', docName: string) => {
    setBusyDocId(docId);
    try {
      await apiRequest(`/api/documents/${docId}/verify`, {
        method: 'PATCH',
        body: JSON.stringify({
          verificationStatus: status,
          remarks: status === 'VERIFIED' ? 'Verified from HR Dashboard' : 'Rejected — re-upload required',
        }),
      });
      onNotify(
        'success',
        status === 'VERIFIED' ? 'Document verified' : 'Document rejected',
        `${docName} marked as ${formatEnumLabel(status)}.`
      );
      await loadDashboard();
    } catch (err) {
      onNotify('error', 'Verification failed', err instanceof Error ? err.message : 'Unknown error');
    } finally {
      setBusyDocId(null);
    }
  };

  if (error) {
    return (
      <div className="apple-glass rounded-2xl border-rose-200/80 bg-rose-50/75 p-6 text-sm text-rose-700">
        <p className="font-semibold">Failed to load dashboard metrics</p>
        <p className="mt-1">{error}</p>
        <button
          type="button"
          onClick={() => void loadDashboard()}
          className="mt-3 rounded-full bg-rose-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-rose-700"
        >
          Retry
        </button>
      </div>
    );
  }

  const kpis = data?.kpis;

  return (
    <div className="space-y-6">
      {/* KPI Summary Strip — Staggered Apple Frosted Glass Cards */}
      <section aria-label="Workforce key performance indicators">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <MetricCard
            initial={{ opacity: 0, y: 14 }}
            animate={{ opacity: 1, y: 0 }}
            whileHover={{ y: -3 }}
            transition={{ type: 'spring', stiffness: 340, damping: 28, delay: 0.02 }}
            tint={0.72}
            className="rounded-2xl p-5"
          >
            <p className="text-xs font-medium text-slate-500">Total Active Employees</p>
            <div className="mt-2.5 flex items-baseline justify-between">
              <p
                data-testid="kpi-active-count"
                className="font-display text-3xl font-bold tracking-tight text-slate-900 tabular-nums"
              >
                {loading || !kpis ? '—' : <GlassCounter value={kpis.totalActive} />}
              </p>
              {kpis && kpis.totalOnNotice > 0 && (
                <span className="rounded-full bg-amber-500/12 px-2.5 py-0.5 text-[11px] text-amber-800 font-semibold tabular-nums">
                  {kpis.totalOnNotice} on notice
                </span>
              )}
            </div>
            <p className="mt-2.5 text-xs text-slate-500">Status active across all departments</p>
          </MetricCard>

          <MetricCard
            initial={{ opacity: 0, y: 14 }}
            animate={{ opacity: 1, y: 0 }}
            whileHover={{ y: -3 }}
            transition={{ type: 'spring', stiffness: 340, damping: 28, delay: 0.06 }}
            tint={0.72}
            className="rounded-2xl p-5"
          >
            <p className="text-xs font-medium text-slate-500">Separated / Exited Employees</p>
            <div className="mt-2.5 flex items-baseline justify-between">
              <p
                data-testid="kpi-exited-count"
                className="font-display text-3xl font-bold tracking-tight text-slate-900 tabular-nums"
              >
                {loading || !kpis ? '—' : <GlassCounter value={kpis.totalExited} />}
              </p>
              {isHrAdmin && (
                <button
                  type="button"
                  onClick={() => onNavigate('offboarding')}
                  className="inline-flex items-center gap-1 rounded-full bg-sky-500/10 px-2.5 py-0.5 text-xs font-semibold text-[#0071e3] hover:bg-sky-500/18 whitespace-nowrap"
                >
                  Exits
                  <ArrowUpRight className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
            <p className="mt-2.5 text-xs text-slate-500">Completed offboarding & asset revocation</p>
          </MetricCard>

          <MetricCard
            initial={{ opacity: 0, y: 14 }}
            animate={{ opacity: 1, y: 0 }}
            whileHover={{ y: -3 }}
            transition={{ type: 'spring', stiffness: 340, damping: 28, delay: 0.1 }}
            tint={0.72}
            className="rounded-2xl p-5"
          >
            <p className="text-xs font-medium text-slate-500">Total Registered Profiles</p>
            <div className="mt-2.5 flex items-baseline justify-between">
              <p
                data-testid="kpi-total-count"
                className="font-display text-3xl font-bold tracking-tight text-slate-900 tabular-nums"
              >
                {loading || !kpis ? '—' : <GlassCounter value={kpis.totalRegistered} />}
              </p>
              {canViewDirectory && (
                <button
                  type="button"
                  onClick={() => onNavigate('employees')}
                  className="inline-flex items-center gap-1 rounded-full bg-sky-500/10 px-2.5 py-0.5 text-xs font-semibold text-[#0071e3] hover:bg-sky-500/18 whitespace-nowrap"
                >
                  Directory
                  <ArrowUpRight className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
            <p className="mt-2.5 text-xs text-slate-500">Cumulative employee records in HRIS</p>
          </MetricCard>

          <MetricCard
            initial={{ opacity: 0, y: 14 }}
            animate={{ opacity: 1, y: 0 }}
            whileHover={{ y: -3 }}
            transition={{ type: 'spring', stiffness: 340, damping: 28, delay: 0.14 }}
            tint={0.72}
            className="rounded-2xl p-5"
          >
            <p className="text-xs font-medium text-slate-500">Pending Document Verifications</p>
            <div className="mt-2.5 flex items-baseline justify-between">
              <p
                data-testid="kpi-pending-docs-count"
                className={`font-display text-3xl font-bold tracking-tight tabular-nums ${
                  kpis && kpis.pendingDocuments > 0 ? 'text-amber-700' : 'text-emerald-700'
                }`}
              >
                {loading || !kpis ? '—' : <GlassCounter value={kpis.pendingDocuments} />}
              </p>
              {kpis && (
                <span className="rounded-full bg-slate-900/5 px-2.5 py-0.5 text-[11px] font-medium text-slate-600 tabular-nums">
                  {kpis.verifiedDocuments} verified
                </span>
              )}
            </div>
            <p className="mt-2.5 text-xs text-slate-500">Onboarding compliance items awaiting review</p>
          </MetricCard>
        </div>
      </section>

      {/* Analytical Visualizations */}
      <section className="grid grid-cols-1 gap-6 lg:grid-cols-2" aria-label="Workforce analytics charts">
        <motion.div
          initial={{ opacity: 0, y: 16 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ type: 'spring', stiffness: 300, damping: 28, delay: 0.12 }}
          className="apple-glass rounded-2xl p-5"
        >
          <div className="mb-4 flex items-center justify-between">
            <div>
              <h2 className="font-display text-base font-semibold text-slate-900">
                Department Headcount Distribution
              </h2>
              <p className="text-xs text-slate-500">
                Active, on-notice, and exited headcount grouped by department
              </p>
            </div>
          </div>
          <div className="h-64 w-full">
            {loading || !data ? (
              <div className="h-full w-full rounded-xl apple-shimmer" />
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={data.departmentDistribution}
                  margin={{ top: 8, right: 12, left: -16, bottom: 0 }}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.22)" vertical={false} />
                  <XAxis
                    dataKey="code"
                    tick={{ fontSize: 12, fill: '#475569' }}
                    axisLine={{ stroke: 'rgba(148,163,184,0.3)' }}
                    tickLine={false}
                  />
                  <YAxis
                    allowDecimals={false}
                    tick={{ fontSize: 12, fill: '#475569' }}
                    axisLine={false}
                    tickLine={false}
                  />
                  <Tooltip contentStyle={FROSTED_TOOLTIP_STYLE} />
                  <Legend wrapperStyle={{ fontSize: '12px', paddingTop: '8px' }} />
                  <Bar dataKey="active" name="Active" stackId="a" fill="#0071e3" radius={[0, 0, 0, 0]} />
                  <Bar dataKey="onNotice" name="On Notice" stackId="a" fill="#f59e0b" radius={[0, 0, 0, 0]} />
                  <Bar dataKey="exited" name="Exited" stackId="a" fill="#94a3b8" radius={[6, 6, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            )}
          </div>
        </motion.div>

        <motion.div
          initial={{ opacity: 0, y: 16 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ type: 'spring', stiffness: 300, damping: 28, delay: 0.16 }}
          className="apple-glass rounded-2xl p-5"
        >
          <div className="mb-4 flex items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-base font-semibold text-slate-900">
                Monthly Hiring & Attrition Trend
              </h2>
              <p className="text-xs text-slate-500">
                {trendYear} monthly onboarding additions versus finalized separations
              </p>
            </div>
            <select
              aria-label="Select trend year"
              value={trendYear}
              onChange={(e) => setTrendYear(Number(e.target.value))}
              className="rounded-xl border border-slate-200/90 bg-white/85 px-2.5 py-1.5 font-mono text-xs font-semibold text-slate-700"
            >
              {[2025, 2026, 2027, 2028].map((yr) => (
                <option key={yr} value={yr}>
                  {yr}
                </option>
              ))}
            </select>
          </div>
          <div className="h-64 w-full">
            {loading || !data ? (
              <div className="h-full w-full rounded-xl apple-shimmer" />
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart
                  data={data.monthlyTrends}
                  margin={{ top: 8, right: 12, left: -16, bottom: 0 }}
                >
                  <defs>
                    <linearGradient id="appleBlueFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#0071e3" stopOpacity={0.28} />
                      <stop offset="95%" stopColor="#0071e3" stopOpacity={0.02} />
                    </linearGradient>
                    <linearGradient id="appleRedFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#e11d48" stopOpacity={0.22} />
                      <stop offset="95%" stopColor="#e11d48" stopOpacity={0.02} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.22)" vertical={false} />
                  <XAxis
                    dataKey="month"
                    tick={{ fontSize: 12, fill: '#475569' }}
                    axisLine={{ stroke: 'rgba(148,163,184,0.3)' }}
                    tickLine={false}
                  />
                  <YAxis
                    allowDecimals={false}
                    domain={[0, (dataMax: number) => Math.max(2, dataMax + 1)]}
                    tick={{ fontSize: 12, fill: '#475569' }}
                    axisLine={false}
                    tickLine={false}
                  />
                  <Tooltip contentStyle={FROSTED_TOOLTIP_STYLE} />
                  <Legend wrapperStyle={{ fontSize: '12px', paddingTop: '8px' }} />
                  <Area
                    type="monotone"
                    dataKey="hired"
                    name="Hires"
                    stroke="#0071e3"
                    fill="url(#appleBlueFill)"
                    strokeWidth={2.25}
                  />
                  <Area
                    type="monotone"
                    dataKey="exited"
                    name="Attritions"
                    stroke="#e11d48"
                    fill="url(#appleRedFill)"
                    strokeWidth={2.25}
                  />
                </AreaChart>
              </ResponsiveContainer>
            )}
          </div>
        </motion.div>
      </section>

      {/* Actionable Pending Document Verifications Quick-Action Table */}
      <motion.section
        initial={{ opacity: 0, y: 18 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ type: 'spring', stiffness: 290, damping: 28, delay: 0.2 }}
        className="apple-glass rounded-2xl overflow-hidden"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200/60 bg-white/40 px-5 py-4">
          <div>
            <h2 className="font-display text-base font-semibold text-slate-900">
              Pending Document Verifications
            </h2>
            <p className="text-xs text-slate-500">
              Review and approve employee onboarding documents directly from the queue
            </p>
          </div>
          <span className="rounded-full bg-slate-900/5 px-3 py-1 font-mono text-xs font-semibold text-slate-700 tabular-nums">
            {data?.pendingVerifications.length ?? 0} pending
          </span>
        </div>

        {loading || !data ? (
          <TableSkeleton rows={4} cols={5} />
        ) : data.pendingVerifications.length === 0 ? (
          <EmptyState
            title="All compliance documents are verified"
            description="No employee documents are currently waiting for HR verification."
            actionLabel="Manage Employee Directory"
            onAction={() => onNavigate('employees')}
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200/60 text-xs font-semibold text-slate-600">
                <tr>
                  <th className="px-5 py-3">Employee</th>
                  <th className="px-5 py-3">Document Type</th>
                  <th className="px-5 py-3">Document Name</th>
                  <th className="px-5 py-3">Status</th>
                  <th className="px-5 py-3 text-right">Quick Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/50">
                {data.pendingVerifications.map((doc) => (
                  <tr key={doc.id} className="hover:bg-white/60 transition-colors">
                    <td className="px-5 py-3.5">
                      <div className="font-semibold text-slate-900">{doc.employeeName}</div>
                      <div className="text-xs text-slate-500">
                        <span className="font-mono">{doc.employeeCode}</span> · {doc.departmentName}
                      </div>
                    </td>
                    <td className="px-5 py-3.5 text-slate-700 whitespace-nowrap">
                      {formatEnumLabel(doc.docType)}
                    </td>
                    <td className="px-5 py-3.5">
                      <div className="inline-flex items-center gap-1.5 text-slate-800">
                        <FileText className="h-4 w-4 text-slate-400 shrink-0" />
                        <span className="truncate max-w-xs">{doc.documentName}</span>
                      </div>
                      {doc.remarks && (
                        <p className="mt-0.5 text-xs text-slate-500 truncate max-w-xs">{doc.remarks}</p>
                      )}
                    </td>
                    <td className="px-5 py-3.5">
                      <StatusBadge status={doc.verificationStatus} />
                    </td>
                    <td className="px-5 py-3.5 text-right">
                      {isHrAdmin ? (
                        <div className="inline-flex items-center justify-end gap-2">
                          <motion.button
                            type="button"
                            whileHover={{ scale: 1.03 }}
                            whileTap={{ scale: 0.96 }}
                            disabled={busyDocId === doc.id}
                            onClick={() => void handleQuickVerify(doc.id, 'VERIFIED', doc.documentName)}
                            aria-label={`Verify ${doc.documentName} for ${doc.employeeName}`}
                            className="inline-flex items-center gap-1 rounded-full bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white shadow-xs hover:bg-emerald-700 disabled:opacity-50 whitespace-nowrap"
                          >
                            <Check className="h-3.5 w-3.5" />
                            Verify
                          </motion.button>
                          <motion.button
                            type="button"
                            whileHover={{ scale: 1.03 }}
                            whileTap={{ scale: 0.96 }}
                            disabled={busyDocId === doc.id}
                            onClick={() => void handleQuickVerify(doc.id, 'REJECTED', doc.documentName)}
                            aria-label={`Reject ${doc.documentName} for ${doc.employeeName}`}
                            className="inline-flex items-center gap-1 rounded-full border border-slate-200/90 bg-white/85 px-3.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-rose-50 hover:text-rose-700 hover:border-rose-200 disabled:opacity-50 whitespace-nowrap"
                          >
                            <XCircle className="h-3.5 w-3.5" />
                            Reject
                          </motion.button>
                        </div>
                      ) : (
                        <span className="text-xs text-slate-400">Awaiting HR</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </motion.section>
    </div>
  );
}
