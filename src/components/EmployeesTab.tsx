import React, { useCallback, useEffect, useState } from 'react';
import {
  Search,
  ChevronLeft,
  ChevronRight,
  ArrowUpDown,
  FileText,
  Pencil,
  Check,
  XCircle,
  Plus,
  Upload,
  Trash2,
  ShieldCheck,
  Users,
  FileSignature,
  FileSpreadsheet,
} from 'lucide-react';
import { apiRequest, formatEnumLabel } from '../lib/api';
import type {
  AuthUser,
  CompanyLevel,
  CompanySettings,
  Department,
  DocType,
  EmployeeDocument,
  EmployeeRecord,
  EmployeeSummary,
  EmploymentStatus,
  Gender,
  OfferLetter,
  PaginatedEmployees,
  RbacRole,
  UploadedDocPayload,
} from '../types/hris';
import { EmptyState, SlideDrawer, StatusBadge, TableSkeleton } from './ui';
import { OfferLettersSection } from './OfferLettersSection';
import { BulkCsvImportModal } from './BulkCsvImportModal';

interface EmployeesTabProps {
  currentUser: AuthUser;
  companySettings: CompanySettings;
  departments: Department[];
  allEmployees: EmployeeSummary[];
  openAddSignal: number;
  onDataChanged: () => void;
  onNotify: (type: 'success' | 'error' | 'info', title: string, description?: string) => void;
}

interface EmployeeFormState {
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  dob: string;
  gender: Gender;
  designation: string;
  departmentId: string;
  companyLevel: CompanyLevel;
  reportingManagerId: string;
  dateOfJoining: string;
  employmentStatus: EmploymentStatus;
  rbacRole: RbacRole;
}

const EMPTY_FORM: EmployeeFormState = {
  firstName: '',
  lastName: '',
  email: '',
  phone: '',
  dob: '1994-05-15',
  gender: 'PREFER_NOT_TO_SAY',
  designation: '',
  departmentId: '',
  companyLevel: 'L3',
  reportingManagerId: '',
  dateOfJoining: new Date().toISOString().slice(0, 10),
  employmentStatus: 'ACTIVE',
  rbacRole: 'EMPLOYEE',
};

const ONBOARDING_DOC_SLOTS: Array<{
  docType: DocType;
  label: string;
  hint: string;
}> = [
  {
    docType: 'FORM_I9',
    label: '1. USCIS Form I-9 (Employment Eligibility)',
    hint: 'Completed Form I-9 & E-Verify proof (PDF, JPG, PNG)',
  },
  {
    docType: 'FORM_W4',
    label: '2. IRS Form W-4 (Tax Withholding)',
    hint: 'Signed Employee Withholding Certificate',
  },
  {
    docType: 'GOVERNMENT_ID',
    label: '3. Government Photo ID / US Passport',
    hint: 'US Passport, Driver License, or Real ID',
  },
  {
    docType: 'DIRECT_DEPOSIT_AUTH',
    label: '4. ACH Direct Deposit Authorization',
    hint: 'Voided check or signed ACH authorization form',
  },
  {
    docType: 'NDA_IP_AGREEMENT',
    label: '5. NDA & IP Assignment Agreement',
    hint: 'Signed Proprietary Information & Inventions Agreement',
  },
  {
    docType: 'OFFER_LETTER',
    label: '6. Signed At-Will Offer Letter',
    hint: 'Countersigned Northstar HR at-will offer letter',
  },
];

const ALLOWED_UPLOAD_MIMES = new Set(['application/pdf', 'image/jpeg', 'image/png']);
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const commaIdx = result.indexOf(',');
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(new Error('Unable to read selected file'));
    reader.readAsDataURL(file);
  });
}

