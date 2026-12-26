import React, { useEffect, useMemo, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { employeeService } from '../services/employeeService';
import { Employee } from '../types/employee';
import { PageHead, Panel, Empty, Segmented, TabBar } from '../components/payroll/ui';
import { MyPayslips } from '../components/payroll/MyPay';
import { RunsPanel, thisMonth } from '../components/payroll/Runs';
import { InputsPanel } from '../components/payroll/Inputs';
import { RevisionsPanel } from '../components/payroll/Revisions';
import { SetupPanel } from '../components/payroll/Setup';
import { HoldStopPanel } from '../components/payroll/HoldStop';
import { SchedulesPanel } from '../components/payroll/Schedules';
import { ChallansPanel } from '../components/payroll/Challans';
import { moduleRoles } from '../utils/access';

// HR and Finance share full payroll access: both can prepare (maker) and approve/lock (checker).
const MAKER = moduleRoles('payroll', ['HR', 'FINANCE'], 'write');
// approving is never granted by a role setting, only taken away
const CHECKER = moduleRoles('payroll', ['HR', 'FINANCE'], 'write', false);
const READ_ALL = moduleRoles('payroll', ['HR', 'FINANCE', 'AUDITORS']);

type Area = 'manage' | 'mine';
export type Tab = 'payslips' | 'run' | 'inputs' | 'schedules' | 'hold' | 'revisions' | 'challans' | 'setup';

const SUBTITLE = {
  full: 'Prepare, approve and release the monthly payroll.',
  ACCOUNTS: 'Payroll totals by department.',
  AUDITORS: 'Read-only view of payroll.',
  mine: 'Your monthly payslips. Download one month, or a whole quarter or year.',
};

export const PayrollPage: React.FC = () => {
  const { user } = useAuth();
  const role = user?.role || '';
  const hasEmployee = !!(user?.employee || user?.employeeId);
  const isMaker = MAKER.includes(role);
  const isChecker = CHECKER.includes(role);
  const readAll = READ_ALL.includes(role);
  const isAccounts = role === 'ACCOUNTS';
  const canManage = readAll || isAccounts;

  const [picked, setArea] = useState<Area>('manage');
  const area: Area = picked === 'manage' ? (canManage ? 'manage' : 'mine') : hasEmployee ? 'mine' : 'manage';
  const tabs = useMemo<{ id: Tab; label: string }[]>(() => {
    if (area === 'mine') {
      return hasEmployee ? [{ id: 'payslips', label: 'Payslips' }] : [];
    }
    if (!canManage) return [];
    return [
      { id: 'run', label: 'Payroll runs' },
      ...(readAll ? [
        { id: 'inputs', label: 'Pay inputs' }, { id: 'schedules', label: 'Scheduled deductions' }, { id: 'hold', label: 'Hold or stop salary' }, { id: 'revisions', label: 'Salary revisions' },
        { id: 'setup', label: 'Structures and settings' },
      ] as { id: Tab; label: string }[] : []),
      { id: 'challans', label: 'Challan payments (Form 138)' },
    ];
  }, [area, hasEmployee, canManage, readAll]);
  const [month, setMonth] = useState(thisMonth()); // shared, so every tab stays on the same month
  const [pickedTab, setTab] = useState<Tab | null>(null);
  const tab = tabs.find((t) => t.id === pickedTab)?.id || tabs[0]?.id;

  const [employees, setEmployees] = useState<Employee[]>([]);
  useEffect(() => {
    if (readAll) employeeService.getEmployees().then((r) => setEmployees(r.employees || [])).catch(() => setEmployees([]));
  }, [readAll]);

  if (!tab) return <Panel><Empty title="You do not have access to payroll" /></Panel>;

  const subtitle = area === 'mine' ? SUBTITLE.mine : isAccounts ? SUBTITLE.ACCOUNTS : role === 'AUDITORS' ? SUBTITLE.AUDITORS : SUBTITLE.full;
  return (
    <div className="space-y-5">
      <PageHead title={canManage ? 'Payroll' : 'My payslips'} subtitle={subtitle}>
        {canManage && hasEmployee && (
          <Segmented label="Payroll view" options={[{ id: 'manage', label: 'Manage payroll' }, { id: 'mine', label: 'My pay' }]} value={area} onChange={setArea} />
        )}
      </PageHead>
      {tabs.length > 1 && <TabBar tabs={tabs} value={tab} onChange={setTab} />}
      {tab === 'payslips' && <MyPayslips />}
      {tab === 'run' && <RunsPanel month={month} setMonth={setMonth} goTo={setTab} isMaker={isMaker} isChecker={isChecker} isAccounts={isAccounts} />}
      {tab === 'inputs' && <InputsPanel month={month} setMonth={setMonth} employees={employees} isMaker={isMaker} onNext={() => setTab('run')} />}
      {tab === 'schedules' && <SchedulesPanel employees={employees} isMaker={isMaker} />}
      {tab === 'hold' && <HoldStopPanel month={month} employees={employees} canEdit={isMaker} />}
      {tab === 'revisions' && <RevisionsPanel employees={employees} isMaker={isMaker} isChecker={isChecker} />}
      {tab === 'challans' && <ChallansPanel />}
      {tab === 'setup' && <SetupPanel isMaker={isMaker} employees={employees} />}
    </div>
  );
};

export default PayrollPage;
