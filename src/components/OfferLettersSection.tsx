import React, { useCallback, useEffect, useState } from 'react';
import {
  FileText,
  Plus,
  Printer,
  Search,
  Send,
  CheckCircle2,
  XCircle,
  UserPlus,
  X,
  Eye,
  FileDown,
} from 'lucide-react';
import { apiRequest, downloadAuthenticatedFile, formatCurrency, formatEnumLabel } from '../lib/api';
import type {
  CompanyLevel,
  CompanySettings,
  Department,
  EmployeeSummary,
  OfferLetter,
  OfferStatus,
} from '../types/hris';
import { EmptyState, StatusBadge, TableSkeleton } from './ui';

interface OfferLettersSectionProps {
  companySettings: CompanySettings;
  departments: Department[];
  allEmployees: EmployeeSummary[];
  onConvertOffer: (offer: OfferLetter) => void;
  onDataChanged: () => void;
  onNotify: (type: 'success' | 'error' | 'info', title: string, description?: string) => void;
}

interface OfferFormState {
  candidateName: string;
  candidateEmail: string;
  phone: string;
  designation: string;
  departmentId: string;
  companyLevel: CompanyLevel;
  reportingManagerId: string;
  proposedCtcBase: string;
  hraAllowance: string;
  joiningDate: string;
  offerExpiryDate: string;
}

