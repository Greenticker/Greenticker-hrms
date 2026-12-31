import { request, API_BASE, getAuthToken, ApiError, api } from './api';
import type { FilingStatus, Form16Data, TdsStatement } from '../types/modules';
import type { StatutorySheet } from '../utils/statutoryExcel';

export interface PayLine {
  code: string;
  name: string;
  amount: number;
  full?: number;
  wage?: number;
}

export interface PayslipFull {
  _id: string;
  employeeId: string;
  employeeName: string;
  employeeCode: string;
  designation?: string;
  department?: string;
  location?: string;
  joiningDate?: string;
  dob?: string;
  gender?: string;
  panNumber?: string;
  pfUan?: string;
  pfAccountNumber?: string;
  esicNumber?: string;
  bankName?: string;
  bankAccountNumber?: string;
  bankIfsc?: string;
  periodFrom?: string;
  periodTo?: string;
  onHold?: boolean;
  /** Left unpaid at release: no verified bank account. */
  unpaidReason?: 'NO_BANK_ACCOUNT';
  month: string;
  monthName: string;
  structure?: string;
  annualCtc?: number;
  daysInMonth?: number;
  employedDays?: number;
  workedDays: number;
  lopDays: number;
  earnings?: PayLine[];
  deductions?: PayLine[];
  employerContributions?: PayLine[];
  grossSalary: number;
  totalDeductions: number;
  netSalary: number;
  tds?: number;
  providentFund?: number;
  status: string;
  variancePct?: number;
  previousNet?: number;
  payDate?: string;
  // legacy fields on older payslips
  basicSalary?: number;
  hra?: number;
  specialAllowance?: number;
  conveyanceAllowance?: number;
  professionalTax?: number;
  otherDeductions?: number;
}

export interface PayrollException {
  employeeId: string;
  employeeName: string;
  type: string;
  blocking: boolean;
  message: string;
}

export interface PayrollRun {
  _id: string;
  monthName?: string;
  status: 'NONE' | 'PENDING_APPROVAL' | 'APPROVED' | 'PAID' | 'REJECTED' | 'REOPENED';
  totals?: Record<string, number>;
  preparedBy?: string;
  approvedBy?: string;
  releasedBy?: string;
  rejectionComment?: string;
  paymentReference?: string;
  locked?: boolean;
  unlockRequest?: { reason: string; by: string; at: string } | null;
  conflicts?: string[];
  /** Employees stopped or resumed after the month was prepared: it has to be prepared again. */
  stopChanges?: string[];
  heldCount?: number;
  heldNet?: number;
  canApprove?: boolean;
  history?: { action: string; by: string; at: string; comment?: string; reason?: string }[];
}

/** A pay input repeated every month from startMonth till endMonth (null: until stopped). Single months can be overridden or skipped. */
export interface PaySchedule {
  _id: string;
  employeeId: string;
  employeeName: string;
  employeeCode?: string;
  kind: string;
  kindLabel: string;
  earning: boolean;
  label: string;
  notes?: string;
  amount: number;
  startMonth: string;
  endMonth: string | null;
  lastMonth: string | null;
  stoppedFrom?: string;
  stopReason?: string;
  overrides: Record<string, { amount?: number; skip?: boolean; note?: string | null; by?: string; at?: string }>;
  status: 'ACTIVE' | 'STOPPED' | 'COMPLETED';
  createdBy?: string;
  createdAt?: string;
  progress: { monthsPaid: number; amountPaid: number; monthsPlanned: number | null; amountPlanned: number | null; nextMonth: string | null; nextAmount: number | null };
}
export interface ScheduleMonth { month: string; amount: number | null; planned: number; override?: PaySchedule['overrides'][string]; locked: boolean; paid: boolean; paidAmount?: number }
export interface ScheduleKind { kind: string; label: string; earning: boolean; zeroAllowed: boolean }
export interface ScheduleInput { employeeId?: string; kind?: string; amount: number; startMonth: string; endMonth: string | null; label?: string; notes?: string }

/** HOLD: payslip prepared, payment kept back. STOP: left out of the payroll. */
export interface SalaryControl {
  _id: string;
  employeeId: string;
  employeeName: string;
  employeeCode?: string;
  department?: string;
  type: 'HOLD' | 'STOP';
  fromMonth: string;
  toMonth?: string | null;
  reason: string;
  status: 'ACTIVE' | 'RELEASED' | 'CANCELLED';
  active: boolean;
  createdBy: string;
  createdAt: string;
  endedBy?: string;
  endedAt?: string;
  paidAmount?: number;
  paymentReference?: string | null;
  held: { month: string; monthName: string; net: number; payOnRelease: boolean }[];
}

