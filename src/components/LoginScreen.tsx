import React, { useState } from 'react';
import { motion } from 'motion/react';
import {
  Mail,
  Lock,
  Eye,
  EyeOff,
  ArrowRight,
  ArrowLeft,
  UserCog,
  Users,
  UserCheck,
  AlertCircle,
  CheckCircle2,
  ShieldCheck,
  KeyRound,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import type { AuthRole, AuthUser } from '../types/hris';

interface PublicBranding {
  companyName: string;
  legalEntityName: string;
  brandAccentColor: string;
  demoLoginEnabled?: boolean;
}

interface LoginScreenProps {
  branding: PublicBranding;
  onAuthenticated: (payload: { token: string; user: AuthUser }) => void;
}

type AuthViewMode = 'login' | 'forgot' | 'reset';

const DEMO_ROLES: Array<{
  role: AuthRole;
  label: string;
  persona: string;
  scope: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  {
    role: 'SUPER_ADMIN',
    label: 'Login as HR Director',
    persona: 'Marcus Vance',
    scope: 'Full 10-module admin, Payroll, Vault & Settings',
    icon: UserCog,
  },
  {
    role: 'REPORTING_MANAGER',
    label: 'Login as Engineering Manager',
    persona: 'Priya Nair',
    scope: 'Team Dashboard, Direct-Report PTO & Reviews',
    icon: Users,
  },
  {
    role: 'EMPLOYEE',
    label: 'Login as Regular Employee',
    persona: 'Hannah Lindqvist',
    scope: 'Self-Service Pay Stubs, W-4, PTO & Own Vault',
    icon: UserCheck,
  },
];

export const LoginScreen: React.FC<LoginScreenProps> = ({ branding, onAuthenticated }) => {
  const [mode, setMode] = useState<AuthViewMode>('login');
  const [email, setEmail] = useState('marcus.vance@northstarhr.com');
  const [password, setPassword] = useState('Northstar@2026');
  const [totpCode, setTotpCode] = useState('');
  const [showTotpField, setShowTotpField] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [demoLoadingRole, setDemoLoadingRole] = useState<AuthRole | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [infoBanner, setInfoBanner] = useState<string | null>(null);

  // Forgot / Reset password state
  const [resetEmail, setResetEmail] = useState('');
  const [resetToken, setResetToken] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfoBanner(null);

    const trimmedEmail = email.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      setError('Enter a valid corporate email address.');
      return;
    }
    if (password.length < 4) {
      setError('Enter your account password.');
      return;
    }

    setSubmitting(true);
    try {
      const payload: { email: string; password: string; totpCode?: string } = {
        email: trimmedEmail,
        password,
      };
      if (totpCode.trim()) {
        payload.totpCode = totpCode.trim();
      }
      const res = await apiRequest<{ token: string; user: AuthUser }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      onAuthenticated(res);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to sign in. Check your credentials.';
      if (msg.toLowerCase().includes('2fa')) {
        setShowTotpField(true);
      }
      setError(msg);
    } finally {
      setSubmitting(false);
    }
  };

  const handleForgotSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfoBanner(null);
    const targetEmail = (resetEmail || email).trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(targetEmail)) {
      setError('Enter a valid work email address.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await apiRequest<{
        accepted: boolean;
        message: string;
        devResetToken?: string;
      }>('/api/auth/forgot-password', {
        method: 'POST',
        body: JSON.stringify({ email: targetEmail }),
      });
      if (res.devResetToken) {
        setResetToken(res.devResetToken);
        setInfoBanner(
          'Dev mode reset token auto-filled below. Choose your new strong password to complete reset.'
        );
      } else {
        setInfoBanner(res.message);
      }
      setMode('reset');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to send reset request.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleResetSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfoBanner(null);
    if (newPassword !== confirmNewPassword) {
      setError('New passwords do not match.');
      return;
    }
    setSubmitting(true);
    try {
      await apiRequest('/api/auth/reset-password', {
        method: 'POST',
        body: JSON.stringify({ token: resetToken.trim(), newPassword }),
      });
      setPassword(newPassword);
      if (resetEmail.trim()) setEmail(resetEmail.trim());
      setResetToken('');
      setNewPassword('');
      setConfirmNewPassword('');
      setMode('login');
      setInfoBanner('Password reset complete! All prior sessions were revoked. Sign in with your new password.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reset password.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDemoLogin = async (role: AuthRole) => {
    setError(null);
    setDemoLoadingRole(role);
    try {
      const res = await apiRequest<{ token: string; user: AuthUser }>('/api/auth/demo-login', {
        method: 'POST',
        body: JSON.stringify({ role }),
      });
      onAuthenticated(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start demo session.');
    } finally {
      setDemoLoadingRole(null);
    }
  };

  const accent = branding.brandAccentColor || '#0071e3';
  const showDemoSwitcher = branding.demoLoginEnabled !== false;

  return (
    <div className="relative min-h-screen apple-canvas overflow-hidden flex flex-col lg:flex-row">
      {/* Subtle Ambient Apple Liquid Light Orbs */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed -top-24 -left-24 h-96 w-96 rounded-full bg-sky-400/20 blur-3xl apple-orb-float"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none fixed bottom-0 right-0 h-[28rem] w-[28rem] rounded-full bg-indigo-400/18 blur-3xl apple-orb-float-delayed"
      />

      {/* Left Translucent Dark Vibrancy Showcase Panel */}
      <div className="relative lg:w-[45%] bg-slate-950/92 backdrop-blur-3xl text-slate-100 p-8 sm:p-12 flex flex-col justify-between border-b lg:border-b-0 lg:border-r border-white/10 overflow-hidden">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-28 -right-24 h-80 w-80 rounded-full bg-blue-500/20 blur-3xl"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -bottom-24 -left-20 h-72 w-72 rounded-full bg-rose-500/15 blur-3xl"
        />

        <motion.div
          initial={{ opacity: 0, y: 18 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ type: 'spring', stiffness: 280, damping: 28 }}
          className="relative z-10"
        >
          <div className="inline-flex items-center gap-3.5">
            <motion.div
              whileHover={{ scale: 1.04 }}
              transition={{ type: 'spring', stiffness: 400, damping: 24 }}
              className="h-12 w-16 rounded-2xl bg-white/95 px-2.5 py-1.5 flex items-center justify-center shadow-[0_8px_24px_rgba(0,0,0,0.28)] ring-1 ring-white/30 shrink-0"
            >
              <img
                src="/company-logo.png"
                alt={`${branding.companyName} logo`}
                className="h-full w-full object-contain"
              />
            </motion.div>
            <div>
              <span className="font-display text-lg font-bold tracking-tight text-white block leading-tight">
                {branding.companyName}
              </span>
              <span className="text-xs text-slate-400 block">Enterprise HRIS & Payroll</span>
            </div>
          </div>

          <div className="mt-14 max-w-md">
            <span className="inline-flex items-center rounded-full border border-white/15 bg-white/8 px-3 py-1 text-[11px] font-semibold tracking-wider uppercase text-sky-300 backdrop-blur-md">
              Role-Based Workforce Portal
            </span>
            <h1 className="mt-4 font-display text-3xl sm:text-4xl font-bold tracking-tight text-white leading-[1.15]">
              People operations, US payroll &amp; tax compliance, and encrypted records in one system.
            </h1>
            <p className="mt-4 text-sm text-slate-300/85 leading-relaxed">
              Sign in with your organization account to access role-scoped modules, TOTP 2FA protection,
              AES-256 encrypted banking & tax records, DOB-locked document vaults, and immutable audit trails.
            </p>
          </div>
        </motion.div>

        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.12, type: 'spring', stiffness: 260, damping: 26 }}
          className="relative z-10 mt-10 grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs"
        >
          {[
            { title: 'AES-256-GCM', desc: 'Bank, SSN & EIN encrypted at rest' },
            { title: 'TOTP 2FA & RBAC', desc: 'Authenticator + 4-tier access guards' },
            { title: 'Audit Trail', desc: 'Immutable HR & payroll ledger' },
          ].map((feat) => (
            <motion.div
              key={feat.title}
              whileHover={{ y: -2, backgroundColor: 'rgba(255,255,255,0.09)' }}
              transition={{ type: 'spring', stiffness: 400, damping: 25 }}
              className="rounded-2xl border border-white/10 bg-white/[0.05] backdrop-blur-xl p-3.5"
            >
              <p className="font-semibold text-white">{feat.title}</p>
              <p className="mt-1 text-slate-400 leading-snug">{feat.desc}</p>
            </motion.div>
          ))}
        </motion.div>
      </div>

      {/* Right Floating Frosted Glass Sign-In / Password Reset Panel */}
      <div className="relative z-10 flex-1 flex flex-col justify-center px-5 py-10 sm:px-10 lg:px-14">
        <motion.div
          initial={{ opacity: 0, y: 22, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          transition={{ type: 'spring', stiffness: 300, damping: 28, delay: 0.05 }}
          className="w-full max-w-md mx-auto apple-glass-elevated rounded-3xl p-7 sm:p-9"
        >
          <div className="flex items-center gap-2.5 text-xs font-medium text-slate-500">
            <img
              src="/company-logo.png"
              alt={`${branding.companyName} logo`}
              className="h-6 w-auto object-contain"
            />
            <span className="truncate">{branding.legalEntityName}</span>
          </div>

          <h2 className="mt-3 font-display text-2xl font-bold tracking-tight text-slate-900">
            {mode === 'login'
              ? `Sign in to ${branding.companyName}`
              : mode === 'forgot'
              ? 'Reset your password'
              : 'Choose a new password'}
          </h2>
          <p className="mt-1 text-sm text-slate-500">
            {mode === 'login'
              ? 'Enter your work email and password to continue.'
              : mode === 'forgot'
              ? 'Enter your corporate email to receive a single-use 30-minute reset code.'
              : 'Enter your reset token and set a strong new password.'}
          </p>

          {error && (
            <motion.div
              initial={{ opacity: 0, y: -6 }}
              animate={{ opacity: 1, y: 0 }}
              role="alert"
              className="mt-5 flex items-start gap-2.5 rounded-2xl border border-rose-200/80 bg-rose-50/90 backdrop-blur-md px-3.5 py-3 text-xs text-rose-800"
            >
              <AlertCircle className="h-4 w-4 text-rose-600 shrink-0 mt-0.5" />
              <span>{error}</span>
            </motion.div>
          )}

          {infoBanner && (
            <motion.div
              initial={{ opacity: 0, y: -6 }}
              animate={{ opacity: 1, y: 0 }}
              role="status"
              className="mt-5 flex items-start gap-2.5 rounded-2xl border border-emerald-200/80 bg-emerald-50/90 backdrop-blur-md px-3.5 py-3 text-xs text-emerald-900"
            >
              <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0 mt-0.5" />
              <span>{infoBanner}</span>
            </motion.div>
          )}

          {mode === 'login' && (
            <form onSubmit={handleSubmit} className="mt-6 space-y-4" noValidate>
              <div>
                <label htmlFor="login-email" className="block text-xs font-semibold text-slate-700">
                  Work Email
                </label>
                <div className="relative mt-1.5">
                  <Mail className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                  <input
                    id="login-email"
                    type="email"
                    autoComplete="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="name@company.io"
                    className="w-full rounded-xl border border-slate-200/90 bg-white/85 pl-10 pr-3.5 py-2.5 text-sm text-slate-900 shadow-xs focus:border-[#0071e3] focus:bg-white focus:outline-none focus:ring-4 focus:ring-[#0071e3]/15 transition-all"
                    required
                  />
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between">
                  <label htmlFor="login-password" className="block text-xs font-semibold text-slate-700">
                    Password
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      setError(null);
                      setInfoBanner(null);
                      setResetEmail(email);
                      setMode('forgot');
                    }}
                    className="text-[11px] font-semibold text-[#0071e3] hover:underline"
                  >
                    Forgot password?
                  </button>
                </div>
                <div className="relative mt-1.5">
                  <Lock className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                  <input
                    id="login-password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Enter password"
                    className="w-full rounded-xl border border-slate-200/90 bg-white/85 pl-10 pr-10 py-2.5 text-sm text-slate-900 shadow-xs focus:border-[#0071e3] focus:bg-white focus:outline-none focus:ring-4 focus:ring-[#0071e3]/15 transition-all"
                    required
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-full p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>

              {showTotpField ? (
                <div>
                  <label htmlFor="login-totp" className="block text-xs font-semibold text-slate-700">
                    2FA Authenticator Code (6 digits)
                  </label>
                  <div className="relative mt-1.5">
                    <ShieldCheck className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-emerald-600" />
                    <input
                      id="login-totp"
                      type="text"
                      inputMode="numeric"
                      maxLength={6}
                      value={totpCode}
                      onChange={(e) => setTotpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                      placeholder="123456"
                      className="w-full rounded-xl border border-emerald-300 bg-white pl-10 pr-3.5 py-2.5 font-mono text-sm tracking-widest text-slate-900 focus:border-[#0071e3] focus:outline-none focus:ring-4 focus:ring-[#0071e3]/15"
                    />
                  </div>
                </div>
              ) : (
                <div className="flex items-center justify-between text-[11px] text-slate-400">
                  <button
                    type="button"
                    onClick={() => setShowTotpField(true)}
                    className="text-slate-500 hover:text-slate-800 hover:underline"
                  >
                    Have 2FA enabled? Enter code
                  </button>
                  {showDemoSwitcher && <span>Demo: Kestrel@2026</span>}
                </div>
              )}

              <motion.button
                type="submit"
                whileHover={{ scale: 1.01 }}
                whileTap={{ scale: 0.98 }}
                disabled={submitting || demoLoadingRole !== null}
                style={{ backgroundColor: accent }}
                className="w-full inline-flex items-center justify-center gap-2 rounded-xl px-4 py-3 text-sm font-semibold text-white shadow-[0_8px_20px_rgba(0,113,227,0.28),inset_0_1px_0_rgba(255,255,255,0.25)] hover:brightness-105 disabled:opacity-60"
              >
                {submitting ? 'Authenticating...' : 'Sign In'}
                <ArrowRight className="h-4 w-4" />
              </motion.button>
            </form>
          )}

          {mode === 'forgot' && (
            <form onSubmit={handleForgotSubmit} className="mt-6 space-y-4">
              <div>
                <label htmlFor="forgot-email" className="block text-xs font-semibold text-slate-700">
                  Work Email Address
                </label>
                <div className="relative mt-1.5">
                  <Mail className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                  <input
                    id="forgot-email"
                    type="email"
                    required
                    value={resetEmail}
                    onChange={(e) => setResetEmail(e.target.value)}
                    placeholder="name@company.io"
                    className="w-full rounded-xl border border-slate-200/90 bg-white/85 pl-10 pr-3.5 py-2.5 text-sm text-slate-900 focus:border-[#0071e3] focus:outline-none focus:ring-4 focus:ring-[#0071e3]/15"
                  />
                </div>
              </div>
              <button
                type="submit"
                disabled={submitting}
                style={{ backgroundColor: accent }}
                className="w-full inline-flex items-center justify-center gap-2 rounded-xl px-4 py-3 text-sm font-semibold text-white hover:brightness-105 disabled:opacity-60"
              >
                {submitting ? 'Sending Reset Code...' : 'Send Reset Code'}
                <ArrowRight className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setMode('login');
                }}
                className="w-full inline-flex items-center justify-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-slate-900"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                Back to Sign In
              </button>
            </form>
          )}

          {mode === 'reset' && (
            <form onSubmit={handleResetSubmit} className="mt-6 space-y-4">
              <div>
                <label htmlFor="reset-token" className="block text-xs font-semibold text-slate-700">
                  Reset Token
                </label>
                <div className="relative mt-1.5">
                  <KeyRound className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                  <input
                    id="reset-token"
                    type="text"
                    required
                    value={resetToken}
                    onChange={(e) => setResetToken(e.target.value)}
                    placeholder="Paste reset token from email"
                    className="w-full rounded-xl border border-slate-200/90 bg-white/85 pl-10 pr-3.5 py-2.5 font-mono text-xs text-slate-900 focus:border-[#0071e3] focus:outline-none focus:ring-4 focus:ring-[#0071e3]/15"
                  />
                </div>
              </div>
              <div>
                <label htmlFor="reset-new-pw" className="block text-xs font-semibold text-slate-700">
                  New Password
                </label>
                <input
                  id="reset-new-pw"
                  type="password"
                  required
                  minLength={8}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="Min 8 chars, upper, lower & number"
                  className="mt-1.5 w-full rounded-xl border border-slate-200/90 bg-white/85 px-3.5 py-2.5 text-sm text-slate-900 focus:border-[#0071e3] focus:outline-none focus:ring-4 focus:ring-[#0071e3]/15"
                />
              </div>
              <div>
                <label htmlFor="reset-confirm-pw" className="block text-xs font-semibold text-slate-700">
                  Confirm New Password
                </label>
                <input
                  id="reset-confirm-pw"
                  type="password"
                  required
                  minLength={8}
                  value={confirmNewPassword}
                  onChange={(e) => setConfirmNewPassword(e.target.value)}
                  className="mt-1.5 w-full rounded-xl border border-slate-200/90 bg-white/85 px-3.5 py-2.5 text-sm text-slate-900 focus:border-[#0071e3] focus:outline-none focus:ring-4 focus:ring-[#0071e3]/15"
                />
              </div>
              <button
                type="submit"
                disabled={submitting}
                style={{ backgroundColor: accent }}
                className="w-full inline-flex items-center justify-center gap-2 rounded-xl px-4 py-3 text-sm font-semibold text-white hover:brightness-105 disabled:opacity-60"
              >
                {submitting ? 'Resetting Password...' : 'Reset Password'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setMode('login');
                }}
                className="w-full inline-flex items-center justify-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-slate-900"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                Back to Sign In
              </button>
            </form>
          )}

          {/* Subtle Quick Role Switcher (Hidden automatically in production) */}
          {mode === 'login' && showDemoSwitcher && (
            <div className="mt-7 pt-6 border-t border-slate-200/70">
              <div className="flex items-center justify-between">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  Quick Role Switcher
                </p>
                <span className="rounded-full bg-slate-100/90 px-2 py-0.5 text-[10px] font-medium text-slate-500">
                  1-click RBAC test
                </span>
              </div>

              <div className="mt-3 space-y-2">
                {DEMO_ROLES.map((item) => {
                  const Icon = item.icon;
                  const isLoading = demoLoadingRole === item.role;
                  return (
                    <motion.button
                      key={item.role}
                      type="button"
                      whileHover={{ y: -1.5, scale: 1.01 }}
                      whileTap={{ scale: 0.985 }}
                      transition={{ type: 'spring', stiffness: 420, damping: 28 }}
                      disabled={submitting || demoLoadingRole !== null}
                      onClick={() => handleDemoLogin(item.role)}
                      className="group w-full flex items-center justify-between gap-3 rounded-2xl border border-white/90 bg-white/70 backdrop-blur-xl px-3.5 py-2.5 text-left shadow-xs hover:bg-white/95 hover:border-sky-200 hover:shadow-md disabled:opacity-60"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="h-8 w-8 rounded-xl bg-slate-900/5 text-slate-700 group-hover:bg-sky-500/10 group-hover:text-sky-700 flex items-center justify-center shrink-0 transition-colors">
                          <Icon className="h-4 w-4" />
                        </div>
                        <div className="min-w-0">
                          <p className="text-xs font-semibold text-slate-900 truncate">
                            {isLoading ? 'Signing in...' : item.label}
                          </p>
                          <p className="text-[11px] text-slate-500 truncate">
                            {item.persona} · {item.scope}
                          </p>
                        </div>
                      </div>
                      <ArrowRight className="h-3.5 w-3.5 text-slate-400 group-hover:text-sky-600 group-hover:translate-x-0.5 transition-all shrink-0" />
                    </motion.button>
                  );
                })}
              </div>
            </div>
          )}
        </motion.div>
      </div>
    </div>
  );
};
