import { APIResponse } from '@playwright/test';
import { BaseClient, Query } from './BaseClient';

const id = (v: string) => encodeURIComponent(v);
const P = 'performance';

/** /performance/* (cycles, goal sheets, appraisals, calibration, increments, 360). Endpoints only. */
export class PerformanceClient extends BaseClient {
  context(): Promise<APIResponse> { return this.get(`${P}/context`); }

  // cycles
  cycles(): Promise<APIResponse> { return this.get(`${P}/cycles`); }
  createCycle(data: Record<string, unknown>): Promise<APIResponse> { return this.post(`${P}/cycles`, data); }
  updateCycle(cycleId: string, data: Record<string, unknown>): Promise<APIResponse> { return this.put(`${P}/cycles/${id(cycleId)}`, data); }
  activateCycle(cycleId: string): Promise<APIResponse> { return this.post(`${P}/cycles/${id(cycleId)}/activate`); }
  closeCycle(cycleId: string, reason?: string): Promise<APIResponse> { return this.post(`${P}/cycles/${id(cycleId)}/close`, { reason }); }
  reopenCycle(cycleId: string, reason?: string): Promise<APIResponse> { return this.post(`${P}/cycles/${id(cycleId)}/reopen`, { reason }); }
  close360(cycleId: string): Promise<APIResponse> { return this.post(`${P}/cycles/${id(cycleId)}/360-close`); }
  release360(cycleId: string): Promise<APIResponse> { return this.post(`${P}/cycles/${id(cycleId)}/360-release`); }
  templates(): Promise<APIResponse> { return this.get(`${P}/templates`); }
  createTemplate(data: Record<string, unknown>): Promise<APIResponse> { return this.post(`${P}/templates`, data); }
  competencies(): Promise<APIResponse> { return this.get(`${P}/competencies`); }

  // goal sheets
  goalSheets(scope: 'team' | 'review' | 'all', q?: Query): Promise<APIResponse> { return this.get(`${P}/goal-sheets`, { scope, ...q }); }
  sheetFor(employeeId: string, create = false): Promise<APIResponse> { return this.get(`${P}/goal-sheets/employee/${id(employeeId)}`, { create }); }
  sheet(sheetId: string): Promise<APIResponse> { return this.get(`${P}/goal-sheets/${id(sheetId)}`); }
  saveLines(sheetId: string, lines: unknown[]): Promise<APIResponse> { return this.put(`${P}/goal-sheets/${id(sheetId)}/lines`, { lines }); }
  submitSheet(sheetId: string, comment?: string): Promise<APIResponse> { return this.post(`${P}/goal-sheets/${id(sheetId)}/submit`, { comment }); }
  approveSheet(sheetId: string, comment?: string): Promise<APIResponse> { return this.post(`${P}/goal-sheets/${id(sheetId)}/approve`, { comment }); }
  sendBackSheet(sheetId: string, comment?: string): Promise<APIResponse> { return this.post(`${P}/goal-sheets/${id(sheetId)}/send-back`, { comment }); }
  reopenSheet(sheetId: string, data: Record<string, unknown>): Promise<APIResponse> { return this.post(`${P}/goal-sheets/${id(sheetId)}/reopen`, data); }
  recordActuals(sheetId: string, actuals: Record<string, number>, reason?: string): Promise<APIResponse> {
    return this.put(`${P}/goal-sheets/${id(sheetId)}/actuals`, { actuals, reason });
  }

  // appraisals
  appraisalFor(employeeId: string, create = false): Promise<APIResponse> { return this.get(`${P}/appraisals/employee/${id(employeeId)}`, { create }); }
  saveSelf(apId: string, data: Record<string, unknown>): Promise<APIResponse> { return this.put(`${P}/appraisals/${id(apId)}/self`, data); }
  submitSelf(apId: string): Promise<APIResponse> { return this.post(`${P}/appraisals/${id(apId)}/self/submit`); }
  saveManager(apId: string, data: Record<string, unknown>): Promise<APIResponse> { return this.put(`${P}/appraisals/${id(apId)}/manager`, data); }
  submitManager(apId: string): Promise<APIResponse> { return this.post(`${P}/appraisals/${id(apId)}/manager/submit`); }
  sendBackAppraisal(apId: string, comment?: string): Promise<APIResponse> { return this.post(`${P}/appraisals/${id(apId)}/send-back`, { comment }); }
  reviewerApprove(apId: string, data: Record<string, unknown> = {}): Promise<APIResponse> { return this.post(`${P}/appraisals/${id(apId)}/reviewer/approve`, data); }
  calibrate(apId: string, rating: number, reason?: string): Promise<APIResponse> { return this.post(`${P}/appraisals/${id(apId)}/calibrate`, { rating, reason }); }
  reopenAppraisal(apId: string, data: Record<string, unknown>): Promise<APIResponse> { return this.post(`${P}/appraisals/${id(apId)}/reopen`, data); }
  accept(apId: string): Promise<APIResponse> { return this.post(`${P}/appraisals/${id(apId)}/accept`); }
  appeal(apId: string, reason?: string): Promise<APIResponse> { return this.post(`${P}/appraisals/${id(apId)}/appeal`, { reason }); }
  calibration(): Promise<APIResponse> { return this.get(`${P}/appraisals/calibration`); }
  lockCalibration(): Promise<APIResponse> { return this.post(`${P}/appraisals/calibration/lock`); }
  publish(): Promise<APIResponse> { return this.post(`${P}/appraisals/publish`); }
  incrementTable(): Promise<APIResponse> { return this.get(`${P}/appraisals/increment-table`); }
  payrollExport(): Promise<APIResponse> { return this.get(`${P}/appraisals/payroll-export`); }
  sendToPayroll(effectiveFrom?: string): Promise<APIResponse> { return this.post(`${P}/appraisals/payroll-sent`, { effectiveFrom }); }
  increments(status?: string): Promise<APIResponse> { return this.get(`${P}/appraisals/increments`, { status }); }
  approveIncrements(data: Record<string, unknown>): Promise<APIResponse> { return this.post(`${P}/appraisals/increments/approve`, data); }

  // 360
  feedback360(employeeId: string): Promise<APIResponse> { return this.get(`${P}/360/${id(employeeId)}`); }
  saveNominations(employeeId: string, raterIds: string[]): Promise<APIResponse> { return this.put(`${P}/360/${id(employeeId)}/nominations`, { raterIds }); }
  submitNominations(employeeId: string): Promise<APIResponse> { return this.post(`${P}/360/${id(employeeId)}/nominations/submit`); }
  approveNominations(employeeId: string, comment?: string): Promise<APIResponse> { return this.post(`${P}/360/${id(employeeId)}/nominations/approve`, { comment }); }
  myAssignments(): Promise<APIResponse> { return this.get(`${P}/360/assignments/mine`); }
  feedbackForm(assignmentId: string): Promise<APIResponse> { return this.get(`${P}/360/assignments/${id(assignmentId)}/form`); }
  giveFeedback(assignmentId: string, answers: Record<string, number>, comment = ''): Promise<APIResponse> {
    return this.post(`${P}/360/assignments/${id(assignmentId)}/submit`, { answers, comment });
  }
  report360(employeeId: string): Promise<APIResponse> { return this.get(`${P}/360/${id(employeeId)}/report`); }
}
