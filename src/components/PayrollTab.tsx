import React, { useCallback, useEffect, useState } from 'react';
import {
  Play,
  Plus,
  Pencil,
  Landmark,
  Send,
  Download,
  ShieldCheck,
  Loader2,
  CheckCircle2,
  FileText,
  Mail,
  FileSpreadsheet,
  FileDown,
  BadgeCheck,
  Building2,
} from 'lucide-react';
import {
  apiRequest,
  downloadAuthenticatedFile,
  formatCurrency,
  formatCurrencyPrecise,
  formatEnumLabel,
  MONTH_NAMES,
} from '../lib/api';
import type {
  AuthUser,
  CompanySettings,
  EmployeeSummary,
  PayoutGatewayStatus,
  PayoutMode,
  Payslip,
  ReimbursementCategory,
  ReimbursementClaim,
  SalaryStructure,
  TaxDeclaration,
} from '../types/hris';
import { EmptyState, SlideDrawer, StatusBadge, TableSkeleton } from './ui';
import { CompensationSetupModal } from './CompensationSetupModal';

interface PayrollTabProps {
  currentUser: AuthUser;
  companySettings: CompanySettings;
  allEmployees: EmployeeSummary[];
  openActionSignal: number;
  onNotify: (type: 'success' | 'error' | 'info', title: string, description?: string) => void;
}

type SubTab = 'payslips' | 'structures' | 'tax' | 'reimbursements';

const US_STATES = [
  'TX', 'CA', 'NY', 'WA', 'IL', 'MA', 'FL', 'GA', 'NC', 'VA',
  'CO', 'NJ', 'PA', 'OH', 'AZ', 'OR', 'TN', 'NV', 'UT', 'DC',
];

