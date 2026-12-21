import React, { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  LayoutDashboard,
  Users,
  CalendarClock,
  Wallet,
  Laptop,
  TrendingUp,
  UserMinus,
  Network,
  FolderLock,
  Settings,
  LogOut,
  Menu,
  X,
  Plus,
  ShieldCheck,
} from 'lucide-react';
import { apiRequest, formatEnumLabel, setAuthToken, setUnauthorizedHandler } from './lib/api';
import type {
  AuthRole,
  AuthUser,
  CompanySettings,
  Department,
  EmployeeSummary,
  NavTabId,
  ToastMessage,
} from './types/hris';
import { brandStyle, PrimaryButton } from './components/GlassControls';
import { toast } from './components/liquid-glass/glass-toast';
import { GlassLayer } from './components/liquid-glass/glass-layer';
import { LoginScreen } from './components/LoginScreen';
import { AccountSecurityModal } from './components/AccountSecurityModal';
import { TableSkeleton } from './components/ui';

const DashboardTab = lazy(() =>
  import('./components/DashboardTab').then((module) => ({ default: module.DashboardTab }))
);
const EmployeesTab = lazy(() =>
  import('./components/EmployeesTab').then((module) => ({ default: module.EmployeesTab }))
);
const AttendanceLeaveTab = lazy(() =>
  import('./components/AttendanceLeaveTab').then((module) => ({ default: module.AttendanceLeaveTab }))
);
const PayrollTab = lazy(() =>
  import('./components/PayrollTab').then((module) => ({ default: module.PayrollTab }))
);
const AssetsRbacTab = lazy(() =>
  import('./components/AssetsRbacTab').then((module) => ({ default: module.AssetsRbacTab }))
);
const PerformanceTab = lazy(() =>
  import('./components/PerformanceTab').then((module) => ({ default: module.PerformanceTab }))
);
const OffboardingTab = lazy(() =>
  import('./components/OffboardingTab').then((module) => ({ default: module.OffboardingTab }))
);
const LeadershipTab = lazy(() =>
  import('./components/LeadershipTab').then((module) => ({ default: module.LeadershipTab }))
);
const DocumentVaultTab = lazy(() =>
  import('./components/DocumentVaultTab').then((module) => ({ default: module.DocumentVaultTab }))
);
const SettingsGovernanceTab = lazy(() =>
  import('./components/SettingsGovernanceTab').then((module) => ({ default: module.SettingsGovernanceTab }))
);

interface NavItem {
  id: NavTabId;
  label: string;
  breadcrumb: string;
  primaryCtaLabel?: string;
  icon: React.ComponentType<{ className?: string }>;
}

const DEFAULT_COMPANY_SETTINGS: CompanySettings = {
  id: 1,
  companyName: 'Northstar HR',
  legalEntityName: 'Northstar People Technologies, Inc.',
  registeredAddress: '500 Congress Ave, Suite 1400, Austin, TX 78701',
  ein: '84-3921048',
  stateTaxId: 'TX-32084910248',
  sutaAccountNumber: 'SUTA-TX-0482910',
  brandAccentColor: '#1d4ed8',
  updatedAt: new Date().toISOString(),
};