export interface SalaryRevision {
  _id: string;
  employeeId: string;
  employeeName: string;
  employeeCode?: string;
  effectiveFrom: string;
  oldSalary: number;
  newSalary: number;
  status: string;
  reason?: string;
  source?: string;
  proposedBy?: string;
  approvedBy?: string;
  canDecide?: boolean;
}

export interface StructureComponent {
  code: string;
  name: string;
  basis: 'PCT_CTC' | 'PCT_BASIC' | 'FIXED' | 'BALANCE';
  value: number;
}

export interface SalaryStructureDef {
  _id: string;
  name: string;
  components: StructureComponent[];
  grades: string[];
  employerPfInCtc: boolean;
  active: boolean;
}

export interface RegimeTax {
  /** Total minus the exact figure: rounding to the nearest 10 */
  roundOff?: number;
  standardDeduction: number;
  lines: { label: string; amount: number }[];
  taxable: number;
  tax: number;
  rebate: number;
  surcharge: number;
  cess: number;
  total: number;
}
export interface RegimeComparison { fy: string; gross: number; chosen: 'OLD' | 'NEW'; regimes: Record<'OLD' | 'NEW', RegimeTax> }

export interface DeclarationView {
  employeeId: string;
  employeeName?: string;
  fy: string;
  regime: 'OLD' | 'NEW';
  cityType: 'METRO' | 'NON_METRO';
  landlordName?: string;
  landlordPan?: string;
  /** Employee PF for a full year; it is added to 80C automatically. */
  yearlyPf: number;
  /** Filled in from the earlier Tax & Ledger form and not saved yet. */
  carriedOver?: boolean;
  sections: {
    section: string;
    label: string;
    /** Yearly limit in each regime the section counts in; null = no limit. */
    caps: Partial<Record<'OLD' | 'NEW', number | null>>;
    applies: boolean;
    declared: number;
    proofs: { _id: string; amount: number; fileName: string; status: string; verifiedAmount?: number; comment?: string }[];
  }[];
  declarationOpen: boolean;
  proofOpen: boolean;
  windows: { declaration: { open: boolean; until: string | null }; proof: { open: boolean; until: string | null } };
}

const send = <T>(path: string, method: string, body?: unknown) =>
  request<T>(path, { method, body: body === undefined ? undefined : JSON.stringify(body) });

