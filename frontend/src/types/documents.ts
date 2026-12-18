export type DocumentCategory =
  | 'IDENTITY'
  | 'EDUCATION'
  | 'EMPLOYMENT'
  | 'CERTIFICATION'
  | 'TAX'
  | 'LEGAL'
  | 'OTHER';

export interface DocumentItem {
  _id: string;
  employeeId: string;
  employeeName: string;
  employeeCode: string;
  department: string;
  category: DocumentCategory;
  title: string;
  fileName: string;
  fileType: string;
  fileSize: string;
  fileUrl?: string;
  expiryDate?: string;
  uploadedBy: string;
  uploadedAt: string;
  status: 'PENDING' | 'VERIFIED' | 'REJECTED';
  verifiedBy?: string;
  verifiedAt?: string;
  rejectionReason?: string;
  isDeleted?: boolean;
  deletedAt?: string;
  deletedBy?: string;
  /** Set on a rejected document once the employee re-uploaded it: the new document's id */
  replacedById?: string;
  replacedAt?: string;
  /** Set on a re-uploaded document: the rejected one it replaces, and why that was sent back */
  replacesId?: string;
  previousRejectionReason?: string;
  /** Professional certification details (category CERTIFICATION) */
  certification?: CertificationDetails;
  certificationState?: 'VALID' | 'EXPIRING' | 'EXPIRED' | null;
}

export interface CertificationDetails {
  name: string;
  issuer: string;
  credentialId?: string | null;
  credentialUrl?: string | null;
  issueDate?: string | null;
  expiryDate?: string | null;
  noExpiry?: boolean;
}
