import { request, api } from './api';
import { Employee, Department, Subdepartment, Designation, Location, OrgTreeNode, DirectoryEntry, Grade, GradeInput, PeersResponse } from '../types/employee';
import { InviteInfo } from '../types/onboardingQueue';

export interface EmployeesResponse {
  total: number;
  employees: Employee[];
  userRole: string;
  /** ALL (whole master), TEAM (a manager's reportees) or SELF */
  scope?: 'ALL' | 'TEAM' | 'SELF';
}

export interface EmployeeDetailResponse {
  employee: Employee;
  accessLevel: 'SELF' | 'ALL' | 'TEAM' | 'PEER';
  canEdit?: boolean;
  canEditMaster?: boolean;
  canEditSalary?: boolean;
  canRequestBankChange?: boolean;
  canReviewBankChange?: boolean;
  canReviewPersonalChange?: boolean;
}

export const employeeService = {
  async getEmployees(params?: { search?: string; department?: string; status?: string }): Promise<EmployeesResponse> {
    const query = new URLSearchParams();
    if (params?.search) query.append('search', params.search);
    if (params?.department && params.department !== 'ALL') query.append('department', params.department);
    if (params?.status && params.status !== 'ALL') query.append('status', params.status);

    const queryString = query.toString() ? `?${query.toString()}` : '';
    return request<EmployeesResponse>(`/employees${queryString}`);
  },

  async getEmployeeById(id: string): Promise<EmployeeDetailResponse> {
    return request<EmployeeDetailResponse>(`/employees/${id}`);
  },

  /** Company directory: public contact details of every colleague. */
  /** Managers only: the other managers on their level. */
  async getPeers(search?: string): Promise<PeersResponse> {
    return request<PeersResponse>(`/employees/peers${search ? `?search=${encodeURIComponent(search)}` : ''}`);
  },

  async getDirectory(params?: { search?: string; department?: string }): Promise<{ total: number; employees: DirectoryEntry[] }> {
    const query = new URLSearchParams();
    if (params?.search) query.append('search', params.search);
    if (params?.department && params.department !== 'ALL') query.append('department', params.department);
    const qs = query.toString() ? `?${query.toString()}` : '';
    return request<{ total: number; employees: DirectoryEntry[] }>(`/employees/directory${qs}`);
  },

  /** Ask for a new salary bank account; HR must verify it before payroll uses it. */
  async requestBankChange(
    id: string,
    data: { bankName: string; accountHolder: string; accountNumber: string; confirmAccountNumber: string; ifsc: string; branch?: string; reason?: string }
  ): Promise<{ success: boolean; message: string; employee: Employee }> {
    return request(`/employees/${id}/bank-change`, { method: 'POST', body: JSON.stringify(data) });
  },

  async reviewBankChange(id: string, decision: 'APPROVED' | 'REJECTED', comment?: string): Promise<{ success: boolean; employee: Employee }> {
    return request(`/employees/${id}/bank-change/review`, { method: 'POST', body: JSON.stringify({ decision, comment }) });
  },

  async getGrades(): Promise<{ grades: Grade[]; tracks?: string[] }> {
    return request<{ grades: Grade[]; tracks?: string[] }>('/grades');
  },

  async createGrade(data: GradeInput): Promise<{ success: boolean; grade: Grade }> {
    return request<{ success: boolean; grade: Grade }>('/grades', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  async updateGrade(id: string, data: GradeInput): Promise<{ success: boolean; grade: Grade }> {
    return request<{ success: boolean; grade: Grade }>(`/grades/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
  },

  async deleteGrade(id: string): Promise<{ success: boolean }> {
    return request<{ success: boolean }>(`/grades/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },

  async createEmployee(data: Partial<Employee> & { panNumber?: string; aadhaarNumber?: string }): Promise<{ success: boolean; employee: Employee; invite: InviteInfo }> {
    return request<{ success: boolean; employee: Employee; invite: InviteInfo }>('/employees', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  async updateEmployee(
    id: string,
    data: Partial<Employee> & { panNumber?: string; aadhaarNumber?: string }
  ): Promise<{ success: boolean; employee: Employee }> {
    return request<{ success: boolean; employee: Employee }>(`/employees/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
  },

  async setEmployeeStatus(id: string, status: string, isActive?: boolean): Promise<{ success: boolean; employee: Employee }> {
    return request<{ success: boolean; employee: Employee }>(`/employees/${id}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status, isActive }),
    });
  },

  async updateProbation(id: string, data: { probationMonths?: number; probationEndDate?: string; status?: string }): Promise<{ success: boolean; employee: Employee }> {
    return request<{ success: boolean; employee: Employee }>(`/employees/${id}/probation`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
  },

  async getDepartments(): Promise<{ departments: Department[] }> {
    return request<{ departments: Department[] }>('/departments');
  },

  async createDepartment(data: { name: string; code: string; description?: string; headEmployeeId?: string }): Promise<{ success: boolean; department: Department }> {
    return request<{ success: boolean; department: Department }>('/departments', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  async getSubdepartments(): Promise<{ subdepartments: Subdepartment[] }> {
    return request<{ subdepartments: Subdepartment[] }>('/subdepartments');
  },

  async createSubdepartment(data: {
    name: string;
    departmentName: string;
    code?: string;
    description?: string;
  }): Promise<{ success: boolean; subdepartment: Subdepartment }> {
    return request<{ success: boolean; subdepartment: Subdepartment }>('/subdepartments', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  async getDesignations(): Promise<{ designations: Designation[] }> {
    return request<{ designations: Designation[] }>('/designations');
  },

  async createDesignation(data: { title: string; code?: string; level?: string; department?: string; subdepartment?: string; description?: string }): Promise<{ success: boolean; designation: Designation }> {
    return request<{ success: boolean; designation: Designation }>('/designations', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  async endDesignation(id: string, endReason?: string): Promise<{ success: boolean; designation: Designation; message: string }> {
    return request<{ success: boolean; designation: Designation; message: string }>(`/designations/${id}/end`, {
      method: 'POST',
      body: JSON.stringify({ endReason }),
    });
  },

  async getLocations(): Promise<{ locations: Location[] }> {
    return request<{ locations: Location[] }>('/locations');
  },

  async createLocation(data: Partial<Location>): Promise<{ location: Location }> {
    return request<{ location: Location }>('/locations', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  async getHierarchy(): Promise<{ hierarchy: OrgTreeNode | null; unassigned?: OrgTreeNode[] }> {
    return request<{ hierarchy: OrgTreeNode | null; unassigned?: OrgTreeNode[] }>('/organization/hierarchy');
  },
};