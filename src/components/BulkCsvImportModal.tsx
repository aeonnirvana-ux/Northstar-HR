import React, { useRef, useState } from 'react';
import {
  Upload,
  Download,
  FileSpreadsheet,
  CheckCircle2,
  AlertTriangle,
  X,
  Database,
  ShieldCheck,
} from 'lucide-react';
import { apiFetchRaw, apiRequest, formatInr } from '../lib/api';
import type {
  BulkImportCommitResponse,
  BulkImportPreviewResponse,
  ToastMessage,
} from '../types/hris';

interface BulkCsvImportModalProps {
  open: boolean;
  onClose: () => void;
  onImported: () => void;
  onNotify: (type: ToastMessage['type'], title: string, description?: string) => void;
}

export const BulkCsvImportModal: React.FC<BulkCsvImportModalProps> = ({
  open,
  onClose,
  onImported,
  onNotify,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [dragging, setDragging] = useState(false);
  const [fileName, setFileName] = useState<string | null>(null);
  const [csvText, setCsvText] = useState<string>('');
  const [preview, setPreview] = useState<BulkImportPreviewResponse | null>(null);
  const [validating, setValidating] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [downloadingTemplate, setDownloadingTemplate] = useState(false);

  if (!open) return null;

  const resetState = () => {
    setFileName(null);
    setCsvText('');
    setPreview(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleClose = () => {
    resetState();
    onClose();
  };

  const handleDownloadTemplate = async () => {
    setDownloadingTemplate(true);
    try {
      const res = await apiFetchRaw('/api/employees/bulk-import/template');
      if (!res.ok) {
        throw new Error('Failed to download CSV template');
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'employee_import_template.csv';
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      onNotify('success', 'CSV template downloaded', 'employee_import_template.csv is ready.');
    } catch (err) {
      onNotify('error', 'Template download failed', err instanceof Error ? err.message : undefined);
    } finally {
      setDownloadingTemplate(false);
    }
  };

  const runPreviewValidation = async (rawText: string, name: string) => {
    setValidating(true);
    setFileName(name);
    setCsvText(rawText);
    try {
      const result = await apiRequest<BulkImportPreviewResponse>('/api/employees/bulk-import/preview', {
        method: 'POST',
        body: JSON.stringify({ csvText: rawText }),
      });
      setPreview(result);
    } catch (err) {
      setPreview(null);
      onNotify('error', 'Failed to parse CSV file', err instanceof Error ? err.message : undefined);
    } finally {
      setValidating(false);
    }
  };

  const handleFilePicked = (file: File | undefined) => {
    if (!file) return;
    if (!file.name.toLowerCase().endsWith('.csv') && file.type !== 'text/csv') {
      onNotify('error', 'Unsupported file format', 'Please upload a .csv file.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const text = typeof reader.result === 'string' ? reader.result : '';
      void runPreviewValidation(text, file.name);
    };
    reader.onerror = () => {
      onNotify('error', 'Unable to read CSV file');
    };
    reader.readAsText(file);
  };

  const handleCommit = async () => {
    if (!csvText || !preview || preview.validCount === 0) return;
    setCommitting(true);
    try {
      const res = await apiRequest<BulkImportCommitResponse>('/api/employees/bulk-import/commit', {
        method: 'POST',
        body: JSON.stringify({ csvText }),
      });
      onNotify(
        'success',
        `Imported ${res.importedCount} employee${res.importedCount === 1 ? '' : 's'}`,
        `Created profiles, leave ledgers, encrypted bank/PAN/UAN records, and DOB-locked vaults (${res.importedEmployeeCodes.join(', ')}).`
      );
      onImported();
      handleClose();
    } catch (err) {
      onNotify('error', 'Bulk import failed', err instanceof Error ? err.message : undefined);
    } finally {
      setCommitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/55 p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-label="Bulk Employee CSV Onboarding"
      onClick={handleClose}
    >
      <div
        className="w-full max-w-5xl rounded-2xl bg-white border border-slate-200 shadow-2xl overflow-hidden my-auto"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-4 px-6 py-5 border-b border-slate-200 bg-slate-50/70">
          <div>
            <div className="flex items-center gap-2">
              <FileSpreadsheet className="h-5 w-5 text-blue-700" />
              <h2 className="font-display text-lg font-bold text-slate-900">
                Bulk Employee CSV Onboarding
              </h2>
            </div>
            <p className="mt-1 text-xs text-slate-500">
              Import 100+ employees in a single ACID SQL transaction — initializes leave balances,
              AES-256 encrypted bank &amp; PAN records, and DDMMYYYY document vault folders automatically.
            </p>
          </div>
          <button
            type="button"
            onClick={handleClose}
            aria-label="Close bulk import modal"
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-200/70 hover:text-slate-700"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-6 space-y-5 max-h-[75vh] overflow-y-auto">
          {/* Step 1: Template Download & Dropzone */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3.5">
            <div className="text-xs text-slate-600">
              <p className="font-semibold text-slate-900">Step 1 — Use the standardized CSV template</p>
              <p className="mt-0.5 text-slate-500">
                Includes employee code, DOB (MMDDYYYY), department, band L1–L6, manager email, work state, base salary, ABA Routing &amp; SSN.
              </p>
            </div>
            <button
              type="button"
              onClick={handleDownloadTemplate}
              disabled={downloadingTemplate}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100 whitespace-nowrap shrink-0"
            >
              <Download className="h-3.5 w-3.5" />
              {downloadingTemplate ? 'Preparing...' : 'Download CSV Template'}
            </button>
          </div>

          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              const file = e.dataTransfer.files?.[0];
              handleFilePicked(file);
            }}
            className={`rounded-xl border-2 border-dashed p-6 text-center transition-colors ${
              dragging
                ? 'border-blue-500 bg-blue-50/50'
                : 'border-slate-300 bg-white hover:border-slate-400'
            }`}
          >
            <input
              ref={fileInputRef}
              id="bulk-csv-file-input"
              type="file"
              accept=".csv,text/csv"
              className="sr-only"
              onChange={(e) => handleFilePicked(e.target.files?.[0])}
            />
            <Upload className="mx-auto h-7 w-7 text-slate-400" />
            <p className="mt-2 text-sm font-semibold text-slate-900">
              {fileName ? `Loaded: ${fileName}` : 'Drag & drop your employee CSV here'}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Rows are validated against existing emails, employee codes, ABA routing, SSN, and MMDDYYYY dates before commit.
            </p>
            <div className="mt-4 flex items-center justify-center gap-2">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800"
              >
                <Upload className="h-3.5 w-3.5" />
                {fileName ? 'Choose Another CSV' : 'Select CSV File'}
              </button>
              {fileName && (
                <button
                  type="button"
                  onClick={resetState}
                  className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-medium text-slate-600 hover:bg-slate-50"
                >
                  Clear
                </button>
              )}
            </div>
          </div>

          {validating && (
            <div className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-6 text-center text-xs text-slate-500">
              Validating CSV rows against SQL constraints, departments, and US compliance formats...
            </div>
          )}

          {/* Step 2: Live Validation Preview Table */}
          {preview && !validating && (
            <div className="space-y-4">
              <div className="grid grid-cols-3 gap-3">
                <div className="rounded-xl border border-slate-200 bg-white px-4 py-3">
                  <p className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
                    Parsed Rows
                  </p>
                  <p className="mt-1 font-display text-xl font-bold text-slate-900 tabular-nums">
                    {preview.totalRows}
                  </p>
                </div>
                <div className="rounded-xl border border-emerald-200 bg-emerald-50/50 px-4 py-3">
                  <p className="text-[11px] font-medium uppercase tracking-wider text-emerald-700">
                    Valid &amp; Ready
                  </p>
                  <p className="mt-1 font-display text-xl font-bold text-emerald-800 tabular-nums">
                    {preview.validCount}
                  </p>
                </div>
                <div className="rounded-xl border border-rose-200 bg-rose-50/50 px-4 py-3">
                  <p className="text-[11px] font-medium uppercase tracking-wider text-rose-700">
                    Errors Detected
                  </p>
                  <p className="mt-1 font-display text-xl font-bold text-rose-800 tabular-nums">
                    {preview.invalidCount}
                  </p>
                </div>
              </div>

              <div className="rounded-xl border border-slate-200 overflow-hidden">
                <div className="overflow-x-auto max-h-72">
                  <table className="min-w-full divide-y divide-slate-200 text-xs">
                    <thead className="bg-slate-50 sticky top-0 z-10">
                      <tr className="text-left text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                        <th className="px-3 py-2.5">Row</th>
                        <th className="px-3 py-2.5">Status</th>
                        <th className="px-3 py-2.5">Code &amp; Name</th>
                        <th className="px-3 py-2.5">Email</th>
                        <th className="px-3 py-2.5">Dept / Band</th>
                        <th className="px-3 py-2.5">Base Pay</th>
                        <th className="px-3 py-2.5">Bank / ABA / SSN</th>
                        <th className="px-3 py-2.5">Validation Findings</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 bg-white">
                      {preview.rows.map((row) => (
                        <tr
                          key={row.rowNumber}
                          className={row.isValid ? 'bg-emerald-50/40' : 'bg-rose-50/65'}
                        >
                          <td className="px-3 py-2.5 font-mono text-slate-500">#{row.rowNumber}</td>
                          <td className="px-3 py-2.5 whitespace-nowrap">
                            {row.isValid ? (
                              <span className="inline-flex items-center gap-1 rounded bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-800">
                                <CheckCircle2 className="h-3 w-3" />
                                Valid
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 rounded bg-rose-100 px-2 py-0.5 text-[11px] font-semibold text-rose-800">
                                <AlertTriangle className="h-3 w-3" />
                                Error
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-2.5">
                            <p className="font-semibold text-slate-900">
                              {row.firstName} {row.lastName}
                            </p>
                            <p className="font-mono text-[11px] text-slate-500">
                              {row.employeeCode || '—'} · DOB {row.dobMmddyyyy || '—'} · {row.workState || 'TX'}
                            </p>
                          </td>
                          <td className="px-3 py-2.5 text-slate-700">{row.email || '—'}</td>
                          <td className="px-3 py-2.5 text-slate-700">
                            {row.department || '—'} · {row.companyLevel || '—'}
                          </td>
                          <td className="px-3 py-2.5 font-mono text-slate-800">
                            {row.baseSalary > 0 ? formatInr(row.baseSalary) : '—'}
                          </td>
                          <td className="px-3 py-2.5 font-mono text-[11px] text-slate-600">
                            <div>{row.accountNumberMasked}</div>
                            <div>
                              ABA {row.abaRoutingNumber || '—'} · SSN {row.ssnMasked || '—'}
                            </div>
                          </td>
                          <td className="px-3 py-2.5">
                            {row.isValid ? (
                              <span className="text-emerald-700 font-medium">
                                Ready for ACID commit (Vault + Leave + Payroll)
                              </span>
                            ) : (
                              <ul className="list-disc pl-4 text-rose-700 space-y-0.5">
                                {row.errors.map((err, idx) => (
                                  <li key={idx}>{err}</li>
                                ))}
                              </ul>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-3 px-6 py-4 border-t border-slate-200 bg-slate-50">
          <div className="flex items-center gap-2 text-xs text-slate-500">
            <ShieldCheck className="h-4 w-4 text-emerald-600 shrink-0" />
            <span>
              Invalid rows are skipped cleanly; all valid rows commit atomically in one SQL transaction.
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleClose}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={committing || !preview || preview.validCount === 0}
              onClick={handleCommit}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
            >
              <Database className="h-3.5 w-3.5" />
              {committing
                ? 'Committing ACID Batch...'
                : `Commit ${preview?.validCount ?? 0} Valid Employee${preview?.validCount === 1 ? '' : 's'}`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