export async function downloadFile(path: string, fallbackName: string): Promise<void> {
  const token = getAuthToken();
  const res = await fetch(`${API_BASE}${path}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new ApiError(data.error || 'Download failed.', res.status, data);
  }
  const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') || '')?.[1] || fallbackName;
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

type TaxDeductionRow = { section: string; label: string; declared: number; deductible: number; detail?: string };

/** GET /payroll/income-tax-preview/:id - one employee's income tax working for a financial year. */
export interface IncomeTaxPreview {
  employee: { _id: string; name: string; employeeCode: string; pan: string; age: number | null; ageCategory: string };
  fy: string;
  regime: 'OLD' | 'NEW';
  months: { month: string; label: string; source: 'CURRENT' | 'PROJECTED' }[];
  previousEmployerGross: number;
  components: { code: string; name: string; values: Record<string, number>; notes?: Record<string, string>; total: number }[];
  totalEarnings: { total: number; values: Record<string, number> };
  salaries: { received: number; employerContributionAboveCap: number; retirementContributions: number; cap: number; total: number };
  exemptions: { section: string; label: string; amount: number; detail?: string }[];
  exemptionsTotal: number;
  section19: { section: string; label: string; amount: number; details?: { label: string; amount: number }[] }[];
  section19Total: number;
  taxableSalaries: number;
  otherHeads: { label: string; amount: number }[];
  grossAllHeads: number;
  deductions80C: { rows: TaxDeductionRow[]; total: number; limit: number; allowed: boolean };
  otherDeductions: { rows: TaxDeductionRow[]; total: number };
  totalTaxable: number;
  netTaxable: number;
  slabHeading: string;
  tax: {
    slabs: { label: string; amount: number }[]; grossTax: number; rebate: number; taxAfterRebate: number;
    surchargeRate: number; surchargeLabel: string; surcharge: number; marginalRelief: number;
    cess: number; cessLabel: string; surchargeAndCess: number; total: number; rounded: number;
  };
  cumulative: {
    paidThisEmployer: number; previousEmployerTds: number; paid: number; remaining: number; excess: number;
    monthsLeft: number; byMonth: { label: string; amount: number }[];
  };
}

export interface MonthlyChallan {
  _id: string; month: string; fy: string; quarter: string; dueDate: string; lateByDays: number;
  challanSerialNo: string; bsrCode: string; bankName: string; voucherDate: string; paymentDate: string; deductionDate: string;
  minorHead: string; minorHeadLabel: string; chequeDdNumber: string | null; ackNumber: string | null;
  paymentMode: string; bankReference: string | null; cin: string;
  majorHead: string; majorHeadLabel: string; sectionCode: string; section: string; sectionLabel: string; tenderDate: string | null; penalty: number;
  receipt: { fileName: string; size: number; uploadedAt: string; uploadedBy: string } | null;
  tds: number; surcharge: number; educationCess: number; interest: number; others: number; lateFee: number; totalAmount: number;
  allocated: string[]; allocatedCount: number; allocatedTax: number; challanTax: number; inForm24Q?: boolean;
  recordedBy?: string; recordedAt?: string; updatedBy?: string; updatedAt?: string;
}
export type ChallanStatus = 'DEPOSITED' | 'DEPOSITED_LATE' | 'PART_ALLOCATED' | 'NO_PAYROLL' | 'NO_TDS' | 'DUE' | 'OVERDUE';
export interface ChallanMonth {
  month: string; quarter: string; dueDate: string; employees: number; tdsDeducted: number; tdsAllocated: number; notAllocated: number;
  status: ChallanStatus; challans: MonthlyChallan[];
}
export interface ChallanEmployee {
  employeeId: string; employeeName: string; employeeCode: string; panNumber: string;
  months: Record<string, { deducted: number; deposited: number; challan: string | null }>;
  tdsDeducted: number; tdsDeposited: number; pending: number;
}
export interface ChallanTreeMonth { month: string; quarter: string; status: ChallanStatus; tdsDeducted: number; tdsAllocated: number; challans: { _id: string; challanSerialNo: string; totalAmount: number }[] }
export interface ChallanView {
  fy: string; quarter: string; month: string; years: string[];
  quarters: { id: string; label: string; months: string[] }[];
  tree: ChallanTreeMonth[];
  months: ChallanMonth[]; employees: ChallanEmployee[]; canEdit: boolean; minorHeads: { id: string; label: string }[]; paymentModes: string[];
  majorHeads: { id: string; label: string }[];
  sectionCodes: { id: string; section: string; label: string; fromFy?: number | null; toFy?: number | null }[];
  deductor: { name: string; address: string; pan: string; tan: string; logoUrl: string };
  totals: {
    tdsDeducted: number; tdsDeposited: number; challanTax: number; surcharge: number; educationCess: number; interest: number; penalty: number; others: number;
    lateFee: number; totalPaid: number; challans: number; pendingMonths: number; pending: number;
  };
}
export interface ChallanRow {
  key: string; employeeId: string; employeeName: string; employeeCode: string; panNumber: string; type: string; tds: number; taxable: number;
  allocatedTo: { _id: string; challanSerialNo: string } | null;
}
export interface ChallanDetail {
  challan: MonthlyChallan; rows: ChallanRow[]; canEdit: boolean;
  deductor: { name: string; address: string; pan: string; tan: string; logoUrl: string };
}
export interface ChallanInput {
  month: string; challanSerialNo: string; totalAmount: string; voucherDate: string; bsrCode: string; bankName: string;
  tds: string; surcharge: string; educationCess: string; interest: string; others: string; chequeDdNumber: string;
  paymentDate: string; deductionDate: string; ackNumber: string; minorHead: string; lateFee: string;
  paymentMode: string; bankReference: string; majorHead: string; sectionCode: string; tenderDate: string; penalty: string;
}

export const payrollService = {
  myPayslips: () => request<{ payslips: PayslipFull[] }>('/payroll/payslips'),
  payslipsFor: (month: string) => request<{ payslips: PayslipFull[] }>(`/payroll/payslips?month=${month}`),
  payslip: (id: string) => request<{ payslip: PayslipFull; pdfPassword?: string; pdfPasswordHint: string; payslipTemplate?: 'CLASSIC' | 'DETAILED' }>(`/payroll/payslips/${id}`),

  runs: () => request<{ runs: PayrollRun[] }>('/payroll/runs'),
  preview: (month: string) =>
    send<{ rows: PayslipFull[]; exceptions: PayrollException[]; totals: Record<string, number>; run: PayrollRun; locked: boolean }>('/payroll/preview', 'POST', { month }),
  prepare: (month: string) => send<{ message: string; exceptions: PayrollException[] }>('/payroll/run', 'POST', { month }),
  approve: (month: string) => send<{ message: string }>('/payroll/approve', 'POST', { month }),
  reject: (month: string, comment: string) => send('/payroll/reject', 'POST', { month, comment }),
  requestUnlock: (month: string, reason: string) => send('/payroll/unlock-request', 'POST', { month, reason }),
  approveUnlock: (month: string) => send(`/payroll/unlock/${month}/approve`, 'POST', {}),
  release: (month: string, reference: string) => send<{ message: string }>('/payroll/release', 'POST', { month, reference }),
  payUnpaid: (slipId: string, reference: string) => send<{ message: string }>(`/payroll/payslips/${slipId}/pay`, 'POST', { reference }),
  register: (month: string) => request<any>(`/payroll/register?month=${month}`),
  bankAdvice: (month: string) => downloadFile(`/payroll/bank-advice?month=${month}`, `salary_bank_advice_${month}.csv`),
  statutorySheet: <T>(kind: 'pf' | 'esic', month: string) => request<StatutorySheet<T>>(`/payroll/statutory-sheet/${kind}?month=${month}`),
  statutoryFile: (kind: string, month: string) => downloadFile(`/payroll/statutory/${kind}?month=${month}`, `${kind}_${month}`),

  inputs: (month: string) => request<{ inputs: any[]; locked: boolean; manualKinds: string[]; kinds: Record<string, { label: string; earning: boolean }>; categories: { id: string; label: string; kinds: string[] }[] }>(`/payroll/inputs?month=${month}`),
  addInput: (data: { employeeId: string; month: string; kind: string; amount: number; label?: string }) => send('/payroll/inputs', 'POST', data),
  removeInput: (id: string) => send(`/payroll/inputs/${id}`, 'DELETE'),

  schedules: () => request<{ schedules: PaySchedule[]; kinds: ScheduleKind[]; maxMonths: number }>('/payroll/schedules'),
  schedule: (id: string) => request<{ schedule: PaySchedule; months: ScheduleMonth[]; openEnded: boolean }>(`/payroll/schedules/${id}`),
  addSchedule: (data: ScheduleInput) => send<{ schedule: PaySchedule }>('/payroll/schedules', 'POST', data),
  updateSchedule: (id: string, data: ScheduleInput) => send<{ schedule: PaySchedule }>(`/payroll/schedules/${id}`, 'PUT', data),
  overrideScheduleMonth: (id: string, month: string, data: { amount?: number; skip?: boolean; note?: string }) =>
    send<{ schedule: PaySchedule }>(`/payroll/schedules/${id}/months/${month}`, 'PUT', data),
  resetScheduleMonth: (id: string, month: string) => send<{ schedule: PaySchedule }>(`/payroll/schedules/${id}/months/${month}`, 'DELETE'),
  stopSchedule: (id: string, fromMonth: string, reason: string) => send<{ schedule: PaySchedule }>(`/payroll/schedules/${id}/stop`, 'POST', { fromMonth, reason }),
  deleteSchedule: (id: string) => send(`/payroll/schedules/${id}`, 'DELETE'),

  challans: (fy: string, quarter: string, month: string) =>
    request<ChallanView>(`/payroll/challans?fy=${encodeURIComponent(fy)}&quarter=${quarter}&month=${month}`),
  monthlyChallan: (id: string) => request<ChallanDetail>(`/payroll/challans/${id}`),
  recordMonthlyChallan: (data: ChallanInput) => send<ChallanDetail>('/payroll/challans', 'POST', data),
  editMonthlyChallan: (id: string, data: ChallanInput) => send<ChallanDetail>(`/payroll/challans/${id}`, 'PUT', data),
  deleteMonthlyChallan: (id: string) => send(`/payroll/challans/${id}`, 'DELETE'),
  attachChallanReceipt: (id: string, file: File) => {
    const fd = new FormData();
    fd.append('file', file);
    return api.upload<ChallanDetail>(`/payroll/challans/${id}/receipt`, fd);
  },
  downloadChallanReceipt: (id: string, name: string) => downloadFile(`/payroll/challans/${id}/receipt`, name),
  removeChallanReceipt: (id: string) => send<ChallanDetail>(`/payroll/challans/${id}/receipt`, 'DELETE'),
  allocateChallan: (id: string, keys: string[], on: boolean) => send<ChallanDetail>(`/payroll/challans/${id}/${on ? 'allocate' : 'unallocate'}`, 'POST', { keys }),

  salaryControls: () => request<{ controls: SalaryControl[] }>('/payroll/salary-controls'),
  addSalaryControl: (data: { employeeId: string; type: SalaryControl['type']; fromMonth: string; toMonth: string; reason: string }) =>
    send<{ control: SalaryControl }>('/payroll/salary-controls', 'POST', data),
  releaseHold: (id: string, reference: string) => send<{ control: SalaryControl }>(`/payroll/salary-controls/${id}/release`, 'POST', { reference }),
  resumeSalary: (id: string, fromMonth: string) => send<{ control: SalaryControl }>(`/payroll/salary-controls/${id}/resume`, 'POST', { fromMonth }),

  revisions: (status?: string) => request<{ revisions: SalaryRevision[] }>(`/payroll/salary-revisions${status ? `?status=${status}` : ''}`),
  proposeRevision: (data: { employeeId: string; newAnnualSalary: number; effectiveFrom: string; reason: string }) =>
    send('/payroll/salary-revisions', 'POST', data),
  decideRevision: (employeeId: string, id: string, decision: 'APPROVED' | 'REJECTED', comment?: string) =>
    send(`/payroll/salary-revisions/${employeeId}/${id}/decide`, 'POST', { decision, comment }),

  settings: () => request<{ settings: any; defaults: any }>('/payroll/settings'),
  saveSettings: (data: any) => send('/payroll/settings', 'PUT', data),
  structures: () => request<{ structures: SalaryStructureDef[]; catalog?: { earnings: { code: string; name: string }[]; deductions: { code: string; name: string; statutory?: boolean }[] } }>('/payroll/structures'),
  incomeTaxPreview: (employeeId: string, fy?: string) =>
    request<IncomeTaxPreview>(`/payroll/income-tax-preview/${employeeId}${fy ? `?fy=${encodeURIComponent(fy)}` : ''}`),
  saveStructure: (data: Partial<SalaryStructureDef>, id?: string) =>
    send<{ structure: SalaryStructureDef }>(id ? `/payroll/structures/${id}` : '/payroll/structures', id ? 'PUT' : 'POST', data),
  assignStructure: (id: string, data: { employeeIds?: string[]; grades?: string[] }) => send(`/payroll/structures/${id}/assign`, 'PUT', data),
  previewStructure: (ctc: number, structureId?: string) =>
    request<{ payslip: PayslipFull }>(`/payroll/structures/preview?ctc=${ctc}${structureId ? `&structureId=${structureId}` : ''}`),

  form16: (fy?: string, employeeId?: string) =>
    request<Form16Data>(`/payroll/form16?${fy ? `fy=${fy}&` : ''}${employeeId ? `employeeId=${employeeId}` : ''}`),

  tdsStatement: (fy: string, quarter: string) => request<{ statement: TdsStatement }>(`/tax/form24q?fy=${fy}&quarter=${quarter}`),
  setTdsStatus: (data: { fy: string; quarter: string; status: FilingStatus; acknowledgementNumber?: string }) =>
    send<{ statement: TdsStatement }>('/tax/form24q/status', 'PUT', data),

  myDeclaration: () => request<{ declaration: DeclarationView }>('/tax/declarations/me'),
  compareRegimes: () => request<RegimeComparison>('/tax/declarations/me/comparison'),
  saveDeclaration: (data: { regime: string; items: Record<string, number>; cityType: string; landlordName?: string; landlordPan?: string }) =>
    send<{ declaration: DeclarationView }>('/tax/declarations/me', 'PUT', data),
  uploadProof: (section: string, amount: number, file: File) => {
    const fd = new FormData();
    fd.append('section', section);
    fd.append('amount', String(amount));
    fd.append('file', file);
    return api.upload<{ declaration: DeclarationView }>('/tax/declarations/me/proofs', fd);
  },
  allDeclarations: () => request<{ declarations: DeclarationView[] }>('/tax/declarations'),
  verifyProof: (employeeId: string, proofId: string, decision: 'VERIFIED' | 'REJECTED', verifiedAmount?: number, comment?: string) =>
    send(`/tax/declarations/${employeeId}/proofs/${proofId}/verify`, 'POST', { decision, verifiedAmount, comment }),
  proofFile: (employeeId: string, proofId: string) => downloadFile(`/tax/declarations/${employeeId}/proofs/${proofId}/file`, 'proof'),
  setWindows: (data: any) => send('/tax/windows', 'PUT', data),
};
