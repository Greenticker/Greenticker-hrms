/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState } from 'react';
import { AuthProvider, useAuth } from './context/AuthContext';
import { BaseLayout } from './components/layout/BaseLayout';
import { PageTabsProvider } from './context/PageTabsContext';
import { LoginPage } from './pages/LoginPage';
import { SignupPage } from './pages/SignupPage';
import { RegisterCompanyPage } from './pages/RegisterCompanyPage';
import { CompanySetupPage } from './pages/CompanySetupPage';
import { OnboardingPage } from './pages/OnboardingPage';
import { SetPasswordPage } from './pages/Setpasswordpage';
import { ResetPasswordPage } from './pages/ResetPasswordPage';
import { DashboardPage } from './pages/DashboardPage';
import { EmployeesPage } from './pages/EmployeesPage';
import { EmployeeDetailPage } from './pages/EmployeeDetailPage';
import { OrganizationPage } from './pages/OrganizationPage';
import { OnboardingQueuePage } from './pages/OnboardingQueuePage';
import { DocumentsPage } from './pages/DocumentsPage';
import { LifecyclePage } from './pages/LifecyclePage';
import { AttendancePage } from './pages/AttendancePage';
import { ShiftsPage } from './pages/ShiftsPage';
import { LeavePage } from './pages/LeavePage';
import { ExpensesPage } from './pages/ExpensesPage';
import { PayrollPage } from './pages/PayrollPage';
import { FinancePage } from './pages/FinancePage';
import { ChangePasswordPage } from './pages/ChangePasswordPage';
import { TaxPage } from './pages/TaxPage';
import { PoliciesPage } from './pages/PoliciesPage';
import { PoshPage } from './pages/PoshPage';
import { HolidaysPage } from './pages/HolidaysPage';
import { AnnouncementsPage } from './pages/AnnouncementsPage';
import { PerformancePage } from './pages/PerformancePage';
import { RecruitmentPage } from './pages/RecruitmentPage';
import { HrRequestsPage } from './pages/HrRequestsPage';
import { FullFinalPage } from './pages/FullFinalPage';
import { ExitManagementPage } from './pages/ExitManagementPage';
import { ResignationPage } from './pages/ResignationPage';
import { SalaryArrearPage } from './pages/SalaryArrearPage';
import { ReportsPage } from './pages/ReportsPage';
import { AnalyticsPage } from './pages/AnalyticsPage';
import { AiInsightsPage } from './pages/AiInsightsPage';
import { AutopilotPage } from './pages/AutopilotPage';
import { MyLettersPage } from './pages/MyLettersPage';
import { AuditLogsPage } from './pages/AuditLogsPage';
import { AssetsPage } from './pages/AssetsPage';
import { InsurancePage } from './pages/InsurancePage';
import { LetterTemplatesPage } from './pages/LetterTemplatesPage';
import { ModulePlaceholder } from './pages/ModulePlaceholder';
import { SystemSettingsPage, SETTINGS_ADMIN_ROLES } from './pages/SystemSettingsPage';
import { WorkflowPage } from './pages/WorkflowPage';
import { ChallanPage } from './pages/ChallanPage';

/**
 * Tab IDs are the ones emitted by Sidebar.tsx (and DashboardPage navigation).
 * Older IDs that previously existed in this file are kept as aliases so any
 * remaining callers keep working.
 */
const TAB_ALIASES: Record<string, string> = {
  audit: 'audit_logs',
  fnf: 'full_final',
  requests: 'hr_requests',
  income_tax_calculator: 'tax',
};

