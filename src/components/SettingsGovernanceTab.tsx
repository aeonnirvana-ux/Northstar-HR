import React, { useCallback, useEffect, useState } from 'react';
import {
  Building2,
  Scale,
  ShieldAlert,
  Save,
  Plus,
  Trash2,
  Download,
  Search,
  RefreshCw,
  AlertTriangle,
  Calendar,
  CheckCircle2,
  Users,
  FolderKanban,
  Cpu,
  Play,
  UserPlus,
} from 'lucide-react';
import { apiFetchRaw, apiRequest, formatEnumLabel, formatInr } from '../lib/api';
import type {
  AuditLogRecord,
  AuthRole,
  AuthUser,
  BackgroundJobRecord,
  CompanySettings,
  Department,
  EmployeeSummary,
  HolidayItem,
  PolicyConfiguration,
  ToastMessage,
  UserAccountRecord,
} from '../types/hris';
import { SectionCard, StatusBadge } from './ui';

type SettingsSubTab = 'company' | 'departments' | 'users' | 'policies' | 'jobs' | 'audit';

interface SettingsGovernanceTabProps {
  currentUser: AuthUser;
  companySettings: CompanySettings;
  departments: Department[];
  allEmployees: EmployeeSummary[];
  onCompanySettingsUpdated: (updated: CompanySettings) => void;
  onDataCleared: () => void;
  onNotify: (type: ToastMessage['type'], title: string, description?: string) => void;
}

const ACCENT_SWATCHES = [
  { label: 'Corporate Blue', hex: '#1d4ed8' },
  { label: 'Indigo Slate', hex: '#4338ca' },
  { label: 'Emerald Trust', hex: '#047857' },
  { label: 'Teal Ledger', hex: '#0f766e' },
  { label: 'Charcoal Ink', hex: '#1e293b' },
];

const AUDIT_MODULES = [
  'ALL',
  'AUTH',
  'EMPLOYEES',
  'ATTENDANCE',
  'PAYROLL',
  'DOCUMENT_VAULT',
  'OFFER_LETTERS',
  'ASSETS',
  'PERFORMANCE',
  'OFFBOARDING',
  'LEADERSHIP',
  'SECURITY',
  'SETTINGS',
];

