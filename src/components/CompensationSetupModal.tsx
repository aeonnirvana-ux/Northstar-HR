import React, { useEffect, useState } from 'react';
import {
  X,
  Eye,
  EyeOff,
  ShieldCheck,
  Landmark,
  DollarSign,
  CheckCircle2,
  AlertCircle,
  Loader2,
  BadgeCheck,
} from 'lucide-react';
import { apiRequest, formatCurrency } from '../lib/api';
import type {
  BankAccountType,
  BankVerificationStatus,
  EmployeeSummary,
  PayFrequency,
  PayoutGatewayProvider,
  PayType,
  SalaryStructure,
} from '../types/hris';
import { StatusBadge } from './ui';

interface VerificationProof {
  contactId: string | null;
  fundAccountId: string | null;
  signature: string;
}

interface AchVerifyApiResponse {
  employeeId: number;
  provider: PayoutGatewayProvider;
  sandboxMode: boolean;
  bankVerificationStatus: BankVerificationStatus;
  gatewayContactId: string | null;
  gatewayFundAccountId: string | null;
  registeredName: string;
  accountNumberMasked: string;
  abaRoutingNumber: string;
  message: string;
  verificationProof: string | null;
}

interface CompensationSetupModalProps {
  open: boolean;
  onClose: () => void;
  activeEmployees: EmployeeSummary[];
  existingStructures: SalaryStructure[];
  initialStructure?: SalaryStructure | null;
  onSaved: (summary: { employeeName: string; netPayable: number }) => void;
  onVerified?: () => void;
  onNotify: (type: 'success' | 'error' | 'info', title: string, description?: string) => void;
}

const MAJOR_US_BANKS = [
  'JPMorgan Chase',
  'Bank of America',
  'Wells Fargo',
  'Citibank',
  'Capital One',
  'U.S. Bank',
  'Mercury',
];

const US_STATES = [
  'TX', 'CA', 'NY', 'WA', 'IL', 'MA', 'FL', 'GA', 'NC', 'VA',
  'CO', 'NJ', 'PA', 'OH', 'AZ', 'OR', 'TN', 'NV', 'UT', 'DC',
];

function isValidAbaRouting(code: string): boolean {
  const digits = code.replace(/\D/g, '');
  if (digits.length !== 9) return false;
  const d = digits.split('').map(Number);
  return (3 * (d[0] + d[3] + d[6]) + 7 * (d[1] + d[4] + d[7]) + (d[2] + d[5] + d[8])) % 10 === 0;
}

function isValidSsn(ssn: string): boolean {
  const digits = ssn.replace(/\D/g, '');
  if (digits.length !== 9) return false;
  const area = digits.slice(0, 3);
  const group = digits.slice(3, 5);
  const serial = digits.slice(5);
  if (area === '000' || area === '666' || area.startsWith('9')) return false;
  if (group === '00' || serial === '0000') return false;
  return true;
}

