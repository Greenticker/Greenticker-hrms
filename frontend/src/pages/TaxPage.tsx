import React, { useEffect, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { employeeService } from '../services/employeeService';
import { Employee } from '../types/employee';
import { Empty, PageHead, Panel, Segmented, TabBar } from '../components/payroll/ui';
import { MyDeclaration } from '../components/payroll/Declaration';
import { DeclarationsPanel } from '../components/payroll/StaffTax';
import { ItPreviewPanel } from '../components/payroll/IncomeTaxPreview';
import { TaxCalculator } from '../components/payroll/TaxCalculator';
import { Form16Tab, Form27ATab } from '../components/payroll/TaxForms';
import { moduleRoles } from '../utils/access';
import { useStickyState } from '../utils/useStickyState';

// Same access as payroll: these roles see everyone's figures. Finance records challans and filings.
const READ_ALL = moduleRoles('payroll', ['HR', 'FINANCE', 'AUDITORS']);
const VERIFIERS = moduleRoles('payroll', ['HR', 'FINANCE'], 'write');
const CHALLAN_ROLES = moduleRoles('payroll', ['FINANCE'], 'write');
const NO_MY_TAX = ['HR'];

type Area = 'staff' | 'mine';
type Tab = 'declaration' | 'myform16' | 'proofs' | 'preview' | 'form16' | 'form27a' | 'calculator';

const CALCULATOR = { id: 'calculator' as const, label: 'Tax calculator' };
const STAFF_TABS: { id: Tab; label: string }[] = [
  { id: 'proofs', label: 'Tax proofs' }, { id: 'preview', label: 'Income tax preview' }, { id: 'form16', label: 'Form 16' },
  { id: 'form27a', label: 'Form 27A and 24Q filing' }, CALCULATOR,
];
const MY_TABS: { id: Tab; label: string }[] = [{ id: 'declaration', label: 'Tax declaration' }, { id: 'myform16', label: 'Form 16' }];

/** Everything about income tax. Payroll only shows the TDS it deducts. */
export const TaxPage: React.FC = () => {
  const { user } = useAuth();
  const role = user?.role || '';
  const readAll = READ_ALL.includes(role);
  const hasEmployee = !!(user?.employee || user?.employeeId);
  // HR manages everyone's tax and gets no "My tax" view of its own
  const hasMyTax = hasEmployee && !NO_MY_TAX.includes(role);
  const [picked, setArea] = useStickyState<Area>('tax.area', 'staff');
  const area: Area = readAll && (picked === 'staff' || !hasMyTax) ? 'staff' : 'mine';
  const tabs = area === 'staff' ? STAFF_TABS : [...(hasMyTax ? MY_TABS : []), ...(readAll ? [] : [CALCULATOR])];
  const [pickedTab, setTab] = useStickyState<Tab | null>('tax.tab', null);
  const tab = tabs.find((t) => t.id === pickedTab)?.id || tabs[0]?.id;

  const [employees, setEmployees] = useState<Employee[]>([]);
  useEffect(() => {
    if (readAll) employeeService.getEmployees().then((r) => setEmployees(r.employees || [])).catch(() => setEmployees([]));
  }, [readAll]);

  if (!tab) return <Panel><Empty title="There is nothing here for your role" /></Panel>;
  return (
    <div className="space-y-5">
      <PageHead title="Tax" subtitle={area === 'staff' ? 'Verify proofs, check yearly tax, and print Form 16 and Form 27A.' : hasMyTax ? 'Choose your regime, declare investments and print your Form 16.' : 'Work out income tax in both regimes.'}>
        {readAll && hasMyTax && (
          <Segmented label="Tax view" options={[{ id: 'staff', label: 'Manage tax' }, { id: 'mine', label: 'My tax' }]} value={area} onChange={setArea} />
        )}
      </PageHead>
      {tabs.length > 1 && <TabBar tabs={tabs} value={tab} onChange={setTab} />}
      {tab === 'declaration' && <MyDeclaration />}
      {tab === 'myform16' && <Form16Tab key="mine" readAll={false} hasEmployee />}
      {tab === 'proofs' && <DeclarationsPanel canVerify={VERIFIERS.includes(role)} />}
      {tab === 'preview' && <ItPreviewPanel employees={employees} />}
      {tab === 'form16' && <Form16Tab key="staff" readAll hasEmployee={false} />}
      {tab === 'form27a' && <Form27ATab canEdit={CHALLAN_ROLES.includes(role)} />}
      {tab === 'calculator' && <TaxCalculator />}
    </div>
  );
};