function formatBytes(bytes?: number): string {
  if (!bytes) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function EmployeesTab({
  currentUser,
  companySettings,
  departments,
  allEmployees,
  openAddSignal,
  onDataChanged,
  onNotify,
}: EmployeesTabProps) {
  const isHrAdmin = currentUser.role === 'SUPER_ADMIN' || currentUser.role === 'HR_MANAGER';
  const [subTab, setSubTab] = useState<'directory' | 'offers'>('directory');
  const [bulkModalOpen, setBulkModalOpen] = useState(false);

  const [data, setData] = useState<PaginatedEmployees | null>(null);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [sortBy, setSortBy] = useState('employeeCode');
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('asc');
  const [page, setPage] = useState(1);

  // Registration / Edit Drawer state
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editingEmployee, setEditingEmployee] = useState<EmployeeRecord | null>(null);
  const [convertingOffer, setConvertingOffer] = useState<OfferLetter | null>(null);
  const [form, setForm] = useState<EmployeeFormState>(EMPTY_FORM);
  const [formErrors, setFormErrors] = useState<Record<string, string>>({});
  const [uploadedDocs, setUploadedDocs] = useState<Partial<Record<DocType, UploadedDocPayload>>>({});
  const [uploadErrors, setUploadErrors] = useState<Partial<Record<DocType, string>>>({});
  const [submitting, setSubmitting] = useState(false);

  // Documents Drawer state
  const [docEmployee, setDocEmployee] = useState<EmployeeRecord | null>(null);
  const [docs, setDocs] = useState<EmployeeDocument[]>([]);
  const [docsLoading, setDocsLoading] = useState(false);
  const [newDocType, setNewDocType] = useState<DocType>('GOVERNMENT_ID');
  const [newDocName, setNewDocName] = useState('');
  const [newDocUrl, setNewDocUrl] = useState('');
  const [newDocRemarks, setNewDocRemarks] = useState('');
  const [docError, setDocError] = useState('');

  const fetchEmployees = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({
        page: String(page),
        pageSize: '8',
        sortBy,
        sortOrder,
      });
      if (search.trim()) params.set('search', search.trim());
      if (departmentId) params.set('departmentId', departmentId);
      if (statusFilter) params.set('status', statusFilter);

      const res = await apiRequest<PaginatedEmployees>(`/api/employees?${params.toString()}`);
      setData(res);
    } catch (err) {
      onNotify('error', 'Failed to load employees', err instanceof Error ? err.message : undefined);
    } finally {
      setLoading(false);
    }
  }, [page, search, departmentId, statusFilter, sortBy, sortOrder, onNotify]);

  useEffect(() => {
    void fetchEmployees();
  }, [fetchEmployees]);

  useEffect(() => {
    if (openAddSignal > 0 && isHrAdmin) {
      setSubTab('directory');
      setEditingEmployee(null);
      setConvertingOffer(null);
      setUploadedDocs({});
      setUploadErrors({});
      setForm({
        ...EMPTY_FORM,
        departmentId: departments[0] ? String(departments[0].id) : '',
      });
      setFormErrors({});
      setDrawerOpen(true);
    }
  }, [openAddSignal, departments, isHrAdmin]);

  const handleConvertOfferToEmployee = (offer: OfferLetter) => {
    const parts = offer.candidateName.trim().split(/\s+/);
    const firstName = parts[0] ?? '';
    const lastName = parts.slice(1).join(' ') || 'Candidate';

    setSubTab('directory');
    setEditingEmployee(null);
    setConvertingOffer(offer);
    setUploadedDocs({});
    setUploadErrors({});
    setForm({
      firstName,
      lastName,
      email: offer.candidateEmail,
      phone: offer.phone,
      dob: '1995-08-15',
      gender: 'PREFER_NOT_TO_SAY',
      designation: offer.designation,
      departmentId: String(offer.departmentId),
      companyLevel: offer.companyLevel,
      reportingManagerId: offer.reportingManagerId ? String(offer.reportingManagerId) : '',
      dateOfJoining: offer.joiningDate,
      employmentStatus: 'ACTIVE',
      rbacRole: 'EMPLOYEE',
    });
    setFormErrors({});
    setDrawerOpen(true);
    onNotify(
      'info',
      'Offer details pre-filled',
      `Complete DOB & onboarding documents to convert ${offer.offerId}.`
    );
  };

  const handleFileSlotChange = async (docType: DocType, file: File | null) => {
    if (!file) return;
    if (!ALLOWED_UPLOAD_MIMES.has(file.type)) {
      setUploadErrors((prev) => ({
        ...prev,
        [docType]: 'Only PDF, JPG, and PNG files are accepted.',
      }));
      return;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      setUploadErrors((prev) => ({
        ...prev,
        [docType]: 'File exceeds the 5 MB limit.',
      }));
      return;
    }

    try {
      const base64Data = await readFileAsBase64(file);
      setUploadedDocs((prev) => ({
        ...prev,
        [docType]: {
          docType,
          fileName: file.name,
          mimeType: file.type,
          base64Data,
          fileSize: file.size,
        },
      }));
      setUploadErrors((prev) => {
        const next = { ...prev };
        delete next[docType];
        return next;
      });
    } catch (err) {
      setUploadErrors((prev) => ({
        ...prev,
        [docType]: err instanceof Error ? err.message : 'Unable to read file',
      }));
    }
  };

  const removeFileSlot = (docType: DocType) => {
    setUploadedDocs((prev) => {
      const next = { ...prev };
      delete next[docType];
      return next;
    });
  };

  const toggleSort = (col: string) => {
    if (sortBy === col) {
      setSortOrder((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortBy(col);
      setSortOrder('asc');
    }
    setPage(1);
  };

  const openEdit = (emp: EmployeeRecord) => {
    setEditingEmployee(emp);
    setConvertingOffer(null);
    setUploadedDocs({});
    setUploadErrors({});
    setForm({
      firstName: emp.firstName,
      lastName: emp.lastName,
      email: emp.email,
      phone: emp.phone,
      dob: emp.dob,
      gender: emp.gender,
      designation: emp.designation,
      departmentId: String(emp.departmentId),
      companyLevel: emp.companyLevel,
      reportingManagerId: emp.reportingManagerId ? String(emp.reportingManagerId) : '',
      dateOfJoining: emp.dateOfJoining,
      employmentStatus: emp.employmentStatus,
      rbacRole: emp.rbacRole,
    });
    setFormErrors({});
    setDrawerOpen(true);
  };

  const validateEmployeeForm = (): boolean => {
    const errs: Record<string, string> = {};
    if (!form.firstName.trim()) errs.firstName = 'First name is required';
    if (!form.lastName.trim()) errs.lastName = 'Last name is required';
    if (!form.email.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) {
      errs.email = 'Valid work email is required';
    }
    if (form.phone.trim().length < 5) errs.phone = 'Valid phone number is required';
    if (!form.designation.trim()) errs.designation = 'Designation is required';
    if (!form.departmentId) errs.departmentId = 'Department is required';
    if (!form.dob) errs.dob = 'Date of birth is required';
    if (!form.dateOfJoining) errs.dateOfJoining = 'Date of joining is required';
    setFormErrors(errs);
    return Object.keys(errs).length === 0;
  };

  const handleSaveEmployee = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!validateEmployeeForm()) return;

    setSubmitting(true);
    try {
      const basePayload = {
        firstName: form.firstName.trim(),
        lastName: form.lastName.trim(),
        email: form.email.trim(),
        phone: form.phone.trim(),
        dob: form.dob,
        gender: form.gender,
        designation: form.designation.trim(),
        departmentId: Number(form.departmentId),
        companyLevel: form.companyLevel,
        reportingManagerId: form.reportingManagerId ? Number(form.reportingManagerId) : null,
        dateOfJoining: form.dateOfJoining,
        employmentStatus: form.employmentStatus,
        rbacRole: form.rbacRole,
      };

      if (editingEmployee) {
        await apiRequest(`/api/employees/${editingEmployee.id}`, {
          method: 'PATCH',
          body: JSON.stringify(basePayload),
        });
        onNotify(
          'success',
          'Employee profile updated',
          `${basePayload.firstName} ${basePayload.lastName} (${editingEmployee.employeeCode}) saved.`
        );
      } else {
        const docsArray = Object.values(uploadedDocs)
          .filter((d): d is UploadedDocPayload => Boolean(d))
          .map(({ docType, fileName, mimeType, base64Data }) => ({
            docType,
            fileName,
            mimeType,
            base64Data,
          }));

        const created = await apiRequest<{
          id: number;
          employeeCode: string;
          vaultFolderId: string;
          uploadedDocumentsCount: number;
        }>('/api/employees', {
          method: 'POST',
          body: JSON.stringify({
            ...basePayload,
            sourceOfferId: convertingOffer?.id ?? null,
            documents: docsArray,
          }),
        });

        const vaultNote =
          created.uploadedDocumentsCount > 0
            ? `${created.uploadedDocumentsCount} file(s) synced to Vault ${created.vaultFolderId}.`
            : `Vault folder ${created.vaultFolderId} provisioned automatically.`;

        onNotify(
          'success',
          'Employee onboarded',
          `${basePayload.firstName} ${basePayload.lastName} registered as ${created.employeeCode}. ${vaultNote}`
        );
      }
      setDrawerOpen(false);
      setConvertingOffer(null);
      setUploadedDocs({});
      onDataChanged();
      await fetchEmployees();
    } catch (err) {
      onNotify('error', 'Save failed', err instanceof Error ? err.message : 'Unable to save employee');
    } finally {
      setSubmitting(false);
    }
  };

  const openDocumentsDrawer = async (emp: EmployeeRecord) => {
    setDocEmployee(emp);
    setDocError('');
    setNewDocName('');
    setNewDocUrl('');
    setNewDocRemarks('');
    setDocsLoading(true);
    try {
      const list = await apiRequest<EmployeeDocument[]>(`/api/employees/${emp.id}/documents`);
      setDocs(list);
    } catch (err) {
      onNotify('error', 'Unable to load documents', err instanceof Error ? err.message : undefined);
    } finally {
      setDocsLoading(false);
    }
  };

  const handleAddDocument = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!docEmployee) return;
    if (!newDocName.trim() || !newDocUrl.trim()) {
      setDocError('Document title and file URL are required.');
      return;
    }
    setDocError('');
    try {
      await apiRequest(`/api/employees/${docEmployee.id}/documents`, {
        method: 'POST',
        body: JSON.stringify({
          docType: newDocType,
          documentName: newDocName.trim(),
          fileUrl: newDocUrl.trim(),
          remarks: newDocRemarks.trim() || null,
        }),
      });
      setNewDocName('');
      setNewDocUrl('');
      setNewDocRemarks('');
      const refreshed = await apiRequest<EmployeeDocument[]>(
        `/api/employees/${docEmployee.id}/documents`
      );
      setDocs(refreshed);
      onDataChanged();
      await fetchEmployees();
      onNotify('success', 'Document added', 'Submitted to verification queue.');
    } catch (err) {
      setDocError(err instanceof Error ? err.message : 'Failed to upload document metadata');
    }
  };

  const handleVerifyDoc = async (docId: number, status: 'VERIFIED' | 'REJECTED') => {
    if (!docEmployee) return;
    try {
      await apiRequest(`/api/documents/${docId}/verify`, {
        method: 'PATCH',
        body: JSON.stringify({ verificationStatus: status }),
      });
      const refreshed = await apiRequest<EmployeeDocument[]>(
        `/api/employees/${docEmployee.id}/documents`
      );
      setDocs(refreshed);
      onDataChanged();
      await fetchEmployees();
      onNotify('success', `Document ${formatEnumLabel(status).toLowerCase()}`);
    } catch (err) {
      onNotify('error', 'Verification update failed', err instanceof Error ? err.message : undefined);
    }
  };

  const handleArchiveEmployee = async (emp: EmployeeRecord) => {
    if (
      !window.confirm(
        `Archive ${emp.firstName} ${emp.lastName} (${emp.employeeCode})? This soft-deletes the profile and immediately revokes any linked login sessions.`
      )
    ) {
      return;
    }
    try {
      const res = await apiRequest<{ archived: boolean; usersDeactivated: number }>(
        `/api/employees/${emp.id}`,
        { method: 'DELETE' }
      );
      onNotify(
        'success',
        `Archived ${emp.employeeCode}`,
        `Profile soft-deleted · ${res.usersDeactivated} login account(s) deactivated.`
      );
      onDataChanged();
      await fetchEmployees();
    } catch (err) {
      onNotify('error', 'Archive failed', err instanceof Error ? err.message : undefined);
    }
  };

  const attachedCount = Object.keys(uploadedDocs).length;

  return (
    <div className="space-y-5">
      {/* Sub-Tab Switcher: Employee Directory | Offer Letters & Applicants */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          role="tablist"
          aria-label="Employees module views"
          className="inline-flex rounded-lg border border-slate-200 bg-white p-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'directory'}
            onClick={() => setSubTab('directory')}
            className={`inline-flex items-center gap-2 rounded-md px-3.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
              subTab === 'directory'
                ? 'bg-slate-900 text-white'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Users className="h-3.5 w-3.5" />
            Employee Directory
          </button>
          {isHrAdmin && (
            <button
              type="button"
              role="tab"
              aria-selected={subTab === 'offers'}
              onClick={() => setSubTab('offers')}
              className={`inline-flex items-center gap-2 rounded-md px-3.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                subTab === 'offers'
                  ? 'bg-slate-900 text-white'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <FileSignature className="h-3.5 w-3.5" />
              Offer Letters & Applicants
            </button>
          )}
        </div>

        {isHrAdmin && subTab === 'directory' && (
          <button
            type="button"
            data-testid="open-bulk-csv-btn"
            onClick={() => setBulkModalOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 transition-colors whitespace-nowrap"
          >
            <FileSpreadsheet className="h-3.5 w-3.5 text-blue-700" />
            + Bulk Import CSV
          </button>
        )}
      </div>

      {subTab === 'offers' && isHrAdmin ? (
        <OfferLettersSection
          companySettings={companySettings}
          departments={departments}
          allEmployees={allEmployees}
          onConvertOffer={handleConvertOfferToEmployee}
          onDataChanged={() => {
            onDataChanged();
            void fetchEmployees();
          }}
          onNotify={onNotify}
        />
      ) : (
        <>
          {/* Filter & Search Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white p-4">
            <div className="flex flex-1 flex-wrap items-center gap-3 min-w-[260px]">
              <div className="relative flex-1 min-w-[220px] max-w-md">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  type="search"
                  aria-label="Search employees by code, name, email, or designation"
                  value={search}
                  onChange={(e) => {
                    setSearch(e.target.value);
                    setPage(1);
                  }}
                  placeholder="Search code, name, email, or role..."
                  className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none"
                />
              </div>

              <select
                aria-label="Filter by department"
                value={departmentId}
                onChange={(e) => {
                  setDepartmentId(e.target.value);
                  setPage(1);
                }}
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 focus:border-blue-600 focus:outline-none"
              >
                <option value="">All Departments</option>
                {departments.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>

              <select
                aria-label="Filter by employment status"
                value={statusFilter}
                onChange={(e) => {
                  setStatusFilter(e.target.value);
                  setPage(1);
                }}
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 focus:border-blue-600 focus:outline-none"
              >
                <option value="">All Statuses</option>
                <option value="ACTIVE">Active</option>
                <option value="ON_NOTICE">On Notice</option>
                <option value="EXITED">Exited</option>
              </select>
            </div>

            <div className="text-xs font-medium text-slate-500 tabular-nums whitespace-nowrap">
              {data ? `${data.total} matching profiles` : 'Loading...'}
            </div>
          </div>

          {/* Employee Directory Table */}
          <div className="rounded-lg border border-slate-200 bg-white overflow-hidden">
            {loading || !data ? (
              <TableSkeleton rows={6} cols={7} />
            ) : data.items.length === 0 ? (
              <EmptyState
                title="No employees match your filter"
                description="Adjust your search criteria or onboard a new team member."
                actionLabel="Clear Filters"
                onAction={() => {
                  setSearch('');
                  setDepartmentId('');
                  setStatusFilter('');
                  setPage(1);
                }}
              />
            ) : (
              <>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                      <tr>
                        <th className="px-4 py-3">
                          <button
                            type="button"
                            onClick={() => toggleSort('employeeCode')}
                            className="inline-flex items-center gap-1 hover:text-slate-900 whitespace-nowrap"
                          >
                            Code
                            <ArrowUpDown className="h-3.5 w-3.5 text-slate-400" />
                          </button>
                        </th>
                        <th className="px-4 py-3">
                          <button
                            type="button"
                            onClick={() => toggleSort('firstName')}
                            className="inline-flex items-center gap-1 hover:text-slate-900 whitespace-nowrap"
                          >
                            Employee
                            <ArrowUpDown className="h-3.5 w-3.5 text-slate-400" />
                          </button>
                        </th>
                        <th className="px-4 py-3">
                          <button
                            type="button"
                            onClick={() => toggleSort('department')}
                            className="inline-flex items-center gap-1 hover:text-slate-900 whitespace-nowrap"
                          >
                            Department & Band
                            <ArrowUpDown className="h-3.5 w-3.5 text-slate-400" />
                          </button>
                        </th>
                        <th className="px-4 py-3 whitespace-nowrap">Reporting Manager</th>
                        <th className="px-4 py-3">
                          <button
                            type="button"
                            onClick={() => toggleSort('dateOfJoining')}
                            className="inline-flex items-center gap-1 hover:text-slate-900 whitespace-nowrap"
                          >
                            Joined
                            <ArrowUpDown className="h-3.5 w-3.5 text-slate-400" />
                          </button>
                        </th>
                        <th className="px-4 py-3">Status</th>
                        <th className="px-4 py-3 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {data.items.map((emp) => (
                        <tr key={emp.id} className="hover:bg-slate-50/70 transition-colors">
                          <td className="px-4 py-3.5 font-mono text-xs font-medium text-slate-700 whitespace-nowrap">
                            {emp.employeeCode}
                          </td>
                          <td className="px-4 py-3.5">
                            <div className="font-medium text-slate-900">
                              {emp.firstName} {emp.lastName}
                            </div>
                            <div className="text-xs text-slate-500">
                              {emp.designation} · {emp.email}
                            </div>
                          </td>
                          <td className="px-4 py-3.5 whitespace-nowrap">
                            <div className="text-slate-800">{emp.departmentName}</div>
                            <div className="font-mono text-xs text-slate-500">
                              Band {emp.companyLevel} · {formatEnumLabel(emp.rbacRole)}
                            </div>
                          </td>
                          <td className="px-4 py-3.5 text-slate-700 whitespace-nowrap">
                            {emp.reportingManagerName ?? (
                              <span className="text-slate-400">Executive</span>
                            )}
                          </td>
                          <td className="px-4 py-3.5 font-mono text-xs text-slate-600 tabular-nums whitespace-nowrap">
                            {emp.dateOfJoining}
                          </td>
                          <td className="px-4 py-3.5">
                            <StatusBadge status={emp.employmentStatus} />
                          </td>
                          <td className="px-4 py-3.5 text-right">
                            {isHrAdmin ? (
                              <div className="inline-flex items-center justify-end gap-2">
                                <button
                                  type="button"
                                  onClick={() => void openDocumentsDrawer(emp)}
                                  aria-label={`Manage documents for ${emp.firstName} ${emp.lastName}`}
                                  className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                                >
                                  <FileText className="h-3.5 w-3.5 text-slate-500" />
                                  Docs ({emp.totalDocsCount})
                                  {emp.pendingDocsCount > 0 && (
                                    <span className="font-mono text-amber-700">
                                      · {emp.pendingDocsCount}
                                    </span>
                                  )}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => openEdit(emp)}
                                  aria-label={`Edit profile for ${emp.firstName} ${emp.lastName}`}
                                  className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                                >
                                  <Pencil className="h-3.5 w-3.5 text-slate-500" />
                                  Edit
                                </button>
                                {currentUser.employeeId !== emp.id && (
                                  <button
                                    type="button"
                                    onClick={() => void handleArchiveEmployee(emp)}
                                    aria-label={`Archive ${emp.firstName} ${emp.lastName}`}
                                    title="Archive (Soft Delete) Employee"
                                    className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1.5 text-xs font-medium text-slate-500 hover:bg-rose-50 hover:text-rose-700 hover:border-rose-200 whitespace-nowrap"
                                  >
                                    <Trash2 className="h-3.5 w-3.5" />
                                  </button>
                                )}
                              </div>
                            ) : (
                              <span className="text-xs text-slate-400">Read-Only</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {/* Server-side Pagination Bar */}
                <div className="flex items-center justify-between border-t border-slate-200 bg-slate-50/70 px-5 py-3 text-xs text-slate-600">
                  <span className="tabular-nums">
                    Page {data.page} of {data.totalPages} · Showing {data.items.length} of{' '}
                    {data.total}
                  </span>
                  <div className="inline-flex items-center gap-2">
                    <button
                      type="button"
                      disabled={data.page <= 1}
                      onClick={() => setPage((p) => Math.max(1, p - 1))}
                      className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-3 py-1.5 font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40 whitespace-nowrap"
                    >
                      <ChevronLeft className="h-3.5 w-3.5" />
                      Previous
                    </button>
                    <button
                      type="button"
                      disabled={data.page >= data.totalPages}
                      onClick={() => setPage((p) => Math.min(data.totalPages, p + 1))}
                      className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-3 py-1.5 font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40 whitespace-nowrap"
                    >
                      Next
                      <ChevronRight className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>
        </>
      )}

      {/* Add / Edit Employee Drawer (Upgraded with 6-Category Document Upload Checklist & Vault Auto-Provisioning) */}
      <SlideDrawer
        open={drawerOpen}
        onClose={() => {
          setDrawerOpen(false);
          setConvertingOffer(null);
        }}
        widthClass="max-w-2xl"
        title={
          editingEmployee
            ? `Edit ${editingEmployee.employeeCode}`
            : convertingOffer
            ? `Onboard Accepted Applicant (${convertingOffer.offerId})`
            : 'Register New Employee'
        }
        subtitle={
          editingEmployee
            ? 'Update employee directory profile, reporting line, and band.'
            : 'Atomically creates profile, stores onboarding documents, and provisions a DOB-encrypted Document Vault folder.'
        }
      >
        <form onSubmit={(e) => void handleSaveEmployee(e)} noValidate className="space-y-5">
          {convertingOffer && (
            <div className="rounded-lg border border-blue-200 bg-blue-50 px-4 py-3 text-xs text-blue-800">
              Converting accepted offer <span className="font-mono font-semibold">{convertingOffer.offerId}</span>{' '}
              for <span className="font-semibold">{convertingOffer.candidateName}</span>. Saving will mark
              the offer as <span className="font-semibold">Converted to Employee</span>.
            </div>
          )}

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="emp-first-name" className="block text-xs font-medium text-slate-700">
                First Name *
              </label>
              <input
                id="emp-first-name"
                type="text"
                value={form.firstName}
                onChange={(e) => setForm({ ...form, firstName: e.target.value })}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
              />
              {formErrors.firstName && (
                <p className="mt-1 text-xs text-red-600">{formErrors.firstName}</p>
              )}
            </div>
            <div>
              <label htmlFor="emp-last-name" className="block text-xs font-medium text-slate-700">
                Last Name *
              </label>
              <input
                id="emp-last-name"
                type="text"
                value={form.lastName}
                onChange={(e) => setForm({ ...form, lastName: e.target.value })}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
              />
              {formErrors.lastName && (
                <p className="mt-1 text-xs text-red-600">{formErrors.lastName}</p>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="emp-email" className="block text-xs font-medium text-slate-700">
                Work Email *
              </label>
              <input
                id="emp-email"
                type="email"
                value={form.email}
                onChange={(e) => setForm({ ...form, email: e.target.value })}
                placeholder="alex.chen@kestrelhr.io"
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
              />
              {formErrors.email && <p className="mt-1 text-xs text-red-600">{formErrors.email}</p>}
            </div>
            <div>
              <label htmlFor="emp-phone" className="block text-xs font-medium text-slate-700">
                Phone Number *
              </label>
              <input
                id="emp-phone"
                type="tel"
                value={form.phone}
                onChange={(e) => setForm({ ...form, phone: e.target.value })}
                placeholder="+1-415-555-0199"
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
              />
              {formErrors.phone && <p className="mt-1 text-xs text-red-600">{formErrors.phone}</p>}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="emp-dob" className="block text-xs font-medium text-slate-700">
                Date of Birth * <span className="text-slate-400 font-normal">(Vault key: DDMMYYYY)</span>
              </label>
              <input
                id="emp-dob"
                type="date"
                value={form.dob}
                onChange={(e) => setForm({ ...form, dob: e.target.value })}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
              />
              {formErrors.dob && <p className="mt-1 text-xs text-red-600">{formErrors.dob}</p>}
            </div>
            <div>
              <label htmlFor="emp-gender" className="block text-xs font-medium text-slate-700">
                Gender
              </label>
              <select
                id="emp-gender"
                value={form.gender}
                onChange={(e) => setForm({ ...form, gender: e.target.value as Gender })}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
              >
                <option value="FEMALE">Female</option>
                <option value="MALE">Male</option>
                <option value="NON_BINARY">Non-Binary</option>
                <option value="PREFER_NOT_TO_SAY">Prefer not to say</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="emp-designation" className="block text-xs font-medium text-slate-700">
                Designation / Role Title *
              </label>
              <input
                id="emp-designation"
                type="text"
                value={form.designation}
                onChange={(e) => setForm({ ...form, designation: e.target.value })}
                placeholder="Senior Data Engineer"
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
              />
              {formErrors.designation && (
                <p className="mt-1 text-xs text-red-600">{formErrors.designation}</p>
              )}
            </div>
            <div>
              <label htmlFor="emp-dept" className="block text-xs font-medium text-slate-700">
                Department *
              </label>
              <select
                id="emp-dept"
                value={form.departmentId}
                onChange={(e) => setForm({ ...form, departmentId: e.target.value })}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
              >
                <option value="">Select department</option>
                {departments.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name} ({d.code})
                  </option>
                ))}
              </select>
              {formErrors.departmentId && (
                <p className="mt-1 text-xs text-red-600">{formErrors.departmentId}</p>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div>
              <label htmlFor="emp-level" className="block text-xs font-medium text-slate-700">
                Company Band
              </label>
              <select
                id="emp-level"
                value={form.companyLevel}
                onChange={(e) => setForm({ ...form, companyLevel: e.target.value as CompanyLevel })}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
              >
                {(['L1', 'L2', 'L3', 'L4', 'L5', 'L6'] as const).map((lvl) => (
                  <option key={lvl} value={lvl}>
                    {lvl}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="emp-status" className="block text-xs font-medium text-slate-700">
                Status
              </label>
              <select
                id="emp-status"
                value={form.employmentStatus}
                onChange={(e) =>
                  setForm({ ...form, employmentStatus: e.target.value as EmploymentStatus })
                }
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
              >
                <option value="ACTIVE">Active</option>
                <option value="ON_NOTICE">On Notice</option>
                <option value="EXITED">Exited</option>
              </select>
            </div>
            <div>
              <label htmlFor="emp-rbac" className="block text-xs font-medium text-slate-700">
                RBAC Role
              </label>
              <select
                id="emp-rbac"
                value={form.rbacRole}
                onChange={(e) => setForm({ ...form, rbacRole: e.target.value as RbacRole })}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
              >
                <option value="EMPLOYEE">Employee</option>
                <option value="TEAM_LEAD">Team Lead</option>
                <option value="HR_MANAGER">HR Manager</option>
                <option value="ADMIN">Admin</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="emp-manager" className="block text-xs font-medium text-slate-700">
                Reporting Manager
              </label>
              <select
                id="emp-manager"
                value={form.reportingManagerId}
                onChange={(e) => setForm({ ...form, reportingManagerId: e.target.value })}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
              >
                <option value="">None (Executive)</option>
                {allEmployees
                  .filter((e) => e.id !== editingEmployee?.id && e.employmentStatus !== 'EXITED')
                  .map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.firstName} {m.lastName} ({m.employeeCode})
                    </option>
                  ))}
              </select>
            </div>
            <div>
              <label htmlFor="emp-doj" className="block text-xs font-medium text-slate-700">
                Date of Joining *
              </label>
              <input
                id="emp-doj"
                type="date"
                value={form.dateOfJoining}
                onChange={(e) => setForm({ ...form, dateOfJoining: e.target.value })}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
              />
              {formErrors.dateOfJoining && (
                <p className="mt-1 text-xs text-red-600">{formErrors.dateOfJoining}</p>
              )}
            </div>
          </div>

          {/* Mandatory Onboarding Documents Checklist (shown during registration) */}
          {!editingEmployee && (
            <div className="space-y-3 border-t border-slate-200 pt-5">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-700">
                    Onboarding Documents Checklist
                  </h3>
                  <p className="mt-0.5 text-xs text-slate-500">
                    Upload PDF, JPG, or PNG files (max 5 MB each). Saved with Pending verification status.
                  </p>
                </div>
                <span className="font-mono text-xs font-medium text-blue-700 tabular-nums whitespace-nowrap">
                  {attachedCount} / 6 attached
                </span>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {ONBOARDING_DOC_SLOTS.map((slot) => {
                  const attached = uploadedDocs[slot.docType];
                  const errMsg = uploadErrors[slot.docType];
                  const inputId = `upload-doc-${slot.docType.toLowerCase()}`;
                  return (
                    <div
                      key={slot.docType}
                      className={`rounded-lg border p-3 transition-colors ${
                        attached
                          ? 'border-emerald-200 bg-emerald-50/40'
                          : 'border-slate-200 bg-slate-50/60'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <label
                          htmlFor={inputId}
                          className="text-xs font-semibold text-slate-800 cursor-pointer"
                        >
                          {slot.label}
                        </label>
                        {attached && (
                          <button
                            type="button"
                            onClick={() => removeFileSlot(slot.docType)}
                            aria-label={`Remove ${slot.label}`}
                            className="rounded p-0.5 text-slate-400 hover:bg-white hover:text-red-600"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                      <p className="mt-0.5 text-[11px] text-slate-500">{slot.hint}</p>

                      {attached ? (
                        <div className="mt-2 flex items-center gap-1.5 rounded border border-emerald-200 bg-white px-2.5 py-1.5 text-xs text-emerald-800">
                          <FileText className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
                          <span className="truncate font-medium">{attached.fileName}</span>
                          {attached.fileSize ? (
                            <span className="ml-auto font-mono text-[10px] text-slate-400 shrink-0">
                              {formatBytes(attached.fileSize)}
                            </span>
                          ) : null}
                        </div>
                      ) : (
                        <div className="mt-2">
                          <label
                            htmlFor={inputId}
                            className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                          >
                            <Upload className="h-3.5 w-3.5 text-slate-500" />
                            Choose File
                          </label>
                          <input
                            id={inputId}
                            type="file"
                            accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
                            onChange={(e) => {
                              const file = e.target.files?.[0] ?? null;
                              void handleFileSlotChange(slot.docType, file);
                              e.target.value = '';
                            }}
                            className="sr-only"
                          />
                        </div>
                      )}
                      {errMsg && <p className="mt-1 text-[11px] text-red-600">{errMsg}</p>}
                    </div>
                  );
                })}
              </div>

              <div className="flex items-start gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs text-slate-600">
                <ShieldCheck className="h-4 w-4 text-blue-700 shrink-0 mt-0.5" />
                <span>
                  Automatic Vault Sync: Saving provisions a password-protected folder in{' '}
                  <strong className="font-semibold text-slate-800">Document Vault</strong> locked with
                  the employee&apos;s DOB in <span className="font-mono font-semibold">DDMMYYYY</span>{' '}
                  format.
                </span>
              </div>
            </div>
          )}

          <div className="flex items-center justify-end gap-3 border-t border-slate-200 pt-4">
            <button
              type="button"
              onClick={() => {
                setDrawerOpen(false);
                setConvertingOffer(null);
              }}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="rounded-lg bg-blue-700 px-4 py-2 text-sm font-medium text-white hover:bg-blue-800 disabled:opacity-50"
            >
              {submitting
                ? 'Saving...'
                : editingEmployee
                ? 'Save Changes'
                : 'Register Employee & Sync Vault'}
            </button>
          </div>
        </form>
      </SlideDrawer>

      {/* Onboarding Documents Drawer */}
      <SlideDrawer
        open={Boolean(docEmployee)}
        onClose={() => setDocEmployee(null)}
        title={
          docEmployee ? `${docEmployee.firstName} ${docEmployee.lastName} — Documents` : 'Documents'
        }
        subtitle={
          docEmployee ? `${docEmployee.employeeCode} · ${docEmployee.departmentName}` : undefined
        }
      >
        <div className="space-y-6">
          <form
            onSubmit={(e) => void handleAddDocument(e)}
            className="space-y-3 rounded-lg border border-slate-200 bg-slate-50 p-4"
          >
            <p className="text-xs font-semibold text-slate-800">Add Onboarding Document</p>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="doc-type" className="block text-xs font-medium text-slate-700">
                  Document Type
                </label>
                <select
                  id="doc-type"
                  value={newDocType}
                  onChange={(e) => setNewDocType(e.target.value as DocType)}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
                >
                  <option value="BIRTH_CERTIFICATE">Birth Certificate</option>
                  <option value="GOVERNMENT_ID">Government ID / Passport</option>
                  <option value="TAX_ID">Tax ID (PAN / SSN)</option>
                  <option value="EDUCATIONAL_CERTIFICATE">Educational Certificate</option>
                  <option value="EXPERIENCE_LETTER">Experience / Relieving Letter</option>
                  <option value="OFFER_LETTER">Signed Offer Letter</option>
                </select>
              </div>
              <div>
                <label htmlFor="doc-name" className="block text-xs font-medium text-slate-700">
                  Document Title
                </label>
                <input
                  id="doc-name"
                  type="text"
                  value={newDocName}
                  onChange={(e) => setNewDocName(e.target.value)}
                  placeholder="Passport Scan.pdf"
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
                />
              </div>
            </div>
            <div>
              <label htmlFor="doc-url" className="block text-xs font-medium text-slate-700">
                Secure Vault URL
              </label>
              <input
                id="doc-url"
                type="url"
                value={newDocUrl}
                onChange={(e) => setNewDocUrl(e.target.value)}
                placeholder="https://vault.kestrelhr.io/docs/file.pdf"
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
              />
            </div>
            <div>
              <label htmlFor="doc-remarks" className="block text-xs font-medium text-slate-700">
                Remarks (Optional)
              </label>
              <input
                id="doc-remarks"
                type="text"
                value={newDocRemarks}
                onChange={(e) => setNewDocRemarks(e.target.value)}
                placeholder="Uploaded during orientation"
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
              />
            </div>
            {docError && <p className="text-xs text-red-600">{docError}</p>}
            <button
              type="submit"
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-800"
            >
              <Plus className="h-3.5 w-3.5" />
              Upload Document Record
            </button>
          </form>

          <div className="space-y-3">
            <h3 className="text-xs font-semibold text-slate-700">Stored Compliance Documents</h3>
            {docsLoading ? (
              <TableSkeleton rows={3} cols={3} />
            ) : docs.length === 0 ? (
              <p className="text-sm text-slate-500">No documents recorded for this employee yet.</p>
            ) : (
              <div className="divide-y divide-slate-200 rounded-lg border border-slate-200">
                {docs.map((doc) => (
                  <div key={doc.id} className="flex flex-col gap-2 p-3.5">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="text-sm font-medium text-slate-900">{doc.documentName}</p>
                        <p className="text-xs text-slate-500">
                          {formatEnumLabel(doc.docType)}
                          {doc.verifiedByName ? ` · Reviewed by ${doc.verifiedByName}` : ''}
                        </p>
                      </div>
                      <StatusBadge status={doc.verificationStatus} />
                    </div>
                    {doc.remarks && <p className="text-xs text-slate-600">{doc.remarks}</p>}
                    <div className="flex items-center justify-between pt-1">
                      <span className="font-mono text-[11px] text-slate-400 truncate max-w-[240px]">
                        {doc.fileUrl}
                      </span>
                      {doc.verificationStatus !== 'VERIFIED' && (
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => void handleVerifyDoc(doc.id, 'VERIFIED')}
                            className="inline-flex items-center gap-1 rounded bg-emerald-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-emerald-700"
                          >
                            <Check className="h-3 w-3" />
                            Verify
                          </button>
                          {doc.verificationStatus !== 'REJECTED' && (
                            <button
                              type="button"
                              onClick={() => void handleVerifyDoc(doc.id, 'REJECTED')}
                              className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-red-50 hover:text-red-700"
                            >
                              <XCircle className="h-3 w-3" />
                              Reject
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </SlideDrawer>
      {/* Bulk Employee CSV Import Modal */}
      {isHrAdmin && (
        <BulkCsvImportModal
          open={bulkModalOpen}
          onClose={() => setBulkModalOpen(false)}
          onImported={() => {
            onDataChanged();
            void fetchEmployees();
          }}
          onNotify={onNotify}
        />
      )}
    </div>
  );
}
