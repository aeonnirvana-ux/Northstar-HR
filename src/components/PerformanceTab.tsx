import React, { useCallback, useEffect, useState } from 'react';
import { Award, Eye, Plus, Trash2 } from 'lucide-react';
import { apiRequest, formatEnumLabel } from '../lib/api';
import type { AuthUser, EmployeeSummary, PerformanceReview } from '../types/hris';
import { EmptyState, SlideDrawer, StatusBadge, TableSkeleton } from './ui';

interface PerformanceTabProps {
  currentUser: AuthUser;
  allEmployees: EmployeeSummary[];
  openActionSignal: number;
  onNotify: (type: 'success' | 'error' | 'info', title: string, description?: string) => void;
}

interface DraftKpi {
  title: string;
  targetMetric: string;
  achievedMetric: string;
  weightPct: string;
  score: string;
}

export function PerformanceTab({
  currentUser,
  allEmployees,
  openActionSignal,
  onNotify,
}: PerformanceTabProps) {
  const canManageReviews = currentUser.role !== 'EMPLOYEE';
  const [reviews, setReviews] = useState<PerformanceReview[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedReview, setSelectedReview] = useState<PerformanceReview | null>(null);

  // New Appraisal Drawer
  const [createOpen, setCreateOpen] = useState(false);
  const [employeeId, setEmployeeId] = useState('');
  const [reviewerId, setReviewerId] = useState('');
  const [cycleName, setCycleName] = useState('Q4 2026');
  const [cycleType, setCycleType] = useState<'QUARTERLY' | 'ANNUAL'>('QUARTERLY');
  const [kpiScore, setKpiScore] = useState('4.3');
  const [selfReviewNotes, setSelfReviewNotes] = useState('');
  const [managerFeedback, setManagerFeedback] = useState('');
  const [promotionRecommended, setPromotionRecommended] = useState(false);
  const [draftKpis, setDraftKpis] = useState<DraftKpi[]>([
    { title: 'Delivery & Execution', targetMetric: '95% sprint goals', achievedMetric: '98% sprint goals', weightPct: '60', score: '4.5' },
    { title: 'Cross-Team Ownership', targetMetric: '2 initiatives', achievedMetric: '2 initiatives', weightPct: '40', score: '4.0' },
  ]);

  const activeEmployees = allEmployees.filter((e) => e.employmentStatus !== 'EXITED');

  const loadReviews = useCallback(async () => {
    setLoading(true);
    try {
      const data = await apiRequest<PerformanceReview[]>('/api/performance/reviews');
      setReviews(data);
    } catch (err) {
      onNotify('error', 'Failed to load performance reviews', err instanceof Error ? err.message : undefined);
    } finally {
      setLoading(false);
    }
  }, [onNotify]);

  useEffect(() => {
    void loadReviews();
  }, [loadReviews]);

  useEffect(() => {
    if (openActionSignal > 0 && canManageReviews) {
      setEmployeeId(activeEmployees[2] ? String(activeEmployees[2].id) : String(activeEmployees[0]?.id ?? ''));
      setReviewerId(
        currentUser.role === 'REPORTING_MANAGER' && currentUser.employeeId
          ? String(currentUser.employeeId)
          : activeEmployees[0]
          ? String(activeEmployees[0].id)
          : ''
      );
      setCreateOpen(true);
    }
  }, [openActionSignal, canManageReviews, currentUser.role, currentUser.employeeId]);

  const handleCreateReview = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!employeeId || !reviewerId || !selfReviewNotes.trim() || !managerFeedback.trim()) {
      onNotify('error', 'Incomplete appraisal', 'Fill employee, reviewer, self-review, and manager feedback.');
      return;
    }
    if (employeeId === reviewerId) {
      onNotify('error', 'Invalid reviewer', 'Employee and reviewer must be different people.');
      return;
    }

    try {
      const validKpis = draftKpis
        .filter((k) => k.title.trim())
        .map((k) => ({
          title: k.title.trim(),
          targetMetric: k.targetMetric.trim() || 'Target met',
          achievedMetric: k.achievedMetric.trim() || 'Achieved',
          weightPct: Number(k.weightPct) || 50,
          score: Number(k.score) || 4,
        }));

      await apiRequest('/api/performance/reviews', {
        method: 'POST',
        body: JSON.stringify({
          employeeId: Number(employeeId),
          reviewerId: Number(reviewerId),
          cycleName: cycleName.trim(),
          cycleType,
          kpiScore: Number(kpiScore),
          selfReviewNotes: selfReviewNotes.trim(),
          managerFeedback: managerFeedback.trim(),
          promotionRecommended,
          status: 'SUBMITTED',
          kpis: validKpis,
        }),
      });
      setCreateOpen(false);
      setSelfReviewNotes('');
      setManagerFeedback('');
      setPromotionRecommended(false);
      onNotify('success', 'Appraisal cycle recorded');
      await loadReviews();
    } catch (err) {
      onNotify('error', 'Failed to create appraisal', err instanceof Error ? err.message : undefined);
    }
  };

  const handleFinalizeReview = async (rev: PerformanceReview) => {
    try {
      await apiRequest(`/api/performance/reviews/${rev.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: 'FINALIZED' }),
      });
      onNotify('success', 'Review finalized', `${rev.employeeName}'s ${rev.cycleName} review is locked.`);
      setSelectedReview(null);
      await loadReviews();
    } catch (err) {
      onNotify('error', 'Failed to finalize review', err instanceof Error ? err.message : undefined);
    }
  };

  const avgScore =
    reviews.length > 0
      ? (reviews.reduce((acc, r) => acc + r.kpiScore, 0) / reviews.length).toFixed(2)
      : '—';
  const promoCount = reviews.filter((r) => r.promotionRecommended).length;

  return (
    <div className="space-y-5">
      {/* Compact Performance Summary Strip */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <p className="text-xs text-slate-500">Average Organization KPI Score</p>
          <p className="mt-1 font-mono text-2xl font-semibold text-slate-900 tabular-nums">
            {avgScore} <span className="text-sm font-normal text-slate-400">/ 5.0</span>
          </p>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <p className="text-xs text-slate-500">Recorded Appraisal Cycles</p>
          <p className="mt-1 font-mono text-2xl font-semibold text-slate-900 tabular-nums">
            {reviews.length}
          </p>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <p className="text-xs text-slate-500">Promotion Recommendations</p>
          <p className="mt-1 font-mono text-2xl font-semibold text-emerald-700 tabular-nums">
            {promoCount}
          </p>
        </div>
      </div>

      {/* Appraisals Table */}
      <div className="rounded-lg border border-slate-200 bg-white overflow-hidden">
        {loading ? (
          <TableSkeleton rows={5} cols={6} />
        ) : reviews.length === 0 ? (
          <EmptyState
            title="No performance appraisals yet"
            description="Quarterly and annual appraisal cycles with KPI scores and feedback appear here."
            actionLabel={canManageReviews ? 'New Appraisal' : undefined}
            onAction={canManageReviews ? () => setCreateOpen(true) : undefined}
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                <tr>
                  <th className="px-5 py-3">Employee</th>
                  <th className="px-5 py-3">Cycle</th>
                  <th className="px-5 py-3">Reviewer</th>
                  <th className="px-5 py-3 text-right">KPI Score</th>
                  <th className="px-5 py-3">Promotion</th>
                  <th className="px-5 py-3">Status</th>
                  <th className="px-5 py-3 text-right">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {reviews.map((rev) => (
                  <tr key={rev.id} className="hover:bg-slate-50/70">
                    <td className="px-5 py-3.5">
                      <div className="font-medium text-slate-900">{rev.employeeName}</div>
                      <div className="text-xs text-slate-500">
                        <span className="font-mono">{rev.employeeCode}</span> · {rev.departmentName} · {rev.companyLevel}
                      </div>
                    </td>
                    <td className="px-5 py-3.5 whitespace-nowrap">
                      <div className="font-medium text-slate-800">{rev.cycleName}</div>
                      <div className="text-xs text-slate-500">{formatEnumLabel(rev.cycleType)}</div>
                    </td>
                    <td className="px-5 py-3.5 text-slate-700 whitespace-nowrap">{rev.reviewerName}</td>
                    <td className="px-5 py-3.5 text-right font-mono font-semibold tabular-nums text-slate-900">
                      {rev.kpiScore.toFixed(1)} / 5.0
                    </td>
                    <td className="px-5 py-3.5">
                      {rev.promotionRecommended ? (
                        <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 whitespace-nowrap">
                          <Award className="h-3.5 w-3.5" />
                          Recommended
                        </span>
                      ) : (
                        <span className="text-xs text-slate-400">Standard</span>
                      )}
                    </td>
                    <td className="px-5 py-3.5">
                      <StatusBadge status={rev.status} />
                    </td>
                    <td className="px-5 py-3.5 text-right">
                      <button
                        type="button"
                        onClick={() => setSelectedReview(rev)}
                        aria-label={`Inspect appraisal for ${rev.employeeName}`}
                        className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                      >
                        <Eye className="h-3.5 w-3.5 text-slate-500" />
                        Inspect
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Review Inspection Drawer */}
      <SlideDrawer
        open={Boolean(selectedReview)}
        onClose={() => setSelectedReview(null)}
        title={selectedReview ? `${selectedReview.employeeName} — ${selectedReview.cycleName}` : 'Review'}
        subtitle={
          selectedReview
            ? `${selectedReview.designation} · Reviewed by ${selectedReview.reviewerName}`
            : undefined
        }
      >
        {selectedReview && (
          <div className="space-y-5">
            <div className="flex items-center justify-between rounded-lg border border-slate-200 bg-slate-50 p-4">
              <div>
                <p className="text-xs text-slate-500">Overall KPI Rating</p>
                <p className="font-mono text-2xl font-semibold text-slate-900 tabular-nums">
                  {selectedReview.kpiScore.toFixed(1)} / 5.0
                </p>
              </div>
              <div className="text-right space-y-1">
                <StatusBadge status={selectedReview.status} />
                {selectedReview.promotionRecommended && (
                  <p className="text-xs font-medium text-emerald-700">Promotion Recommended</p>
                )}
              </div>
            </div>

            <div>
              <h3 className="text-xs font-semibold text-slate-700">Self-Review Summary</h3>
              <p className="mt-1.5 rounded-lg border border-slate-200 bg-white p-3.5 text-sm text-slate-700 leading-relaxed">
                {selectedReview.selfReviewNotes}
              </p>
            </div>

            <div>
              <h3 className="text-xs font-semibold text-slate-700">Manager Feedback</h3>
              <p className="mt-1.5 rounded-lg border border-slate-200 bg-white p-3.5 text-sm text-slate-700 leading-relaxed">
                {selectedReview.managerFeedback}
              </p>
            </div>

            <div>
              <h3 className="text-xs font-semibold text-slate-700">
                Linked KPI Breakdown ({selectedReview.kpis.length})
              </h3>
              {selectedReview.kpis.length === 0 ? (
                <p className="mt-1.5 text-xs text-slate-500">No itemized KPIs attached to this cycle.</p>
              ) : (
                <div className="mt-2 divide-y divide-slate-200 rounded-lg border border-slate-200">
                  {selectedReview.kpis.map((kpi) => (
                    <div key={kpi.id} className="flex items-center justify-between gap-3 p-3 text-xs">
                      <div>
                        <p className="font-medium text-slate-900">{kpi.title}</p>
                        <p className="text-slate-500">
                          Target: {kpi.targetMetric} · Achieved: {kpi.achievedMetric}
                        </p>
                      </div>
                      <div className="text-right font-mono tabular-nums whitespace-nowrap">
                        <div className="font-semibold text-slate-900">{kpi.score.toFixed(1)} / 5.0</div>
                        <div className="text-slate-400">{kpi.weightPct}% wt</div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {canManageReviews && selectedReview.status !== 'FINALIZED' && (
              <div className="flex justify-end border-t border-slate-200 pt-4">
                <button
                  type="button"
                  onClick={() => void handleFinalizeReview(selectedReview)}
                  className="rounded-lg bg-blue-700 px-4 py-2 text-sm font-medium text-white hover:bg-blue-800"
                >
                  Finalize Appraisal
                </button>
              </div>
            )}
          </div>
        )}
      </SlideDrawer>

      {/* New Appraisal Drawer */}
      <SlideDrawer
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="New Performance Appraisal"
        subtitle="Record quarterly or annual review scores, manager feedback, and weighted KPIs."
      >
        <form onSubmit={(e) => void handleCreateReview(e)} className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="perf-emp" className="block text-xs font-medium text-slate-700">
                Employee *
              </label>
              <select
                id="perf-emp"
                value={employeeId}
                onChange={(e) => setEmployeeId(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                {activeEmployees.map((emp) => (
                  <option key={emp.id} value={emp.id}>
                    {emp.firstName} {emp.lastName} ({emp.employeeCode})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="perf-rev" className="block text-xs font-medium text-slate-700">
                Reviewer *
              </label>
              <select
                id="perf-rev"
                value={reviewerId}
                onChange={(e) => setReviewerId(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                {activeEmployees.map((emp) => (
                  <option key={emp.id} value={emp.id}>
                    {emp.firstName} {emp.lastName} ({emp.employeeCode})
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div>
              <label htmlFor="perf-cycle" className="block text-xs font-medium text-slate-700">
                Cycle Name *
              </label>
              <input
                id="perf-cycle"
                type="text"
                value={cycleName}
                onChange={(e) => setCycleName(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label htmlFor="perf-type" className="block text-xs font-medium text-slate-700">
                Cycle Type
              </label>
              <select
                id="perf-type"
                value={cycleType}
                onChange={(e) => setCycleType(e.target.value as 'QUARTERLY' | 'ANNUAL')}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                <option value="QUARTERLY">Quarterly</option>
                <option value="ANNUAL">Annual</option>
              </select>
            </div>
            <div>
              <label htmlFor="perf-score" className="block text-xs font-medium text-slate-700">
                KPI Score (1–5) *
              </label>
              <input
                id="perf-score"
                type="number"
                step="0.1"
                min="1"
                max="5"
                value={kpiScore}
                onChange={(e) => setKpiScore(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
              />
            </div>
          </div>

          <div>
            <label htmlFor="perf-self" className="block text-xs font-medium text-slate-700">
              Self-Review Notes *
            </label>
            <textarea
              id="perf-self"
              rows={2}
              value={selfReviewNotes}
              onChange={(e) => setSelfReviewNotes(e.target.value)}
              placeholder="Key deliverables, metrics achieved, and growth highlights..."
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>

          <div>
            <label htmlFor="perf-mgr" className="block text-xs font-medium text-slate-700">
              Manager Feedback *
            </label>
            <textarea
              id="perf-mgr"
              rows={2}
              value={managerFeedback}
              onChange={(e) => setManagerFeedback(e.target.value)}
              placeholder="Strengths, leadership impact, and areas for development..."
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>

          <label className="inline-flex items-center gap-2 text-sm text-slate-700">
            <input
              type="checkbox"
              checked={promotionRecommended}
              onChange={(e) => setPromotionRecommended(e.target.checked)}
              className="h-4 w-4 rounded border-slate-300 text-blue-700"
            />
            Recommend employee for band promotion
          </label>

          {/* Linked KPIs */}
          <div className="space-y-2 border-t border-slate-200 pt-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-700">KPI Objectives</span>
              <button
                type="button"
                onClick={() =>
                  setDraftKpis((prev) => [
                    ...prev,
                    { title: '', targetMetric: '', achievedMetric: '', weightPct: '20', score: '4.0' },
                  ])
                }
                className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 hover:underline"
              >
                <Plus className="h-3.5 w-3.5" />
                Add KPI
              </button>
            </div>
            {draftKpis.map((kpi, idx) => (
              <div key={idx} className="grid grid-cols-12 gap-2 rounded-lg border border-slate-200 bg-slate-50 p-2.5">
                <input
                  type="text"
                  placeholder="KPI Title"
                  value={kpi.title}
                  onChange={(e) =>
                    setDraftKpis((prev) =>
                      prev.map((row, i) => (i === idx ? { ...row, title: e.target.value } : row))
                    )
                  }
                  className="col-span-5 rounded border border-slate-300 bg-white px-2 py-1 text-xs"
                />
                <input
                  type="text"
                  placeholder="Achieved"
                  value={kpi.achievedMetric}
                  onChange={(e) =>
                    setDraftKpis((prev) =>
                      prev.map((row, i) =>
                        i === idx ? { ...row, achievedMetric: e.target.value } : row
                      )
                    )
                  }
                  className="col-span-3 rounded border border-slate-300 bg-white px-2 py-1 text-xs"
                />
                <input
                  type="number"
                  step="0.1"
                  min="1"
                  max="5"
                  placeholder="Score"
                  value={kpi.score}
                  onChange={(e) =>
                    setDraftKpis((prev) =>
                      prev.map((row, i) => (i === idx ? { ...row, score: e.target.value } : row))
                    )
                  }
                  className="col-span-3 rounded border border-slate-300 bg-white px-2 py-1 text-xs font-mono"
                />
                <button
                  type="button"
                  aria-label="Remove KPI row"
                  onClick={() => setDraftKpis((prev) => prev.filter((_, i) => i !== idx))}
                  className="col-span-1 flex items-center justify-center text-slate-400 hover:text-red-600"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>

          <div className="flex justify-end gap-3 border-t border-slate-200 pt-4">
            <button
              type="button"
              onClick={() => setCreateOpen(false)}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-lg bg-blue-700 px-4 py-2 text-sm font-medium text-white hover:bg-blue-800"
            >
              Save Appraisal
            </button>
          </div>
        </form>
      </SlideDrawer>
    </div>
  );
}
