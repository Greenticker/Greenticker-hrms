import { assetTabs } from '../pages/AssetsPage';
import { expenseTabs } from '../pages/ExpensesPage';
import { insuranceTabs } from '../pages/InsurancePage';
import { leaveTabs } from '../pages/LeavePage';
import { performanceTabs } from '../pages/PerformancePage';
import { recruitmentTabs } from '../pages/RecruitmentPage';
import { attendanceTabs } from '../components/attendance/AttendanceWorkflow';
import { workflowTabs } from '../pages/WorkflowPage';

/**
 * A page's sidebar sub-pages for a role, before the page itself has been opened (it then reports the exact
 * list, with counts). Built by the same functions the pages use, so every role sees its full menu from the start.
 */
export const defaultPageTabs = (page: string, role: string, hasEmployee: boolean): { id: string; label: string }[] => {
  switch (page) {
    case 'recruitment': return recruitmentTabs(role);
    case 'performance': return performanceTabs(null, role, hasEmployee);
    case 'leave': return leaveTabs(role, hasEmployee);
    case 'attendance': return attendanceTabs(role, hasEmployee);
    case 'expenses': return expenseTabs(role, hasEmployee);
    case 'assets': return assetTabs(role, hasEmployee);
    case 'insurance': return insuranceTabs(role, hasEmployee);
    case 'workflow': return workflowTabs();
    default: return [];
  }
};
