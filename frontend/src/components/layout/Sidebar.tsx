import React, { useEffect, useMemo, useState } from 'react';
import { useAuth } from '../../context/AuthContext';
import { defaultPageTabs } from '../../utils/navTabs';
import { usePageTabsState } from '../../context/PageTabsContext';
import { Role } from '../../types/auth';
import { ModuleId, moduleAllows } from '../../utils/access';
import {
  LayoutDashboard,
  UserCircle,
  Briefcase,
  Target,
  Users,
  UserPlus,
  FolderOpen,
  GitBranch,
  Banknote,
  ShieldAlert,
  ShieldCheck,
  FileCheck,
  CalendarHeart,
  Megaphone,
  Network,
  LifeBuoy,
  UserMinus,
  LogOut,
  BarChart3,
  Sparkles,
  TrendingUp,
  ScrollText,
  Scale,
  Settings,
  Clock,
  CalendarDays,
  ReceiptIndianRupee,
  Receipt,
  Package,
  HeartPulse,
  Landmark,
  ChevronDown,
  Mail,
  Bot,
  Wallet,
  CalendarClock,
  Search,
  X,
  ChevronsLeft,
  ChevronsRight,
  Workflow as WorkflowIcon,
} from 'lucide-react';

interface SidebarProps {
  activeTab: string;
  onSelectTab: (tabId: string) => void;
  isOpen?: boolean;
  /** Small screens: slide over the page from the right instead of taking room beside it. */
  isDrawer?: boolean;
  /** Desktop only: a narrow strip of icons. */
  collapsed?: boolean;
  onToggleCollapsed?: () => void;
}

interface NavItem {
  id: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  roles: Role[];
  /** The module whose role settings (Admin > Roles) can add or remove roles; none for self-service pages. */
  module?: ModuleId;
  /** Settings may remove roles but never add them (confidential pages). */
  noGrant?: boolean;
  badge?: string;
}

interface NavLink {
  /** A page, or page/sub-page */
  target: string;
  label: string;
  roles: Role[];
  module?: ModuleId;
}

interface NavModule {
  id: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  roles: Role[];
  /** The page it opens; its tabs become the sub-items. */
  page?: string;
  /** Related pages listed after the tabs. */
  links?: NavLink[];
  /** A role given access to this module in Admin > Roles also sees the entry (the listed roles always do: they have self-service there). */
  module?: ModuleId;
}

interface NavGroup {
  id: string;
  title: string;
  icon: React.ComponentType<{ className?: string }>;
  items: NavItem[];
}

const ALL_ENTERPRISE_ROLES: Role[] = [
  'SUPER_ADMIN',
  'ADMIN_1',
  'ADMIN_2',
  'FINANCE',
  'HR',
  'ACCOUNTS',
  'AUDITORS',
  'IT',
  'ADMIN',
  'MANAGER',
  'EMPLOYEE',
];
const STAFF_AND_EMPLOYEES: Role[] = ['SUPER_ADMIN', 'ADMIN_1', 'ADMIN_2', 'FINANCE', 'HR', 'AUDITORS', 'IT', 'ADMIN', 'MANAGER', 'EMPLOYEE'];
const REPORTING_ROLES: Role[] = ['SUPER_ADMIN', 'ADMIN_1', 'ADMIN_2', 'FINANCE', 'HR', 'ACCOUNTS', 'AUDITORS', 'ADMIN'];