/** Page titles shown in the navbar, keyed by canonical tab ID. */
const SECTION_TITLES: Record<string, string> = {
  dashboard: 'vetan.ai',
  employees: 'Employees Directory',
  employee_detail: 'Employee Profile',
  organization: 'Organization & Departments',
  onboarding: 'Onboarding Queue',
  documents: 'Employee Documents',
  letter_templates: 'Letter Templates',
  lifecycle: 'Employee Lifecycle',
  attendance: 'Attendance & Overtime',
  shifts: 'Shifts',
  leave: 'Leave Management',
  expenses: 'Expense Claims',
  payroll: 'Payroll',
  finance: 'Finance & Accounting',
  assets: 'Allocated Assets',
  tax: 'Tax',
  policies: 'Company Policies',
  posh: 'POSH Committee & Support',
  holidays: 'Holiday Calendar',
  announcements: 'Announcements & Feeds',
  performance: 'Performance & Goals',
  recruitment: 'Recruitment & Job Openings',
  hr_requests: 'HR Service Desk',
  full_final: 'Full & Final Settlement',
  exit_management: 'Exit Management',
  resignation: 'My Resignation',
  salary_arrears: 'Salary Arrears',
  challans: 'Challan Payments',
  reports: 'Structured HR Reports',
  analytics: 'Workforce Analytics & Insights',
  ai_insights: 'AI Insights',
  autopilot: 'Autopilot',
  my_letters: 'My Letters',
  audit_logs: 'Security & Audit Logs',
  insurance: 'Insurance & Benefits',
  profile: 'My Profile',
  settings: 'System Settings',
  roles_permissions: 'Roles & Permissions',
  workflow: 'Workflow',
};

/** Pages that need no props from this component. */
const SIMPLE_PAGES: Record<string, React.ComponentType> = {
  organization: OrganizationPage,
  onboarding: OnboardingQueuePage,
  documents: DocumentsPage,
  letter_templates: LetterTemplatesPage,
  lifecycle: LifecyclePage,
  attendance: AttendancePage,
  shifts: ShiftsPage,
  leave: LeavePage,
  expenses: ExpensesPage,
  payroll: PayrollPage,
  finance: FinancePage,
  assets: AssetsPage,
  tax: TaxPage,
  policies: PoliciesPage,
  posh: PoshPage,
  holidays: HolidaysPage,
  announcements: AnnouncementsPage,
  performance: PerformancePage,
  recruitment: RecruitmentPage,
  hr_requests: HrRequestsPage,
  full_final: FullFinalPage,
  exit_management: ExitManagementPage,
  resignation: ResignationPage,
  salary_arrears: SalaryArrearPage,
  reports: ReportsPage,
  analytics: AnalyticsPage,
  ai_insights: AiInsightsPage,
  autopilot: AutopilotPage,
  my_letters: MyLettersPage,
  insurance: InsurancePage,
  workflow: WorkflowPage,
  challans: ChallanPage,
};

function checkIsResetRoute(): boolean {
  if (typeof window === 'undefined') return false;
  const path = (window.location.pathname || '').toLowerCase().replace(/\/+$/, '');
  return path.includes('reset-password') || path.includes('forgot-password');
}

function checkIsSetupRoute(): boolean {
  if (typeof window === 'undefined') return false;
  if (checkIsResetRoute()) return false; // password-reset links are handled separately
  const path = (window.location.pathname || '').toLowerCase().replace(/\/+$/, '');
  const search = new URLSearchParams(window.location.search);
  const hash = window.location.hash || '';
  return (
    path === '/setup-password' ||
    path === '/set-password' ||
    path.endsWith('/setup-password') ||
    path.endsWith('/set-password') ||
    path.includes('setup-password') ||
    path.includes('set-password') ||
    search.has('token') ||
    hash.includes('token=')
  );
}

/** The page in the address bar: #/payroll, #/leave/approvals, #/employee/<id>; none means the dashboard. */
type Route = { tab: string; employeeId: string | null; sub: string | null };
const SLUG = /^[a-z0-9_-]+$/;
function readRoute(): Route {
  const hash = typeof window === 'undefined' ? '' : window.location.hash || '';
  if (!hash.startsWith('#/') || hash.includes('token=')) return { tab: 'dashboard', employeeId: null, sub: null };
  const [tab, id] = decodeURIComponent(hash.slice(2)).split('/');
  if (tab === 'employee' && id) return { tab: 'employee_detail', employeeId: id, sub: null };
  if (!SLUG.test(tab || '')) return { tab: 'dashboard', employeeId: null, sub: null };
  return { tab, employeeId: null, sub: id && SLUG.test(id) ? id : null };
}
function routeHash(tab: string, employeeId: string | null, sub: string | null): string {
  if (tab === 'employee_detail' && employeeId) return `#/employee/${encodeURIComponent(employeeId)}`;
  if (!tab || tab === 'dashboard') return '';
  return sub ? `#/${tab}/${sub}` : `#/${tab}`;
}