function getNavItemsForRole(role: AuthRole): NavItem[] {
  if (role === 'SUPER_ADMIN' || role === 'HR_MANAGER') {
    return [
      {
        id: 'dashboard',
        label: 'Dashboard',
        breadcrumb: 'Analytics & KPIs',
        primaryCtaLabel: 'Add Employee',
        icon: LayoutDashboard,
      },
      {
        id: 'employees',
        label: 'Employees',
        breadcrumb: 'Registration, Bulk CSV & Offers',
        primaryCtaLabel: 'Add Employee',
        icon: Users,
      },
      {
        id: 'attendance',
        label: 'Attendance & Leave',
        breadcrumb: 'Daily Logs & Leave Engine',
        primaryCtaLabel: 'Log Entry',
        icon: CalendarClock,
      },
      {
        id: 'payroll',
        label: 'Payroll',
        breadcrumb: 'Compensation, Disbursements & Payslips',
        primaryCtaLabel: 'Configure Salary',
        icon: Wallet,
      },
      {
        id: 'assets',
        label: 'Assets & IT Access',
        breadcrumb: 'Inventory, Licenses & RBAC',
        primaryCtaLabel: 'Add Asset',
        icon: Laptop,
      },
      {
        id: 'performance',
        label: 'Performance',
        breadcrumb: 'Appraisals & KPIs',
        primaryCtaLabel: 'New Appraisal',
        icon: TrendingUp,
      },
      {
        id: 'offboarding',
        label: 'Offboarding',
        breadcrumb: 'Exit & Clearances',
        primaryCtaLabel: 'Initiate Exit',
        icon: UserMinus,
      },
      {
        id: 'leadership',
        label: 'Leadership & Org',
        breadcrumb: 'Reporting Hierarchy & Reviewers',
        icon: Network,
      },
      {
        id: 'vault',
        label: 'Document Vault',
        breadcrumb: 'DOB-Encrypted Employee Records',
        icon: FolderLock,
      },
      {
        id: 'settings',
        label: 'Settings & Governance',
        breadcrumb: 'Branding, Statutory Rules & Audit Logs',
        icon: Settings,
      },
    ];
  }

  if (role === 'REPORTING_MANAGER') {
    return [
      {
        id: 'dashboard',
        label: 'Team Dashboard',
        breadcrumb: 'Department & Team Analytics',
        icon: LayoutDashboard,
      },
      {
        id: 'employees',
        label: 'Employees',
        breadcrumb: 'Read-Only Directory',
        icon: Users,
      },
      {
        id: 'attendance',
        label: 'Attendance & Leave',
        breadcrumb: 'Direct-Report Approvals & Logs',
        primaryCtaLabel: 'Log Entry',
        icon: CalendarClock,
      },
      {
        id: 'performance',
        label: 'Performance',
        breadcrumb: 'Assigned Reviewee Appraisals',
        primaryCtaLabel: 'New Appraisal',
        icon: TrendingUp,
      },
      {
        id: 'leadership',
        label: 'Leadership & Org',
        breadcrumb: 'Reporting Hierarchy (Read-Only)',
        icon: Network,
      },
    ];
  }

  // EMPLOYEE Self-Service Portal
  return [
    {
      id: 'dashboard',
      label: 'My Dashboard',
      breadcrumb: 'Personal Overview',
      icon: LayoutDashboard,
    },
    {
      id: 'attendance',
      label: 'My Attendance & Leave',
      breadcrumb: 'Self-Service Logs & Leave Requests',
      primaryCtaLabel: 'Log Entry',
      icon: CalendarClock,
    },
    {
      id: 'payroll',
      label: 'My Payslips',
      breadcrumb: 'Salary Statements & YTD Tax Summary',
      icon: Wallet,
    },
    {
      id: 'assets',
      label: 'My Assets',
      breadcrumb: 'Assigned Hardware & Licenses',
      icon: Laptop,
    },
    {
      id: 'performance',
      label: 'My Performance',
      breadcrumb: 'Appraisals & KPI History',
      icon: TrendingUp,
    },
    {
      id: 'vault',
      label: 'My Document Vault',
      breadcrumb: 'Personal DOB-Protected Records',
      icon: FolderLock,
    },
  ];
}

function formatRoleBadge(role: AuthRole): string {
  if (role === 'SUPER_ADMIN') return 'Super Admin';
  if (role === 'HR_MANAGER') return 'HR Manager';
  if (role === 'REPORTING_MANAGER') return 'Reporting Manager';
  return 'Employee';
}

const VALID_TAB_IDS: NavTabId[] = [
  'dashboard',
  'employees',
  'attendance',
  'payroll',
  'assets',
  'performance',
  'offboarding',
  'leadership',
  'vault',
  'settings',
];

