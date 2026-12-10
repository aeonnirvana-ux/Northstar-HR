import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Lock,
  LockOpen,
  FolderLock,
  Search,
  Eye,
  Download,
  Upload,
  ArrowLeft,
  Check,
  XCircle,
  Shield,
  FileText,
  X,
} from 'lucide-react';
import { apiFetchRaw, apiRequest, formatEnumLabel } from '../lib/api';
import type {
  AuthUser,
  DocType,
  VaultDocument,
  VaultFolderSummary,
  VaultUnlockedResponse,
} from '../types/hris';
import { EmptyState, SlideDrawer, StatusBadge, TableSkeleton } from './ui';

interface DocumentVaultTabProps {
  currentUser: AuthUser;
  refreshSignal: number;
  onDataChanged: () => void;
  onNotify: (type: 'success' | 'error' | 'info', title: string, description?: string) => void;
}

const ALLOWED_MIMES = new Set(['application/pdf', 'image/jpeg', 'image/png']);
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const commaIdx = result.indexOf(',');
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(new Error('Failed to read selected file'));
    reader.readAsDataURL(file);
  });
}

function formatBytes(bytes: number | null): string {
  if (!bytes) return 'Archive Copy';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatAuditTime(iso: string | null): string {
  if (!iso) return 'Never accessed';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function DocumentVaultTab({
  currentUser,
  refreshSignal,
  onDataChanged,
  onNotify,
}: DocumentVaultTabProps) {
  const isHrAdmin = currentUser.role === 'SUPER_ADMIN' || currentUser.role === 'HR_MANAGER';
  const [folders, setFolders] = useState<VaultFolderSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');

  // DOB Password Gate Modal state
  const [selectedFolder, setSelectedFolder] = useState<VaultFolderSummary | null>(null);
  const [passwordInput, setPasswordInput] = useState('');
  const [unlockError, setUnlockError] = useState('');
  const [unlocking, setUnlocking] = useState(false);

  // Active Unlocked Folder Session (strictly in React memory, never persisted)
  const [unlockedSession, setUnlockedSession] = useState<VaultUnlockedResponse | null>(null);
  const activeSessionRef = useRef<{ folderId: number; token: string } | null>(null);

  // Upload Additional Document Drawer
  const [uploadDrawerOpen, setUploadDrawerOpen] = useState(false);
  const [uploadDocType, setUploadDocType] = useState<DocType>('GOVERNMENT_ID');
  const [uploadRemarks, setUploadRemarks] = useState('');
  const [uploadFile, setUploadFile] = useState<{
    fileName: string;
    mimeType: string;
    base64Data: string;
    fileSize: number;
  } | null>(null);
  const [uploadError, setUploadError] = useState('');
  const [uploading, setUploading] = useState(false);

  // Secure Document Preview Modal (Blob URL)
  const [previewState, setPreviewState] = useState<{
    title: string;
    mimeType: string;
    blobUrl: string;
  } | null>(null);
  const [previewLoadingId, setPreviewLoadingId] = useState<number | null>(null);

  const fetchFolders = useCallback(async () => {
    setLoading(true);
    try {
      const q = search.trim() ? `?search=${encodeURIComponent(search.trim())}` : '';
      const list = await apiRequest<VaultFolderSummary[]>(`/api/vault/folders${q}`);
      setFolders(list);
    } catch (err) {
      onNotify(
        'error',
        'Failed to load Document Vault folders',
        err instanceof Error ? err.message : undefined
      );
    } finally {
      setLoading(false);
    }
  }, [search, onNotify]);

  useEffect(() => {
    void fetchFolders();
  }, [fetchFolders, refreshSignal]);

  // Keep ref in sync so unmount cleanup always locks active folder
  useEffect(() => {
    if (unlockedSession) {
      activeSessionRef.current = {
        folderId: unlockedSession.folder.id,
        token: unlockedSession.unlockToken,
      };
    } else {
      activeSessionRef.current = null;
    }
  }, [unlockedSession]);

  // Automatic re-lock when navigating away from Tab 9
  useEffect(() => {
    return () => {
      const active = activeSessionRef.current;
      if (active) {
        void apiFetchRaw(`/api/vault/folders/${active.folderId}/lock`, {
          method: 'POST',
          headers: { 'x-vault-token': active.token },
          keepalive: true,
        });
      }
    };
  }, []);

  // Revoke preview blob URL on close or unmount
  useEffect(() => {
    return () => {
      if (previewState?.blobUrl) {
        URL.revokeObjectURL(previewState.blobUrl);
      }
    };
  }, [previewState]);

  const closePreview = () => {
    if (previewState?.blobUrl) {
      URL.revokeObjectURL(previewState.blobUrl);
    }
    setPreviewState(null);
  };

  const lockActiveFolder = async (silent = false) => {
    if (!unlockedSession) return;
    const { folder, unlockToken } = unlockedSession;
    closePreview();
    setUploadDrawerOpen(false);
    setUnlockedSession(null);
    try {
      await apiFetchRaw(`/api/vault/folders/${folder.id}/lock`, {
        method: 'POST',
        headers: { 'x-vault-token': unlockToken },
      });
      if (!silent) {
        onNotify(
          'info',
          'Vault folder locked',
          `${folder.employeeName} (${folder.folderId}) has been re-encrypted.`
        );
      }
      await fetchFolders();
    } catch {
      // Folder state already cleared client-side
    }
  };

  const handleOpenPasswordGate = (folder: VaultFolderSummary) => {
    setSelectedFolder(folder);
    setPasswordInput('');
    setUnlockError('');
  };

  const handleUnlockSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedFolder) return;
    const trimmed = passwordInput.trim();
    if (!/^\d{8}$/.test(trimmed)) {
      setUnlockError('Enter an 8-digit Date of Birth in MMDDYYYY format (e.g., 08151995).');
      return;
    }

    setUnlocking(true);
    setUnlockError('');
    try {
      const res = await apiRequest<VaultUnlockedResponse>(
        `/api/vault/folders/${selectedFolder.id}/unlock`,
        {
          method: 'POST',
          body: JSON.stringify({
            password: trimmed,
            accessedBy: `${currentUser.displayName} (${formatEnumLabel(currentUser.role)})`,
          }),
        }
      );
      setUnlockedSession(res);
      setSelectedFolder(null);
      setPasswordInput('');
      onNotify(
        'success',
        'Vault folder unlocked',
        `Access granted to ${res.folder.employeeName} (${res.folder.folderId}).`
      );
    } catch (err) {
      setUnlockError(
        err instanceof Error
          ? err.message
          : 'Incorrect passcode. Enter Employee DOB in MMDDYYYY format.'
      );
    } finally {
      setUnlocking(false);
    }
  };

  const handleFileSelect = async (file: File | null) => {
    if (!file) return;
    if (!ALLOWED_MIMES.has(file.type)) {
      setUploadError('Only PDF, JPG, and PNG files are accepted.');
      return;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      setUploadError('File exceeds the 5 MB size limit.');
      return;
    }
    setUploadError('');
    try {
      const base64Data = await readFileAsBase64(file);
      setUploadFile({
        fileName: file.name,
        mimeType: file.type,
        base64Data,
        fileSize: file.size,
      });
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Unable to read file');
    }
  };

  const handleUploadAdditionalDocument = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!unlockedSession) return;
    if (!uploadFile) {
      setUploadError('Please select a PDF, JPG, or PNG file to upload.');
      return;
    }
    setUploading(true);
    setUploadError('');
    try {
      const created = await apiRequest<VaultDocument>(
        `/api/vault/folders/${unlockedSession.folder.id}/documents`,
        {
          method: 'POST',
          headers: { 'x-vault-token': unlockedSession.unlockToken },
          body: JSON.stringify({
            docType: uploadDocType,
            documentName: uploadFile.fileName,
            mimeType: uploadFile.mimeType,
            base64Data: uploadFile.base64Data,
            remarks: uploadRemarks.trim() || null,
          }),
        }
      );

      setUnlockedSession((prev) =>
        prev
          ? {
              ...prev,
              documents: [created, ...prev.documents],
            }
          : null
      );
      setUploadFile(null);
      setUploadRemarks('');
      setUploadDrawerOpen(false);
      onDataChanged();
      onNotify(
        'success',
        'Document encrypted & stored',
        `${created.documentName} added to ${unlockedSession.folder.folderId}.`
      );
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Failed to upload document');
    } finally {
      setUploading(false);
    }
  };

  const handleVerifyInVault = async (docId: number, status: 'VERIFIED' | 'REJECTED') => {
    try {
      await apiRequest(`/api/documents/${docId}/verify`, {
        method: 'PATCH',
        body: JSON.stringify({ verificationStatus: status }),
      });
      setUnlockedSession((prev) =>
        prev
          ? {
              ...prev,
              documents: prev.documents.map((d) =>
                d.id === docId
                  ? {
                      ...d,
                      verificationStatus: status,
                      verifiedByName: 'Marcus Vance',
                    }
                  : d
              ),
            }
          : null
      );
      onDataChanged();
      onNotify('success', `Document ${formatEnumLabel(status).toLowerCase()}`);
    } catch (err) {
      onNotify('error', 'Verification update failed', err instanceof Error ? err.message : undefined);
    }
  };

  const handlePreviewOrDownload = async (doc: VaultDocument, mode: 'preview' | 'download') => {
    if (!unlockedSession) return;
    setPreviewLoadingId(doc.id);
    try {
      const url = `/api/vault/documents/${doc.id}/file${mode === 'download' ? '?download=1' : ''}`;
      const res = await apiFetchRaw(url, {
        headers: { 'x-vault-token': unlockedSession.unlockToken },
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(body?.error ?? 'Failed to retrieve encrypted document');
      }
      const blob = await res.blob();
      const mimeType = res.headers.get('content-type') || doc.mimeType || 'application/pdf';
      const blobUrl = URL.createObjectURL(blob);

      if (mode === 'download') {
        const a = document.createElement('a');
        a.href = blobUrl;
        a.download = doc.documentName;
        document.body.appendChild(a);
        a.click();
        a.remove();
        window.setTimeout(() => URL.revokeObjectURL(blobUrl), 1500);
        onNotify('success', 'Download started', doc.documentName);
      } else {
        closePreview();
        setPreviewState({
          title: doc.documentName,
          mimeType,
          blobUrl,
        });
      }
    } catch (err) {
      onNotify('error', 'File retrieval failed', err instanceof Error ? err.message : undefined);
    } finally {
      setPreviewLoadingId(null);
    }
  };

  return (
    <div className="space-y-5">
      {unlockedSession ? (
        /* Unlocked Employee Vault Folder View */
        <div className="space-y-5">
          {/* Unlocked Folder Banner */}
          <div className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-emerald-200 bg-white p-5">
            <div className="flex items-start gap-3 min-w-0">
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-700 shrink-0">
                <LockOpen className="h-5 w-5" />
              </div>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="font-display text-lg font-bold text-slate-900">
                    {unlockedSession.folder.employeeName}
                  </h2>
                  <span className="font-mono text-xs text-slate-500">
                    {unlockedSession.folder.employeeCode} · {unlockedSession.folder.folderId}
                  </span>
                  <span className="rounded border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700">
                    Unlocked Session
                  </span>
                </div>
                <p className="mt-0.5 text-xs text-slate-500">
                  {unlockedSession.folder.designation} · {unlockedSession.folder.departmentName} · Last
                  accessed by {unlockedSession.folder.lastAccessedBy} (
                  {formatAuditTime(unlockedSession.folder.lastAccessedAt)})
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void lockActiveFolder(true)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                {isHrAdmin ? 'All Folders' : 'Back to Folder'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setUploadFile(null);
                  setUploadRemarks('');
                  setUploadError('');
                  setUploadDrawerOpen(true);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-800 whitespace-nowrap"
              >
                <Upload className="h-3.5 w-3.5" />
                Upload Additional Document
              </button>
              <button
                type="button"
                onClick={() => void lockActiveFolder(false)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800 whitespace-nowrap"
              >
                <Lock className="h-3.5 w-3.5" />
                Lock Folder
              </button>
            </div>
          </div>

          {/* Unlocked Documents Table */}
          <div className="rounded-lg border border-slate-200 bg-white overflow-hidden">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
              <h3 className="text-sm font-semibold text-slate-900">
                Decrypted Employee Compliance Files ({unlockedSession.documents.length})
              </h3>
              <span className="text-xs text-slate-500">
                Folder re-locks automatically when leaving this view
              </span>
            </div>

            {unlockedSession.documents.length === 0 ? (
              <EmptyState
                title="No documents stored in this folder"
                description="Upload an employee ID, tax form, certificate, or offer letter to encrypt it into this vault."
                actionLabel="Upload Additional Document"
                onAction={() => setUploadDrawerOpen(true)}
              />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                    <tr>
                      <th className="px-4 py-3">Category & File Name</th>
                      <th className="px-4 py-3 whitespace-nowrap">Size / Format</th>
                      <th className="px-4 py-3">Verification Status</th>
                      <th className="px-4 py-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {unlockedSession.documents.map((doc) => (
                      <tr key={doc.id} className="hover:bg-slate-50/70 transition-colors">
                        <td className="px-4 py-3.5">
                          <div className="flex items-start gap-2.5">
                            <FileText className="mt-0.5 h-4 w-4 text-slate-400 shrink-0" />
                            <div>
                              <p className="font-medium text-slate-900">{doc.documentName}</p>
                              <p className="text-xs text-slate-500">
                                {formatEnumLabel(doc.docType)}
                                {doc.remarks ? ` · ${doc.remarks}` : ''}
                              </p>
                            </div>
                          </div>
                        </td>
                        <td className="px-4 py-3.5 font-mono text-xs text-slate-500 whitespace-nowrap">
                          {formatBytes(doc.fileSize)}
                        </td>
                        <td className="px-4 py-3.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <StatusBadge status={doc.verificationStatus} />
                            {isHrAdmin && doc.verificationStatus !== 'VERIFIED' && (
                              <div className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => void handleVerifyInVault(doc.id, 'VERIFIED')}
                                  className="inline-flex items-center gap-1 rounded bg-emerald-600 px-2 py-0.5 text-[11px] font-medium text-white hover:bg-emerald-700"
                                >
                                  <Check className="h-3 w-3" />
                                  Verify
                                </button>
                                {doc.verificationStatus !== 'REJECTED' && (
                                  <button
                                    type="button"
                                    onClick={() => void handleVerifyInVault(doc.id, 'REJECTED')}
                                    className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-700 hover:bg-red-50 hover:text-red-700"
                                  >
                                    <XCircle className="h-3 w-3" />
                                    Reject
                                  </button>
                                )}
                              </div>
                            )}
                          </div>
                        </td>
                        <td className="px-4 py-3.5 text-right">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={previewLoadingId === doc.id}
                              onClick={() => void handlePreviewOrDownload(doc, 'preview')}
                              className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap disabled:opacity-50"
                            >
                              <Eye className="h-3.5 w-3.5 text-slate-500" />
                              Preview
                            </button>
                            <button
                              type="button"
                              disabled={previewLoadingId === doc.id}
                              onClick={() => void handlePreviewOrDownload(doc, 'download')}
                              className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap disabled:opacity-50"
                            >
                              <Download className="h-3.5 w-3.5 text-slate-500" />
                              Download
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      ) : (
        /* Locked Employee Folder Grid View */
        <>
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white p-4">
            {isHrAdmin ? (
              <div className="relative flex-1 min-w-[240px] max-w-md">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  type="search"
                  aria-label="Search vault folders by employee code, name, or department"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search employee code, name, or department..."
                  className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none"
                />
              </div>
            ) : (
              <div className="text-sm font-medium text-slate-800">
                Personal Encrypted Document Folder
              </div>
            )}

            <div className="flex items-center gap-2 text-xs text-slate-600">
              <Shield className="h-4 w-4 text-blue-700 shrink-0" />
              <span>
                All folders encrypted at rest · Unlock key:{' '}
                <span className="font-mono font-semibold text-slate-800">MMDDYYYY</span> (Date of Birth)
              </span>
            </div>
          </div>

          {loading ? (
            <div className="rounded-lg border border-slate-200 bg-white">
              <TableSkeleton rows={5} cols={4} />
            </div>
          ) : folders.length === 0 ? (
            <div className="rounded-lg border border-slate-200 bg-white">
              <EmptyState
                title="No matching vault folders"
                description="Register an employee in the Employees tab to auto-provision an encrypted vault folder."
                actionLabel="Clear Search"
                onAction={() => setSearch('')}
              />
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {folders.map((folder) => (
                <button
                  key={folder.id}
                  type="button"
                  onClick={() => handleOpenPasswordGate(folder)}
                  className="group flex flex-col justify-between rounded-lg border border-slate-200 bg-white p-5 text-left hover:border-blue-600 hover:shadow-sm transition-all focus-visible:outline-2 focus-visible:outline-blue-600"
                >
                  <div>
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex h-10 w-10 items-center justify-center rounded-lg border border-slate-200 bg-slate-50 text-slate-700 group-hover:border-blue-200 group-hover:bg-blue-50 group-hover:text-blue-700 transition-colors">
                        <FolderLock className="h-5 w-5" />
                      </div>
                      <span className="inline-flex items-center gap-1 rounded border border-slate-200 bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-700">
                        <Lock className="h-3 w-3" />
                        Locked
                      </span>
                    </div>

                    <div className="mt-3.5">
                      <div className="flex items-center justify-between gap-2">
                        <p className="font-semibold text-slate-900 truncate">
                          {folder.employeeName}
                        </p>
                        <span className="font-mono text-xs text-slate-500 shrink-0">
                          {folder.employeeCode}
                        </span>
                      </div>
                      <p className="mt-0.5 text-xs text-slate-500 truncate">
                        {folder.departmentName} · {folder.designation}
                      </p>
                    </div>
                  </div>

                  <div className="mt-4 flex items-center justify-between border-t border-slate-100 pt-3 text-xs">
                    <span className="font-mono font-medium text-slate-700 tabular-nums">
                      {folder.documentCount} Encrypted{' '}
                      {folder.documentCount === 1 ? 'File' : 'Files'}
                    </span>
                    <span className="text-[11px] text-slate-400">
                      {folder.pendingCount > 0 ? `${folder.pendingCount} pending` : 'Click to unlock'}
                    </span>
                  </div>
                </button>
              ))}
            </div>
          )}
        </>
      )}

      {/* DOB Password Gate Modal */}
      {selectedFolder && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-[1px]"
          role="dialog"
          aria-modal="true"
          aria-labelledby="vault-gate-title"
          onClick={() => setSelectedFolder(null)}
        >
          <div
            className="w-full max-w-md rounded-xl border border-slate-200 bg-white shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-6 py-4">
              <div className="flex items-center gap-2.5">
                <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-slate-900 text-white shrink-0">
                  <Lock className="h-4 w-4" />
                </div>
                <div>
                  <h2 id="vault-gate-title" className="text-base font-semibold text-slate-900">
                    Unlock {selectedFolder.employeeName}
                  </h2>
                  <p className="font-mono text-xs text-slate-500">
                    {selectedFolder.employeeCode} · {selectedFolder.folderId}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedFolder(null)}
                aria-label="Close password modal"
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={(e) => void handleUnlockSubmit(e)} className="space-y-4 p-6">
              <div>
                <label
                  htmlFor="vault-dob-password"
                  className="block text-xs font-medium text-slate-700"
                >
                  Folder Unlock Password
                </label>
                <input
                  id="vault-dob-password"
                  type="password"
                  inputMode="numeric"
                  autoFocus
                  maxLength={8}
                  value={passwordInput}
                  onChange={(e) => {
                    setPasswordInput(e.target.value);
                    if (unlockError) setUnlockError('');
                  }}
                  placeholder="MMDDYYYY"
                  className="mt-1.5 w-full rounded-lg border border-slate-300 px-3.5 py-2.5 font-mono text-sm tracking-widest focus:border-blue-600 focus:outline-none"
                />
                <p className="mt-1.5 text-xs text-slate-500">
                  Enter Employee DOB in MMDDYYYY format (e.g., 08151995)
                </p>
                {unlockError && (
                  <p role="alert" className="mt-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                    {unlockError}
                  </p>
                )}
              </div>

              <div className="flex items-center justify-end gap-2.5 pt-2">
                <button
                  type="button"
                  onClick={() => setSelectedFolder(null)}
                  className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={unlocking}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-4 py-2 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-50"
                >
                  <LockOpen className="h-3.5 w-3.5" />
                  {unlocking ? 'Verifying...' : 'Unlock Folder'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Upload Additional Document Drawer (inside Unlocked Folder) */}
      <SlideDrawer
        open={uploadDrawerOpen}
        onClose={() => setUploadDrawerOpen(false)}
        title="Upload Additional Document"
        subtitle={
          unlockedSession
            ? `Encrypting into ${unlockedSession.folder.employeeName} (${unlockedSession.folder.folderId})`
            : undefined
        }
      >
        <form onSubmit={(e) => void handleUploadAdditionalDocument(e)} className="space-y-4">
          <div>
            <label htmlFor="vault-doc-type" className="block text-xs font-medium text-slate-700">
              Document Category
            </label>
            <select
              id="vault-doc-type"
              value={uploadDocType}
              onChange={(e) => setUploadDocType(e.target.value as DocType)}
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
            >
              <option value="FORM_I9">USCIS Form I-9</option>
              <option value="FORM_W4">IRS Form W-4</option>
              <option value="GOVERNMENT_ID">Government ID / US Passport</option>
              <option value="DIRECT_DEPOSIT_AUTH">ACH Direct Deposit Authorization</option>
              <option value="NDA_IP_AGREEMENT">NDA &amp; IP Assignment</option>
              <option value="EDUCATIONAL_CERTIFICATE">Educational &amp; Qualification Certificate</option>
              <option value="OFFER_LETTER">Signed At-Will Offer Letter</option>
            </select>
          </div>

          <div>
            <label htmlFor="vault-file-input" className="block text-xs font-medium text-slate-700">
              Select File (PDF, JPG, or PNG · max 5 MB) *
            </label>
            <input
              id="vault-file-input"
              type="file"
              accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
              onChange={(e) => void handleFileSelect(e.target.files?.[0] ?? null)}
              className="mt-1.5 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-700 file:mr-3 file:rounded-md file:border-0 file:bg-slate-100 file:px-3 file:py-1.5 file:text-xs file:font-medium file:text-slate-700 hover:file:bg-slate-200"
            />
            {uploadFile && (
              <p className="mt-1.5 font-mono text-xs text-emerald-700">
                Ready: {uploadFile.fileName} ({formatBytes(uploadFile.fileSize)})
              </p>
            )}
          </div>

          <div>
            <label htmlFor="vault-doc-remarks" className="block text-xs font-medium text-slate-700">
              Remarks (Optional)
            </label>
            <input
              id="vault-doc-remarks"
              type="text"
              value={uploadRemarks}
              onChange={(e) => setUploadRemarks(e.target.value)}
              placeholder="Updated compliance submission"
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
            />
          </div>

          {uploadError && <p className="text-xs text-red-600">{uploadError}</p>}

          <div className="flex items-center justify-end gap-3 border-t border-slate-200 pt-4">
            <button
              type="button"
              onClick={() => setUploadDrawerOpen(false)}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={uploading}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-4 py-2 text-sm font-medium text-white hover:bg-blue-800 disabled:opacity-50"
            >
              <Upload className="h-4 w-4" />
              {uploading ? 'Encrypting...' : 'Upload to Vault'}
            </button>
          </div>
        </form>
      </SlideDrawer>

      {/* Secure Document Preview Modal */}
      {previewState && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-[1px]"
          role="dialog"
          aria-modal="true"
          aria-labelledby="vault-preview-title"
          onClick={closePreview}
        >
          <div
            className="flex h-[85vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-3 border-b border-slate-200 px-5 py-3.5">
              <div className="flex items-center gap-2 min-w-0">
                <FileText className="h-4 w-4 text-blue-700 shrink-0" />
                <h2 id="vault-preview-title" className="text-sm font-semibold text-slate-900 truncate">
                  {previewState.title}
                </h2>
              </div>
              <button
                type="button"
                onClick={closePreview}
                aria-label="Close document preview"
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="flex-1 bg-slate-100 p-4 overflow-auto flex items-center justify-center">
              {previewState.mimeType.startsWith('image/') ? (
                <img
                  src={previewState.blobUrl}
                  alt={previewState.title}
                  className="max-h-full max-w-full rounded border border-slate-200 bg-white object-contain"
                />
              ) : (
                <iframe
                  title={previewState.title}
                  src={previewState.blobUrl}
                  className="h-full w-full rounded border border-slate-200 bg-white"
                />
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
