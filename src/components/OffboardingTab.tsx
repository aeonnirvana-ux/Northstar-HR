import React, { useCallback, useEffect, useState } from 'react';
import { ShieldCheck, CheckCircle2, AlertTriangle, Calculator, FileDown } from 'lucide-react';
import { apiRequest, downloadAuthenticatedFile, formatEnumLabel, formatInr } from '../lib/api';
import type { EmployeeSummary, ExitType, FnfPreview, OffboardingRecord } from '../types/hris';
import { EmptyState, SlideDrawer, StatusBadge, TableSkeleton } from './ui';

interface OffboardingTabProps {
  allEmployees: EmployeeSummary[];
  openActionSignal: number;
  onDataChanged: () => void;
  onNotify: (type: 'success' | 'error' | 'info', title: string, description?: string) => void;
}

export function OffboardingTab({
  allEmployees,
  openActionSignal,
  onDataChanged,
  onNotify,
}: OffboardingTabProps) {
  const [records, setRecords] = useState<OffboardingRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [fnfPreview, setFnfPreview] = useState<FnfPreview | null>(null);
  const [loadingFnf, setLoadingFnf] = useState(false);

  // Initiate Offboarding Drawer
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [employeeId, setEmployeeId] = useState('');
  const [exitType, setExitType] = useState<ExitType>('RESIGNATION');
  const [resignationDate, setResignationDate] = useState(new Date().toISOString().slice(0, 10));
  const [lastWorkingDay, setLastWorkingDay] = useState('2026-12-31');
  const [exitReason, setExitReason] = useState('');

  const loadRecords = useCallback(async () => {
    setLoading(true);
    try {
      const data = await apiRequest<OffboardingRecord[]>('/api/offboarding');
      setRecords(data);
    } catch (err) {
      onNotify('error', 'Failed to load offboarding workflows', err instanceof Error ? err.message : undefined);
    } finally {
      setLoading(false);
    }
  }, [onNotify]);

  useEffect(() => {
    void loadRecords();
  }, [loadRecords]);

  // Only ACTIVE employees without an existing offboarding record can be initiated
  const existingOffboardingEmpIds = new Set(records.map((r) => r.employeeId));
  const eligibleEmployees = allEmployees.filter(
    (e) => e.employmentStatus === 'ACTIVE' && !existingOffboardingEmpIds.has(e.id)
  );

  useEffect(() => {
    if (openActionSignal > 0) {
      setEmployeeId(eligibleEmployees[0] ? String(eligibleEmployees[0].id) : '');
      setDrawerOpen(true);
    }
  }, [openActionSignal]);

  const handleInitiate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!employeeId || !exitReason.trim()) {
      onNotify('error', 'Incomplete exit form', 'Select an active employee and enter an exit reason.');
      return;
    }
    try {
      await apiRequest('/api/offboarding', {
        method: 'POST',
        body: JSON.stringify({
          employeeId: Number(employeeId),
          exitType,
          resignationDate,
          lastWorkingDay,
          exitReason: exitReason.trim(),
        }),
      });
      setDrawerOpen(false);
      setExitReason('');
      onNotify(
        'success',
        'Offboarding workflow initiated',
        'Employee status updated to On Notice pending 3-department clearance.'
      );
      onDataChanged();
      await loadRecords();
    } catch (err) {
      onNotify('error', 'Failed to initiate exit', err instanceof Error ? err.message : undefined);
    }
  };

  const handleToggleClearance = async (
    rec: OffboardingRecord,
    field: 'itClearance' | 'financeClearance' | 'adminClearance'
  ) => {
    try {
      await apiRequest(`/api/offboarding/${rec.id}/clearance`, {
        method: 'PATCH',
        body: JSON.stringify({ [field]: !rec[field] }),
      });
      await loadRecords();
    } catch (err) {
      onNotify('error', 'Failed to update clearance', err instanceof Error ? err.message : undefined);
    }
  };

  const handleOpenFnfPreview = async (rec: OffboardingRecord) => {
    setLoadingFnf(true);
    try {
      const data = await apiRequest<FnfPreview>(`/api/offboarding/${rec.id}/fnf-preview`);
      setFnfPreview(data);
    } catch (err) {
      onNotify('error', 'Failed to compute F&F settlement', err instanceof Error ? err.message : undefined);
    } finally {
      setLoadingFnf(false);
    }
  };

  const handleDownloadRelievingPdf = async (rec: OffboardingRecord) => {
    try {
      const fname = await downloadAuthenticatedFile(
        `/api/offboarding/${rec.id}/relieving-letter.pdf`,
        `Relieving_Letter_${rec.employeeCode}.pdf`
      );
      onNotify('success', 'Relieving & Experience Letter PDF downloaded', fname);
    } catch (err) {
      onNotify('error', 'PDF download failed', err instanceof Error ? err.message : undefined);
    }
  };

  const handleCompleteOffboarding = async (rec: OffboardingRecord) => {
    setBusyId(rec.id);
    try {
      const res = await apiRequest<{
        completed: boolean;
        assetsReturned: number;
        licensesRevoked: number;
        usersDeactivated?: number;
      }>(`/api/offboarding/${rec.id}/complete`, {
        method: 'POST',
      });
      onNotify(
        'success',
        `Offboarding completed for ${rec.employeeName}`,
        `Status set to Exited · ${res.assetsReturned} asset(s) returned · ${res.licensesRevoked} seat(s) revoked · ${res.usersDeactivated ?? 0} login account(s) disabled.`
      );
      onDataChanged();
      await loadRecords();
    } catch (err) {
      onNotify('error', 'Cannot complete offboarding', err instanceof Error ? err.message : undefined);
    } finally {
      setBusyId(null);
    }
  };

  const activeExits = records.filter((r) => r.status === 'IN_PROGRESS');
  const completedExits = records.filter((r) => r.status === 'COMPLETED');

  return (
    <div className="space-y-6">
      {/* Active Offboarding Workflows */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-base font-semibold text-slate-900">Active Exit Workflows</h2>
            <p className="text-xs text-slate-500">
              Complete all three department clearances to finalize employee exit, update status to Exited, and revoke active assets and licenses.
            </p>
          </div>
          <span className="font-mono text-xs text-slate-500 tabular-nums">
            {activeExits.length} in progress
          </span>
        </div>

        {loading ? (
          <div className="rounded-lg border border-slate-200 bg-white">
            <TableSkeleton rows={3} cols={4} />
          </div>
        ) : activeExits.length === 0 ? (
          <div className="rounded-lg border border-slate-200 bg-white">
            <EmptyState
              title="No active exit workflows"
              description="When an employee submits resignation or enters termination, manage multi-department clearances here."
              actionLabel="Initiate Offboarding"
              onAction={() => {
                setEmployeeId(eligibleEmployees[0] ? String(eligibleEmployees[0].id) : '');
                setDrawerOpen(true);
              }}
            />
          </div>
        ) : (
          <div className="space-y-4">
            {activeExits.map((rec) => {
              const allCleared = rec.itClearance && rec.financeClearance && rec.adminClearance;
              return (
                <div
                  key={rec.id}
                  className="rounded-lg border border-slate-200 bg-white p-5 space-y-4"
                >
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div>
                      <div className="flex items-center gap-2.5">
                        <h3 className="text-base font-semibold text-slate-900">{rec.employeeName}</h3>
                        <StatusBadge status={rec.exitType} />
                        <StatusBadge status={rec.employmentStatus} />
                      </div>
                      <p className="mt-1 text-xs text-slate-500">
                        <span className="font-mono">{rec.employeeCode}</span> · {rec.designation} · {rec.departmentName}
                      </p>
                    </div>
                    <div className="text-right font-mono text-xs text-slate-600 tabular-nums">
                      <div>Resigned: {rec.resignationDate}</div>
                      <div className="font-semibold text-slate-900">
                        Last Working Day: {rec.lastWorkingDay}
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-md bg-slate-50 px-4 py-2.5 text-xs text-slate-700">
                    <span>Reason: {rec.exitReason}</span>
                    <span className="font-mono text-amber-800 tabular-nums">
                      Pending Revocation: {rec.assignedAssetsCount} hardware asset(s) · {rec.activeLicensesCount} SaaS seat(s)
                    </span>
                  </div>

                  {/* Multi-Department Clearance Checklist */}
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <label className="flex cursor-pointer items-center justify-between rounded-lg border border-slate-200 px-3.5 py-2.5 hover:bg-slate-50">
                      <div>
                        <span className="block text-sm font-medium text-slate-900">IT Clearance</span>
                        <span className="block text-xs text-slate-500">Devices & SaaS access audit</span>
                      </div>
                      <input
                        type="checkbox"
                        checked={rec.itClearance}
                        onChange={() => void handleToggleClearance(rec, 'itClearance')}
                        aria-label={`IT clearance for ${rec.employeeName}`}
                        className="h-4 w-4 rounded border-slate-300 text-blue-700"
                      />
                    </label>

                    <label className="flex cursor-pointer items-center justify-between rounded-lg border border-slate-200 px-3.5 py-2.5 hover:bg-slate-50">
                      <div>
                        <span className="block text-sm font-medium text-slate-900">Finance Clearance</span>
                        <span className="block text-xs text-slate-500">Payroll & expense settlement</span>
                      </div>
                      <input
                        type="checkbox"
                        checked={rec.financeClearance}
                        onChange={() => void handleToggleClearance(rec, 'financeClearance')}
                        aria-label={`Finance clearance for ${rec.employeeName}`}
                        className="h-4 w-4 rounded border-slate-300 text-blue-700"
                      />
                    </label>

                    <label className="flex cursor-pointer items-center justify-between rounded-lg border border-slate-200 px-3.5 py-2.5 hover:bg-slate-50">
                      <div>
                        <span className="block text-sm font-medium text-slate-900">Admin Clearance</span>
                        <span className="block text-xs text-slate-500">ID badge & facility access</span>
                      </div>
                      <input
                        type="checkbox"
                        checked={rec.adminClearance}
                        onChange={() => void handleToggleClearance(rec, 'adminClearance')}
                        aria-label={`Admin clearance for ${rec.employeeName}`}
                        className="h-4 w-4 rounded border-slate-300 text-blue-700"
                      />
                    </label>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-3">
                    {allCleared ? (
                      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700">
                        <CheckCircle2 className="h-4 w-4" />
                        All 3 department clearances verified — ready for final exit sync
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 text-xs text-amber-700">
                        <AlertTriangle className="h-4 w-4" />
                        Complete all three clearances to unlock final offboarding
                      </span>
                    )}
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={loadingFnf}
                        onClick={() => void handleOpenFnfPreview(rec)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                      >
                        <Calculator className="h-3.5 w-3.5 text-blue-600" />
                        F&amp;F Settlement
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDownloadRelievingPdf(rec)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                      >
                        <FileDown className="h-3.5 w-3.5 text-slate-600" />
                        Relieving PDF
                      </button>
                      <button
                        type="button"
                        disabled={!allCleared || busyId === rec.id}
                        onClick={() => void handleCompleteOffboarding(rec)}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-red-700 px-4 py-2 text-xs font-medium text-white hover:bg-red-800 disabled:bg-slate-200 disabled:text-slate-500 transition-colors whitespace-nowrap"
                      >
                        <ShieldCheck className="h-4 w-4" />
                        {busyId === rec.id ? 'Finalizing Exit...' : 'Complete Offboarding'}
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Completed Exits Archive */}
      <section className="rounded-lg border border-slate-200 bg-white overflow-hidden">
        <div className="border-b border-slate-200 px-5 py-3.5">
          <h2 className="text-base font-semibold text-slate-900">Completed Separations Archive</h2>
        </div>
        {completedExits.length === 0 ? (
          <div className="p-6 text-sm text-slate-500">No finalized separations recorded yet.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                <tr>
                  <th className="px-5 py-3">Employee</th>
                  <th className="px-5 py-3">Exit Type</th>
                  <th className="px-5 py-3">Last Working Day</th>
                  <th className="px-5 py-3">Reason</th>
                  <th className="px-5 py-3">Status</th>
                  <th className="px-5 py-3 text-right">Documents</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {completedExits.map((rec) => (
                  <tr key={rec.id} className="hover:bg-slate-50/70">
                    <td className="px-5 py-3.5">
                      <div className="font-medium text-slate-900">{rec.employeeName}</div>
                      <div className="text-xs text-slate-500">
                        <span className="font-mono">{rec.employeeCode}</span> · {rec.departmentName}
                      </div>
                    </td>
                    <td className="px-5 py-3.5 text-slate-700">{formatEnumLabel(rec.exitType)}</td>
                    <td className="px-5 py-3.5 font-mono text-xs text-slate-600 tabular-nums">
                      {rec.lastWorkingDay}
                    </td>
                    <td className="px-5 py-3.5 text-slate-700">{rec.exitReason}</td>
                    <td className="px-5 py-3.5">
                      <StatusBadge status={rec.employmentStatus} />
                    </td>
                    <td className="px-5 py-3.5 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => void handleOpenFnfPreview(rec)}
                          className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                        >
                          <Calculator className="h-3.5 w-3.5 text-blue-600" />
                          F&amp;F
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDownloadRelievingPdf(rec)}
                          className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                        >
                          <FileDown className="h-3.5 w-3.5 text-slate-600" />
                          Relieving PDF
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Full & Final Settlement Preview Drawer */}
      <SlideDrawer
        open={Boolean(fnfPreview)}
        onClose={() => setFnfPreview(null)}
        title="Full & Final (F&F) Settlement Computation"
        subtitle={
          fnfPreview
            ? `${fnfPreview.employeeName} (${fnfPreview.employeeCode}) · Tenure ${fnfPreview.tenureYears} yrs`
            : undefined
        }
        widthClass="max-w-lg"
      >
        {fnfPreview && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs">
              <div>
                <span className="text-slate-500">Date of Joining</span>
                <p className="mt-0.5 font-mono font-semibold text-slate-900">{fnfPreview.dateOfJoining}</p>
              </div>
              <div>
                <span className="text-slate-500">Last Working Day</span>
                <p className="mt-0.5 font-mono font-semibold text-slate-900">{fnfPreview.lastWorkingDay}</p>
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 overflow-hidden">
              <table className="w-full text-sm">
                <tbody className="divide-y divide-slate-100">
                  <tr>
                    <td className="px-4 py-2.5 text-slate-600">Prorated Final Month Salary</td>
                    <td className="px-4 py-2.5 text-right font-mono font-medium text-slate-900">
                      {formatInr(fnfPreview.proratedFinalSalary)}
                    </td>
                  </tr>
                  <tr>
                    <td className="px-4 py-2.5 text-slate-600">
                      Accrued PTO Payout ({fnfPreview.ptoDays} days · State: {fnfPreview.workState})
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono font-medium text-slate-900">
                      {formatInr(fnfPreview.ptoPayout)}
                    </td>
                  </tr>
                  <tr>
                    <td className="px-4 py-2.5 text-slate-600">Unpaid Approved Expense Claims</td>
                    <td className="px-4 py-2.5 text-right font-mono font-medium text-slate-900">
                      {formatInr(fnfPreview.unpaidApprovedReimbursements)}
                    </td>
                  </tr>
                  <tr>
                    <td className="px-4 py-2.5 text-slate-600">
                      COBRA Health Continuation ({fnfPreview.cobraEligible ? 'Eligible — 18 months' : 'N/A'})
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono text-xs font-medium text-blue-700">
                      Notice Required
                    </td>
                  </tr>
                  <tr className="bg-emerald-50/70">
                    <td className="px-4 py-3 font-semibold text-emerald-950">Total Final Paycheck Due (USD)</td>
                    <td className="px-4 py-3 text-right font-mono text-base font-bold text-emerald-700">
                      {formatInr(fnfPreview.totalFinalPayable)}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
            <p className="rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2 text-xs text-amber-800">
              <strong>State Final Pay Rule ({fnfPreview.workState}):</strong> {fnfPreview.stateFinalPayRule}
            </p>
          </div>
        )}
      </SlideDrawer>

      {/* Initiate Offboarding Drawer */}
      <SlideDrawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        title="Initiate Offboarding Workflow"
        subtitle="Moves employee to On Notice and opens IT, Finance, and Admin clearance tracking."
        widthClass="max-w-md"
      >
        <form onSubmit={(e) => void handleInitiate(e)} className="space-y-4">
          <div>
            <label htmlFor="off-emp" className="block text-xs font-medium text-slate-700">
              Active Employee *
            </label>
            <select
              id="off-emp"
              value={employeeId}
              onChange={(e) => setEmployeeId(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
            >
              {eligibleEmployees.length === 0 ? (
                <option value="">No eligible active employees</option>
              ) : (
                eligibleEmployees.map((emp) => (
                  <option key={emp.id} value={emp.id}>
                    {emp.firstName} {emp.lastName} ({emp.employeeCode})
                  </option>
                ))
              )}
            </select>
          </div>
          <div>
            <label htmlFor="off-type" className="block text-xs font-medium text-slate-700">
              Exit Type
            </label>
            <select
              id="off-type"
              value={exitType}
              onChange={(e) => setExitType(e.target.value as ExitType)}
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
            >
              <option value="RESIGNATION">Resignation</option>
              <option value="TERMINATION">Termination</option>
              <option value="RETIREMENT">Retirement</option>
            </select>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="off-resign" className="block text-xs font-medium text-slate-700">
                Resignation Date *
              </label>
              <input
                id="off-resign"
                type="date"
                value={resignationDate}
                onChange={(e) => setResignationDate(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label htmlFor="off-lwd" className="block text-xs font-medium text-slate-700">
                Last Working Day *
              </label>
              <input
                id="off-lwd"
                type="date"
                value={lastWorkingDay}
                onChange={(e) => setLastWorkingDay(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
          </div>
          <div>
            <label htmlFor="off-reason" className="block text-xs font-medium text-slate-700">
              Exit Reason *
            </label>
            <textarea
              id="off-reason"
              rows={3}
              value={exitReason}
              onChange={(e) => setExitReason(e.target.value)}
              placeholder="Document exit context for HR compliance..."
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div className="flex justify-end gap-3 border-t border-slate-200 pt-4">
            <button
              type="button"
              onClick={() => setDrawerOpen(false)}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={eligibleEmployees.length === 0}
              className="rounded-lg bg-blue-700 px-4 py-2 text-sm font-medium text-white hover:bg-blue-800 disabled:opacity-50"
            >
              Initiate Exit
            </button>
          </div>
        </form>
      </SlideDrawer>
    </div>
  );
}