function tabFromPathname(pathname: string): NavTabId | null {
  const seg = pathname.replace(/^\/+|\/+$/g, '').toLowerCase();
  if (!seg || seg === 'login') return null;
  return VALID_TAB_IDS.includes(seg as NavTabId) ? (seg as NavTabId) : null;
}

export default function App() {
  const [currentUser, setCurrentUser] = useState<AuthUser | null>(null);
  const [companySettings, setCompanySettings] = useState<CompanySettings>(DEFAULT_COMPANY_SETTINGS);
  const [demoLoginEnabled, setDemoLoginEnabled] = useState<boolean>(true);
  const [securityModalOpen, setSecurityModalOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<NavTabId>(
    () => tabFromPathname(window.location.pathname) ?? 'dashboard'
  );
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [allEmployees, setAllEmployees] = useState<EmployeeSummary[]>([]);
  const [refreshSignal, setRefreshSignal] = useState(0);
  const [actionSignals, setActionSignals] = useState<Record<NavTabId, number>>({
    dashboard: 0,
    employees: 0,
    attendance: 0,
    payroll: 0,
    assets: 0,
    performance: 0,
    offboarding: 0,
    leadership: 0,
    vault: 0,
    settings: 0,
  });

  const notify = useCallback(
    (type: ToastMessage['type'], title: string, description?: string) => {
      toast[type](title, { description, duration: 3500 });
    },
    []
  );

  // Load public company branding on mount for Login screen
  const loadPublicBranding = useCallback(async () => {
    try {
      const pub = await apiRequest<{
        companyName: string;
        legalEntityName: string;
        registeredAddress?: string;
        ein?: string;
        sutaAccountNumber?: string;
        brandAccentColor: string;
        demoLoginEnabled?: boolean;
      }>('/api/settings/public');
      if (typeof pub.demoLoginEnabled === 'boolean') {
        setDemoLoginEnabled(pub.demoLoginEnabled);
      }
      setCompanySettings((prev) => ({
        ...prev,
        companyName: pub.companyName || prev.companyName,
        legalEntityName: pub.legalEntityName || prev.legalEntityName,
        registeredAddress: pub.registeredAddress || prev.registeredAddress,
        ein: pub.ein || prev.ein,
        sutaAccountNumber: pub.sutaAccountNumber || prev.sutaAccountNumber,
        brandAccentColor: pub.brandAccentColor || prev.brandAccentColor,
      }));
    } catch {
      // Keep default branding if offline/booting
    }
  }, []);

  useEffect(() => {
    void loadPublicBranding();
  }, [loadPublicBranding]);

  // Sync browser path (/login, /dashboard, /employees, /payroll, etc.) & smooth scroll-to-top
  useEffect(() => {
    if (!currentUser) {
      if (window.location.pathname !== '/login') {
        window.history.replaceState(null, '', '/login');
      }
      return;
    }
    const targetPath = `/${activeTab}`;
    if (window.location.pathname !== targetPath) {
      window.history.pushState({ tab: activeTab }, '', targetPath);
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, [currentUser, activeTab]);

  // Handle browser Back/Forward buttons cleanly
  useEffect(() => {
    const onPopState = () => {
      if (!currentUser) return;
      const fromPath = tabFromPathname(window.location.pathname);
      if (fromPath) {
        setActiveTab(fromPath);
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [currentUser]);

  // Global 401 handler
  useEffect(() => {
    setUnauthorizedHandler(() => {
      toast.dismiss();
      setAuthToken(null);
      setCurrentUser(null);
      setActiveTab('dashboard');
      notify('info', 'Session expired', 'Please sign in again to continue.');
    });
    return () => setUnauthorizedHandler(null);
  }, [notify]);

  // Keep browser document title aligned with dynamic Company Name
  useEffect(() => {
    document.title = `${companySettings.companyName} — Enterprise HRIS`;
  }, [companySettings.companyName]);

  const navItems = useMemo(
    () => (currentUser ? getNavItemsForRole(currentUser.role) : []),
    [currentUser]
  );

  // Enforce frontend route guard whenever role or tab changes
  useEffect(() => {
    if (!currentUser || navItems.length === 0) return;
    if (!navItems.some((item) => item.id === activeTab)) {
      setActiveTab(navItems[0].id);
    }
  }, [currentUser, navItems, activeTab]);

  const loadAuthenticatedContext = useCallback(
    async (user: AuthUser) => {
      try {
        const isHrAdmin = user.role === 'SUPER_ADMIN' || user.role === 'HR_MANAGER';
        const [depts, emps, settingsResult] = await Promise.all([
          apiRequest<Department[]>('/api/departments'),
          apiRequest<EmployeeSummary[]>('/api/employees/all'),
          isHrAdmin
            ? apiRequest<CompanySettings>('/api/settings/company')
            : apiRequest<{
                companyName: string;
                legalEntityName: string;
                registeredAddress?: string;
                gstin?: string;
                pfEstablishmentCode?: string;
                brandAccentColor: string;
                logoUrl?: string | null;
              }>('/api/settings/public'),
        ]);
        setDepartments(depts);
        setAllEmployees(emps);
        setCompanySettings((prev) => ({
          ...prev,
          ...settingsResult,
        }));
      } catch (err) {
        notify(
          'error',
          'Failed to initialize workspace lookups',
          err instanceof Error ? err.message : undefined
        );
      }
    },
    [notify]
  );

  useEffect(() => {
    if (currentUser) {
      void loadAuthenticatedContext(currentUser);
    }
  }, [currentUser, loadAuthenticatedContext, refreshSignal]);

  const handleAuthenticated = useCallback(
    ({ token, user }: { token: string; user: AuthUser }) => {
      toast.dismiss();
      setAuthToken(token);
      setCurrentUser(user);
      setActiveTab('dashboard');
      if (user.mustChangePassword) {
        setSecurityModalOpen(true);
      }
      notify(
        'success',
        `Welcome back, ${user.displayName}`,
        `Signed in with ${formatEnumLabel(user.role)} permissions.`
      );
    },
    [notify]
  );

  const handleSignOut = async () => {
    try {
      await apiRequest('/api/auth/logout', { method: 'POST' });
    } catch {
      // Ignore logout network error; clear client session regardless
    } finally {
      toast.dismiss();
      setAuthToken(null);
      setCurrentUser(null);
      setDepartments([]);
      setAllEmployees([]);
      setActiveTab('dashboard');
      setMobileNavOpen(false);
      void loadPublicBranding();
      notify('info', 'Signed out', 'Your authenticated session has been closed.');
    }
  };

  const handleGlobalDataChanged = useCallback(() => {
    setRefreshSignal((n) => n + 1);
  }, []);

  if (!currentUser) {
    return (
      <>
        <LoginScreen
          branding={{
            companyName: companySettings.companyName,
            legalEntityName: companySettings.legalEntityName,
            brandAccentColor: companySettings.brandAccentColor,
            demoLoginEnabled,
          }}
          onAuthenticated={handleAuthenticated}
        />
      </>
    );
  }

  const isHrAdmin = currentUser.role === 'SUPER_ADMIN' || currentUser.role === 'HR_MANAGER';
  const currentNav = navItems.find((item) => item.id === activeTab) ?? navItems[0];
  const accentColor = companySettings.brandAccentColor || '#1d4ed8';

  const handleHeaderPrimaryAction = () => {
    if (activeTab === 'dashboard' && isHrAdmin) {
      setActiveTab('employees');
      setActionSignals((prev) => ({ ...prev, employees: prev.employees + 1 }));
      return;
    }
    setActionSignals((prev) => ({ ...prev, [activeTab]: prev[activeTab] + 1 }));
  };

  const handleGuardedNavigate = (tab: NavTabId) => {
    if (navItems.some((item) => item.id === tab)) {
      setActiveTab(tab);
    }
  };

  return (
    <div className="flex min-h-screen apple-canvas apple-workspace text-slate-900" style={brandStyle(accentColor)}>
      {/* Desktop Persistent Frosted macOS Left Sidebar */}
      <aside className="hidden lg:flex lg:w-64 lg:flex-col lg:fixed lg:inset-y-0 apple-glass-sidebar z-40">
        <div className="flex h-16 items-center gap-3 px-5 border-b border-slate-200/60">
          <span className="flex h-9 w-12 items-center justify-center rounded-xl bg-white/95 px-1.5 py-1 shadow-xs ring-1 ring-slate-200/80 shrink-0">
            <img
              src="/company-logo.png"
              alt={`${companySettings.companyName} logo`}
              className="h-full w-full object-contain"
            />
          </span>
          <div className="min-w-0">
            <span
              data-testid="sidebar-company-name"
              className="block font-display text-base font-bold tracking-tight text-slate-900 truncate"
            >
              {companySettings.companyName}
            </span>
            <span className="block text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              Enterprise HRIS
            </span>
          </div>
        </div>

        <nav aria-label="HRIS modules" className="flex-1 space-y-1 px-3 py-4 overflow-y-auto">
          {navItems.map((item) => {
            const Icon = item.icon;
            const isActive = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                data-testid={`nav-${item.id}`}
                onClick={() => setActiveTab(item.id)}
                aria-current={isActive ? 'page' : undefined}
                className={`relative flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition-colors whitespace-nowrap ${
                  isActive
                    ? 'text-(color:--brand-ink)'
                    : 'text-slate-600 hover:bg-slate-900/[0.045] hover:text-slate-900'
                }`}
              >
                {isActive && (
                  <motion.span
                    layoutId="apple-active-nav-pill"
                    data-glass-host=""
                    aria-hidden="true"
                    transition={{ type: 'spring', stiffness: 380, damping: 32 }}
                    style={{ backgroundColor: accentColor }}
                    className="absolute inset-0 rounded-xl shadow-[0_6px_18px_rgba(0,113,227,0.28),inset_0_1px_0_rgba(255,255,255,0.25)]"
                  >
                    <GlassLayer material="tinted" swell={false} />
                  </motion.span>
                )}
                <Icon className="relative z-10 h-4 w-4 shrink-0" />
                <span className="relative z-10 truncate">{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="border-t border-slate-200/60 px-4 py-3.5 text-xs text-slate-500 space-y-2.5 bg-white/40">
          <div className="min-w-0">
            <p className="font-semibold text-slate-900 truncate">{currentUser.displayName}</p>
            <p className="mt-0.5 text-[11px] text-slate-500 truncate">
              {currentUser.designation ?? formatRoleBadge(currentUser.role)}
            </p>
            <span className="mt-1.5 inline-block rounded-full border border-slate-200/80 bg-white/80 px-2.5 py-0.5 font-mono text-[10px] font-medium text-slate-600">
              {formatRoleBadge(currentUser.role)}
            </span>
          </div>
          <button
            type="button"
            data-testid="sidebar-account-security"
            onClick={() => setSecurityModalOpen(true)}
            className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-slate-200/80 bg-white/80 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-white hover:text-[#0071e3] hover:border-sky-200 shadow-2xs"
          >
            <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" />
            Security & 2FA
            {currentUser.totpEnabled && (
              <span className="rounded-full bg-emerald-500/15 px-1.5 py-0.2 text-[9px] font-bold text-emerald-700">
                ON
              </span>
            )}
          </button>
          <button
            type="button"
            data-testid="sidebar-sign-out"
            onClick={() => void handleSignOut()}
            className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-slate-200/80 bg-white/80 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-white hover:text-rose-600 hover:border-rose-200 shadow-2xs"
          >
            <LogOut className="h-3.5 w-3.5" />
            Sign Out
          </button>
        </div>
      </aside>

      {/* Animated Mobile Frosted Navigation Drawer */}
      <AnimatePresence>
        {mobileNavOpen && (
          <motion.div
            key="mobile-nav-backdrop"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
            className="fixed inset-0 z-50 flex lg:hidden bg-slate-950/30 backdrop-blur-md"
            role="dialog"
            aria-modal="true"
            aria-label="Mobile navigation"
            onClick={() => setMobileNavOpen(false)}
          >
            <motion.div
              key="mobile-nav-sheet"
              initial={{ x: '-100%' }}
              animate={{ x: 0 }}
              exit={{ x: '-100%' }}
              transition={{ type: 'spring', stiffness: 360, damping: 34 }}
              className="flex w-72 flex-col bg-white/88 backdrop-blur-3xl text-slate-800 h-full border-r border-white/80 shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex h-16 items-center justify-between px-5 border-b border-slate-200/70">
                <div className="flex items-center gap-2.5 min-w-0">
                  <span className="flex h-8 w-11 items-center justify-center rounded-xl bg-white px-1 py-0.5 shadow-xs ring-1 ring-slate-200/80 shrink-0">
                    <img
                      src="/company-logo.png"
                      alt={`${companySettings.companyName} logo`}
                      className="h-full w-full object-contain"
                    />
                  </span>
                  <span className="font-display text-base font-bold text-slate-900 truncate">
                    {companySettings.companyName}
                  </span>
                </div>
                <button
                  type="button"
                  aria-label="Close navigation menu"
                  onClick={() => setMobileNavOpen(false)}
                  className="rounded-full bg-slate-100 p-1.5 text-slate-500 hover:text-slate-900"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <nav className="flex-1 space-y-1 px-3 py-4 overflow-y-auto">
                {navItems.map((item) => {
                  const Icon = item.icon;
                  const isActive = activeTab === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        setActiveTab(item.id);
                        setMobileNavOpen(false);
                      }}
                      style={isActive ? { backgroundColor: accentColor } : undefined}
                      className={`flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium ${
                        isActive
                          ? 'text-white shadow-sm'
                          : 'text-slate-600 hover:bg-slate-900/5 hover:text-slate-900'
                      }`}
                    >
                      <Icon className="h-4 w-4 shrink-0" />
                      <span>{item.label}</span>
                    </button>
                  );
                })}
              </nav>
              <div className="border-t border-slate-200/70 px-4 py-3">
                <button
                  type="button"
                  onClick={() => void handleSignOut()}
                  className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-rose-50 hover:text-rose-700"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  Sign Out ({currentUser.displayName})
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Main Content Area */}
      <div className="flex flex-1 flex-col lg:pl-64 min-w-0">
        {/* Sticky Frosted Glass Contextual Top Bar */}
        <header className="sticky top-0 z-30 flex h-16 items-center justify-between gap-4 apple-glass-header px-4 sm:px-6 lg:px-8">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              aria-label="Open navigation menu"
              className="shrink-0 rounded-xl p-2 text-slate-600 hover:bg-slate-900/5 lg:hidden"
            >
              <Menu className="h-5 w-5" />
            </button>
            <motion.div
              key={currentNav.id}
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.22, ease: 'easeOut' }}
              className="flex items-center gap-2 text-sm min-w-0"
            >
              <span className="font-display font-semibold tracking-tight text-slate-900 truncate">
                {currentNav.label}
              </span>
              <span aria-hidden="true" className="text-slate-300 hidden sm:inline">
                /
              </span>
              <span className="text-slate-500 truncate hidden sm:inline">
                {currentNav.breadcrumb}
              </span>
            </motion.div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            {currentNav.primaryCtaLabel && (
              <PrimaryButton
                onClick={handleHeaderPrimaryAction}
                icon={<Plus aria-hidden />}
                iconPosition="start"
                className="max-sm:px-3! max-sm:text-xs!"
              >
                {currentNav.primaryCtaLabel}
              </PrimaryButton>
            )}
          </div>
        </header>

        {/* Active Module Viewport with Fluid Apple Slide & Fade Transitions */}
        <main className="flex-1 px-4 py-6 sm:px-6 lg:px-8 max-w-[1440px] w-full mx-auto">
          <Suspense fallback={<TableSkeleton />}>
            <AnimatePresence mode="wait">
              <motion.div
                key={activeTab}
                initial={{ opacity: 0, y: 12, scale: 0.992 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: -8, scale: 0.995 }}
                transition={{ type: 'spring', stiffness: 360, damping: 32, mass: 0.85 }}
              >
                {activeTab === 'dashboard' && (
                  <DashboardTab
                    currentUser={currentUser}
                    refreshSignal={refreshSignal}
                    onNotify={notify}
                    onNavigate={handleGuardedNavigate}
                  />
                )}

                {activeTab === 'employees' && (isHrAdmin || currentUser.role === 'REPORTING_MANAGER') && (
                  <EmployeesTab
                    currentUser={currentUser}
                    companySettings={companySettings}
                    departments={departments}
                    allEmployees={allEmployees}
                    openAddSignal={actionSignals.employees}
                    onDataChanged={handleGlobalDataChanged}
                    onNotify={notify}
                  />
                )}

                {activeTab === 'attendance' && (
                  <AttendanceLeaveTab
                    currentUser={currentUser}
                    allEmployees={allEmployees}
                    openActionSignal={actionSignals.attendance}
                    onNotify={notify}
                  />
                )}

                {activeTab === 'payroll' && (isHrAdmin || currentUser.role === 'EMPLOYEE') && (
                  <PayrollTab
                    currentUser={currentUser}
                    companySettings={companySettings}
                    allEmployees={allEmployees}
                    openActionSignal={actionSignals.payroll}
                    onNotify={notify}
                  />
                )}

                {activeTab === 'assets' && (isHrAdmin || currentUser.role === 'EMPLOYEE') && (
                  <AssetsRbacTab
                    currentUser={currentUser}
                    allEmployees={allEmployees}
                    openActionSignal={actionSignals.assets}
                    onDataChanged={handleGlobalDataChanged}
                    onNotify={notify}
                  />
                )}

                {activeTab === 'performance' && (
                  <PerformanceTab
                    currentUser={currentUser}
                    allEmployees={allEmployees}
                    openActionSignal={actionSignals.performance}
                    onNotify={notify}
                  />
                )}

                {activeTab === 'offboarding' && isHrAdmin && (
                  <OffboardingTab
                    allEmployees={allEmployees}
                    openActionSignal={actionSignals.offboarding}
                    onDataChanged={handleGlobalDataChanged}
                    onNotify={notify}
                  />
                )}

                {activeTab === 'leadership' && (isHrAdmin || currentUser.role === 'REPORTING_MANAGER') && (
                  <LeadershipTab
                    currentUser={currentUser}
                    departments={departments}
                    refreshSignal={refreshSignal}
                    onDataChanged={handleGlobalDataChanged}
                    onNotify={notify}
                  />
                )}

                {activeTab === 'vault' && (isHrAdmin || currentUser.role === 'EMPLOYEE') && (
                  <DocumentVaultTab
                    currentUser={currentUser}
                    refreshSignal={refreshSignal}
                    onDataChanged={handleGlobalDataChanged}
                    onNotify={notify}
                  />
                )}

                {activeTab === 'settings' && isHrAdmin && (
                  <SettingsGovernanceTab
                    currentUser={currentUser}
                    companySettings={companySettings}
                    departments={departments}
                    allEmployees={allEmployees}
                    onCompanySettingsUpdated={(updated) => setCompanySettings(updated)}
                    onDataCleared={handleGlobalDataChanged}
                    onNotify={notify}
                  />
                )}
              </motion.div>
            </AnimatePresence>
          </Suspense>
        </main>
      </div>

      <AccountSecurityModal
        open={securityModalOpen}
        onClose={() => setSecurityModalOpen(false)}
        currentUser={currentUser}
        onUserUpdated={(patch) =>
          setCurrentUser((prev) => (prev ? { ...prev, ...patch } : prev))
        }
        onNotify={notify}
      />
    </div>
  );
}