export const Sidebar: React.FC<SidebarProps> = ({ activeTab, onSelectTab, isOpen = true, isDrawer = false, collapsed: collapsedProp = false, onToggleCollapsed }) => {
  const { user } = useAuth();
  const role: Role = user?.role || 'EMPLOYEE';
  const isEmployee = role === 'EMPLOYEE';

  // Everything else: grouped behind a dropdown
  const groups: NavGroup[] = useMemo(
    () => [
      {
        id: 'people',
        title: 'People',
        icon: Users,
        items: [
          {
            // Employees get the public company directory, managers also their team, HR/admin roles the full master
            id: 'employees',
            label: role === 'MANAGER' ? 'My Team & Directory' : 'Employee Directory',
            icon: Users,
            roles: ALL_ENTERPRISE_ROLES,
          },
          {
            id: 'organization',
            label: 'Departments & Org',
            icon: Network,
            roles: ['SUPER_ADMIN', 'ADMIN_1', 'ADMIN_2', 'FINANCE', 'HR', 'AUDITORS', 'ADMIN'],
            module: 'core_hr',
          },
          {
            id: 'onboarding',
            label: 'Onboarding Queue',
            icon: UserPlus,
            roles: ['SUPER_ADMIN', 'ADMIN_1', 'ADMIN_2', 'HR', 'AUDITORS', 'ADMIN'],
            module: 'self_onboarding',
          },
          { id: 'lifecycle', label: 'Employee Lifecycle', icon: GitBranch, roles: ALL_ENTERPRISE_ROLES },
          {
            id: 'documents',
            label: isEmployee ? 'My Documents' : 'Employee Documents',
            icon: FolderOpen,
            roles: ALL_ENTERPRISE_ROLES,
          },
          { id: 'my_letters', label: 'My Letters', icon: ScrollText, roles: ALL_ENTERPRISE_ROLES },
          { id: 'holidays', label: 'Public Holidays', icon: CalendarHeart, roles: ALL_ENTERPRISE_ROLES },
          { id: 'announcements', label: 'Announcements', icon: Megaphone, roles: ALL_ENTERPRISE_ROLES },
        ],
      },
      {
        id: 'payroll',
        title: 'Payroll & Finance',
        icon: Banknote,
        items: [
          { id: 'payroll', label: isEmployee ? 'My Payslips' : 'Payroll', icon: Banknote, roles: ALL_ENTERPRISE_ROLES },
          { id: 'tax', label: isEmployee ? 'My Tax & Form 16' : 'Tax & Form 16', icon: FileCheck, roles: ALL_ENTERPRISE_ROLES },
          {
            id: 'salary_arrears',
            label: 'Salary Arrears',
            icon: CalendarClock,
            roles: ['SUPER_ADMIN', 'ADMIN_1', 'FINANCE', 'HR', 'ACCOUNTS', 'ADMIN'],
            module: 'payroll',
          },
          {
            id: 'challans',
            label: 'Challan Payments (Form 138)',
            icon: Receipt,
            roles: ['HR', 'FINANCE', 'AUDITORS', 'ACCOUNTS'], // same as the payroll figures behind it
            module: 'payroll',
          },
          { id: 'full_final', label: 'F&F Settlement', icon: Wallet, roles: REPORTING_ROLES, module: 'exit_mgmt' },
          { id: 'finance', label: 'Finance & Accounting', icon: Landmark, roles: ['FINANCE', 'ACCOUNTS', 'AUDITORS'], module: 'accounting' },
        ],
      },
      {
        id: 'workplace',
        title: 'Policies & Help',
        icon: LifeBuoy,
        items: [
          { id: 'policies', label: 'Company Policies', icon: Scale, roles: ALL_ENTERPRISE_ROLES },
          { id: 'hr_requests', label: 'Help Desk', icon: LifeBuoy, roles: ALL_ENTERPRISE_ROLES },
          {
            id: 'posh',
            label: 'POSH Committee',
            icon: ShieldAlert,
            roles: ['SUPER_ADMIN', 'ADMIN_1', 'ADMIN_2', 'HR', 'AUDITORS', 'ADMIN'],
            module: 'policies',
            noGrant: true,
          },
        ],
      },
      {
        id: 'insights',
        title: 'Reports & Audit',
        icon: BarChart3,
        items: [
          { id: 'reports', label: isEmployee ? 'My Statements' : 'Reports', icon: BarChart3, roles: ALL_ENTERPRISE_ROLES },
          { id: 'analytics', label: 'Workforce Analytics', icon: TrendingUp, roles: REPORTING_ROLES, module: 'report_analytics' },
          { id: 'ai_insights', label: 'AI Insights', icon: Sparkles, roles: REPORTING_ROLES },
          {
            id: 'audit_logs',
            label: 'Audit Logs',
            icon: ScrollText,
            roles: ['SUPER_ADMIN', 'ADMIN_1', 'ADMIN_2', 'HR', 'FINANCE', 'ACCOUNTS', 'AUDITORS', 'ADMIN'],
            module: 'audit_log',
          },
        ],
      },
      {
        id: 'admin',
        title: 'Administration',
        icon: Settings,
        items: [
          {
            id: 'letter_templates',
            label: 'Letter Templates',
            icon: Mail,
            roles: ['SUPER_ADMIN', 'ADMIN_1', 'ADMIN_2', 'HR', 'ADMIN'],
            module: 'core_hr',
          },
          {
            id: 'autopilot',
            label: ['SUPER_ADMIN', 'ADMIN', 'ADMIN_1', 'HR', 'ADMIN_2', 'FINANCE', 'AUDITORS'].includes(role || '') ? 'Autopilot' : 'My Tasks',
            icon: Bot,
            roles: ALL_ENTERPRISE_ROLES.filter((r) => r !== 'EMPLOYEE'),
          },
          { id: 'settings', label: 'System Settings', icon: Settings, roles: ['SUPER_ADMIN', 'ADMIN', 'ADMIN_1', 'ADMIN_2', 'AUDITORS'] },
          {
            // Admins reach this as a tab inside System Settings
            id: 'roles_permissions',
            label: 'Roles & Permissions',
            icon: ShieldCheck,
            roles: ['HR', 'FINANCE', 'ACCOUNTS'],
          },
        ],
      },
    ],
    [isEmployee, role]
  );

  // After People: one entry per module. Its sub-items are the tabs the page reports for this
  // user (Leave -> My Leave, Approvals (3) ...), plus fixed links to related pages.
  const modules: NavModule[] = useMemo(
    () => [
      {
        id: 'recruitment', page: 'recruitment', label: 'Hiring', icon: Briefcase, module: 'recruitment',
        roles: ['SUPER_ADMIN', 'ADMIN_1', 'ADMIN_2', 'FINANCE', 'HR', 'AUDITORS', 'ADMIN', 'MANAGER', 'EMPLOYEE'],
      },
      { id: 'performance', page: 'performance', label: 'Performance', icon: Target, roles: ALL_ENTERPRISE_ROLES },
      { id: 'leave', page: 'leave', label: 'Leave', icon: CalendarDays, roles: ALL_ENTERPRISE_ROLES },
      {
        id: 'attendance', page: 'attendance', label: 'Attendance', icon: Clock, roles: ALL_ENTERPRISE_ROLES,
        links: [{ target: 'shifts', label: 'Shifts', roles: ['SUPER_ADMIN', 'ADMIN_1', 'ADMIN_2', 'FINANCE', 'HR', 'ACCOUNTS', 'AUDITORS', 'ADMIN', 'MANAGER'], module: 'attendance' }],
      },
      { id: 'expenses', page: 'expenses', label: 'Expense Claims', icon: ReceiptIndianRupee, roles: ALL_ENTERPRISE_ROLES },
      { id: 'assets', page: 'assets', label: 'Assets', icon: Package, roles: ALL_ENTERPRISE_ROLES },
      { id: 'insurance', page: 'insurance', label: 'Employee Benefits', icon: HeartPulse, roles: ALL_ENTERPRISE_ROLES },
      {
        id: 'exit', label: 'Exit Management', icon: UserMinus, roles: ALL_ENTERPRISE_ROLES,
        links: [
          { target: 'exit_management', label: 'Exits', roles: REPORTING_ROLES, module: 'exit_mgmt' },
          { target: 'resignation', label: 'My Resignation', roles: ALL_ENTERPRISE_ROLES },
        ],
      },
      { id: 'workflow', page: 'workflow', label: 'Workflow', icon: WorkflowIcon, roles: ALL_ENTERPRISE_ROLES },
    ],
    []
  );
  const pageTabs = usePageTabsState();
  const [openModules, setOpenModules] = useState<Set<string>>(new Set());

  const collapsed = collapsedProp && !isDrawer;
  const [openGroups, setOpenGroups] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState('');
  const searchTerm = query.trim().toLowerCase();

  // Open the group holding the current page (e.g. after navigating from the dashboard).
  useEffect(() => {
    const owner = groups.find((g) => g.items.some((i) => i.id === activeTab));
    if (owner) setOpenGroups((prev) => (prev.has(owner.id) ? prev : new Set(prev).add(owner.id)));
  }, [activeTab, groups]);

  const toggleGroup = (groupId: string) =>
    setOpenGroups((prev) => {
      const next = new Set(prev);
      if (next.has(groupId)) next.delete(groupId);
      else next.add(groupId);
      return next;
    });

  // A page with a module follows that module's role settings (Admin > Roles); others follow their role list
  const allowedFor = (item: { roles: Role[]; module?: ModuleId; noGrant?: boolean }) =>
    item.module ? moduleAllows(role, item.roles, item.module, 'read', !item.noGrant) : item.roles.includes(role);

  const isVisible = (item: NavItem) =>
    allowedFor(item) && (!searchTerm || item.label.toLowerCase().includes(searchTerm));

  const dashboardItem: NavItem = {
    id: 'dashboard',
    label: 'Dashboard',
    icon: LayoutDashboard,
    roles: ALL_ENTERPRISE_ROLES,
  };

  // Pinned under Dashboard for every role
  const profileItem: NavItem = {
    id: 'profile',
    label: 'My Profile',
    icon: UserCircle,
    roles: ALL_ENTERPRISE_ROLES,
  };

  // Collapsed: a group icon opens the sidebar with that group expanded
  const expandToGroup = (groupId: string) => {
    setOpenGroups((prev) => new Set(prev).add(groupId));
    onToggleCollapsed?.();
  };
  const railButton = (key: string, label: string, Icon: NavItem['icon'], active: boolean, onClick: () => void) => (
    <button
      key={key}
      onClick={onClick}
      title={label}
      aria-label={label}
      aria-current={active ? 'page' : undefined}
      className={`w-11 h-11 mx-auto flex items-center justify-center rounded-xl transition-colors cursor-pointer ${
        active ? 'bg-primary text-white ring-1 ring-white/10' : 'text-slate-400 hover:bg-white/[0.08] hover:text-white'
      }`}
    >
      <Icon className="w-[18px] h-[18px]" />
    </button>
  );

  const renderItem = (item: NavItem, nested = false) => {
    const Icon = item.icon;
    const isActive = activeTab === item.id;
    if (collapsed) return railButton(item.id, item.label, Icon, isActive, () => onSelectTab(item.id));
    // Top-level pages look like the People group: icon in a tile, same size and active style
    if (!nested) {
      return (
        <button
          key={item.id}
          onClick={() => onSelectTab(item.id)}
          aria-current={isActive ? 'page' : undefined}
          className={`group w-full flex items-center justify-between px-3 py-2 rounded-xl text-[12px] font-semibold transition-all duration-200 cursor-pointer text-left ${
            isActive ? 'bg-white/[0.09] text-white ring-1 ring-white/10' : 'text-slate-300 hover:bg-white/[0.06] hover:text-white'
          }`}
        >
          <span className="flex items-center gap-2.5 truncate">
            <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg transition-colors ${
              isActive ? 'bg-accent/20 text-primary-light' : 'bg-white/[0.06] text-slate-400 group-hover:text-primary-light'
            }`}>
              <Icon className="w-[15px] h-[15px]" />
            </span>
            <span className="truncate">{item.label}</span>
          </span>
          {item.badge && (
            <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/30">{item.badge}</span>
          )}
        </button>
      );
    }
    return (
      <button
        key={item.id}
        onClick={() => onSelectTab(item.id)}
        aria-current={isActive ? 'page' : undefined}
        className={`group w-full flex items-center justify-between rounded-xl font-medium transition-all duration-200 cursor-pointer text-left ${
          nested ? 'px-3 py-1.5 text-[12px]' : 'px-3 py-2.5 text-sm'
        } ${
          isActive
            ? 'bg-primary text-white ring-1 ring-white/10 font-semibold'
            : nested
            ? 'text-slate-300 hover:bg-white/[0.08] hover:text-white'
            : 'text-slate-100 hover:bg-white/[0.08] hover:text-white'
        }`}
      >
        <span className="flex items-center gap-2.5 truncate">
          <Icon
            className={`w-[15px] h-[15px] shrink-0 transition-colors ${
              isActive ? 'text-white' : 'text-slate-400 group-hover:text-primary-light'
            }`}
          />
          <span className="truncate">{item.label}</span>
        </span>
        {item.badge && (
          <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/30">
            {item.badge}
          </span>
        )}
      </button>
    );
  };

  // Sub-pages are listed A to Z
  const byLabel = (x: { label: string }, y: { label: string }) => x.label.localeCompare(y.label, undefined, { sensitivity: 'base', numeric: true });
  const subItemsOf = (m: NavModule) => {
    // What the page reported (or remembered); before that, the same list the page would build for this role
    const tabs = m.page ? pageTabs?.tabs[m.page] || defaultPageTabs(m.page, role, !!(user?.employee || user?.employeeId)) : [];
    const cur = m.page ? pageTabs?.current[m.page] : undefined;
    const fromPage = tabs.length > 0
      ? tabs.map((t) => ({ key: `${m.page}/${t.id}`, target: `${m.page}/${t.id}`, label: t.label, active: activeTab === m.page && cur === t.id }))
      : [];
    const links = (m.links || [])
      .filter((l) => allowedFor(l))
      .map((l) => ({ key: l.target, target: l.target, label: l.label, active: activeTab === l.target }));
    return [...fromPage, ...links].sort(byLabel);
  };
  const moduleTarget = (m: NavModule) => m.page || (m.links || []).find((l) => allowedFor(l))?.target;
  const moduleActive = (m: NavModule) => activeTab === m.page || (m.links || []).some((l) => l.target === activeTab);
  const visibleModules = modules.filter((m) => {
    const granted = !!m.module && moduleAllows(role, [], m.module, 'read', true);
    if (!(m.roles.includes(role) || granted) || !moduleTarget(m)) return false;
    if (!searchTerm) return true;
    return m.label.toLowerCase().includes(searchTerm) || subItemsOf(m).some((x) => x.label.toLowerCase().includes(searchTerm));
  });
  // The module holding the open page starts expanded
  useEffect(() => {
    const owner = modules.find((m) => activeTab === m.page || (m.links || []).some((l) => l.target === activeTab));
    if (owner) setOpenModules((prev) => (prev.has(owner.id) ? prev : new Set(prev).add(owner.id)));
  }, [activeTab, modules]);

  const renderModule = (m: NavModule) => {
    const Icon = m.icon;
    const active = moduleActive(m);
    const subs = subItemsOf(m);
    const expanded = subs.length > 0 && (Boolean(searchTerm) || openModules.has(m.id));
    const onClick = () => {
      if (active && subs.length) {
        setOpenModules((prev) => { const n = new Set(prev); if (n.has(m.id)) n.delete(m.id); else n.add(m.id); return n; });
        return;
      }
      setOpenModules((prev) => new Set(prev).add(m.id));
      const t = moduleTarget(m);
      if (t) onSelectTab(t);
    };
    return (
      <div key={m.id}>
        <button
          onClick={onClick}
          aria-expanded={subs.length ? expanded : undefined}
          aria-current={active && !subs.length ? 'page' : undefined}
          className={`group w-full flex items-center justify-between px-3 py-2 rounded-xl text-[12px] font-semibold transition-all duration-200 cursor-pointer ${
            active ? 'bg-white/[0.09] text-white ring-1 ring-white/10' : 'text-slate-300 hover:bg-white/[0.06] hover:text-white'
          }`}
        >
          <span className="flex items-center gap-2.5 truncate">
            <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg transition-colors ${
              active ? 'bg-accent/20 text-primary-light' : 'bg-white/[0.06] text-slate-400 group-hover:text-primary-light'
            }`}>
              <Icon className="w-[15px] h-[15px]" />
            </span>
            <span className="truncate">{m.label}</span>
          </span>
          {subs.length > 0 && (
            <span className="flex items-center gap-2 shrink-0">
              {!expanded && (
                <span className="min-w-5 px-1.5 py-0.5 rounded-md bg-white/[0.08] text-[10px] font-semibold text-slate-400 text-center">{subs.length}</span>
              )}
              <ChevronDown className={`w-4 h-4 shrink-0 text-slate-500 transition-transform duration-200 ${expanded ? 'rotate-180 text-slate-300' : ''}`} />
            </span>
          )}
        </button>
        {expanded && (
          <div className="ml-[25px] pl-3 mt-1.5 mb-2 border-l border-white/15 space-y-1">
            {subs.map((x) => (
              <button
                key={x.key}
                onClick={() => onSelectTab(x.target)}
                aria-current={x.active ? 'page' : undefined}
                className={`w-full text-left px-3 py-1.5 rounded-xl text-[12px] font-medium truncate transition-colors cursor-pointer ${
                  x.active ? 'bg-primary text-white font-semibold ring-1 ring-white/10' : 'text-slate-300 hover:bg-white/[0.08] hover:text-white'
                }`}
              >
                {x.label}
              </button>
            ))}
          </div>
        )}
      </div>
    );
  };

  const visibleGroups = groups
    .map((g) => ({ ...g, items: g.items.filter(isVisible).sort(byLabel) }))
    .filter((g) => g.items.length > 0);
  const showDashboard = isVisible(dashboardItem);
  const showProfile = isVisible(profileItem);
  const nothingFound = Boolean(searchTerm) && !showDashboard && visibleGroups.length === 0 && visibleModules.length === 0;
  // People first, then the modules, then the remaining groups
  type Entry = { kind: 'group'; g: (typeof visibleGroups)[number] } | { kind: 'module'; m: NavModule };
  const entries: Entry[] = [
    ...visibleGroups.filter((g) => g.id === 'people').map((g) => ({ kind: 'group' as const, g })),
    ...visibleModules.map((m) => ({ kind: 'module' as const, m })),
    ...visibleGroups.filter((g) => g.id !== 'people').map((g) => ({ kind: 'group' as const, g })),
  ];

  const collapseToggle = !isDrawer && onToggleCollapsed && (
    <button
      type="button"
      onClick={onToggleCollapsed}
      title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
      aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
      aria-expanded={!collapsed}
      className={`flex items-center gap-2 rounded-xl text-xs font-semibold text-slate-300 hover:bg-white/[0.08] hover:text-white cursor-pointer transition-colors ${
        collapsed ? 'w-11 h-11 mx-auto justify-center' : 'w-full px-3 py-2.5'
      }`}
    >
      {collapsed ? <ChevronsRight className="w-[18px] h-[18px]" /> : <><ChevronsLeft className="w-[18px] h-[18px]" /> Collapse sidebar</>}
    </button>
  );

  if (collapsed) {
    return (
      <aside
        className="relative bg-navy text-slate-200 h-[calc(100vh-4rem)] sticky top-16 self-start select-none overflow-y-auto overflow-x-hidden shrink-0 w-[72px] border-r border-white/10 transition-[width] duration-200 ease-in-out"
      >
        <nav aria-label="Main" className="min-h-full flex flex-col gap-1 py-4">
          {railButton('find', 'Find a page', Search, false, () => onToggleCollapsed?.())}
          <div className="my-2 mx-4 h-px bg-white/10" />
          {showDashboard && renderItem(dashboardItem)}
          {showProfile && renderItem(profileItem)}
          <div className="my-2 mx-4 h-px bg-white/10" />
          {entries.map((e) => {
            if (e.kind === 'module') {
              const t = moduleTarget(e.m);
              return railButton(e.m.id, e.m.label, e.m.icon, moduleActive(e.m), () => t && onSelectTab(t));
            }
            const group = e.g;
            return group.items.length === 1
              ? renderItem(group.items[0])
              : railButton(group.id, group.title, group.icon, group.items.some((i) => i.id === activeTab), () => expandToGroup(group.id));
          })}
          <div className="mt-auto pt-4">{collapseToggle}</div>
        </nav>
      </aside>
    );
  }

  return (
    <aside
      aria-hidden={!isOpen}
      className={isDrawer
        ? `fixed right-0 top-16 z-[47] bg-navy text-slate-200 h-[calc(100dvh-4rem)] w-64 max-w-[85vw] select-none overflow-y-auto overflow-x-hidden shadow-2xl transition-transform duration-200 ease-in-out ${
          isOpen ? 'translate-x-0' : 'translate-x-full invisible'
        }`
        : `relative bg-navy text-slate-200 h-[calc(100vh-4rem)] sticky top-16 self-start select-none overflow-y-auto overflow-x-hidden shrink-0 transition-[width] duration-200 ease-in-out ${
          isOpen ? 'w-64 border-r border-white/10' : 'w-0 border-r-0 invisible'
        }`}
    >
      <div className={`${isDrawer ? 'w-full' : 'w-64'} min-h-full flex flex-col pb-8`}>
        <div className="px-4 pt-5 pb-4">
          <p className="mb-2.5 px-1 text-[10px] font-bold uppercase tracking-[0.18em] text-slate-400">
            Workspace
          </p>
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Find a page..."
              aria-label="Find a page"
              className="w-full rounded-xl bg-navy/55 border border-white/10 pl-10 pr-9 py-2.5 text-[13px] text-white placeholder:text-slate-400 shadow-inner shadow-black/10 transition focus:outline-none focus:border-accent/70 focus:ring-2 focus:ring-accent/25 focus:bg-navy/80"
            />
            {query && (
              <button
                onClick={() => setQuery('')}
                aria-label="Clear search"
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md p-1 text-slate-400 hover:bg-white/10 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>

        <nav aria-label="Main" className="px-3">
          {(showDashboard || showProfile) && (
            <div className="mb-4 space-y-1">
              {showDashboard && renderItem(dashboardItem)}
              {showProfile && renderItem(profileItem)}
            </div>
          )}

          {entries.length > 0 && (
            <div>
              <div className="flex items-center gap-3 px-2 pb-2.5">
                <p className="text-[10px] font-bold tracking-[0.18em] uppercase text-slate-400">Navigation</p>
                <span className="h-px flex-1 bg-gradient-to-r from-white/15 to-transparent" />
              </div>
              <div className="space-y-1">
                {entries.map((entry) => {
                  if (entry.kind === 'module') return renderModule(entry.m);
                  const group = entry.g;
                  // Every group expands the same way for every role, even with a single page

                  const GroupIcon = group.icon;
                  const isExpanded = Boolean(searchTerm) || openGroups.has(group.id);
                  const hasActive = group.items.some((i) => i.id === activeTab);
                  return (
                    <div key={group.id}>
                      <button
                        onClick={() => toggleGroup(group.id)}
                        aria-expanded={isExpanded}
                        className={`group w-full flex items-center justify-between px-3 py-2 rounded-xl text-[12px] font-semibold transition-all duration-200 cursor-pointer ${
                          hasActive && !isExpanded
                            ? 'bg-white/[0.09] text-white ring-1 ring-white/10'
                            : 'text-slate-300 hover:bg-white/[0.06] hover:text-white'
                        }`}
                      >
                        <span className="flex items-center gap-2.5 truncate">
                          <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg transition-colors ${
                            hasActive || isExpanded ? 'bg-accent/20 text-primary-light' : 'bg-white/[0.06] text-slate-400 group-hover:text-primary-light'
                          }`}>
                            <GroupIcon className="w-[15px] h-[15px]" />
                          </span>
                          <span className="truncate">{group.title}</span>
                        </span>
                        <span className="flex items-center gap-2 shrink-0">
                          {!isExpanded && (
                            <span className="min-w-5 px-1.5 py-0.5 rounded-md bg-white/[0.08] text-[10px] font-semibold text-slate-400 text-center">
                              {group.items.length}
                            </span>
                          )}
                          <ChevronDown
                            className={`w-4 h-4 text-slate-500 transition-transform duration-200 ${isExpanded ? 'rotate-180 text-slate-300' : ''}`}
                          />
                        </span>
                      </button>
                      {isExpanded && (
                        <div className="ml-[25px] pl-3 mt-1.5 mb-2 border-l border-white/15 space-y-1 animate-in fade-in slide-in-from-top-1 duration-150">
                          {group.items.map((item) => renderItem(item, true))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {nothingFound && <p className="px-3 py-4 text-sm text-slate-400">No pages match "{query.trim()}"</p>}
        </nav>

        <div className="mt-auto px-4 pt-5 space-y-3">
          {collapseToggle}
          <div className="rounded-xl border border-white/10 bg-white/[0.05] p-3.5 shadow-inner shadow-black/10">
            <div className="flex items-center gap-2.5">
              <span className="relative flex h-2.5 w-2.5">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400/50" />
                <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-emerald-400" />
              </span>
              <span className="text-[11px] font-semibold tracking-wide text-slate-200">System online</span>
            </div>
            <p className="mt-1.5 pl-5 text-[10px] text-slate-400">Role-based access is active</p>
          </div>
        </div>
      </div>
    </aside>
  );
};
