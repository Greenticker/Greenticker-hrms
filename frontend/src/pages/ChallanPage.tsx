import React from 'react';
import { useAuth } from '../context/AuthContext';
import { PageHead, Panel, Empty } from '../components/payroll/ui';
import { ChallansPanel } from '../components/payroll/Challans';
import { moduleRoles } from '../utils/access';

// Same people as the payroll figures it is built from (the backend checks this too)
const VIEWERS = moduleRoles('payroll', ['HR', 'FINANCE', 'AUDITORS', 'ACCOUNTS']);

/** Payroll & Finance > Challan Payments: monthly TDS challans and the employees each one covers. */
export const ChallanPage: React.FC = () => {
  const { user } = useAuth();
  if (!VIEWERS.includes(user?.role || '')) return <Panel><Empty title="You do not have access to challan payments" /></Panel>;
  return (
    <div className="space-y-5">
      <PageHead title="Challan Payments (Form 138)" subtitle="TDS deposited each month, and which employees' tax each challan covers. Linked to the quarter's Form 24Q." />
      <ChallansPanel />
    </div>
  );
};

export default ChallanPage;