function MainApp() {
  const { user, isLoading, refreshUser, logout } = useAuth();
  const [authView, setAuthView] = useState<'login' | 'signup' | 'register-company'>('login');
  // Start on the page in the address bar, so a refresh stays where the user was
  const [activeTab, setActiveTabRaw] = useState<string>(() => readRoute().tab);
  const [selectedEmployeeId, setSelectedEmployeeId] = useState<string | null>(() => readRoute().employeeId);
  // A page's sub-page (its tab), chosen in the sidebar: #/leave/approvals
  const [activeSub, setActiveSub] = useState<string | null>(() => readRoute().sub);
  // Invite links open /setup-password?token=... (the app has no router, so detect it here).
  const [inSetupRoute, setInSetupRoute] = useState<boolean>(() => checkIsSetupRoute());
  // Password-reset links open /reset-password?token=...
  const [inResetRoute, setInResetRoute] = useState<boolean>(() => checkIsResetRoute());

  React.useEffect(() => {
    const onLocationChange = () => {
      setInSetupRoute(checkIsSetupRoute());
      setInResetRoute(checkIsResetRoute());
    };
    window.addEventListener('popstate', onLocationChange);
    return () => window.removeEventListener('popstate', onLocationChange);
  }, []);

  /** 'leave' opens Leave on its first sub-page; 'leave/approvals' opens that sub-page. */
  const setActiveTab = (target: string) => {
    const [tabId, sub = null] = target.split('/');
    setActiveTabRaw(TAB_ALIASES[tabId] ?? tabId);
    setActiveSub(sub);
  };

  // Keep the address bar on the current page (and Back / Forward moving between pages)
  const signedIn = !!user;
  React.useEffect(() => {
    if (!signedIn || inSetupRoute || inResetRoute) return;
    const want = routeHash(activeTab, selectedEmployeeId, activeSub);
    if ((window.location.hash || '') !== want) {
      window.history.pushState(null, '', `${window.location.pathname}${window.location.search}${want}`);
    }
  }, [activeTab, selectedEmployeeId, activeSub, signedIn, inSetupRoute, inResetRoute]);
  // Signed out: forget the page, so the next person to sign in starts on the dashboard
  React.useEffect(() => {
    if (isLoading || signedIn || inSetupRoute || inResetRoute) return;
    setActiveTabRaw('dashboard');
    setSelectedEmployeeId(null);
    setActiveSub(null);
    if ((window.location.hash || '').startsWith('#/')) {
      window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
    }
  }, [isLoading, signedIn, inSetupRoute, inResetRoute]);
  React.useEffect(() => {
    const onBackForward = () => {
      const r = readRoute();
      setActiveTabRaw(TAB_ALIASES[r.tab] ?? r.tab);
      setSelectedEmployeeId(r.employeeId);
      setActiveSub(r.sub);
    };
    window.addEventListener('popstate', onBackForward);
    return () => window.removeEventListener('popstate', onBackForward);
  }, []);

  // Shown before any auth check so it works even if someone else is signed in on this browser.
  if (inResetRoute) {
    return <ResetPasswordPage onDone={() => setInResetRoute(false)} />;
  }
  if (inSetupRoute) {
    return <SetPasswordPage onDone={() => setInSetupRoute(false)} />;
  }

  if (isLoading) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center font-sans">
        <div className="flex flex-col items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-primary text-white flex items-center justify-center font-black text-lg animate-pulse">
            V
          </div>
          <p className="text-xs font-semibold text-slate-500 font-mono">
            Initializing vetan.ai...
          </p>
        </div>
      </div>
    );
  }

  // Not authenticated
  if (!user) {
    if (authView === 'signup') {
      return (
        <SignupPage
          onSuccess={() => {}}
          onNavigateToLogin={() => setAuthView('login')}
        />
      );
    }
    if (authView === 'register-company') {
      return (
        <RegisterCompanyPage
          onSuccess={() => window.location.reload()}
          onNavigateToLogin={() => setAuthView('login')}
        />
      );
    }
    return (
      <LoginPage
        onSuccess={() => {}}
        onNavigateToSignup={() => setAuthView('signup')}
        onNavigateToRegisterCompany={() => setAuthView('register-company')}
      />
    );
  }

  if (user.mustChangePassword) {
    return <ChangePasswordPage />;
  }

  if (user.role === 'ADMIN' && user.orgSetupCompleted === false) {
    return (
      <CompanySetupPage
        onComplete={() => window.location.reload()}
      />
    );
  }

  if (!user.onboardingCompleted) {
    return (
      <OnboardingPage
        onComplete={() => {
          setActiveTab('dashboard');
          // Refresh so the policy-acknowledgement gate reflects the current state.
          void refreshUser();
        }}
      />
    );
  }

  // Policy acknowledgement gate: a new hire must acknowledge all mandatory policies before
  // they can use the rest of the portal. Only the EMPLOYEE role is gated (backend decides).
  if ((user.pendingPolicyAcks ?? 0) > 0) {
    return (
      <div className="min-h-screen bg-slate-50 flex flex-col">
        <header className="h-14 bg-primary text-white flex items-center justify-between px-6 shrink-0">
          <span className="text-sm font-bold">Company Policies — acknowledgement required</span>
          <button
            type="button"
            onClick={() => void logout()}
            className="text-xs font-semibold text-slate-200 hover:text-white"
          >
            Sign out
          </button>
        </header>
        <div className="p-4 bg-amber-50 border-b border-amber-200 text-xs text-amber-900">
          Please read and acknowledge all company policies below. You will be able to access the
          rest of the portal once every policy has been acknowledged.
        </div>
        <div className="flex-1 overflow-y-auto p-4 sm:p-6">
          <PoliciesPage gateMode onAcknowledged={() => void refreshUser()} />
        </div>
      </div>
    );
  }

  const handleSelectEmployee = (empId: string) => {
    setSelectedEmployeeId(empId);
    setActiveTab('employee_detail');
  };

  const handleSelectTab = (tabId: string) => {
    if (tabId === 'profile') {
      if (user.employee?._id) {
        setSelectedEmployeeId(user.employee._id);
        setActiveTab('employee_detail');
      } else {
        setActiveTab('profile');
      }
    } else {
      setActiveTab(tabId);
    }
  };

  const renderPage = (): React.ReactNode => {
    if (activeTab === 'dashboard') {
      return <DashboardPage onNavigateTab={handleSelectTab} />;
    }
    if (activeTab === 'settings' || activeTab === 'roles_permissions') {
      return (
        <SystemSettingsPage
          key={activeTab}
          initialTab={activeTab === 'roles_permissions' ? 'roles' : 'company'}
          onComplete={() => setActiveTab('dashboard')}
        />
      );
    }
    if (activeTab === 'audit_logs') {
      return <AuditLogsPage onNavigateTab={handleSelectTab} />;
    }
    if (activeTab === 'lifecycle') {
      return <LifecyclePage onNavigateTab={handleSelectTab} />;
    }
    if (activeTab === 'employees') {
      return <EmployeesPage onSelectEmployee={handleSelectEmployee} />;
    }
    if (activeTab === 'recruitment') {
      return <RecruitmentPage onSelectEmployee={handleSelectEmployee} />;
    }
    if (activeTab === 'employee_detail' && selectedEmployeeId) {
      return (
        <EmployeeDetailPage
          employeeId={selectedEmployeeId}
          onBack={() => setActiveTab('employees')}
        />
      );
    }

    const Page = SIMPLE_PAGES[activeTab];
    if (Page) return <Page />;

    // Only reached for modules that have no page yet (currently: settings,
    // and 'profile' for accounts that have no linked employee record).
    return (
      <ModulePlaceholder
        moduleId={activeTab}
        onBackToDashboard={() => setActiveTab('dashboard')}
      />
    );
  };

  // Main Authenticated Workspace
  return (
    <PageTabsProvider page={activeTab} sub={activeSub} setSub={setActiveSub} cacheKey={`${user.role}:${user.actingAs || ''}`}>
    <BaseLayout
      activeTab={
        activeTab === 'employee_detail'
          ? selectedEmployeeId && selectedEmployeeId === user.employee?._id
            ? 'profile'
            : 'employees'
          : activeTab === 'roles_permissions' && SETTINGS_ADMIN_ROLES.includes(user.role)
          ? 'settings'
          : activeTab
      }
      onSelectTab={handleSelectTab}
      sectionTitle={SECTION_TITLES[activeTab] ?? activeTab.replace(/_/g, ' ').toUpperCase()}
    >
      {renderPage()}
    </BaseLayout>
    </PageTabsProvider>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <MainApp />
    </AuthProvider>
  );
}