export type AttendanceStatus =
  | 'PRESENT'
  | 'LATE'
  | 'HALF_DAY'
  | 'ABSENT'
  | 'ON_LEAVE'
  | 'WORK_FROM_HOME';

export interface AttendanceRecord {
  _id: string;
  employeeId: string;
  employeeName: string;
  employeeCode: string;
  department: string;
  date: string;
  shiftName: string;
  shiftExpectedHours: number;
  checkInTime?: string;
  checkOutTime?: string;
  totalMinutesWorked: number;
  breakMinutes: number;
  effectiveWorkingHours: number;
  overtimeMinutes: number;
  overtimeHours: number;
  isNightShift?: boolean;
  /** Extra salary days earned for this shift: 0, 0.5, 1 or 1.5 */
  extraDayCredit?: number;
  extraPayTier?: 'NONE' | 'HALF_DAY' | 'FULL_DAY' | 'ONE_AND_HALF_DAY';
  status: AttendanceStatus;
  isRegularized?: boolean;
  regularizationReason?: string;
  regularizedBy?: string;
  location?: string;
  ipAddress?: string;
  notes?: string;
}

export interface AttendanceStats {
  totalRecords: number;
  todayPresent: number;
  todayCheckedInNow: number;
  todayLate: number;
  totalOvertimeHours: number;
  totalExtraDayCredit: number;
  totalWorkedHours: number;
}

export interface ShiftUploadRow {
  /** Row number in the uploaded file, so errors point at the right row */
  row: number;
  employeeCode: string;
  employeeName: string;
  shift: string;
}

export interface ShiftUploadResult {
  summary: { totalRows: number; valid: number; updated: number; unchanged: number; failed: number; dryRun: boolean };
  results: (ShiftUploadRow & { status: 'VALID' | 'UPDATED' | 'UNCHANGED' | 'FAILED'; errors: string[] })[];
}

export interface Shift {
  _id: string;
  name: string;
  code: string;
  startTime: string;
  endTime: string;
  expectedHours: number;
  breakMinutes: number;
  gracePeriodMinutes: number;
  isNightShift: boolean;
  departments: string[];
  isActive: boolean;
  status?: 'ACTIVE' | 'PAUSED';
  pauseEffectiveDate?: string;
  pausedAt?: string;
  pausedBy?: string;
  pauseReason?: string;
  resumeEffectiveDate?: string;
  assignedEmployeeIds?: string[];
  assignedEmployees?: string[];
  /** Working employees on this shift right now (computed by the API; a shift with any cannot be paused) */
  currentEmployeeIds?: string[];
  createdAt: string;
  /** FIXED, or ROTATIONAL: cycles through rotationShiftIds every rotateEveryDays days */
  type?: 'FIXED' | 'ROTATIONAL';
  rotationShiftIds?: string[];
  rotateEveryDays?: number;
  rotationStart?: string;
}