export const SettingsGovernanceTab: React.FC<SettingsGovernanceTabProps> = ({
  currentUser,
  companySettings,
  departments,
  allEmployees,
  onCompanySettingsUpdated,
  onDataCleared,
  onNotify,
}) => {
  const [subTab, setSubTab] = useState<SettingsSubTab>('company');

  // Departments CRUD state
  const [deptCode, setDeptCode] = useState('');
  const [deptName, setDeptName] = useState('');
  const [deptCostCenter, setDeptCostCenter] = useState('');
  const [savingDept, setSavingDept] = useState(false);

  // User Accounts Management state
  const [users, setUsers] = useState<UserAccountRecord[]>([]);
  const [loadingUsers, setLoadingUsers] = useState(false);
  const [newUserName, setNewUserName] = useState('');
  const [newUserEmail, setNewUserEmail] = useState('');
  const [newUserRole, setNewUserRole] = useState<AuthRole>('EMPLOYEE');
  const [newUserEmpId, setNewUserEmpId] = useState('');
  const [creatingUser, setCreatingUser] = useState(false);
  const [lastTempPassword, setLastTempPassword] = useState<{ email: string; password: string } | null>(null);

  // Background Jobs & Maintenance state
  const [jobs, setJobs] = useState<BackgroundJobRecord[]>([]);
  const [loadingJobs, setLoadingJobs] = useState(false);
  const [runningJobs, setRunningJobs] = useState(false);

  // Sub-Tab A: Company Branding & Profile
  const [companyForm, setCompanyForm] = useState<CompanySettings>(companySettings);
  const [savingCompany, setSavingCompany] = useState(false);

  // Clear Sample Data Handover Modal
  const [clearModalOpen, setClearModalOpen] = useState(false);
  const [confirmPhrase, setConfirmPhrase] = useState('');
  const [clearingData, setClearingData] = useState(false);

  // Sub-Tab B: Leave & Indian Statutory Policies
  const [policy, setPolicy] = useState<PolicyConfiguration | null>(null);
  const [loadingPolicy, setLoadingPolicy] = useState(true);
  const [savingPolicy, setSavingPolicy] = useState(false);
  const [newHolidayDate, setNewHolidayDate] = useState('2027-01-26');
  const [newHolidayName, setNewHolidayName] = useState('');
  const [newHolidayType, setNewHolidayType] = useState<HolidayItem['type']>('FEDERAL');

  // Sub-Tab C: Audit Logs
  const [auditLogs, setAuditLogs] = useState<AuditLogRecord[]>([]);
  const [loadingLogs, setLoadingLogs] = useState(false);
  const [auditSearch, setAuditSearch] = useState('');
  const [auditModule, setAuditModule] = useState('ALL');
  const [exportingCsv, setExportingCsv] = useState(false);

  useEffect(() => {
    setCompanyForm(companySettings);
  }, [companySettings]);

  const loadPolicies = useCallback(async () => {
    setLoadingPolicy(true);
    try {
      const data = await apiRequest<PolicyConfiguration>('/api/settings/policies');
      setPolicy(data);
    } catch (err) {
      onNotify('error', 'Failed to load policy rules', err instanceof Error ? err.message : undefined);
    } finally {
      setLoadingPolicy(false);
    }
  }, [onNotify]);

  const loadAuditLogs = useCallback(async () => {
    setLoadingLogs(true);
    try {
      const params = new URLSearchParams();
      if (auditSearch.trim()) params.set('search', auditSearch.trim());
      if (auditModule !== 'ALL') params.set('module', auditModule);
      const data = await apiRequest<AuditLogRecord[]>(`/api/audit-logs?${params.toString()}`);
      setAuditLogs(data);
    } catch (err) {
      onNotify('error', 'Failed to load audit logs', err instanceof Error ? err.message : undefined);
    } finally {
      setLoadingLogs(false);
    }
  }, [auditModule, auditSearch, onNotify]);

  const loadUsers = useCallback(async () => {
    setLoadingUsers(true);
    try {
      const data = await apiRequest<UserAccountRecord[]>('/api/users');
      setUsers(data);
    } catch (err) {
      onNotify('error', 'Failed to load user accounts', err instanceof Error ? err.message : undefined);
    } finally {
      setLoadingUsers(false);
    }
  }, [onNotify]);

  const loadJobs = useCallback(async () => {
    setLoadingJobs(true);
    try {
      const data = await apiRequest<BackgroundJobRecord[]>('/api/jobs?limit=50');
      setJobs(data);
    } catch (err) {
      onNotify('error', 'Failed to load background jobs', err instanceof Error ? err.message : undefined);
    } finally {
      setLoadingJobs(false);
    }
  }, [onNotify]);

  useEffect(() => {
    void loadPolicies();
  }, [loadPolicies]);

  useEffect(() => {
    if (subTab === 'audit') {
      void loadAuditLogs();
    } else if (subTab === 'users') {
      void loadUsers();
    } else if (subTab === 'jobs') {
      void loadJobs();
    }
  }, [subTab, loadAuditLogs, loadUsers, loadJobs]);

  const handleCreateDepartment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!deptCode.trim() || !deptName.trim() || !deptCostCenter.trim()) return;
    setSavingDept(true);
    try {
      await apiRequest('/api/departments', {
        method: 'POST',
        body: JSON.stringify({
          code: deptCode.trim().toUpperCase(),
          name: deptName.trim(),
          costCenter: deptCostCenter.trim().toUpperCase(),
        }),
      });
      setDeptCode('');
      setDeptName('');
      setDeptCostCenter('');
      onNotify('success', 'Department created');
      onDataCleared();
    } catch (err) {
      onNotify('error', 'Failed to create department', err instanceof Error ? err.message : undefined);
    } finally {
      setSavingDept(false);
    }
  };

  const handleDeleteDepartment = async (dept: Department) => {
    if (!window.confirm(`Archive unused department "${dept.name}" (${dept.code})?`)) return;
    try {
      await apiRequest(`/api/departments/${dept.id}`, { method: 'DELETE' });
      onNotify('success', `Department ${dept.code} archived`);
      onDataCleared();
    } catch (err) {
      onNotify('error', 'Cannot delete department', err instanceof Error ? err.message : undefined);
    }
  };

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreatingUser(true);
    setLastTempPassword(null);
    try {
      const res = await apiRequest<{
        user: AuthUser;
        devTemporaryPassword?: string;
      }>('/api/users', {
        method: 'POST',
        body: JSON.stringify({
          displayName: newUserName.trim(),
          email: newUserEmail.trim(),
          role: newUserRole,
          employeeId: newUserEmpId ? Number(newUserEmpId) : null,
        }),
      });
      if (res.devTemporaryPassword) {
        setLastTempPassword({ email: res.user.email, password: res.devTemporaryPassword });
      }
      setNewUserName('');
      setNewUserEmail('');
      setNewUserEmpId('');
      onNotify(
        'success',
        'User account provisioned',
        `Welcome email queued for ${res.user.email} (password change required on first login).`
      );
      await loadUsers();
    } catch (err) {
      onNotify('error', 'User creation failed', err instanceof Error ? err.message : undefined);
    } finally {
      setCreatingUser(false);
    }
  };

  const handleToggleUserActive = async (u: UserAccountRecord) => {
    try {
      await apiRequest(`/api/users/${u.userId}`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive: !u.isActive }),
      });
      onNotify(
        'success',
        u.isActive ? `Deactivated ${u.email}` : `Reactivated ${u.email}`,
        u.isActive ? 'All active login sessions were immediately revoked.' : undefined
      );
      await loadUsers();
    } catch (err) {
      onNotify('error', 'User update failed', err instanceof Error ? err.message : undefined);
    }
  };

  const handleUpdateUserRole = async (u: UserAccountRecord, role: AuthRole) => {
    try {
      await apiRequest(`/api/users/${u.userId}`, {
        method: 'PATCH',
        body: JSON.stringify({ role }),
      });
      onNotify('success', `Updated role for ${u.displayName}`, formatEnumLabel(role));
      await loadUsers();
    } catch (err) {
      onNotify('error', 'Role update failed', err instanceof Error ? err.message : undefined);
    }
  };

  const handleRunMaintenance = async (opts: {
    runPruneSessions: boolean;
    runExpireOffers: boolean;
    runMonthlyLeaveAccrual: boolean;
  }) => {
    setRunningJobs(true);
    try {
      const res = await apiRequest<{ queued: string[]; processed: number; failed: number }>(
        '/api/jobs/maintenance',
        {
          method: 'POST',
          body: JSON.stringify(opts),
        }
      );
      onNotify(
        'success',
        'Maintenance sweep completed',
        `Executed ${res.queued.join(', ')} · processed=${res.processed}, failed=${res.failed}.`
      );
      await loadJobs();
    } catch (err) {
      onNotify('error', 'Maintenance failed', err instanceof Error ? err.message : undefined);
    } finally {
      setRunningJobs(false);
    }
  };

  const handleSaveCompany = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingCompany(true);
    try {
      const updated = await apiRequest<CompanySettings>('/api/settings/company', {
        method: 'PUT',
        body: JSON.stringify({
          companyName: companyForm.companyName,
          legalEntityName: companyForm.legalEntityName,
          registeredAddress: companyForm.registeredAddress,
          ein: companyForm.ein,
          stateTaxId: companyForm.stateTaxId,
          sutaAccountNumber: companyForm.sutaAccountNumber,
          brandAccentColor: companyForm.brandAccentColor,
        }),
      });
      onCompanySettingsUpdated(updated);
      onNotify(
        'success',
        'US company profile saved',
        `Sidebar, Login portal, Offer Letters, Pay Stubs, and Form W-2 now display "${updated.companyName}".`
      );
    } catch (err) {
      onNotify('error', 'Failed to update company settings', err instanceof Error ? err.message : undefined);
    } finally {
      setSavingCompany(false);
    }
  };

  const handleSavePolicy = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!policy) return;
    setSavingPolicy(true);
    try {
      const updated = await apiRequest<PolicyConfiguration>('/api/settings/policies', {
        method: 'PUT',
        body: JSON.stringify({
          ptoQuota: policy.ptoQuota,
          sickLeaveQuota: policy.sickLeaveQuota,
          floatingHolidayQuota: policy.floatingHolidayQuota,
          retirement401kDefaultPct: policy.retirement401kDefaultPct,
          retirement401kEmployerMatchPct: policy.retirement401kEmployerMatchPct,
          socialSecurityPct: policy.socialSecurityPct,
          socialSecurityWageBase: policy.socialSecurityWageBase,
          medicarePct: policy.medicarePct,
          additionalMedicarePct: policy.additionalMedicarePct,
          additionalMedicareThreshold: policy.additionalMedicareThreshold,
          futaPct: policy.futaPct,
          sutaPct: policy.sutaPct,
          defaultStateTaxPct: policy.defaultStateTaxPct,
          defaultPayFrequency: policy.defaultPayFrequency,
          holidays: policy.holidays,
        }),
      });
      setPolicy(updated);
      onNotify(
        'success',
        'US PTO & Federal/State payroll rules saved',
        `401(k) ${updated.retirement401kDefaultPct}%/${updated.retirement401kEmployerMatchPct}% match, FICA ${updated.socialSecurityPct}%/${updated.medicarePct}%, ${updated.holidays.length} holidays active.`
      );
    } catch (err) {
      onNotify('error', 'Failed to update policy rules', err instanceof Error ? err.message : undefined);
    } finally {
      setSavingPolicy(false);
    }
  };

  const handleAddHoliday = () => {
    if (!policy) return;
    if (!newHolidayName.trim() || !/^\d{4}-\d{2}-\d{2}$/.test(newHolidayDate)) {
      onNotify('error', 'Enter both a valid YYYY-MM-DD date and holiday name.');
      return;
    }
    const nextItem: HolidayItem = {
      id: `hol-${Date.now()}`,
      date: newHolidayDate,
      name: newHolidayName.trim(),
      type: newHolidayType,
    };
    const nextHolidays = [...policy.holidays, nextItem].sort((a, b) => a.date.localeCompare(b.date));
    setPolicy({ ...policy, holidays: nextHolidays });
    setNewHolidayName('');
  };

  const handleRemoveHoliday = (id: string) => {
    if (!policy) return;
    setPolicy({ ...policy, holidays: policy.holidays.filter((h) => h.id !== id) });
  };

  const handleExportAuditCsv = async () => {
    setExportingCsv(true);
    try {
      const qs = auditModule !== 'ALL' ? `?module=${encodeURIComponent(auditModule)}` : '';
      const res = await apiFetchRaw(`/api/audit-logs/export-csv${qs}`);
      if (!res.ok) throw new Error('Failed to export audit trail CSV');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `audit_logs_${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      onNotify('success', 'Audit trail exported', 'Security & compliance CSV downloaded.');
    } catch (err) {
      onNotify('error', 'Audit export failed', err instanceof Error ? err.message : undefined);
    } finally {
      setExportingCsv(false);
    }
  };

  const handleClearSampleData = async () => {
    if (confirmPhrase.trim() !== 'CLEAR SAMPLE DATA') return;
    setClearingData(true);
    try {
      const res = await apiRequest<{ cleared: boolean; removedEmployees: number }>(
        '/api/settings/clear-sample-data',
        {
          method: 'POST',
          body: JSON.stringify({ confirmationPhrase: confirmPhrase.trim() }),
        }
      );
      onNotify(
        'success',
        'Sample data cleared cleanly',
        `Removed ${res.removedEmployees} sample profiles. Your admin session, departments, and statutory policies remain intact for live CSV import.`
      );
      setClearModalOpen(false);
      setConfirmPhrase('');
      onDataCleared();
    } catch (err) {
      onNotify('error', 'Clear sample data failed', err instanceof Error ? err.message : undefined);
    } finally {
      setClearingData(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Sub-Tab Switcher */}
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 pb-3">
        {[
          { id: 'company' as const, label: 'Company Branding', icon: Building2 },
          { id: 'departments' as const, label: `Departments (${departments.length})`, icon: FolderKanban },
          { id: 'users' as const, label: 'Users & Access', icon: Users },
          { id: 'policies' as const, label: 'Leave & Statutory Rules', icon: Scale },
          { id: 'jobs' as const, label: 'Background Jobs', icon: Cpu },
          { id: 'audit' as const, label: 'Immutable Audit Logs', icon: ShieldAlert },
        ].map((item) => {
          const Icon = item.icon;
          const active = subTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setSubTab(item.id)}
              className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors ${
                active
                  ? 'bg-slate-900 text-white'
                  : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-100'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {item.label}
            </button>
          );
        })}
      </div>

      {/* SUB-TAB A: COMPANY BRANDING & LEGAL ENTITY */}
      {subTab === 'company' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="lg:col-span-2">
            <SectionCard
              title="Organization Branding & US Federal / State Tax Registration"
              subtitle="Updates sidebar branding, Login screen, Offer Letter templates, and Pay Stub headers globally."
            >
              <form onSubmit={handleSaveCompany} className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700">
                      Company Display Name
                    </label>
                    <input
                      type="text"
                      value={companyForm.companyName}
                      onChange={(e) =>
                        setCompanyForm((prev) => ({ ...prev, companyName: e.target.value }))
                      }
                      className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:outline-none"
                      required
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700">
                      Registered Legal Entity Name
                    </label>
                    <input
                      type="text"
                      value={companyForm.legalEntityName}
                      onChange={(e) =>
                        setCompanyForm((prev) => ({ ...prev, legalEntityName: e.target.value }))
                      }
                      className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:outline-none"
                      required
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700">
                    Registered Office Address
                  </label>
                  <textarea
                    rows={2}
                    value={companyForm.registeredAddress}
                    onChange={(e) =>
                      setCompanyForm((prev) => ({ ...prev, registeredAddress: e.target.value }))
                    }
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:outline-none"
                    required
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700">
                      Federal EIN (XX-XXXXXXX)
                    </label>
                    <input
                      type="text"
                      value={companyForm.ein}
                      onChange={(e) =>
                        setCompanyForm((prev) => ({ ...prev, ein: e.target.value }))
                      }
                      maxLength={10}
                      placeholder="84-3921048"
                      className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
                      required
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700">
                      State Withholding Tax ID
                    </label>
                    <input
                      type="text"
                      value={companyForm.stateTaxId}
                      onChange={(e) =>
                        setCompanyForm((prev) => ({
                          ...prev,
                          stateTaxId: e.target.value.toUpperCase(),
                        }))
                      }
                      className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs uppercase text-slate-900 focus:border-blue-600 focus:outline-none"
                      required
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700">
                      SUTA Account Number
                    </label>
                    <input
                      type="text"
                      value={companyForm.sutaAccountNumber}
                      onChange={(e) =>
                        setCompanyForm((prev) => ({
                          ...prev,
                          sutaAccountNumber: e.target.value.toUpperCase(),
                        }))
                      }
                      className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs uppercase text-slate-900 focus:border-blue-600 focus:outline-none"
                      required
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700">
                    Brand Accent Color
                  </label>
                  <div className="mt-2 flex flex-wrap items-center gap-2.5">
                    {ACCENT_SWATCHES.map((swatch) => {
                      const selected =
                        companyForm.brandAccentColor.toLowerCase() === swatch.hex.toLowerCase();
                      return (
                        <button
                          key={swatch.hex}
                          type="button"
                          onClick={() =>
                            setCompanyForm((prev) => ({ ...prev, brandAccentColor: swatch.hex }))
                          }
                          className={`inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-xs font-medium ${
                            selected
                              ? 'border-slate-900 bg-slate-100 text-slate-900'
                              : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                          }`}
                        >
                          <span
                            className="h-3.5 w-3.5 rounded-full border border-black/10"
                            style={{ backgroundColor: swatch.hex }}
                          />
                          {swatch.label}
                        </button>
                      );
                    })}
                    <input
                      type="text"
                      value={companyForm.brandAccentColor}
                      onChange={(e) =>
                        setCompanyForm((prev) => ({ ...prev, brandAccentColor: e.target.value }))
                      }
                      maxLength={7}
                      aria-label="Custom brand hex color"
                      className="w-24 rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono text-xs text-slate-800"
                    />
                  </div>
                </div>

                <div className="pt-2 flex justify-end">
                  <button
                    type="submit"
                    disabled={savingCompany}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-60"
                  >
                    <Save className="h-3.5 w-3.5" />
                    {savingCompany ? 'Saving Profile...' : 'Save Company Branding'}
                  </button>
                </div>
              </form>
            </SectionCard>
          </div>

          {/* Client Handover Utility */}
          <div className="space-y-4">
            <SectionCard
              title="Live Brand Preview"
              subtitle="Instant preview across sidebar & documents"
            >
              <div className="rounded-xl bg-slate-950 p-4 text-white">
                <div className="flex items-center gap-3">
                  <span className="h-9 w-12 rounded-lg bg-white px-1.5 py-1 flex items-center justify-center shadow-sm shrink-0">
                    <img
                      src="/company-logo.png"
                      alt={`${companyForm.companyName} logo`}
                      className="h-full w-full object-contain"
                    />
                  </span>
                  <div className="min-w-0">
                    <p className="font-display text-sm font-bold truncate">
                      {companyForm.companyName}
                    </p>
                    <p className="text-[11px] text-slate-400 truncate">
                      {companyForm.legalEntityName}
                    </p>
                  </div>
                </div>
                <div className="mt-4 pt-3 border-t border-slate-800 text-[11px] text-slate-400 space-y-1 font-mono">
                  <p>EIN: {companyForm.ein}</p>
                  <p>STATE ID: {companyForm.stateTaxId}</p>
                  <p>SUTA: {companyForm.sutaAccountNumber}</p>
                </div>
              </div>
            </SectionCard>

            <div className="rounded-xl border border-rose-200 bg-rose-50/50 p-5">
              <div className="flex items-start gap-2.5">
                <AlertTriangle className="h-5 w-5 text-rose-600 shrink-0 mt-0.5" />
                <div>
                  <h3 className="text-sm font-bold text-rose-950">Client Handover Utility</h3>
                  <p className="mt-1 text-xs text-rose-800 leading-relaxed">
                    Ready to onboard your real company? Wipe all sample employee profiles, dummy
                    payslips, assets, and test vaults while keeping your Admin account, departments,
                    statutory rules, and audit trail intact.
                  </p>
                  <button
                    type="button"
                    onClick={() => setClearModalOpen(true)}
                    className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-rose-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-rose-800"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Clear Sample Data (Prepare for Live Company)
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* SUB-TAB: DEPARTMENTS CRUD */}
      {subTab === 'departments' && (
        <div className="space-y-6">
          <SectionCard
            title="Create Department"
            subtitle="Add new organizational units and cost centers for employee assignment and payroll reporting."
          >
            <form
              onSubmit={(e) => void handleCreateDepartment(e)}
              className="grid grid-cols-1 sm:grid-cols-4 gap-3 items-end"
            >
              <div>
                <label className="block text-xs font-semibold text-slate-700">Dept Code *</label>
                <input
                  type="text"
                  required
                  value={deptCode}
                  onChange={(e) => setDeptCode(e.target.value.toUpperCase())}
                  placeholder="e.g., SRE"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs uppercase"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700">Department Name *</label>
                <input
                  type="text"
                  required
                  value={deptName}
                  onChange={(e) => setDeptName(e.target.value)}
                  placeholder="Site Reliability Engineering"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700">Cost Center *</label>
                <input
                  type="text"
                  required
                  value={deptCostCenter}
                  onChange={(e) => setDeptCostCenter(e.target.value.toUpperCase())}
                  placeholder="CC-ENG-02"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs uppercase"
                />
              </div>
              <button
                type="submit"
                disabled={savingDept}
                className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-blue-700 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-60"
              >
                <Plus className="h-3.5 w-3.5" />
                {savingDept ? 'Adding...' : 'Add Department'}
              </button>
            </form>
          </SectionCard>

          <SectionCard
            title={`Active Departments (${departments.length})`}
            subtitle="Departments with active employees cannot be archived until employees are reassigned."
          >
            <div className="overflow-x-auto rounded-lg border border-slate-200">
              <table className="min-w-full divide-y divide-slate-200 text-xs">
                <thead className="bg-slate-50 text-left font-semibold text-slate-600">
                  <tr>
                    <th className="px-4 py-2.5">Code</th>
                    <th className="px-4 py-2.5">Department Name</th>
                    <th className="px-4 py-2.5">Cost Center</th>
                    <th className="px-4 py-2.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 bg-white">
                  {departments.map((d) => (
                    <tr key={d.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-2.5 font-mono font-semibold text-slate-800">{d.code}</td>
                      <td className="px-4 py-2.5 font-medium text-slate-900">{d.name}</td>
                      <td className="px-4 py-2.5 font-mono text-slate-600">{d.costCenter}</td>
                      <td className="px-4 py-2.5 text-right">
                        <button
                          type="button"
                          onClick={() => void handleDeleteDepartment(d)}
                          className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-rose-50 hover:text-rose-700 hover:border-rose-200"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          Archive
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </SectionCard>
        </div>
      )}

      {/* SUB-TAB: USER ACCOUNTS & RBAC ACCESS */}
      {subTab === 'users' && (
        <div className="space-y-6">
          <SectionCard
            title="Provision New Login Account"
            subtitle="Generates a unique temporary password (forced reset on first login) and queues a welcome email."
          >
            <form
              onSubmit={(e) => void handleCreateUser(e)}
              className="grid grid-cols-1 sm:grid-cols-5 gap-3 items-end"
            >
              <div>
                <label className="block text-xs font-semibold text-slate-700">Full Name *</label>
                <input
                  type="text"
                  required
                  value={newUserName}
                  onChange={(e) => setNewUserName(e.target.value)}
                  placeholder="Riya Sharma"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700">Work Email *</label>
                <input
                  type="email"
                  required
                  value={newUserEmail}
                  onChange={(e) => setNewUserEmail(e.target.value)}
                  placeholder="riya@kestrelhr.io"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700">Role</label>
                <select
                  value={newUserRole}
                  onChange={(e) => setNewUserRole(e.target.value as AuthRole)}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs"
                >
                  <option value="EMPLOYEE">Employee</option>
                  <option value="REPORTING_MANAGER">Reporting Manager</option>
                  <option value="HR_MANAGER">HR Manager</option>
                  {currentUser.role === 'SUPER_ADMIN' && <option value="SUPER_ADMIN">Super Admin</option>}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700">Link Employee</label>
                <select
                  value={newUserEmpId}
                  onChange={(e) => setNewUserEmpId(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs"
                >
                  <option value="">None / External</option>
                  {allEmployees.map((emp) => (
                    <option key={emp.id} value={emp.id}>
                      {emp.employeeCode} — {emp.firstName} {emp.lastName}
                    </option>
                  ))}
                </select>
              </div>
              <button
                type="submit"
                disabled={creatingUser}
                className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-blue-700 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-60"
              >
                <UserPlus className="h-3.5 w-3.5" />
                {creatingUser ? 'Creating...' : 'Create Account'}
              </button>
            </form>

            {lastTempPassword && (
              <div className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-900">
                <strong>One-Time Temporary Password (Dev Mode):</strong>{' '}
                <span className="font-mono">{lastTempPassword.email}</span> →{' '}
                <code className="rounded bg-white px-2 py-0.5 font-mono font-bold text-emerald-800 border border-emerald-200">
                  {lastTempPassword.password}
                </code>
              </div>
            )}
          </SectionCard>

          <SectionCard
            title={`Registered User Accounts (${users.length})`}
            subtitle="Deactivating an account immediately revokes all Bearer and Document Vault sessions."
            action={
              <button
                type="button"
                onClick={() => void loadUsers()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Refresh
              </button>
            }
          >
            <div className="overflow-x-auto rounded-lg border border-slate-200">
              <table className="min-w-full divide-y divide-slate-200 text-xs">
                <thead className="bg-slate-50 text-left font-semibold text-slate-600">
                  <tr>
                    <th className="px-4 py-2.5">User</th>
                    <th className="px-4 py-2.5">Role</th>
                    <th className="px-4 py-2.5">2FA</th>
                    <th className="px-4 py-2.5">Status</th>
                    <th className="px-4 py-2.5 text-right">Access Control</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 bg-white">
                  {loadingUsers ? (
                    <tr>
                      <td colSpan={5} className="px-4 py-6 text-center text-slate-500">
                        Loading accounts...
                      </td>
                    </tr>
                  ) : (
                    users.map((u) => (
                      <tr key={u.userId} className="hover:bg-slate-50/70">
                        <td className="px-4 py-2.5">
                          <div className="font-semibold text-slate-900">{u.displayName}</div>
                          <div className="font-mono text-[11px] text-slate-500">
                            {u.email} {u.employeeCode ? `· ${u.employeeCode}` : ''}
                          </div>
                        </td>
                        <td className="px-4 py-2.5">
                          <select
                            aria-label={`Role for ${u.displayName}`}
                            value={u.role}
                            disabled={u.userId === currentUser.userId}
                            onChange={(e) => void handleUpdateUserRole(u, e.target.value as AuthRole)}
                            className="rounded-md border border-slate-200 bg-white px-2 py-1 text-xs font-medium disabled:opacity-60"
                          >
                            <option value="EMPLOYEE">Employee</option>
                            <option value="REPORTING_MANAGER">Reporting Manager</option>
                            <option value="HR_MANAGER">HR Manager</option>
                            {currentUser.role === 'SUPER_ADMIN' && (
                              <option value="SUPER_ADMIN">Super Admin</option>
                            )}
                          </select>
                        </td>
                        <td className="px-4 py-2.5">
                          <span
                            className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                              u.totpEnabled
                                ? 'bg-emerald-500/12 text-emerald-700'
                                : 'bg-slate-100 text-slate-500'
                            }`}
                          >
                            {u.totpEnabled ? '2FA ON' : 'Off'}
                          </span>
                        </td>
                        <td className="px-4 py-2.5">
                          <StatusBadge status={u.isActive ? 'ACTIVE' : 'REVOKED'} label={u.isActive ? 'Active' : 'Disabled'} />
                        </td>
                        <td className="px-4 py-2.5 text-right">
                          {u.userId !== currentUser.userId ? (
                            <button
                              type="button"
                              onClick={() => void handleToggleUserActive(u)}
                              className={`rounded-md px-2.5 py-1 text-xs font-semibold ${
                                u.isActive
                                  ? 'border border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100'
                                  : 'border border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                              }`}
                            >
                              {u.isActive ? 'Deactivate' : 'Reactivate'}
                            </button>
                          ) : (
                            <span className="text-slate-400">Current Admin</span>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </SectionCard>
        </div>
      )}

      {/* SUB-TAB: BACKGROUND JOBS & MAINTENANCE */}
      {subTab === 'jobs' && (
        <SectionCard
          title="Background Job Queue & Scheduled Maintenance"
          subtitle="Persistent MySQL job ledger for email delivery, session pruning, offer expiry sweeps, and monthly earned leave accruals."
          action={
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={runningJobs}
                onClick={() =>
                  void handleRunMaintenance({
                    runPruneSessions: true,
                    runExpireOffers: true,
                    runMonthlyLeaveAccrual: false,
                  })
                }
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-60"
              >
                <Play className="h-3.5 w-3.5" />
                Run Session & Offer Sweep
              </button>
              <button
                type="button"
                disabled={runningJobs}
                onClick={() => {
                  if (
                    window.confirm(
                      'Credit +1.5 Earned Leave days to all ACTIVE employees for monthly accrual?'
                    )
                  ) {
                    void handleRunMaintenance({
                      runPruneSessions: false,
                      runExpireOffers: false,
                      runMonthlyLeaveAccrual: true,
                    });
                  }
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-3 py-1.5 text-xs font-semibold text-blue-700 hover:bg-blue-100 disabled:opacity-60"
              >
                <Plus className="h-3.5 w-3.5" />
                Run Monthly Leave Accrual (+1.5d)
              </button>
            </div>
          }
        >
          <div className="overflow-x-auto rounded-lg border border-slate-200">
            <table className="min-w-full divide-y divide-slate-200 text-xs">
              <thead className="bg-slate-50 text-left font-semibold text-slate-600">
                <tr>
                  <th className="px-4 py-2.5">Job ID</th>
                  <th className="px-4 py-2.5">Job Type</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5">Attempts</th>
                  <th className="px-4 py-2.5">Completed / Created</th>
                  <th className="px-4 py-2.5">Last Error</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 bg-white">
                {loadingJobs ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-6 text-center text-slate-500">
                      Loading background jobs...
                    </td>
                  </tr>
                ) : jobs.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-6 text-center text-slate-500">
                      No background jobs executed yet.
                    </td>
                  </tr>
                ) : (
                  jobs.map((j) => (
                    <tr key={j.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-2.5 font-mono text-slate-600">#{j.id}</td>
                      <td className="px-4 py-2.5 font-mono font-semibold text-slate-900">{j.jobType}</td>
                      <td className="px-4 py-2.5">
                        <StatusBadge status={j.status} />
                      </td>
                      <td className="px-4 py-2.5 font-mono text-slate-600">{j.attempts}</td>
                      <td className="px-4 py-2.5 font-mono text-[11px] text-slate-500">
                        {(j.completedAt ?? j.createdAt).replace('T', ' ').slice(0, 19)}
                      </td>
                      <td className="px-4 py-2.5 text-rose-600 max-w-xs truncate">
                        {j.lastError ?? '—'}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </SectionCard>
      )}

      {/* SUB-TAB B: LEAVE POLICIES & US FEDERAL / STATE PAYROLL RULES */}
      {subTab === 'policies' && (
        <div className="space-y-6">
          {loadingPolicy || !policy ? (
            <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-xs text-slate-500">
              Loading US federal/state payroll rules and leave policies...
            </div>
          ) : (
            <form onSubmit={handleSavePolicy} className="space-y-6">
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                {/* Leave Quotas */}
                <SectionCard
                  title="US Annual Leave & PTO Quotas"
                  subtitle="Applied automatically to newly onboarded and bulk-imported US employees."
                >
                  <div className="grid grid-cols-3 gap-4">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700">
                        PTO / Vacation (Days)
                      </label>
                      <input
                        type="number"
                        min={0}
                        max={90}
                        value={policy.ptoQuota}
                        onChange={(e) =>
                          setPolicy({ ...policy, ptoQuota: Number(e.target.value) || 0 })
                        }
                        className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono text-slate-900"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700">
                        Sick Leave (Days)
                      </label>
                      <input
                        type="number"
                        min={0}
                        max={60}
                        value={policy.sickLeaveQuota}
                        onChange={(e) =>
                          setPolicy({ ...policy, sickLeaveQuota: Number(e.target.value) || 0 })
                        }
                        className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono text-slate-900"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700">
                        Floating Holidays (Days)
                      </label>
                      <input
                        type="number"
                        min={0}
                        max={30}
                        value={policy.floatingHolidayQuota}
                        onChange={(e) =>
                          setPolicy({ ...policy, floatingHolidayQuota: Number(e.target.value) || 0 })
                        }
                        className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono text-slate-900"
                      />
                    </div>
                  </div>
                </SectionCard>

                {/* US Federal & State Payroll Rules */}
                <SectionCard
                  title="US Federal & State Payroll Rules (401(k), FICA, FUTA/SUTA)"
                  subtitle="2026 IRS FICA caps, 401(k) employer match, and default US pay frequency."
                >
                  <div className="space-y-4">
                    <div className="grid grid-cols-2 gap-4">
                      <div>
                        <label className="block text-xs font-semibold text-slate-700">
                          401(k) Default Employee (%)
                        </label>
                        <input
                          type="number"
                          step="0.5"
                          min={0}
                          max={50}
                          value={policy.retirement401kDefaultPct}
                          onChange={(e) =>
                            setPolicy({ ...policy, retirement401kDefaultPct: Number(e.target.value) || 0 })
                          }
                          className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-700">
                          401(k) Employer Match (%)
                        </label>
                        <input
                          type="number"
                          step="0.5"
                          min={0}
                          max={20}
                          value={policy.retirement401kEmployerMatchPct}
                          onChange={(e) =>
                            setPolicy({ ...policy, retirement401kEmployerMatchPct: Number(e.target.value) || 0 })
                          }
                          className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-4">
                      <div>
                        <label className="block text-xs font-semibold text-slate-700">
                          Social Security Wage Cap ($)
                        </label>
                        <input
                          type="number"
                          min={0}
                          value={policy.socialSecurityWageBase}
                          onChange={(e) =>
                            setPolicy({ ...policy, socialSecurityWageBase: Number(e.target.value) || 0 })
                          }
                          className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-700">
                          Default Pay Frequency
                        </label>
                        <select
                          value={policy.defaultPayFrequency}
                          onChange={(e) =>
                            setPolicy({
                              ...policy,
                              defaultPayFrequency: e.target.value as PolicyConfiguration['defaultPayFrequency'],
                            })
                          }
                          className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                        >
                          <option value="BIWEEKLY">Bi-Weekly (26/yr)</option>
                          <option value="SEMIMONTHLY">Semi-Monthly (24/yr)</option>
                          <option value="MONTHLY">Monthly (12/yr)</option>
                          <option value="WEEKLY">Weekly (52/yr)</option>
                        </select>
                      </div>
                    </div>

                    <div className="grid grid-cols-3 gap-3 text-xs">
                      <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
                        <span className="text-slate-500">FICA OASDI / HI</span>
                        <p className="font-mono font-semibold text-slate-900">
                          {policy.socialSecurityPct}% / {policy.medicarePct}%
                        </p>
                      </div>
                      <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
                        <span className="text-slate-500">FUTA / SUTA</span>
                        <p className="font-mono font-semibold text-slate-900">
                          {policy.futaPct}% / {policy.sutaPct}%
                        </p>
                      </div>
                      <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
                        <span className="text-slate-500">Addl. Medicare (&gt;$200k)</span>
                        <p className="font-mono font-semibold text-slate-900">
                          +{policy.additionalMedicarePct}%
                        </p>
                      </div>
                    </div>
                  </div>
                </SectionCard>
              </div>

              {/* Company Holiday Calendar Manager */}
              <SectionCard
                title="US Federal & Company Holiday Calendar"
                subtitle="Manage Federal, State, and Company holidays for the calendar tax year."
              >
                <div className="space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 items-end">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700">Date</label>
                      <input
                        type="date"
                        value={newHolidayDate}
                        onChange={(e) => setNewHolidayDate(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label className="block text-xs font-semibold text-slate-700">
                        Holiday Name
                      </label>
                      <input
                        type="text"
                        placeholder="e.g., Independence Day / Memorial Day"
                        value={newHolidayName}
                        onChange={(e) => setNewHolidayName(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900"
                      />
                    </div>
                    <div className="flex gap-2">
                      <select
                        value={newHolidayType}
                        onChange={(e) =>
                          setNewHolidayType(e.target.value as HolidayItem['type'])
                        }
                        className="flex-1 rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs text-slate-800"
                      >
                        <option value="FEDERAL">Federal</option>
                        <option value="STATE">State</option>
                        <option value="COMPANY">Company</option>
                      </select>
                      <button
                        type="button"
                        onClick={handleAddHoliday}
                        className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-800 shrink-0"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        Add
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                    {policy.holidays.map((hol) => (
                      <div
                        key={hol.id}
                        className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50/70 px-3.5 py-2.5"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <Calendar className="h-4 w-4 text-blue-700 shrink-0" />
                          <div className="min-w-0">
                            <p className="text-xs font-semibold text-slate-900 truncate">
                              {hol.name}
                            </p>
                            <p className="text-[11px] font-mono text-slate-500">
                              {hol.date} · {formatEnumLabel(hol.type)}
                            </p>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleRemoveHoliday(hol.id)}
                          aria-label={`Remove ${hol.name}`}
                          className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              </SectionCard>

              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={savingPolicy}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-5 py-2.5 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-60"
                >
                  <CheckCircle2 className="h-4 w-4" />
                  {savingPolicy ? 'Saving Policy Rules...' : 'Save Leave & Statutory Policies'}
                </button>
              </div>
            </form>
          )}
        </div>
      )}

      {/* SUB-TAB C: IMMUTABLE AUDIT LOGS */}
      {subTab === 'audit' && (
        <SectionCard
          title="Immutable Security & Compliance Audit Trail"
          subtitle="Append-only ledger recording every authentication event, payroll disbursement, vault unlock, and policy change."
          action={
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void loadAuditLogs()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Refresh
              </button>
              <button
                type="button"
                disabled={exportingCsv}
                onClick={handleExportAuditCsv}
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-60"
              >
                <Download className="h-3.5 w-3.5" />
                {exportingCsv ? 'Exporting...' : 'Export Audit CSV'}
              </button>
            </div>
          }
        >
          <div className="mb-4 flex flex-wrap items-center gap-3">
            <div className="relative flex-1 min-w-[220px]">
              <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
              <input
                type="text"
                value={auditSearch}
                onChange={(e) => setAuditSearch(e.target.value)}
                placeholder="Search actor, action, target entity, summary, or IP..."
                className="w-full rounded-lg border border-slate-300 bg-white pl-9 pr-3 py-2 text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
              />
            </div>
            <select
              value={auditModule}
              onChange={(e) => setAuditModule(e.target.value)}
              aria-label="Filter audit logs by module"
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700"
            >
              {AUDIT_MODULES.map((mod) => (
                <option key={mod} value={mod}>
                  {mod === 'ALL' ? 'All Modules' : formatEnumLabel(mod)}
                </option>
              ))}
            </select>
          </div>

          <div className="overflow-x-auto rounded-lg border border-slate-200">
            <table className="min-w-full divide-y divide-slate-200 text-xs">
              <thead className="bg-slate-50">
                <tr className="text-left text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  <th className="px-3.5 py-2.5">Timestamp (UTC)</th>
                  <th className="px-3.5 py-2.5">Actor</th>
                  <th className="px-3.5 py-2.5">Module / Action</th>
                  <th className="px-3.5 py-2.5">Target Entity</th>
                  <th className="px-3.5 py-2.5">Change Summary</th>
                  <th className="px-3.5 py-2.5">IP</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 bg-white">
                {loadingLogs ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                      Loading immutable audit records...
                    </td>
                  </tr>
                ) : auditLogs.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                      No audit events match the selected filter.
                    </td>
                  </tr>
                ) : (
                  auditLogs.map((log) => (
                    <tr key={log.id} className="hover:bg-slate-50/70">
                      <td className="px-3.5 py-2.5 font-mono text-[11px] text-slate-500 whitespace-nowrap">
                        {log.createdAt.replace('T', ' ').slice(0, 19)}
                      </td>
                      <td className="px-3.5 py-2.5 whitespace-nowrap">
                        <p className="font-semibold text-slate-900">{log.actorName}</p>
                        <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                          {formatEnumLabel(log.actorRole)}
                        </p>
                      </td>
                      <td className="px-3.5 py-2.5 whitespace-nowrap">
                        <span className="inline-block rounded bg-slate-100 px-2 py-0.5 font-mono text-[10px] font-semibold text-slate-700">
                          {log.module}
                        </span>
                        <p className="mt-1 font-mono text-[11px] text-blue-700 font-medium">
                          {log.actionType}
                        </p>
                      </td>
                      <td className="px-3.5 py-2.5 font-medium text-slate-800 whitespace-nowrap">
                        {log.targetEntity}
                      </td>
                      <td className="px-3.5 py-2.5 text-slate-600 max-w-md">
                        {log.changeSummary}
                      </td>
                      <td className="px-3.5 py-2.5 font-mono text-[11px] text-slate-500 whitespace-nowrap">
                        {log.ipAddress}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </SectionCard>
      )}

      {/* Clear Sample Data Confirmation Modal */}
      {clearModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Confirm clear sample data"
          onClick={() => setClearModalOpen(false)}
        >
          <div
            className="w-full max-w-md rounded-2xl bg-white border border-rose-200 shadow-2xl p-6 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start gap-3">
              <div className="h-10 w-10 rounded-full bg-rose-100 text-rose-700 flex items-center justify-center shrink-0">
                <AlertTriangle className="h-5 w-5" />
              </div>
              <div>
                <h3 className="font-display text-base font-bold text-slate-900">
                  Clear All Sample Data?
                </h3>
                <p className="mt-1 text-xs text-slate-600 leading-relaxed">
                  This permanently removes all sample employee records, payslips, leave requests,
                  assets, offers, and documents so you can import your live company workforce. Your
                  admin account, departments, statutory rules, and audit logs will be preserved.
                </p>
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700">
                Type <span className="font-mono text-rose-700">CLEAR SAMPLE DATA</span> to confirm:
              </label>
              <input
                type="text"
                value={confirmPhrase}
                onChange={(e) => setConfirmPhrase(e.target.value)}
                placeholder="CLEAR SAMPLE DATA"
                className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900 focus:border-rose-500 focus:outline-none"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => {
                  setClearModalOpen(false);
                  setConfirmPhrase('');
                }}
                className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={clearingData || confirmPhrase.trim() !== 'CLEAR SAMPLE DATA'}
                onClick={handleClearSampleData}
                className="rounded-lg bg-rose-700 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-800 disabled:opacity-50"
              >
                {clearingData ? 'Clearing...' : 'Confirm Wipe Sample Data'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