export const PayrollTab: React.FC<PayrollTabProps> = ({
  currentUser,
  companySettings,
  allEmployees,
  openActionSignal,
  onNotify,
}) => {
  const isHrAdmin = currentUser.role === 'SUPER_ADMIN' || currentUser.role === 'HR_MANAGER';

  const [subTab, setSubTab] = useState<SubTab>('payslips');
  const [loading, setLoading] = useState(true);
  const [gateway, setGateway] = useState<PayoutGatewayStatus | null>(null);
  const [structures, setStructures] = useState<SalaryStructure[]>([]);
  const [payslips, setPayslips] = useState<Payslip[]>([]);
  const [reimbursements, setReimbursements] = useState<ReimbursementClaim[]>([]);
  const [w4List, setW4List] = useState<TaxDeclaration[]>([]);

  // Payroll batch controls
  const [runMonth, setRunMonth] = useState(12);
  const [runYear, setRunYear] = useState(2026);
  const [payoutMode, setPayoutMode] = useState<PayoutMode>('ACH');
  const [runningBatch, setRunningBatch] = useState(false);
  const [approvingBatch, setApprovingBatch] = useState(false);
  const [disbursing, setDisbursing] = useState(false);
  const [emailing, setEmailing] = useState(false);

  // Compensation modal
  const [compModalOpen, setCompModalOpen] = useState(false);
  const [editingStructure, setEditingStructure] = useState<SalaryStructure | null>(null);

  // W-4 Form state
  const [w4EmployeeId, setW4EmployeeId] = useState(String(currentUser.employeeId || ''));
  const [w4TaxYear, setW4TaxYear] = useState('2026');
  const [w4FilingStatus, setW4FilingStatus] = useState<'SINGLE' | 'MARRIED_FILING_JOINTLY' | 'HEAD_OF_HOUSEHOLD'>('SINGLE');
  const [w4WorkState, setW4WorkState] = useState('TX');
  const [w4Step2, setW4Step2] = useState(false);
  const [w4Step3, setW4Step3] = useState('0');
  const [w4Step4a, setW4Step4a] = useState('0');
  const [w4Step4b, setW4Step4b] = useState('0');
  const [w4Step4c, setW4Step4c] = useState('0');
  const [w4401kPct, setW4401kPct] = useState('5');
  const [w4HealthMonthly, setW4HealthMonthly] = useState('250');
  const [savingW4, setSavingW4] = useState(false);

  // Reimbursement drawer
  const [reimbDrawerOpen, setReimbDrawerOpen] = useState(false);
  const [reimbEmpId, setReimbEmpId] = useState(String(currentUser.employeeId || ''));
  const [reimbCategory, setReimbCategory] = useState<ReimbursementCategory>('TRAVEL');
  const [reimbAmount, setReimbAmount] = useState('');
  const [reimbDate, setReimbDate] = useState('2026-12-10');
  const [reimbDesc, setReimbDesc] = useState('');
  const [savingReimb, setSavingReimb] = useState(false);

  const activeEmployees = allEmployees.filter((e) => e.employmentStatus !== 'EXITED');

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [gw, structs, slips, claims, w4s] = await Promise.all([
        apiRequest<PayoutGatewayStatus>('/api/payroll/gateway-status'),
        apiRequest<SalaryStructure[]>('/api/payroll/structures'),
        apiRequest<Payslip[]>('/api/payroll/payslips'),
        apiRequest<ReimbursementClaim[]>('/api/reimbursements'),
        apiRequest<TaxDeclaration[]>(`/api/payroll/tax-declarations?taxYear=${w4TaxYear}`),
      ]);
      setGateway(gw);
      setStructures(structs);
      setPayslips(slips);
      setReimbursements(claims);
      setW4List(w4s);
    } catch (err) {
      onNotify('error', 'Failed to load US payroll data', err instanceof Error ? err.message : undefined);
    } finally {
      setLoading(false);
    }
  }, [w4TaxYear, onNotify]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useEffect(() => {
    if (openActionSignal > 0 && isHrAdmin) {
      setEditingStructure(null);
      setCompModalOpen(true);
    }
  }, [openActionSignal, isHrAdmin]);

  const handleRunPayroll = async () => {
    setRunningBatch(true);
    try {
      const res = await apiRequest<{
        generatedCount: number;
        skippedCount: number;
        reimbursementsSettled: number;
      }>('/api/payroll/run', {
        method: 'POST',
        body: JSON.stringify({ month: runMonth, year: runYear, requireApproval: true }),
      });
      onNotify(
        'success',
        `US Payroll Run Completed (${MONTH_NAMES[runMonth - 1]} ${runYear})`,
        `Generated ${res.generatedCount} pay stub(s) with W-4/State/FICA/401(k) (skipped ${res.skippedCount}).`
      );
      await loadData();
    } catch (err) {
      onNotify('error', 'Payroll run failed', err instanceof Error ? err.message : undefined);
    } finally {
      setRunningBatch(false);
    }
  };

  const handleApproveBatch = async () => {
    setApprovingBatch(true);
    try {
      const res = await apiRequest<{ updatedCount: number }>('/api/payroll/payslips/approve', {
        method: 'POST',
        body: JSON.stringify({ month: runMonth, year: runYear, decision: 'APPROVED' }),
      });
      onNotify('success', 'Maker-Checker Approval Recorded', `Approved ${res.updatedCount} pay stub(s) for ACH release.`);
      await loadData();
    } catch (err) {
      onNotify('error', 'Approval failed', err instanceof Error ? err.message : undefined);
    } finally {
      setApprovingBatch(false);
    }
  };

  const handleDisburseAch = async () => {
    setDisbursing(true);
    try {
      const res = await apiRequest<{
        payoutMode: string;
        summary: { processed: number; skipped: number; failed: number };
      }>('/api/payroll/disburse', {
        method: 'POST',
        body: JSON.stringify({ month: runMonth, year: runYear, payoutMode }),
      });
      onNotify(
        'success',
        `${res.payoutMode} Direct Deposit Disbursed`,
        `Settled ${res.summary.processed} pay stub(s) · Skipped ${res.summary.skipped} · Failed ${res.summary.failed}.`
      );
      await loadData();
    } catch (err) {
      onNotify('error', 'ACH Disbursement failed', err instanceof Error ? err.message : undefined);
    } finally {
      setDisbursing(false);
    }
  };

  const handleEmailPayStubs = async () => {
    setEmailing(true);
    try {
      const res = await apiRequest<{ queued: number }>('/api/payroll/payslips/email-batch', {
        method: 'POST',
        body: JSON.stringify({ month: runMonth, year: runYear }),
      });
      onNotify('success', 'Pay Stub Emails Queued', `Dispatched ${res.queued} pay stub notifications.`);
    } catch (err) {
      onNotify('error', 'Email dispatch failed', err instanceof Error ? err.message : undefined);
    } finally {
      setEmailing(false);
    }
  };

  const handleDownloadFile = async (path: string, fallback: string, label: string) => {
    try {
      const fname = await downloadAuthenticatedFile(path, fallback);
      onNotify('success', `${label} Downloaded`, fname);
    } catch (err) {
      onNotify('error', `Failed to download ${label}`, err instanceof Error ? err.message : undefined);
    }
  };

  const handleSaveW4 = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingW4(true);
    try {
      await apiRequest('/api/payroll/tax-declarations', {
        method: 'POST',
        body: JSON.stringify({
          employeeId: isHrAdmin && w4EmployeeId ? Number(w4EmployeeId) : undefined,
          taxYear: w4TaxYear,
          filingStatus: w4FilingStatus,
          workState: w4WorkState,
          step2MultipleJobs: w4Step2,
          step3DependentsCredit: Number(w4Step3) || 0,
          step4aOtherIncome: Number(w4Step4a) || 0,
          step4bDeductions: Number(w4Step4b) || 0,
          step4cExtraWithholding: Number(w4Step4c) || 0,
          retirement401kPct: Number(w4401kPct) || 0,
          healthInsuranceMonthly: Number(w4HealthMonthly) || 0,
        }),
      });
      onNotify('success', 'Form W-4 Elections Saved', `2026 Federal & ${w4WorkState} state withholding updated.`);
      await loadData();
    } catch (err) {
      onNotify('error', 'Failed to save Form W-4', err instanceof Error ? err.message : undefined);
    } finally {
      setSavingW4(false);
    }
  };

  const handleCreateReimbursement = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingReimb(true);
    try {
      await apiRequest('/api/reimbursements', {
        method: 'POST',
        body: JSON.stringify({
          employeeId: isHrAdmin && reimbEmpId ? Number(reimbEmpId) : currentUser.employeeId,
          category: reimbCategory,
          amount: Number(reimbAmount),
          claimDate: reimbDate,
          description: reimbDesc.trim(),
        }),
      });
      setReimbDrawerOpen(false);
      setReimbAmount('');
      setReimbDesc('');
      onNotify('success', 'Expense Claim Submitted', 'Queued for HR/Finance approval.');
      await loadData();
    } catch (err) {
      onNotify('error', 'Failed to submit expense claim', err instanceof Error ? err.message : undefined);
    } finally {
      setSavingReimb(false);
    }
  };

  const handleDecideReimbursement = async (id: number, status: 'APPROVED' | 'REJECTED') => {
    try {
      await apiRequest(`/api/reimbursements/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      onNotify('success', `Expense Claim ${status}`, `Claim #${id} marked ${status}.`);
      await loadData();
    } catch (err) {
      onNotify('error', 'Update failed', err instanceof Error ? err.message : undefined);
    }
  };

  const periodPayslips = payslips.filter((p) => p.month === runMonth && p.year === runYear);
  const totalNetThisPeriod = periodPayslips.reduce((sum, p) => sum + p.netPayable, 0);
  const totalTaxesThisPeriod = periodPayslips.reduce(
    (sum, p) =>
      sum +
      (p.federalTaxDeduction || 0) +
      (p.stateTaxDeduction || 0) +
      (p.socialSecurityDeduction || 0) +
      (p.medicareDeduction || 0),
    0
  );

  return (
    <div className="space-y-6">
      {/* US Payroll & ACH Banner */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
        <div className="flex items-center gap-3.5">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-blue-600 text-white">
            <Landmark className="h-5 w-5" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-base font-bold text-slate-900">US Payroll, Tax &amp; ACH Direct Deposit</h2>
              <span className="rounded-full bg-blue-50 px-2.5 py-0.5 text-[11px] font-semibold text-blue-700 border border-blue-200">
                {gateway?.provider || 'SANDBOX'} · {gateway?.sandboxMode ? 'Sandbox' : 'Live'}
              </span>
            </div>
            <p className="text-xs text-slate-500">
              {companySettings.legalEntityName} · EIN <span className="font-mono">{companySettings.ein}</span> · IRS W-4, FICA, 50-State &amp; NACHA ACH
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {isHrAdmin && (
            <button
              type="button"
              onClick={() => {
                setEditingStructure(null);
                setCompModalOpen(true);
              }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800"
            >
              <Plus className="h-3.5 w-3.5" />
              Configure US Salary
            </button>
          )}
          <button
            type="button"
            onClick={() => setReimbDrawerOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            <Plus className="h-3.5 w-3.5" />
            Expense Claim
          </button>
        </div>
      </div>

      {/* Sub-tab Switcher */}
      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-3">
        {(
          [
            ['payslips', 'Pay Stubs & ACH Runs'],
            ['structures', 'US Compensation & Banks'],
            ['tax', 'Form W-4 & W-2 Tax Center'],
            ['reimbursements', 'Expense Reimbursements'],
          ] as Array<[SubTab, string]>
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setSubTab(id)}
            className={`rounded-lg px-3.5 py-2 text-xs font-semibold transition ${
              subTab === id
                ? 'bg-blue-600 text-white shadow-xs'
                : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-50'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {loading ? (
        <TableSkeleton rows={5} cols={6} />
      ) : subTab === 'payslips' ? (
        <div className="space-y-5">
          {/* Batch Controls (HR / Admin) */}
          {isHrAdmin && (
            <div className="rounded-2xl border border-slate-200 bg-white p-5 space-y-4">
              <div className="flex flex-wrap items-end justify-between gap-4">
                <div className="flex flex-wrap items-end gap-3">
                  <div>
                    <label className="block text-[11px] font-semibold uppercase text-slate-500">Pay Month</label>
                    <select
                      value={runMonth}
                      onChange={(e) => setRunMonth(Number(e.target.value))}
                      className="mt-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium"
                    >
                      {MONTH_NAMES.map((m, idx) => (
                        <option key={m} value={idx + 1}>{m}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold uppercase text-slate-500">Tax Year</label>
                    <input
                      type="number"
                      value={runYear}
                      onChange={(e) => setRunYear(Number(e.target.value))}
                      className="mt-1 w-24 rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold uppercase text-slate-500">US Payment Rail</label>
                    <select
                      value={payoutMode}
                      onChange={(e) => setPayoutMode(e.target.value as PayoutMode)}
                      className="mt-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium"
                    >
                      <option value="ACH">ACH Direct Deposit (PPD)</option>
                      <option value="SAME_DAY_ACH">Same-Day ACH</option>
                      <option value="WIRE">Fedwire</option>
                    </select>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleRunPayroll()}
                    disabled={runningBatch}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
                  >
                    {runningBatch ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
                    Run US Payroll
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleApproveBatch()}
                    disabled={approvingBatch}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                  >
                    {approvingBatch ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
                    Approve Batch
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDisburseAch()}
                    disabled={disbursing}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                  >
                    {disbursing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
                    Disburse {payoutMode}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleEmailPayStubs()}
                    disabled={emailing}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    <Mail className="h-3.5 w-3.5" />
                    Email Stubs
                  </button>
                </div>
              </div>

              {/* US Compliance & Bank Exports */}
              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-3.5">
                <div className="flex flex-wrap items-center gap-4 text-xs text-slate-600">
                  <span>Period Stubs: <strong className="font-mono text-slate-900">{periodPayslips.length}</strong></span>
                  <span>Total Taxes (Fed+State+FICA): <strong className="font-mono text-rose-700">{formatCurrency(totalTaxesThisPeriod)}</strong></span>
                  <span>Total Net ACH: <strong className="font-mono text-emerald-700">{formatCurrency(totalNetThisPeriod)}</strong></span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      void handleDownloadFile(
                        `/api/payroll/export-nacha?month=${runMonth}&year=${runYear}`,
                        `NorthstarHR_NACHA_${runYear}_${runMonth}.ach`,
                        'NACHA (.ach) File'
                      )
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-3 py-1.5 text-xs font-semibold text-blue-700 hover:bg-blue-100"
                  >
                    <Download className="h-3.5 w-3.5" />
                    NACHA (.ach)
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void handleDownloadFile(
                        `/api/payroll/export-ach-csv?month=${runMonth}&year=${runYear}`,
                        `NorthstarHR_ACH_${runYear}_${runMonth}.csv`,
                        'Corporate ACH CSV'
                      )
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    <FileSpreadsheet className="h-3.5 w-3.5" />
                    ACH CSV
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void handleDownloadFile(
                        `/api/payroll/statutory/form941?month=${runMonth}&year=${runYear}`,
                        `IRS_Form_941_${runYear}_${runMonth}.csv`,
                        'IRS Form 941 CSV'
                      )
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    <FileDown className="h-3.5 w-3.5" />
                    IRS Form 941 CSV
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void handleDownloadFile(
                        `/api/payroll/statutory/w2-csv?year=${runYear}`,
                        `IRS_Form_W2_${runYear}.csv`,
                        'IRS Form W-2 CSV'
                      )
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    <FileText className="h-3.5 w-3.5" />
                    Form W-2 CSV
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Pay Stubs Ledger Table */}
          <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
            {payslips.length === 0 ? (
              <EmptyState
                title="No US Pay Stubs Generated Yet"
                description="Run a monthly US payroll batch to calculate Form W-4 Federal/State taxes, FICA, and 401(k) deferrals."
              />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                    <tr>
                      <th className="px-4 py-3">Employee &amp; State</th>
                      <th className="px-4 py-3">Period</th>
                      <th className="px-4 py-3 text-right">Gross (USD)</th>
                      <th className="px-4 py-3 text-right">Fed + State</th>
                      <th className="px-4 py-3 text-right">FICA (SS+Med)</th>
                      <th className="px-4 py-3 text-right">401(k) + Health</th>
                      <th className="px-4 py-3 text-right">Net Pay</th>
                      <th className="px-4 py-3">ACH / Approval</th>
                      <th className="px-4 py-3 text-right">Pay Stub</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {payslips.map((p) => (
                      <tr key={p.id} className="hover:bg-slate-50/70">
                        <td className="px-4 py-3">
                          <div className="font-semibold text-slate-900">{p.employeeName}</div>
                          <div className="font-mono text-[11px] text-slate-500">
                            {p.employeeCode} · {p.workState || 'TX'} · ABA {p.abaRoutingNumber || '—'}
                          </div>
                        </td>
                        <td className="px-4 py-3 font-medium text-slate-700">
                          {MONTH_NAMES[p.month - 1]} {p.year}
                        </td>
                        <td className="px-4 py-3 text-right font-mono text-slate-900">
                          {formatCurrencyPrecise(p.grossEarnings)}
                        </td>
                        <td className="px-4 py-3 text-right font-mono text-rose-700">
                          -{formatCurrencyPrecise((p.federalTaxDeduction || 0) + (p.stateTaxDeduction || 0))}
                        </td>
                        <td className="px-4 py-3 text-right font-mono text-amber-700">
                          -{formatCurrencyPrecise((p.socialSecurityDeduction || 0) + (p.medicareDeduction || 0))}
                        </td>
                        <td className="px-4 py-3 text-right font-mono text-indigo-700">
                          -{formatCurrencyPrecise((p.retirement401kDeduction || 0) + (p.healthInsuranceDeduction || 0))}
                        </td>
                        <td className="px-4 py-3 text-right font-mono font-bold text-emerald-700">
                          {formatCurrencyPrecise(p.netPayable)}
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <StatusBadge status={p.disbursementStatus} />
                            {p.approvalStatus && <StatusBadge status={p.approvalStatus} />}
                          </div>
                          {p.traceNumber && (
                            <div className="mt-0.5 font-mono text-[10px] text-slate-500">
                              Trace: {p.traceNumber}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right">
                          <button
                            type="button"
                            onClick={() =>
                              void handleDownloadFile(
                                `/api/payroll/payslips/${p.id}/pdf`,
                                `PayStub_${p.employeeCode}_${p.year}_${p.month}.pdf`,
                                'US Pay Stub PDF'
                              )
                            }
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                          >
                            <FileDown className="h-3.5 w-3.5 text-blue-600" />
                            PDF
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      ) : subTab === 'structures' ? (
        <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-4 py-3">Employee &amp; State</th>
                  <th className="px-4 py-3">FLSA / Cycle</th>
                  <th className="px-4 py-3 text-right">Monthly Base</th>
                  <th className="px-4 py-3 text-right">401(k) / Health</th>
                  <th className="px-4 py-3 text-right">Est. Net Pay</th>
                  <th className="px-4 py-3">US Bank (ACH) &amp; SSN</th>
                  <th className="px-4 py-3">Verification</th>
                  {isHrAdmin && <th className="px-4 py-3 text-right">Actions</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {structures.map((s) => (
                  <tr key={s.id} className="hover:bg-slate-50/70">
                    <td className="px-4 py-3">
                      <div className="font-semibold text-slate-900">{s.employeeName}</div>
                      <div className="font-mono text-[11px] text-slate-500">
                        {s.employeeCode} · {s.departmentName} · {s.workState}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-slate-700">
                      <div>{formatEnumLabel(s.payType)}</div>
                      <div className="text-[11px] text-slate-500">{formatEnumLabel(s.payFrequency)}</div>
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-slate-900">
                      {formatCurrency(s.baseSalary)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-slate-600">
                      {formatCurrency(s.retirement401kDeduction)} / {formatCurrency(s.healthInsuranceDeduction)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono font-bold text-emerald-700">
                      {formatCurrency(s.netPayable)}
                    </td>
                    <td className="px-4 py-3 font-mono text-[11px] text-slate-600">
                      <div>{s.bankName} ({s.accountType}) {s.accountNumberMasked}</div>
                      <div>ABA {s.abaRoutingNumber} · SSN {s.ssnMasked}</div>
                    </td>
                    <td className="px-4 py-3">
                      <StatusBadge status={s.bankVerificationStatus} />
                    </td>
                    {isHrAdmin && (
                      <td className="px-4 py-3 text-right">
                        <button
                          type="button"
                          onClick={() => {
                            setEditingStructure(s);
                            setCompModalOpen(true);
                          }}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                        >
                          <Pencil className="h-3 w-3" />
                          Edit
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : subTab === 'tax' ? (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          {/* Form W-4 Election Editor */}
          <form onSubmit={(e) => void handleSaveW4(e)} className="lg:col-span-5 rounded-2xl border border-slate-200 bg-white p-5 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-slate-900">IRS Form W-4 Withholding Election</h3>
                <p className="text-xs text-slate-500">Calendar Tax Year {w4TaxYear} · 2026 IRS Pub 15-T Brackets</p>
              </div>
              <ShieldCheck className="h-5 w-5 text-blue-600" />
            </div>

            {isHrAdmin && (
              <div>
                <label className="block text-xs font-medium text-slate-700">Employee</label>
                <select
                  value={w4EmployeeId}
                  onChange={(e) => setW4EmployeeId(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                >
                  {activeEmployees.map((emp) => (
                    <option key={emp.id} value={emp.id}>
                      {emp.firstName} {emp.lastName} ({emp.employeeCode})
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700">Filing Status (Step 1c)</label>
                <select
                  value={w4FilingStatus}
                  onChange={(e) => setW4FilingStatus(e.target.value as typeof w4FilingStatus)}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
                >
                  <option value="SINGLE">Single</option>
                  <option value="MARRIED_FILING_JOINTLY">Married Filing Jointly</option>
                  <option value="HEAD_OF_HOUSEHOLD">Head of Household</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">Work State</label>
                <select
                  value={w4WorkState}
                  onChange={(e) => setW4WorkState(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-mono"
                >
                  {US_STATES.map((st) => <option key={st} value={st}>{st}</option>)}
                </select>
              </div>
            </div>

            <label className="flex items-center gap-2 text-xs text-slate-700">
              <input
                type="checkbox"
                checked={w4Step2}
                onChange={(e) => setW4Step2(e.target.checked)}
                className="rounded border-slate-300 text-blue-600"
              />
              <span>Step 2(c): Multiple Jobs or Spouse Works</span>
            </label>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700">Step 3: Dependents Credit ($)</label>
                <input type="number" value={w4Step3} onChange={(e) => setW4Step3(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono" />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">Step 4(c): Extra Monthly ($)</label>
                <input type="number" value={w4Step4c} onChange={(e) => setW4Step4c(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono" />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">401(k) Deferral (%)</label>
                <input type="number" step="0.5" value={w4401kPct} onChange={(e) => setW4401kPct(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono" />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">Health Insurance ($/mo)</label>
                <input type="number" value={w4HealthMonthly} onChange={(e) => setW4HealthMonthly(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono" />
              </div>
            </div>

            <div className="flex items-center justify-between pt-2">
              <button
                type="button"
                onClick={() =>
                  void handleDownloadFile(
                    `/api/payroll/tax-declarations/w2-pdf?taxYear=${w4TaxYear}${isHrAdmin && w4EmployeeId ? `&employeeId=${w4EmployeeId}` : ''}`,
                    `IRS_Form_W2_${w4TaxYear}.pdf`,
                    'IRS Form W-2 Summary PDF'
                  )
                }
                className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs font-semibold text-blue-700 hover:bg-blue-100"
              >
                <FileDown className="h-3.5 w-3.5" />
                Download Form W-2 PDF
              </button>
              <button
                type="submit"
                disabled={savingW4}
                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
              >
                {savingW4 ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <BadgeCheck className="h-3.5 w-3.5" />}
                Save W-4
              </button>
            </div>
          </form>

          {/* W-4 Elections Ledger */}
          <div className="lg:col-span-7 overflow-hidden rounded-2xl border border-slate-200 bg-white">
            <div className="border-b border-slate-200 bg-slate-50 px-5 py-3.5 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Building2 className="h-4 w-4 text-slate-500" />
                <h3 className="text-xs font-bold uppercase tracking-wide text-slate-700">
                  Active Form W-4 Elections ({w4TaxYear})
                </h3>
              </div>
              <input
                type="text"
                value={w4TaxYear}
                onChange={(e) => setW4TaxYear(e.target.value)}
                className="w-20 rounded border border-slate-300 bg-white px-2 py-1 text-xs font-mono"
              />
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-100 text-[11px] font-semibold uppercase text-slate-500">
                  <tr>
                    <th className="px-4 py-2.5">Employee</th>
                    <th className="px-4 py-2.5">Filing &amp; State</th>
                    <th className="px-4 py-2.5 text-right">401(k)</th>
                    <th className="px-4 py-2.5 text-right">Est. Annual Fed</th>
                    <th className="px-4 py-2.5 text-right">Est. Monthly Tax</th>
                    <th className="px-4 py-2.5 text-right">W-2</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {w4List.map((w) => (
                    <tr key={w.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-3 font-medium text-slate-900">
                        {w.employeeName} <span className="font-mono text-[11px] text-slate-500">({w.employeeCode})</span>
                      </td>
                      <td className="px-4 py-3 text-slate-700">
                        {formatEnumLabel(w.filingStatus)} · <span className="font-mono">{w.workState}</span>
                      </td>
                      <td className="px-4 py-3 text-right font-mono">{w.retirement401kPct}%</td>
                      <td className="px-4 py-3 text-right font-mono text-slate-800">
                        {formatCurrency(w.estimatedAnnualFederalTax || 0)}
                      </td>
                      <td className="px-4 py-3 text-right font-mono text-rose-700">
                        {formatCurrency(w.estimatedMonthlyTotalTax || 0)}/mo
                      </td>
                      <td className="px-4 py-3 text-right">
                        <button
                          type="button"
                          onClick={() =>
                            void handleDownloadFile(
                              `/api/payroll/tax-declarations/w2-pdf?taxYear=${w.taxYear}&employeeId=${w.employeeId}`,
                              `IRS_Form_W2_${w.employeeCode}_${w.taxYear}.pdf`,
                              'Form W-2 PDF'
                            )
                          }
                          className="text-blue-600 hover:underline font-semibold"
                        >
                          W-2 PDF
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      ) : (
        /* Expense Reimbursements */
        <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-4 py-3">Employee</th>
                  <th className="px-4 py-3">Category</th>
                  <th className="px-4 py-3">Date</th>
                  <th className="px-4 py-3">Description</th>
                  <th className="px-4 py-3 text-right">Amount (USD)</th>
                  <th className="px-4 py-3">Status</th>
                  {isHrAdmin && <th className="px-4 py-3 text-right">Decision</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {reimbursements.map((r) => (
                  <tr key={r.id} className="hover:bg-slate-50/70">
                    <td className="px-4 py-3 font-medium text-slate-900">{r.employeeName}</td>
                    <td className="px-4 py-3">{formatEnumLabel(r.category)}</td>
                    <td className="px-4 py-3 font-mono text-slate-600">{r.claimDate}</td>
                    <td className="px-4 py-3 text-slate-600">{r.description}</td>
                    <td className="px-4 py-3 text-right font-mono font-semibold text-slate-900">
                      {formatCurrencyPrecise(r.amount)}
                    </td>
                    <td className="px-4 py-3"><StatusBadge status={r.status} /></td>
                    {isHrAdmin && (
                      <td className="px-4 py-3 text-right space-x-2">
                        {r.status === 'PENDING' && (
                          <>
                            <button
                              type="button"
                              onClick={() => void handleDecideReimbursement(r.id, 'APPROVED')}
                              className="rounded bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-700"
                            >
                              Approve
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleDecideReimbursement(r.id, 'REJECTED')}
                              className="rounded bg-rose-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-rose-700"
                            >
                              Reject
                            </button>
                          </>
                        )}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* US Compensation Modal */}
      <CompensationSetupModal
        open={compModalOpen}
        onClose={() => setCompModalOpen(false)}
        activeEmployees={activeEmployees}
        existingStructures={structures}
        initialStructure={editingStructure}
        onSaved={({ employeeName, netPayable }) => {
          onNotify('success', 'US Compensation Saved', `${employeeName} — Est. Net ${formatCurrency(netPayable)}/mo.`);
          void loadData();
        }}
        onVerified={() => void loadData()}
        onNotify={onNotify}
      />

      {/* Expense Claim Drawer */}
      <SlideDrawer
        open={reimbDrawerOpen}
        onClose={() => setReimbDrawerOpen(false)}
        title="Submit Expense Reimbursement (USD)"
        subtitle="Approved expense claims are settled automatically on the next US payroll ACH run."
        widthClass="max-w-md"
      >
        <form onSubmit={(e) => void handleCreateReimbursement(e)} className="space-y-4">
          {isHrAdmin && (
            <div>
              <label className="block text-xs font-medium text-slate-700">Employee</label>
              <select
                value={reimbEmpId}
                onChange={(e) => setReimbEmpId(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                {activeEmployees.map((emp) => (
                  <option key={emp.id} value={emp.id}>
                    {emp.firstName} {emp.lastName} ({emp.employeeCode})
                  </option>
                ))}
              </select>
            </div>
          )}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700">Category</label>
              <select
                value={reimbCategory}
                onChange={(e) => setReimbCategory(e.target.value as ReimbursementCategory)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                <option value="TRAVEL">Travel</option>
                <option value="EQUIPMENT">Equipment</option>
                <option value="MEALS">Meals</option>
                <option value="LEARNING">Learning</option>
                <option value="INTERNET">Internet</option>
                <option value="OTHER">Other</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700">Amount (USD) *</label>
              <input
                type="number"
                step="0.01"
                required
                value={reimbAmount}
                onChange={(e) => setReimbAmount(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
              />
            </div>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700">Expense Date *</label>
            <input
              type="date"
              required
              value={reimbDate}
              onChange={(e) => setReimbDate(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700">Description *</label>
            <textarea
              rows={3}
              required
              value={reimbDesc}
              onChange={(e) => setReimbDesc(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <button
            type="submit"
            disabled={savingReimb}
            className="w-full rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
          >
            {savingReimb ? 'Submitting...' : 'Submit USD Expense Claim'}
          </button>
        </form>
      </SlideDrawer>
    </div>
  );
};