function defaultDateOffset(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

const EMPTY_OFFER_FORM: OfferFormState = {
  candidateName: '',
  candidateEmail: '',
  phone: '',
  designation: '',
  departmentId: '',
  companyLevel: 'L3',
  reportingManagerId: '',
  proposedCtcBase: '115000',
  hraAllowance: '18000',
  joiningDate: defaultDateOffset(30),
  offerExpiryDate: defaultDateOffset(14),
};

export function OfferLettersSection({
  companySettings,
  departments,
  allEmployees,
  onConvertOffer,
  onDataChanged,
  onNotify,
}: OfferLettersSectionProps) {
  const [offers, setOffers] = useState<OfferLetter[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');

  // Builder & Live Preview Modal
  const [modalOpen, setModalOpen] = useState(false);
  const [editingOffer, setEditingOffer] = useState<OfferLetter | null>(null);
  const [form, setForm] = useState<OfferFormState>(EMPTY_OFFER_FORM);
  const [formErrors, setFormErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);

  const fetchOffers = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (search.trim()) params.set('search', search.trim());
      if (statusFilter) params.set('status', statusFilter);
      const q = params.toString();
      const rows = await apiRequest<OfferLetter[]>(`/api/offers${q ? `?${q}` : ''}`);
      setOffers(rows);
    } catch (err) {
      onNotify('error', 'Failed to load offer letters', err instanceof Error ? err.message : undefined);
    } finally {
      setLoading(false);
    }
  }, [search, statusFilter, onNotify]);

  useEffect(() => {
    void fetchOffers();
  }, [fetchOffers]);

  useEffect(() => {
    if (!modalOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setModalOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [modalOpen]);

  const openNewOfferModal = () => {
    setEditingOffer(null);
    setForm({
      ...EMPTY_OFFER_FORM,
      departmentId: departments[0] ? String(departments[0].id) : '',
      reportingManagerId: allEmployees[0] ? String(allEmployees[0].id) : '',
    });
    setFormErrors({});
    setModalOpen(true);
  };

  const openEditOfferModal = (offer: OfferLetter) => {
    setEditingOffer(offer);
    setForm({
      candidateName: offer.candidateName,
      candidateEmail: offer.candidateEmail,
      phone: offer.phone,
      designation: offer.designation,
      departmentId: String(offer.departmentId),
      companyLevel: offer.companyLevel,
      reportingManagerId: offer.reportingManagerId ? String(offer.reportingManagerId) : '',
      proposedCtcBase: String(offer.proposedCtcBase),
      hraAllowance: String(offer.hraAllowance),
      joiningDate: offer.joiningDate,
      offerExpiryDate: offer.offerExpiryDate,
    });
    setFormErrors({});
    setModalOpen(true);
  };

  const validateOfferForm = (): boolean => {
    const errs: Record<string, string> = {};
    if (form.candidateName.trim().length < 2) errs.candidateName = 'Candidate name is required';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.candidateEmail.trim())) {
      errs.candidateEmail = 'Valid email is required';
    }
    if (form.phone.trim().length < 5) errs.phone = 'Phone number is required';
    if (form.designation.trim().length < 2) errs.designation = 'Role title is required';
    if (!form.departmentId) errs.departmentId = 'Department is required';
    if (Number(form.proposedCtcBase) < 0 || Number.isNaN(Number(form.proposedCtcBase))) {
      errs.proposedCtcBase = 'Valid base CTC is required';
    }
    if (!form.joiningDate) errs.joiningDate = 'Joining date is required';
    if (!form.offerExpiryDate) errs.offerExpiryDate = 'Offer expiry date is required';
    setFormErrors(errs);
    return Object.keys(errs).length === 0;
  };

  const saveOfferWithStatus = async (targetStatus: OfferStatus): Promise<OfferLetter | null> => {
    if (!validateOfferForm()) return null;

    setSaving(true);
    try {
      const payload = {
        candidateName: form.candidateName.trim(),
        candidateEmail: form.candidateEmail.trim(),
        phone: form.phone.trim(),
        designation: form.designation.trim(),
        departmentId: Number(form.departmentId),
        companyLevel: form.companyLevel,
        reportingManagerId: form.reportingManagerId ? Number(form.reportingManagerId) : null,
        proposedCtcBase: Number(form.proposedCtcBase),
        hraAllowance: Number(form.hraAllowance || 0),
        joiningDate: form.joiningDate,
        offerExpiryDate: form.offerExpiryDate,
        offerStatus: targetStatus,
      };

      let savedId: number;
      if (editingOffer) {
        await apiRequest(`/api/offers/${editingOffer.id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        savedId = editingOffer.id;
        onNotify(
          'success',
          'Offer letter updated',
          `${editingOffer.offerId} saved as ${formatEnumLabel(targetStatus)}.`
        );
      } else {
        const res = await apiRequest<{ id: number; offerId: string }>('/api/offers', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        savedId = res.id;
        onNotify(
          'success',
          'Offer letter created',
          `${res.offerId} saved for ${payload.candidateName}.`
        );
      }

      const refreshed = await apiRequest<OfferLetter[]>('/api/offers');
      setOffers(refreshed);
      const found = refreshed.find((o) => o.id === savedId) ?? null;
      if (found) setEditingOffer(found);
      onDataChanged();
      return found;
    } catch (err) {
      onNotify('error', 'Offer save failed', err instanceof Error ? err.message : undefined);
      return null;
    } finally {
      setSaving(false);
    }
  };

  const handleQuickStatus = async (offer: OfferLetter, newStatus: OfferStatus) => {
    try {
      await apiRequest(`/api/offers/${offer.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ offerStatus: newStatus }),
      });
      onNotify(
        'success',
        `Offer marked ${formatEnumLabel(newStatus).toLowerCase()}`,
        `${offer.offerId} — ${offer.candidateName}`
      );
      await fetchOffers();
      onDataChanged();
    } catch (err) {
      onNotify('error', 'Status update failed', err instanceof Error ? err.message : undefined);
    }
  };

  const handleDownloadOfferPdf = async (offer: OfferLetter) => {
    try {
      const fname = await downloadAuthenticatedFile(
        `/api/offers/${offer.id}/pdf`,
        `${offer.offerId}.pdf`
      );
      onNotify('success', 'Official Offer Letter PDF downloaded', fname);
    } catch (err) {
      onNotify('error', 'PDF download failed', err instanceof Error ? err.message : undefined);
    }
  };

  const handleSendOfferEmail = async (offer: OfferLetter) => {
    try {
      await apiRequest(`/api/offers/${offer.id}/send`, { method: 'POST' });
      onNotify(
        'success',
        'Offer letter sent via email',
        `Dispatched ${offer.offerId} to ${offer.candidateEmail} and marked SENT.`
      );
      await fetchOffers();
      onDataChanged();
    } catch (err) {
      onNotify('error', 'Email dispatch failed', err instanceof Error ? err.message : undefined);
    }
  };

  const handleConvertFromModal = async () => {
    let offerToConvert = editingOffer;
    if (!offerToConvert || offerToConvert.offerStatus !== 'ACCEPTED') {
      const saved = await saveOfferWithStatus('ACCEPTED');
      if (!saved) return;
      offerToConvert = saved;
    }
    setModalOpen(false);
    onConvertOffer(offerToConvert);
  };

  const selectedDept = departments.find((d) => String(d.id) === form.departmentId);
  const selectedManager = allEmployees.find((e) => String(e.id) === form.reportingManagerId);
  const baseCtcNum = Number(form.proposedCtcBase) || 0;
  const hraNum = Number(form.hraAllowance) || 0;
  const totalAnnualComp = baseCtcNum + hraNum;

  const counts = {
    total: offers.length,
    sent: offers.filter((o) => o.offerStatus === 'SENT').length,
    accepted: offers.filter((o) => o.offerStatus === 'ACCEPTED').length,
    converted: offers.filter((o) => o.offerStatus === 'CONVERTED_TO_EMPLOYEE').length,
  };

  return (
    <div className="space-y-5">
      {/* Compact Pipeline Summary */}
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <p className="text-xs font-medium text-slate-500">Total Offers</p>
          <p className="mt-1 font-display text-2xl font-bold text-slate-900 tabular-nums">
            {counts.total}
          </p>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <p className="text-xs font-medium text-slate-500">Sent / Awaiting Reply</p>
          <p className="mt-1 font-display text-2xl font-bold text-blue-700 tabular-nums">
            {counts.sent}
          </p>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <p className="text-xs font-medium text-slate-500">Accepted (Ready to Onboard)</p>
          <p className="mt-1 font-display text-2xl font-bold text-emerald-700 tabular-nums">
            {counts.accepted}
          </p>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <p className="text-xs font-medium text-slate-500">Converted to Employee</p>
          <p className="mt-1 font-display text-2xl font-bold text-slate-900 tabular-nums">
            {counts.converted}
          </p>
        </div>
      </div>

      {/* Filter Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white p-4">
        <div className="flex flex-1 flex-wrap items-center gap-3 min-w-[260px]">
          <div className="relative flex-1 min-w-[220px] max-w-md">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="search"
              aria-label="Search offer letters by offer ID, candidate, or role"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search offer ID, candidate, email, or role..."
              className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none"
            />
          </div>

          <select
            aria-label="Filter offers by status"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 focus:border-blue-600 focus:outline-none"
          >
            <option value="">All Offer Statuses</option>
            <option value="DRAFT">Draft</option>
            <option value="SENT">Sent</option>
            <option value="ACCEPTED">Accepted</option>
            <option value="DECLINED">Declined</option>
            <option value="CONVERTED_TO_EMPLOYEE">Converted to Employee</option>
          </select>
        </div>

        <button
          type="button"
          onClick={openNewOfferModal}
          className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-4 py-2 text-xs font-medium text-white hover:bg-blue-800 transition-colors whitespace-nowrap"
        >
          <Plus className="h-4 w-4" />
          Generate Offer Letter
        </button>
      </div>

      {/* Offer Letters Table */}
      <div className="rounded-lg border border-slate-200 bg-white overflow-hidden">
        {loading ? (
          <TableSkeleton rows={4} cols={7} />
        ) : offers.length === 0 ? (
          <EmptyState
            title="No offer letters found"
            description="Draft a branded Northstar HR at-will offer letter for an incoming candidate."
            actionLabel="Generate Offer Letter"
            onAction={openNewOfferModal}
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                <tr>
                  <th className="px-4 py-3 whitespace-nowrap">Offer ID</th>
                  <th className="px-4 py-3">Candidate</th>
                  <th className="px-4 py-3">Role & Band</th>
                  <th className="px-4 py-3 whitespace-nowrap">Proposed Annual Package</th>
                  <th className="px-4 py-3 whitespace-nowrap">Joining / Expiry</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {offers.map((offer) => {
                  const totalPkg = offer.proposedCtcBase + offer.hraAllowance;
                  return (
                    <tr key={offer.id} className="hover:bg-slate-50/70 transition-colors">
                      <td className="px-4 py-3.5 font-mono text-xs font-medium text-slate-700 whitespace-nowrap">
                        <div>{offer.offerId}</div>
                        {offer.convertedEmployeeCode && (
                          <div className="text-[11px] text-emerald-700">
                            → {offer.convertedEmployeeCode}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3.5">
                        <div className="font-medium text-slate-900">{offer.candidateName}</div>
                        <div className="text-xs text-slate-500">
                          {offer.candidateEmail} · {offer.phone}
                        </div>
                      </td>
                      <td className="px-4 py-3.5 whitespace-nowrap">
                        <div className="text-slate-800">{offer.designation}</div>
                        <div className="font-mono text-xs text-slate-500">
                          {offer.departmentName} · Band {offer.companyLevel}
                        </div>
                      </td>
                      <td className="px-4 py-3.5 whitespace-nowrap tabular-nums">
                        <div className="font-mono text-xs font-semibold text-slate-900">
                          {formatCurrency(totalPkg)}
                        </div>
                        <div className="font-mono text-[11px] text-slate-500">
                          Base {formatCurrency(offer.proposedCtcBase)} + Signing Bonus{' '}
                          {formatCurrency(offer.hraAllowance)}
                        </div>
                      </td>
                      <td className="px-4 py-3.5 font-mono text-xs text-slate-600 tabular-nums whitespace-nowrap">
                        <div>Join: {offer.joiningDate}</div>
                        <div className="text-[11px] text-slate-400">Exp: {offer.offerExpiryDate}</div>
                      </td>
                      <td className="px-4 py-3.5">
                        <StatusBadge
                          status={offer.offerStatus}
                          label={
                            offer.offerStatus === 'CONVERTED_TO_EMPLOYEE'
                              ? 'Converted'
                              : formatEnumLabel(offer.offerStatus)
                          }
                        />
                      </td>
                      <td className="px-4 py-3.5 text-right">
                        <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => openEditOfferModal(offer)}
                            className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                          >
                            <Eye className="h-3.5 w-3.5 text-slate-500" />
                            Preview
                          </button>

                          <button
                            type="button"
                            onClick={() => void handleDownloadOfferPdf(offer)}
                            className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                          >
                            <FileDown className="h-3.5 w-3.5 text-blue-600" />
                            PDF
                          </button>

                          {offer.offerStatus === 'DRAFT' && (
                            <button
                              type="button"
                              onClick={() => void handleSendOfferEmail(offer)}
                              className="inline-flex items-center gap-1 rounded-md border border-blue-200 bg-blue-50 px-2.5 py-1.5 text-xs font-medium text-blue-700 hover:bg-blue-100 whitespace-nowrap"
                            >
                              <Send className="h-3 w-3" />
                              Email & Send
                            </button>
                          )}

                          {(offer.offerStatus === 'DRAFT' || offer.offerStatus === 'SENT') && (
                            <button
                              type="button"
                              onClick={() => void handleQuickStatus(offer, 'ACCEPTED')}
                              className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-xs font-medium text-emerald-700 hover:bg-emerald-100 whitespace-nowrap"
                            >
                              <CheckCircle2 className="h-3 w-3" />
                              Accept
                            </button>
                          )}

                          {offer.offerStatus === 'ACCEPTED' && (
                            <button
                              type="button"
                              onClick={() => onConvertOffer(offer)}
                              className="inline-flex items-center gap-1 rounded-md bg-blue-700 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-blue-800 whitespace-nowrap"
                            >
                              <UserPlus className="h-3.5 w-3.5" />
                              Convert to Employee
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Offer Letter Builder & Live Branded Preview Modal */}
      {modalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-3 sm:p-6 backdrop-blur-[1px]"
          role="dialog"
          aria-modal="true"
          aria-labelledby="offer-builder-title"
          onClick={() => setModalOpen(false)}
        >
          <div
            className="flex h-[92vh] w-full max-w-6xl flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div className="flex items-center justify-between gap-4 border-b border-slate-200 px-6 py-4">
              <div className="flex items-center gap-2.5 min-w-0">
                <FileText className="h-5 w-5 text-blue-700 shrink-0" />
                <div className="min-w-0">
                  <h2 id="offer-builder-title" className="text-base font-semibold text-slate-900 truncate">
                    {editingOffer
                      ? `Offer Letter Builder — ${editingOffer.offerId}`
                      : 'Offer Letter Builder & Live Preview'}
                  </h2>
                  <p className="text-xs text-slate-500">
                    Configure US at-will compensation terms and preview the formal Northstar HR offer letter live.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                aria-label="Close offer letter builder"
                className="rounded-lg p-2 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {/* Split-Pane Body: Left Form / Right Branded Live Preview */}
            <div className="grid flex-1 grid-cols-1 overflow-y-auto lg:grid-cols-12">
              {/* Left Form Pane */}
              <div className="border-b border-slate-200 p-6 lg:col-span-5 lg:border-b-0 lg:border-r lg:overflow-y-auto space-y-4">
                <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                  Candidate & Role Terms
                </p>

                <div>
                  <label htmlFor="offer-name" className="block text-xs font-medium text-slate-700">
                    Candidate Full Name *
                  </label>
                  <input
                    id="offer-name"
                    type="text"
                    value={form.candidateName}
                    onChange={(e) => setForm({ ...form, candidateName: e.target.value })}
                    placeholder="Maya Krishnan"
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
                  />
                  {formErrors.candidateName && (
                    <p className="mt-1 text-xs text-red-600">{formErrors.candidateName}</p>
                  )}
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label htmlFor="offer-email" className="block text-xs font-medium text-slate-700">
                      Candidate Email *
                    </label>
                    <input
                      id="offer-email"
                      type="email"
                      value={form.candidateEmail}
                      onChange={(e) => setForm({ ...form, candidateEmail: e.target.value })}
                      placeholder="maya.k@example.com"
                      className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
                    />
                    {formErrors.candidateEmail && (
                      <p className="mt-1 text-xs text-red-600">{formErrors.candidateEmail}</p>
                    )}
                  </div>
                  <div>
                    <label htmlFor="offer-phone" className="block text-xs font-medium text-slate-700">
                      Phone Number *
                    </label>
                    <input
                      id="offer-phone"
                      type="tel"
                      value={form.phone}
                      onChange={(e) => setForm({ ...form, phone: e.target.value })}
                      placeholder="+1-415-555-0190"
                      className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
                    />
                    {formErrors.phone && (
                      <p className="mt-1 text-xs text-red-600">{formErrors.phone}</p>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label htmlFor="offer-designation" className="block text-xs font-medium text-slate-700">
                      Designation / Title *
                    </label>
                    <input
                      id="offer-designation"
                      type="text"
                      value={form.designation}
                      onChange={(e) => setForm({ ...form, designation: e.target.value })}
                      placeholder="Senior Backend Engineer"
                      className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
                    />
                    {formErrors.designation && (
                      <p className="mt-1 text-xs text-red-600">{formErrors.designation}</p>
                    )}
                  </div>
                  <div>
                    <label htmlFor="offer-dept" className="block text-xs font-medium text-slate-700">
                      Department *
                    </label>
                    <select
                      id="offer-dept"
                      value={form.departmentId}
                      onChange={(e) => setForm({ ...form, departmentId: e.target.value })}
                      className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
                    >
                      <option value="">Select department</option>
                      {departments.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label htmlFor="offer-level" className="block text-xs font-medium text-slate-700">
                      Company Band
                    </label>
                    <select
                      id="offer-level"
                      value={form.companyLevel}
                      onChange={(e) =>
                        setForm({ ...form, companyLevel: e.target.value as CompanyLevel })
                      }
                      className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
                    >
                      {(['L1', 'L2', 'L3', 'L4', 'L5', 'L6'] as const).map((lvl) => (
                        <option key={lvl} value={lvl}>
                          Band {lvl}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="offer-manager" className="block text-xs font-medium text-slate-700">
                      Reporting Manager
                    </label>
                    <select
                      id="offer-manager"
                      value={form.reportingManagerId}
                      onChange={(e) => setForm({ ...form, reportingManagerId: e.target.value })}
                      className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
                    >
                      <option value="">Executive Leadership</option>
                      {allEmployees
                        .filter((e) => e.employmentStatus !== 'EXITED')
                        .map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.firstName} {m.lastName} ({m.employeeCode})
                          </option>
                        ))}
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label htmlFor="offer-base" className="block text-xs font-medium text-slate-700">
                      Annual Base Salary (USD) *
                    </label>
                    <input
                      id="offer-base"
                      type="number"
                      min={0}
                      step={500}
                      value={form.proposedCtcBase}
                      onChange={(e) => setForm({ ...form, proposedCtcBase: e.target.value })}
                      className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm focus:border-blue-600 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label htmlFor="offer-hra" className="block text-xs font-medium text-slate-700">
                      Signing Bonus / Relocation (USD)
                    </label>
                    <input
                      id="offer-hra"
                      type="number"
                      min={0}
                      step={500}
                      value={form.hraAllowance}
                      onChange={(e) => setForm({ ...form, hraAllowance: e.target.value })}
                      className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm focus:border-blue-600 focus:outline-none"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label htmlFor="offer-joining" className="block text-xs font-medium text-slate-700">
                      Expected Joining Date *
                    </label>
                    <input
                      id="offer-joining"
                      type="date"
                      value={form.joiningDate}
                      onChange={(e) => setForm({ ...form, joiningDate: e.target.value })}
                      className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label htmlFor="offer-expiry" className="block text-xs font-medium text-slate-700">
                      Offer Expiry Date *
                    </label>
                    <input
                      id="offer-expiry"
                      type="date"
                      value={form.offerExpiryDate}
                      onChange={(e) => setForm({ ...form, offerExpiryDate: e.target.value })}
                      className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
                    />
                  </div>
                </div>
              </div>

              {/* Right Live Branded Offer Letter Preview */}
              <div className="bg-slate-100 p-5 sm:p-7 lg:col-span-7 lg:overflow-y-auto">
                <div className="offer-letter-printable mx-auto max-w-2xl rounded-lg border border-slate-200 bg-white p-7 sm:p-9 shadow-sm text-slate-800">
                  {/* Letterhead */}
                  <div className="flex items-start justify-between border-b-2 border-slate-900 pb-5">
                    <div className="flex items-center gap-3.5">
                      <img
                        src="/company-logo.png"
                        alt={`${companySettings.companyName} logo`}
                        className="h-10 w-auto object-contain shrink-0"
                      />
                      <div>
                        <p className="font-display text-xl font-bold tracking-tight text-slate-950">
                          {companySettings.companyName}
                        </p>
                        <p className="mt-0.5 text-xs text-slate-500">
                          {companySettings.legalEntityName} · {companySettings.registeredAddress}
                        </p>
                      </div>
                    </div>
                    <div className="text-right font-mono text-xs text-slate-600">
                      <p className="font-semibold text-slate-900">
                        {editingOffer?.offerId ?? 'OFR-DRAFT-NEW'}
                      </p>
                      <p className="mt-0.5">{new Date().toISOString().slice(0, 10)}</p>
                    </div>
                  </div>

                  {/* Letter Heading */}
                  <div className="mt-6">
                    <p className="text-xs font-semibold uppercase tracking-widest text-blue-700">
                      Formal Offer of Employment
                    </p>
                    <h3 className="mt-1 font-display text-lg font-bold text-slate-900">
                      Dear {form.candidateName.trim() || '[Candidate Full Name]'},
                    </h3>
                    <p className="mt-3 text-sm leading-relaxed text-slate-700">
                      We are pleased to extend an offer of full-time employment with{' '}
                      <strong className="font-semibold text-slate-900">
                        {companySettings.legalEntityName}
                      </strong>{' '}
                      for the position of{' '}
                      <strong className="font-semibold text-slate-900">
                        {form.designation.trim() || '[Designation]'}
                      </strong>{' '}
                      (Band {form.companyLevel}) in the{' '}
                      <strong className="font-semibold text-slate-900">
                        {selectedDept?.name ?? '[Department]'}
                      </strong>{' '}
                      department. You will report directly to{' '}
                      <strong className="font-semibold text-slate-900">
                        {selectedManager
                          ? `${selectedManager.firstName} ${selectedManager.lastName} (${selectedManager.designation})`
                          : 'Executive Leadership'}
                      </strong>
                      .
                    </p>
                  </div>

                  {/* Compensation Table */}
                  <div className="mt-6 rounded-lg border border-slate-200 overflow-hidden">
                    <div className="bg-slate-50 px-4 py-2.5 text-xs font-semibold text-slate-700 border-b border-slate-200">
                      Proposed Compensation Breakdown
                    </div>
                    <table className="w-full text-sm">
                      <tbody className="divide-y divide-slate-100">
                        <tr>
                          <td className="px-4 py-2.5 text-slate-600">Annual Base Salary (CTC)</td>
                          <td className="px-4 py-2.5 text-right font-mono font-medium text-slate-900 tabular-nums">
                            {formatCurrency(baseCtcNum)}
                          </td>
                        </tr>
                        <tr>
                          <td className="px-4 py-2.5 text-slate-600">Housing & Relocation Allowance (HRA)</td>
                          <td className="px-4 py-2.5 text-right font-mono font-medium text-slate-900 tabular-nums">
                            {formatCurrency(hraNum)}
                          </td>
                        </tr>
                        <tr className="bg-slate-50/80">
                          <td className="px-4 py-2.5 font-semibold text-slate-900">
                            Total Annual Compensation
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono font-bold text-blue-700 tabular-nums">
                            {formatCurrency(totalAnnualComp)}
                          </td>
                        </tr>
                        <tr>
                          <td className="px-4 py-2 text-xs text-slate-500">
                            Estimated Monthly Gross (pre-tax & statutory deductions)
                          </td>
                          <td className="px-4 py-2 text-right font-mono text-xs text-slate-600 tabular-nums">
                            {formatCurrency(Math.round(totalAnnualComp / 12))} / mo
                          </td>
                        </tr>
                      </tbody>
                    </table>
                  </div>

                  {/* Key Dates & Standard Clauses */}
                  <div className="mt-5 grid grid-cols-2 gap-3 rounded-lg bg-slate-50 p-4 text-xs">
                    <div>
                      <span className="text-slate-500">Expected Start Date</span>
                      <p className="mt-0.5 font-mono font-semibold text-slate-900">
                        {form.joiningDate || 'TBD'}
                      </p>
                    </div>
                    <div>
                      <span className="text-slate-500">Offer Valid Until</span>
                      <p className="mt-0.5 font-mono font-semibold text-slate-900">
                        {form.offerExpiryDate || 'TBD'}
                      </p>
                    </div>
                  </div>

                  <div className="mt-5 space-y-2.5 text-xs leading-relaxed text-slate-600">
                    <p>
                      <strong className="text-slate-800">1. Onboarding Verification:</strong> This
                      offer is contingent upon completion of mandatory identity, tax, academic, and
                      prior employment verification via the {companySettings.companyName} Encrypted
                      Document Vault on or before your start date.
                    </p>
                    <p>
                      <strong className="text-slate-800">2. Confidentiality & IP Assignment:</strong>{' '}
                      Employment is governed by {companySettings.legalEntityName}&apos;s standard
                      Mutual Confidentiality, Proprietary Information, and Code of Conduct agreements.
                    </p>
                    <p>
                      <strong className="text-slate-800">3. Acceptance:</strong> Please confirm your
                      acceptance of this offer on or before{' '}
                      <span className="font-mono font-medium text-slate-800">
                        {form.offerExpiryDate || '[Expiry Date]'}
                      </span>
                      .
                    </p>
                  </div>

                  {/* Signatures */}
                  <div className="mt-8 grid grid-cols-2 gap-6 border-t border-slate-200 pt-5 text-xs">
                    <div>
                      <p className="font-semibold text-slate-900">Marcus Vance</p>
                      <p className="text-slate-500">Director of People Operations</p>
                      <p className="mt-1 text-[11px] text-slate-400">
                        {companySettings.legalEntityName}
                      </p>
                    </div>
                    <div>
                      <p className="font-semibold text-slate-900">
                        {form.candidateName.trim() || 'Candidate Signature'}
                      </p>
                      <p className="text-slate-500">
                        {form.candidateEmail.trim() || 'candidate@email.com'}
                      </p>
                      <p className="mt-1 text-[11px] text-slate-400">Accepted & Agreed</p>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {/* Modal Footer Actions */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 bg-slate-50 px-6 py-4">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap"
                >
                  <Printer className="h-3.5 w-3.5" />
                  Download / Print PDF
                </button>
                {editingOffer && editingOffer.offerStatus !== 'CONVERTED_TO_EMPLOYEE' && (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void saveOfferWithStatus('DECLINED')}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-600 hover:bg-red-50 hover:text-red-700 whitespace-nowrap"
                  >
                    <XCircle className="h-3.5 w-3.5" />
                    Mark Declined
                  </button>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void saveOfferWithStatus('DRAFT')}
                  className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50 whitespace-nowrap"
                >
                  Save Draft
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void saveOfferWithStatus('SENT')}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-3.5 py-2 text-xs font-medium text-blue-700 hover:bg-blue-100 disabled:opacity-50 whitespace-nowrap"
                >
                  <Send className="h-3.5 w-3.5" />
                  Mark as Sent
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void saveOfferWithStatus('ACCEPTED')}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-xs font-medium text-emerald-700 hover:bg-emerald-100 disabled:opacity-50 whitespace-nowrap"
                >
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  Mark as Accepted
                </button>
                {editingOffer?.offerStatus !== 'CONVERTED_TO_EMPLOYEE' && (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void handleConvertFromModal()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-4 py-2 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap"
                  >
                    <UserPlus className="h-3.5 w-3.5" />
                    Convert to Active Employee
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