export const CompensationSetupModal: React.FC<CompensationSetupModalProps> = ({
  open,
  onClose,
  activeEmployees,
  existingStructures,
  initialStructure,
  onSaved,
  onVerified,
  onNotify,
}) => {
  const [employeeId, setEmployeeId] = useState('');
  const [payType, setPayType] = useState<PayType>('SALARIED_EXEMPT');
  const [payFrequency, setPayFrequency] = useState<PayFrequency>('BIWEEKLY');
  const [workState, setWorkState] = useState('TX');
  const [baseSalary, setBaseSalary] = useState('12000');
  const [bonusStipend, setBonusStipend] = useState('500');
  const [otherAllowances, setOtherAllowances] = useState('250');
  const [retirement401k, setRetirement401k] = useState('600');
  const [healthInsurance, setHealthInsurance] = useState('250');
  const [taxWithholding, setTaxWithholding] = useState('2600');

  const [accountHolderName, setAccountHolderName] = useState('');
  const [bankName, setBankName] = useState('JPMorgan Chase');
  const [accountType, setAccountType] = useState<BankAccountType>('CHECKING');
  const [accountNumber, setAccountNumber] = useState('');
  const [confirmAccountNumber, setConfirmAccountNumber] = useState('');
  const [showAccountNumber, setShowAccountNumber] = useState(false);
  const [abaRoutingNumber, setAbaRoutingNumber] = useState('021000021');
  const [ssn, setSsn] = useState('');
  const [i9Verified, setI9Verified] = useState(true);

  const [verificationStatus, setVerificationStatus] = useState<BankVerificationStatus>('UNVERIFIED');
  const [verificationProof, setVerificationProof] = useState<VerificationProof | null>(null);
  const [verificationMessage, setVerificationMessage] = useState<string | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [saving, setSaving] = useState(false);

  const selectedEmployeeId = Number(employeeId);
  const matchedExisting =
    initialStructure && initialStructure.employeeId === selectedEmployeeId
      ? initialStructure
      : existingStructures.find((s) => s.employeeId === selectedEmployeeId) || null;

  useEffect(() => {
    if (!open) return;
    const targetEmpId = initialStructure?.employeeId ?? activeEmployees[0]?.id ?? '';
    setEmployeeId(String(targetEmpId));
    setVerificationMessage(null);
    setVerificationProof(null);
  }, [open, initialStructure, activeEmployees]);

  useEffect(() => {
    if (!open || !selectedEmployeeId) return;
    const emp = activeEmployees.find((e) => e.id === selectedEmployeeId);
    const existing = existingStructures.find((s) => s.employeeId === selectedEmployeeId);
    if (existing) {
      setPayType(existing.payType || 'SALARIED_EXEMPT');
      setPayFrequency(existing.payFrequency || 'BIWEEKLY');
      setWorkState(existing.workState || 'TX');
      setBaseSalary(String(existing.baseSalary));
      setBonusStipend(String(existing.bonusStipend ?? 0));
      setOtherAllowances(String(existing.otherAllowances ?? 0));
      setRetirement401k(String(existing.retirement401kDeduction ?? 0));
      setHealthInsurance(String(existing.healthInsuranceDeduction ?? 250));
      setTaxWithholding(String(existing.taxDeduction ?? 0));
      setAccountHolderName(existing.accountHolderName || (emp ? `${emp.firstName} ${emp.lastName}` : ''));
      setBankName(existing.bankName || 'JPMorgan Chase');
      setAccountType(existing.accountType || 'CHECKING');
      setAbaRoutingNumber(existing.abaRoutingNumber || '021000021');
      setAccountNumber('');
      setConfirmAccountNumber('');
      setSsn('');
      setI9Verified(existing.i9Verified ?? true);
      setVerificationStatus(existing.bankVerificationStatus);
    } else if (emp) {
      setPayType('SALARIED_EXEMPT');
      setPayFrequency('BIWEEKLY');
      setWorkState('TX');
      setBaseSalary('12000');
      setBonusStipend('500');
      setOtherAllowances('250');
      setRetirement401k('600');
      setHealthInsurance('250');
      setTaxWithholding('2600');
      setAccountHolderName(`${emp.firstName} ${emp.lastName}`);
      setBankName('JPMorgan Chase');
      setAccountType('CHECKING');
      setAbaRoutingNumber('021000021');
      setAccountNumber('');
      setConfirmAccountNumber('');
      setSsn('');
      setI9Verified(true);
      setVerificationStatus('UNVERIFIED');
    }
  }, [open, selectedEmployeeId, activeEmployees, existingStructures]);

  if (!open) return null;

  const gross =
    Math.max(0, Number(baseSalary) || 0) +
    Math.max(0, Number(bonusStipend) || 0) +
    Math.max(0, Number(otherAllowances) || 0);
  const totalDeductions =
    Math.max(0, Number(retirement401k) || 0) +
    Math.max(0, Number(healthInsurance) || 0) +
    Math.max(0, Number(taxWithholding) || 0);
  const netPayable = Math.max(0, gross - totalDeductions);

  const handleVerifyBank = async () => {
    if (!selectedEmployeeId) return;
    if (!isValidAbaRouting(abaRoutingNumber)) {
      onNotify('error', 'Invalid ABA Routing Number', 'Enter a valid 9-digit US ABA routing number (e.g., 021000021).');
      return;
    }
    if (accountNumber && accountNumber !== confirmAccountNumber) {
      onNotify('error', 'Account numbers do not match', 'Confirm your US bank account number before verifying.');
      return;
    }
    setVerifying(true);
    setVerificationMessage(null);
    try {
      const res = await apiRequest<AchVerifyApiResponse>('/api/payroll/verify-bank', {
        method: 'POST',
        body: JSON.stringify({
          employeeId: selectedEmployeeId,
          accountHolderName: accountHolderName.trim() || undefined,
          bankName: bankName.trim() || undefined,
          accountNumber: accountNumber.trim() || undefined,
          abaRoutingNumber: abaRoutingNumber.replace(/\D/g, ''),
        }),
      });
      setVerificationStatus(res.bankVerificationStatus);
      setVerificationMessage(res.message);
      if (res.verificationProof) {
        setVerificationProof({
          contactId: res.gatewayContactId,
          fundAccountId: res.gatewayFundAccountId,
          signature: res.verificationProof,
        });
      }
      if (res.bankVerificationStatus === 'MICRO_DEPOSIT_VERIFIED' || res.bankVerificationStatus === 'PLAID_VERIFIED') {
        onNotify('success', 'US Bank Account Verified', res.message);
        onVerified?.();
      } else {
        onNotify('error', 'Bank Verification Failed', res.message);
      }
    } catch (err) {
      onNotify('error', 'Verification failed', err instanceof Error ? err.message : 'Unable to verify US bank account.');
    } finally {
      setVerifying(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedEmployeeId) return;
    if (!isValidAbaRouting(abaRoutingNumber)) {
      onNotify('error', 'Invalid ABA Routing', 'Enter a checksum-valid 9-digit US ABA routing number (e.g., 021000021).');
      return;
    }
    if (!matchedExisting && !accountNumber.trim()) {
      onNotify('error', 'Bank account required', 'Enter a US bank account number for direct deposit.');
      return;
    }
    if (accountNumber.trim() && accountNumber.trim() !== confirmAccountNumber.trim()) {
      onNotify('error', 'Account mismatch', 'Bank account number and confirmation must match.');
      return;
    }
    if (!matchedExisting && !isValidSsn(ssn)) {
      onNotify('error', 'Valid SSN required', 'Enter a valid US SSN (XXX-XX-XXXX) for IRS Form W-2 reporting.');
      return;
    }
    if (ssn.trim() && !isValidSsn(ssn)) {
      onNotify('error', 'Invalid SSN', 'Enter a valid US SSN in XXX-XX-XXXX format.');
      return;
    }

    setSaving(true);
    try {
      await apiRequest('/api/payroll/structures', {
        method: 'POST',
        body: JSON.stringify({
          employeeId: selectedEmployeeId,
          payType,
          payFrequency,
          baseSalary: Number(baseSalary) || 0,
          bonusStipend: Number(bonusStipend) || 0,
          otherAllowances: Number(otherAllowances) || 0,
          retirement401kDeduction: Number(retirement401k) || 0,
          healthInsuranceDeduction: Number(healthInsurance) || 0,
          taxDeduction: Number(taxWithholding) || 0,
          accountHolderName: accountHolderName.trim(),
          bankName: bankName.trim(),
          accountNumber: accountNumber.trim() || undefined,
          abaRoutingNumber: abaRoutingNumber.replace(/\D/g, ''),
          accountType,
          ssn: ssn.trim() || undefined,
          workState,
          i9Verified,
          verificationProof: verificationProof || undefined,
        }),
      });
      const emp = activeEmployees.find((x) => x.id === selectedEmployeeId);
      onSaved({
        employeeName: emp ? `${emp.firstName} ${emp.lastName}` : `Employee #${selectedEmployeeId}`,
        netPayable,
      });
      onClose();
    } catch (err) {
      onNotify('error', 'Save failed', err instanceof Error ? err.message : 'Unable to save compensation.');
    } finally {
      setSaving(false);
    }
  };

  const isVerified = verificationStatus === 'MICRO_DEPOSIT_VERIFIED' || verificationStatus === 'PLAID_VERIFIED';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-sm">
      <div className="relative flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-6 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-blue-600 text-white">
              <DollarSign className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                US Compensation &amp; ACH Direct Deposit Setup
              </h2>
              <p className="text-xs text-slate-500">
                AES-256-GCM encrypted SSN &amp; bank details · 9-digit ABA checksum · Form W-2 / ACH ready
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-200/70 hover:text-slate-700"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSave(e)} className="flex-1 space-y-5 overflow-y-auto p-6">
          {/* Employee & US Classification */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="sm:col-span-1">
              <label className="block text-xs font-medium text-slate-700">Employee *</label>
              <select
                value={employeeId}
                onChange={(e) => setEmployeeId(e.target.value)}
                disabled={Boolean(initialStructure)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm disabled:bg-slate-100"
              >
                {activeEmployees.map((emp) => (
                  <option key={emp.id} value={emp.id}>
                    {emp.firstName} {emp.lastName} ({emp.employeeCode})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700">FLSA Classification *</label>
              <select
                value={payType}
                onChange={(e) => setPayType(e.target.value as PayType)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                <option value="SALARIED_EXEMPT">Salaried (Exempt)</option>
                <option value="HOURLY_NON_EXEMPT">Hourly (Non-Exempt / OT)</option>
              </select>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-xs font-medium text-slate-700">Pay Cycle</label>
                <select
                  value={payFrequency}
                  onChange={(e) => setPayFrequency(e.target.value as PayFrequency)}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm"
                >
                  <option value="BIWEEKLY">Bi-Weekly</option>
                  <option value="SEMIMONTHLY">Semi-Monthly</option>
                  <option value="MONTHLY">Monthly</option>
                  <option value="WEEKLY">Weekly</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">Work State</label>
                <select
                  value={workState}
                  onChange={(e) => setWorkState(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm font-mono"
                >
                  {US_STATES.map((st) => (
                    <option key={st} value={st}>{st}</option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          {/* Monthly Earnings & Pre-Tax / Tax Deductions */}
          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 space-y-3">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-600">
              Monthly Earnings &amp; US Deductions (USD)
            </h3>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              <div>
                <label className="block text-xs font-medium text-slate-700">Monthly Base Salary ($)</label>
                <input
                  type="number"
                  step="0.01"
                  value={baseSalary}
                  onChange={(e) => setBaseSalary(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">Bonus / Stipend ($)</label>
                <input
                  type="number"
                  step="0.01"
                  value={bonusStipend}
                  onChange={(e) => setBonusStipend(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">Other Allowances ($)</label>
                <input
                  type="number"
                  step="0.01"
                  value={otherAllowances}
                  onChange={(e) => setOtherAllowances(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">401(k) Deferral ($)</label>
                <input
                  type="number"
                  step="0.01"
                  value={retirement401k}
                  onChange={(e) => setRetirement401k(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">Health / Dental (Sec. 125)</label>
                <input
                  type="number"
                  step="0.01"
                  value={healthInsurance}
                  onChange={(e) => setHealthInsurance(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">Est. Fed + State + FICA ($)</label>
                <input
                  type="number"
                  step="0.01"
                  value={taxWithholding}
                  onChange={(e) => setTaxWithholding(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-mono"
                />
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-white px-4 py-2.5 border border-slate-200 text-xs">
              <span>Gross: <strong className="font-mono text-slate-900">{formatCurrency(gross)}</strong></span>
              <span>Deductions: <strong className="font-mono text-rose-700">-{formatCurrency(totalDeductions)}</strong></span>
              <span>Est. Net Pay: <strong className="font-mono text-sm text-emerald-700">{formatCurrency(netPayable)}/mo</strong></span>
            </div>
          </div>

          {/* US Banking (ACH) & SSN */}
          <div className="rounded-xl border border-slate-200 p-4 space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Landmark className="h-4 w-4 text-blue-600" />
                <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-700">
                  US ACH Direct Deposit &amp; Tax Identity (AES-256 Encrypted)
                </h3>
              </div>
              <StatusBadge status={verificationStatus} />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="block text-xs font-medium text-slate-700">Account Holder Name *</label>
                <input
                  type="text"
                  value={accountHolderName}
                  onChange={(e) => setAccountHolderName(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div className="col-span-2">
                  <label className="block text-xs font-medium text-slate-700">US Bank Name *</label>
                  <input
                    list="us-banks"
                    value={bankName}
                    onChange={(e) => setBankName(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                  <datalist id="us-banks">
                    {MAJOR_US_BANKS.map((b) => <option key={b} value={b} />)}
                  </datalist>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700">Type</label>
                  <select
                    value={accountType}
                    onChange={(e) => setAccountType(e.target.value as BankAccountType)}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2 py-2 text-sm"
                  >
                    <option value="CHECKING">Checking</option>
                    <option value="SAVINGS">Savings</option>
                  </select>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="block text-xs font-medium text-slate-700">
                  Account Number {matchedExisting ? `(Current: ${matchedExisting.accountNumberMasked})` : '*'}
                </label>
                <div className="relative mt-1">
                  <input
                    type={showAccountNumber ? 'text' : 'password'}
                    value={accountNumber}
                    onChange={(e) => setAccountNumber(e.target.value.replace(/\D/g, ''))}
                    placeholder={matchedExisting ? 'Leave blank to keep existing' : '4–17 digit account #'}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 pr-9 text-sm font-mono"
                  />
                  <button
                    type="button"
                    onClick={() => setShowAccountNumber((s) => !s)}
                    className="absolute right-2.5 top-2.5 text-slate-400 hover:text-slate-600"
                  >
                    {showAccountNumber ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">Confirm Account Number</label>
                <input
                  type={showAccountNumber ? 'text' : 'password'}
                  value={confirmAccountNumber}
                  onChange={(e) => setConfirmAccountNumber(e.target.value.replace(/\D/g, ''))}
                  placeholder="Re-enter account number"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="block text-xs font-medium text-slate-700">9-Digit ABA Routing Number *</label>
                <input
                  type="text"
                  maxLength={9}
                  value={abaRoutingNumber}
                  onChange={(e) => setAbaRoutingNumber(e.target.value.replace(/\D/g, ''))}
                  placeholder="e.g., 021000021"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">
                  Social Security Number (SSN) {matchedExisting ? `(Current: ${matchedExisting.ssnMasked})` : '*'}
                </label>
                <input
                  type="password"
                  value={ssn}
                  onChange={(e) => setSsn(e.target.value)}
                  placeholder={matchedExisting ? 'Leave blank to keep encrypted SSN' : 'XXX-XX-XXXX'}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <label className="inline-flex items-center gap-2 text-xs text-slate-700">
                <input
                  type="checkbox"
                  checked={i9Verified}
                  onChange={(e) => setI9Verified(e.target.checked)}
                  className="rounded border-slate-300 text-blue-600"
                />
                <span>USCIS Form I-9 / E-Verify Employment Eligibility Verified</span>
              </label>

              <button
                type="button"
                onClick={() => void handleVerifyBank()}
                disabled={verifying}
                className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-3 py-1.5 text-xs font-semibold text-blue-700 hover:bg-blue-100 disabled:opacity-50"
              >
                {verifying ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <BadgeCheck className="h-3.5 w-3.5" />}
                {isVerified ? 'Re-Verify via ACH Micro-Deposit' : 'Verify Bank via ACH Micro-Deposit'}
              </button>
            </div>

            {verificationMessage && (
              <div
                className={`flex items-start gap-2 rounded-lg border p-3 text-xs ${
                  isVerified
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                    : 'border-rose-200 bg-rose-50 text-rose-800'
                }`}
              >
                {isVerified ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" /> : <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />}
                <span>{verificationMessage}</span>
              </div>
            )}
          </div>

          <div className="flex items-center justify-end gap-2.5 border-t border-slate-200 pt-4">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
            >
              {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <ShieldCheck className="h-4 w-4" />}
              Save US Compensation Profile
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
