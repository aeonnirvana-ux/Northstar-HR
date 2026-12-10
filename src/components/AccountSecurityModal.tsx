import React, { useCallback, useEffect, useState } from 'react';
import {
  ShieldCheck,
  KeyRound,
  Smartphone,
  Monitor,
  Copy,
  Check,
  LogOut,
  AlertTriangle,
  RefreshCw,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import type { ActiveSessionRecord, AuthUser, ToastMessage } from '../types/hris';
import { SlideDrawer } from './ui';

interface AccountSecurityModalProps {
  open: boolean;
  onClose: () => void;
  currentUser: AuthUser;
  onUserUpdated: (patch: Partial<AuthUser>) => void;
  onNotify: (type: ToastMessage['type'], title: string, description?: string) => void;
}

type SecurityTab = 'password' | '2fa' | 'sessions';

export const AccountSecurityModal: React.FC<AccountSecurityModalProps> = ({
  open,
  onClose,
  currentUser,
  onUserUpdated,
  onNotify,
}) => {
  const [tab, setTab] = useState<SecurityTab>('password');

  // Password Change state
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [savingPw, setSavingPw] = useState(false);

  // 2FA TOTP state
  const [setupData, setSetupData] = useState<{ secret: string; provisioningUri: string } | null>(null);
  const [totpCode, setTotpCode] = useState('');
  const [busy2fa, setBusy2fa] = useState(false);
  const [copiedSecret, setCopiedSecret] = useState(false);

  // Active Sessions state
  const [sessions, setSessions] = useState<ActiveSessionRecord[]>([]);
  const [loadingSessions, setLoadingSessions] = useState(false);
  const [revokingSessions, setRevokingSessions] = useState(false);

  const loadSessions = useCallback(async () => {
    setLoadingSessions(true);
    try {
      const list = await apiRequest<ActiveSessionRecord[]>('/api/auth/sessions');
      setSessions(list);
    } catch (err) {
      onNotify('error', 'Unable to load active sessions', err instanceof Error ? err.message : undefined);
    } finally {
      setLoadingSessions(false);
    }
  }, [onNotify]);

  useEffect(() => {
    if (open && tab === 'sessions') {
      void loadSessions();
    }
  }, [open, tab, loadSessions]);

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newPassword !== confirmPassword) {
      onNotify('error', 'Passwords do not match', 'Confirm your new password identically.');
      return;
    }
    setSavingPw(true);
    try {
      const res = await apiRequest<{ changed: boolean; revokedOtherSessions: number }>(
        '/api/auth/change-password',
        {
          method: 'POST',
          body: JSON.stringify({ currentPassword, newPassword }),
        }
      );
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      onUserUpdated({ mustChangePassword: false });
      onNotify(
        'success',
        'Password updated securely',
        `Revoked ${res.revokedOtherSessions} other active session(s).`
      );
    } catch (err) {
      onNotify('error', 'Password update failed', err instanceof Error ? err.message : undefined);
    } finally {
      setSavingPw(false);
    }
  };

  const handleStart2faSetup = async () => {
    setBusy2fa(true);
    try {
      const res = await apiRequest<{ secret: string; provisioningUri: string; enabled: boolean }>(
        '/api/auth/2fa/setup',
        { method: 'POST' }
      );
      setSetupData({ secret: res.secret, provisioningUri: res.provisioningUri });
      setTotpCode('');
    } catch (err) {
      onNotify('error', '2FA setup failed', err instanceof Error ? err.message : undefined);
    } finally {
      setBusy2fa(false);
    }
  };

  const handleEnable2fa = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy2fa(true);
    try {
      await apiRequest('/api/auth/2fa/enable', {
        method: 'POST',
        body: JSON.stringify({ code: totpCode.trim() }),
      });
      setSetupData(null);
      setTotpCode('');
      onUserUpdated({ totpEnabled: true });
      onNotify(
        'success',
        '2FA Authenticator enabled',
        'Your account & payroll approvals are now protected by TOTP 2FA.'
      );
    } catch (err) {
      onNotify('error', 'Invalid 2FA code', err instanceof Error ? err.message : undefined);
    } finally {
      setBusy2fa(false);
    }
  };

  const handleDisable2fa = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy2fa(true);
    try {
      await apiRequest('/api/auth/2fa/disable', {
        method: 'POST',
        body: JSON.stringify({ code: totpCode.trim() }),
      });
      setTotpCode('');
      onUserUpdated({ totpEnabled: false });
      onNotify('info', '2FA disabled', 'Authenticator verification has been turned off.');
    } catch (err) {
      onNotify('error', 'Could not disable 2FA', err instanceof Error ? err.message : undefined);
    } finally {
      setBusy2fa(false);
    }
  };

  const handleRevokeOtherSessions = async () => {
    setRevokingSessions(true);
    try {
      const res = await apiRequest<{ revokedSessions: number }>('/api/auth/sessions', {
        method: 'DELETE',
      });
      onNotify('success', 'Other devices signed out', `Revoked ${res.revokedSessions} session(s).`);
      await loadSessions();
    } catch (err) {
      onNotify('error', 'Session revocation failed', err instanceof Error ? err.message : undefined);
    } finally {
      setRevokingSessions(false);
    }
  };

  const copySecret = async () => {
    if (!setupData) return;
    try {
      await navigator.clipboard.writeText(setupData.secret);
      setCopiedSecret(true);
      window.setTimeout(() => setCopiedSecret(false), 2000);
    } catch {
      onNotify('info', 'Copy manually', setupData.secret);
    }
  };

  return (
    <SlideDrawer
      open={open}
      onClose={onClose}
      title="Account Security & 2FA"
      subtitle={`${currentUser.displayName} · ${currentUser.email}`}
      widthClass="max-w-lg"
    >
      <div className="space-y-5">
        {currentUser.mustChangePassword && (
          <div className="flex items-start gap-2.5 rounded-2xl border border-amber-200 bg-amber-50/90 px-4 py-3 text-xs text-amber-900">
            <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
            <span>
              Your account is using a temporary password. Please set a new personal password below.
            </span>
          </div>
        )}

        {/* Segmented Apple Tab Bar */}
        <div className="grid grid-cols-3 gap-1 rounded-2xl bg-slate-900/5 p-1">
          {[
            { id: 'password' as const, label: 'Password', icon: KeyRound },
            { id: '2fa' as const, label: '2FA App', icon: Smartphone },
            { id: 'sessions' as const, label: 'Sessions', icon: Monitor },
          ].map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={`inline-flex items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold transition-all ${
                  active
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {item.label}
              </button>
            );
          })}
        </div>

        {/* TAB 1: CHANGE PASSWORD */}
        {tab === 'password' && (
          <form onSubmit={(e) => void handleChangePassword(e)} className="space-y-4">
            <div>
              <label htmlFor="sec-cur-pw" className="block text-xs font-semibold text-slate-700">
                Current Password
              </label>
              <input
                id="sec-cur-pw"
                type="password"
                required
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                className="mt-1.5 w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm focus:border-[#0071e3] focus:outline-none focus:ring-4 focus:ring-[#0071e3]/15"
              />
            </div>
            <div>
              <label htmlFor="sec-new-pw" className="block text-xs font-semibold text-slate-700">
                New Password
              </label>
              <input
                id="sec-new-pw"
                type="password"
                required
                minLength={8}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="Min 8 chars, upper, lower & number"
                className="mt-1.5 w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm focus:border-[#0071e3] focus:outline-none focus:ring-4 focus:ring-[#0071e3]/15"
              />
            </div>
            <div>
              <label htmlFor="sec-conf-pw" className="block text-xs font-semibold text-slate-700">
                Confirm New Password
              </label>
              <input
                id="sec-conf-pw"
                type="password"
                required
                minLength={8}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                className="mt-1.5 w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm focus:border-[#0071e3] focus:outline-none focus:ring-4 focus:ring-[#0071e3]/15"
              />
            </div>
            <button
              type="submit"
              disabled={savingPw}
              className="w-full rounded-xl bg-[#0071e3] px-4 py-2.5 text-xs font-semibold text-white shadow-sm hover:bg-[#0077ed] disabled:opacity-60"
            >
              {savingPw ? 'Updating Password...' : 'Update Password & Revoke Other Devices'}
            </button>
          </form>
        )}

        {/* TAB 2: TOTP 2FA */}
        {tab === '2fa' && (
          <div className="space-y-4">
            <div className="rounded-2xl border border-slate-200/80 bg-white/75 p-4">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <span
                    className={`flex h-9 w-9 items-center justify-center rounded-xl ${
                      currentUser.totpEnabled
                        ? 'bg-emerald-500/15 text-emerald-700'
                        : 'bg-slate-100 text-slate-500'
                    }`}
                  >
                    <ShieldCheck className="h-5 w-5" />
                  </span>
                  <div>
                    <p className="text-sm font-semibold text-slate-900">
                      Two-Factor Authentication (TOTP)
                    </p>
                    <p className="text-xs text-slate-500">
                      Google Authenticator, Authy, 1Password, or Apple Passwords
                    </p>
                  </div>
                </div>
                <span
                  className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                    currentUser.totpEnabled
                      ? 'bg-emerald-500/12 text-emerald-700'
                      : 'bg-slate-100 text-slate-600'
                  }`}
                >
                  {currentUser.totpEnabled ? 'Active' : 'Off'}
                </span>
              </div>
            </div>

            {!currentUser.totpEnabled ? (
              !setupData ? (
                <button
                  type="button"
                  disabled={busy2fa}
                  onClick={() => void handleStart2faSetup()}
                  className="w-full rounded-xl bg-slate-900 px-4 py-2.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-60"
                >
                  {busy2fa ? 'Generating Secret...' : 'Set Up 2FA Authenticator'}
                </button>
              ) : (
                <form onSubmit={(e) => void handleEnable2fa(e)} className="space-y-4">
                  <div className="rounded-2xl border border-sky-200 bg-sky-50/60 p-4 space-y-2.5 text-xs">
                    <p className="font-semibold text-slate-900">
                      1. Add this setup key to your Authenticator app:
                    </p>
                    <div className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2">
                      <code className="font-mono text-xs font-semibold text-slate-900 break-all">
                        {setupData.secret}
                      </code>
                      <button
                        type="button"
                        onClick={() => void copySecret()}
                        className="inline-flex items-center gap-1 rounded-lg bg-slate-100 px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-200 shrink-0"
                      >
                        {copiedSecret ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
                        {copiedSecret ? 'Copied' : 'Copy'}
                      </button>
                    </div>
                    <p className="text-[11px] text-slate-500 break-all">
                      URI: <span className="font-mono">{setupData.provisioningUri}</span>
                    </p>
                  </div>

                  <div>
                    <label htmlFor="sec-totp-enable" className="block text-xs font-semibold text-slate-700">
                      2. Enter 6-Digit Verification Code
                    </label>
                    <input
                      id="sec-totp-enable"
                      type="text"
                      inputMode="numeric"
                      maxLength={6}
                      required
                      value={totpCode}
                      onChange={(e) => setTotpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                      placeholder="123456"
                      className="mt-1.5 w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 font-mono text-base tracking-widest text-center focus:border-[#0071e3] focus:outline-none focus:ring-4 focus:ring-[#0071e3]/15"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={busy2fa || totpCode.length !== 6}
                    className="w-full rounded-xl bg-emerald-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                  >
                    {busy2fa ? 'Verifying...' : 'Verify & Enable 2FA'}
                  </button>
                </form>
              )
            ) : (
              <form onSubmit={(e) => void handleDisable2fa(e)} className="space-y-3 rounded-2xl border border-rose-200/80 bg-rose-50/40 p-4">
                <p className="text-xs font-semibold text-rose-900">
                  Disable 2FA Authentication
                </p>
                <p className="text-xs text-rose-700">
                  Enter a current 6-digit code from your authenticator app to confirm turning off 2FA.
                </p>
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  required
                  value={totpCode}
                  onChange={(e) => setTotpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  placeholder="6-digit code"
                  className="w-full rounded-xl border border-rose-200 bg-white px-3.5 py-2 font-mono text-sm tracking-widest text-center"
                />
                <button
                  type="submit"
                  disabled={busy2fa || totpCode.length !== 6}
                  className="w-full rounded-xl bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
                >
                  {busy2fa ? 'Disabling...' : 'Disable 2FA'}
                </button>
              </form>
            )}
          </div>
        )}

        {/* TAB 3: ACTIVE SESSIONS */}
        {tab === 'sessions' && (
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs text-slate-500">
                Active signed-in browsers & devices ({sessions.length})
              </p>
              <button
                type="button"
                onClick={() => void loadSessions()}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                <RefreshCw className="h-3 w-3" />
                Refresh
              </button>
            </div>

            {loadingSessions ? (
              <div className="py-6 text-center text-xs text-slate-500">Loading active sessions...</div>
            ) : (
              <div className="space-y-2.5">
                {sessions.map((s) => (
                  <div
                    key={s.sessionPrefix}
                    className="rounded-2xl border border-slate-200/80 bg-white/80 p-3.5 text-xs space-y-1"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono font-semibold text-slate-800">
                        IP: {s.ipAddress}
                      </span>
                      {s.isCurrent ? (
                        <span className="rounded-full bg-emerald-500/12 px-2 py-0.5 text-[10px] font-semibold text-emerald-700">
                          Current Session
                        </span>
                      ) : (
                        <span className="font-mono text-[10px] text-slate-400">#{s.sessionPrefix}</span>
                      )}
                    </div>
                    <p className="text-[11px] text-slate-500 truncate">{s.userAgent}</p>
                    <p className="font-mono text-[10px] text-slate-400">
                      Created: {s.createdAt} · Expires: {s.expiresAt}
                    </p>
                  </div>
                ))}
              </div>
            )}

            <button
              type="button"
              disabled={revokingSessions || sessions.length <= 1}
              onClick={() => void handleRevokeOtherSessions()}
              className="w-full inline-flex items-center justify-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs font-semibold text-rose-700 hover:bg-rose-100 disabled:opacity-50"
            >
              <LogOut className="h-3.5 w-3.5" />
              {revokingSessions ? 'Revoking...' : 'Sign Out All Other Devices'}
            </button>
          </div>
        )}
      </div>
    </SlideDrawer>
  );
};
