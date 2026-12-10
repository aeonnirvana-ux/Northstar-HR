export type EmploymentStatus = 'ACTIVE' | 'ON_NOTICE' | 'EXITED';
export type CompanyLevel = 'L1' | 'L2' | 'L3' | 'L4' | 'L5' | 'L6';
export type Gender = 'MALE' | 'FEMALE' | 'NON_BINARY' | 'PREFER_NOT_TO_SAY';
export type RbacRole = 'ADMIN' | 'HR_MANAGER' | 'TEAM_LEAD' | 'EMPLOYEE';
export type DocType =
  | 'FORM_I9'
  | 'FORM_W4'
  | 'GOVERNMENT_ID'
  | 'DIRECT_DEPOSIT_AUTH'
  | 'OFFER_LETTER'
  | 'NDA_IP_AGREEMENT'
  | 'EDUCATIONAL_CERTIFICATE';
export type VerificationStatus = 'PENDING' | 'VERIFIED' | 'REJECTED';
export type OfferStatus =
  | 'DRAFT'
  | 'SENT'
  | 'ACCEPTED'
  | 'DECLINED'
  | 'CONVERTED_TO_EMPLOYEE';
export type WorkMode = 'ONSITE' | 'REMOTE' | 'HYBRID';
export type AttendanceStatus = 'PRESENT' | 'ABSENT' | 'HALF_DAY' | 'LATE';
export type LeaveType = 'PTO' | 'SICK' | 'FLOATING' | 'PARENTAL_FMLA' | 'BEREAVEMENT' | 'JURY_DUTY';
export type LeaveStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED';
export type PayType = 'SALARIED_EXEMPT' | 'HOURLY_NON_EXEMPT';
export type PayFrequency = 'WEEKLY' | 'BIWEEKLY' | 'SEMIMONTHLY' | 'MONTHLY';
export type BankAccountType = 'CHECKING' | 'SAVINGS';
export type PaymentStatus = 'DRAFT' | 'PROCESSED' | 'PAID';
export type ApprovalStatus = 'PENDING_APPROVAL' | 'APPROVED' | 'REJECTED';
export type BankVerificationStatus =
  | 'UNVERIFIED'
  | 'MICRO_DEPOSIT_VERIFIED'
  | 'PLAID_VERIFIED'
  | 'FAILED';
export type PayoutMode = 'ACH' | 'SAME_DAY_ACH' | 'WIRE';
export type DisbursementStatus = 'PENDING' | 'PROCESSING' | 'PROCESSED' | 'REVERSED';
export type PayoutGatewayProvider = 'STRIPE_TREASURY' | 'MODERN_TREASURY' | 'SANDBOX';
export type ReimbursementCategory = 'TRAVEL' | 'EQUIPMENT' | 'MEALS' | 'LEARNING' | 'INTERNET' | 'OTHER';
export type ReimbursementStatus = 'PENDING' | 'APPROVED' | 'PAID' | 'REJECTED';
export type AssetCategory = 'LAPTOP' | 'MONITOR' | 'ID_CARD' | 'PHONE' | 'ACCESSORY';
export type AssetCondition = 'EXCELLENT' | 'GOOD' | 'FAIR' | 'NEEDS_REPAIR' | 'RETIRED';
export type AssetAllocationStatus = 'ASSIGNED' | 'AVAILABLE' | 'RETURNED' | 'MAINTENANCE';
export type LicenseStatus = 'ACTIVE' | 'REVOKED' | 'AVAILABLE';
export type ExitType = 'RESIGNATION' | 'TERMINATION' | 'RETIREMENT';

export type AuthRole = 'SUPER_ADMIN' | 'HR_MANAGER' | 'REPORTING_MANAGER' | 'EMPLOYEE';

export type NavTabId =
  | 'dashboard'
  | 'employees'
  | 'attendance'
  | 'payroll'
  | 'assets'
  | 'performance'
  | 'offboarding'
  | 'leadership'
  | 'vault'
  | 'settings';

export interface Department {
  id: number;
  code: string;
  name: string;
  costCenter: string;
}

export interface DashboardData {
  kpis: {
    totalActive: number;
    totalOnNotice: number;
    totalExited: number;
    totalRegistered: number;
    pendingDocuments: number;
    verifiedDocuments: number;
  };
  departmentDistribution: Array<{
    departmentId: number;
    code: string;
    department: string;
    total: number;
    active: number;
    onNotice: number;
    exited: number;
  }>;
  monthlyTrends: Array<{
    month: string;
    ym: string;
    hired: number;
    exited: number;
  }>;
  pendingVerifications: Array<{
    id: number;
    employeeId: number;
    employeeCode: string;
    employeeName: string;
    departmentName: string;
    docType: DocType;
    documentName: string;
    fileUrl: string;
    verificationStatus: VerificationStatus;
    remarks: string | null;
    createdAt: string;
  }>;
}

export interface EmployeeSummary {
  id: number;
  employeeCode: string;
  firstName: string;
  lastName: string;
  designation: string;
  departmentId: number;
  departmentName: string;
  companyLevel: CompanyLevel;
  employmentStatus: EmploymentStatus;
  rbacRole: RbacRole;
}

export interface EmployeeRecord extends EmployeeSummary {
  email: string;
  phone: string;
  dob: string;
  gender: Gender;
  departmentCode: string;
  reportingManagerId: number | null;
  reportingManagerName: string | null;
  dateOfJoining: string;
  pendingDocsCount: number;
  totalDocsCount: number;
}

export interface PaginatedEmployees {
  items: EmployeeRecord[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface EmployeeDocument {
  id: number;
  employeeId: number;
  docType: DocType;
  documentName: string;
  fileUrl: string;
  verificationStatus: VerificationStatus;
  verifiedBy: number | null;
  verifiedByName: string | null;
  remarks: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AttendanceLog {
  id: number;
  employeeId: number;
  employeeCode: string;
  employeeName: string;
  departmentName: string;
  attendanceDate: string;
  checkIn: string | null;
  checkOut: string | null;
  workMode: WorkMode;
  totalHours: number;
  status: AttendanceStatus;
  notes: string | null;
}

export interface LeaveBalance {
  id: number;
  employeeId: number;
  employeeCode: string;
  employeeName: string;
  departmentName: string;
  employmentStatus: EmploymentStatus;
  ptoLeave: number;
  sickLeave: number;
  floatingLeave: number;
}

export interface LeaveRequest {
  id: number;
  employeeId: number;
  employeeCode: string;
  employeeName: string;
  departmentName: string;
  leaveType: LeaveType;
  startDate: string;
  endDate: string;
  daysCount: number;
  reason: string;
  status: LeaveStatus;
  reviewedBy: number | null;
  reviewerName: string | null;
  managerRemarks: string | null;
  createdAt: string;
}

export interface SalaryStructure {
  id: number;
  employeeId: number;
  employeeCode: string;
  employeeName: string;
  departmentName: string;
  companyLevel: CompanyLevel;
  employmentStatus: EmploymentStatus;
  payType: PayType;
  payFrequency: PayFrequency;
  baseSalary: number;
  bonusStipend: number;
  otherAllowances: number;
  retirement401kDeduction: number;
  healthInsuranceDeduction: number;
  taxDeduction: number;
  netPayable: number;
  accountHolderName: string;
  bankName: string;
  accountNumberMasked: string;
  abaRoutingNumber: string;
  accountType: BankAccountType;
  ssnMasked: string;
  workState: string;
  i9Verified: boolean;
  gatewayContactId: string | null;
  gatewayFundAccountId: string | null;
  bankVerificationStatus: BankVerificationStatus;
}

export interface Payslip {
  id: number;
  employeeId: number;
  employeeCode: string;
  employeeName: string;
  departmentName: string;
  month: number;
  year: number;
  grossEarnings: number;
  totalDeductions: number;
  netPayable: number;
  paymentStatus: PaymentStatus;
  approvalStatus?: ApprovalStatus;
  approvedBy?: number | null;
  approvedAt?: string | null;
  lopDays?: number;
  reimbursementAmount?: number;
  federalTaxDeduction?: number;
  stateTaxDeduction?: number;
  socialSecurityDeduction?: number;
  medicareDeduction?: number;
  retirement401kDeduction?: number;
  healthInsuranceDeduction?: number;
  overtimeHours?: number;
  overtimePay?: number;
  workState?: string;
  paidAt: string | null;
  accountHolderName: string | null;
  bankName: string | null;
  accountNumberMasked: string | null;
  abaRoutingNumber: string | null;
  ssnMasked: string | null;
  bankVerificationStatus: BankVerificationStatus;
  payoutMode: PayoutMode;
  gatewayPayoutId: string | null;
  traceNumber: string | null;
  disbursementStatus: DisbursementStatus;
  disbursedAt: string | null;
}

export interface PayoutGatewayStatus {
  provider: PayoutGatewayProvider;
  sandboxMode: boolean;
  configuredLive: boolean;
  supportedModes: PayoutMode[];
}

export interface ReimbursementClaim {
  id: number;
  employeeId: number;
  employeeCode: string;
  employeeName: string;
  departmentName: string;
  category: ReimbursementCategory;
  amount: number;
  claimDate: string;
  description: string;
  status: ReimbursementStatus;
}

export interface CompanyAsset {
  id: number;
  assetTag: string;
  category: AssetCategory;
  modelName: string;
  serialNumber: string;
  assignedToEmployeeId: number | null;
  assignedEmployeeName: string | null;
  assignedEmployeeCode: string | null;
  assignedDate: string | null;
  conditionStatus: AssetCondition;
  allocationStatus: AssetAllocationStatus;
}

export interface SoftwareLicense {
  id: number;
  softwareName: string;
  vendor: string;
  licenseKeyMasked: string;
  monthlyCost: number;
  assignedToEmployeeId: number | null;
  assignedEmployeeName: string | null;
  assignedEmployeeCode: string | null;
  status: LicenseStatus;
  assignedDate: string | null;
}

export interface KpiItem {
  id: number;
  reviewId: number;
  employeeId: number;
  title: string;
  targetMetric: string;
  achievedMetric: string;
  weightPct: number;
  score: number;
}

export interface PerformanceReview {
  id: number;
  employeeId: number;
  employeeCode: string;
  employeeName: string;
  designation: string;
  departmentName: string;
  companyLevel: CompanyLevel;
  reviewerId: number;
  reviewerName: string;
  cycleName: string;
  cycleType: 'QUARTERLY' | 'ANNUAL';
  kpiScore: number;
  selfReviewNotes: string;
  managerFeedback: string;
  promotionRecommended: boolean;
  status: 'DRAFT' | 'SUBMITTED' | 'FINALIZED';
  createdAt: string;
  kpis: KpiItem[];
}

export interface OffboardingRecord {
  id: number;
  employeeId: number;
  employeeCode: string;
  employeeName: string;
  designation: string;
  departmentName: string;
  employmentStatus: EmploymentStatus;
  exitType: ExitType;
  resignationDate: string;
  lastWorkingDay: string;
  exitReason: string;
  itClearance: boolean;
  financeClearance: boolean;
  adminClearance: boolean;
  cobraNoticeSent?: boolean;
  finalPaycheckIssued?: boolean;
  ptoPayoutAmount?: number;
  status: 'IN_PROGRESS' | 'COMPLETED';
  completedAt: string | null;
  assignedAssetsCount: number;
  activeLicensesCount: number;
}

export interface OfferLetter {
  id: number;
  offerId: string;
  candidateName: string;
  candidateEmail: string;
  phone: string;
  designation: string;
  departmentId: number;
  departmentName: string;
  departmentCode: string;
  companyLevel: CompanyLevel;
  reportingManagerId: number | null;
  reportingManagerName: string | null;
  reportingManagerDesignation: string | null;
  proposedCtcBase: number;
  hraAllowance: number;
  joiningDate: string;
  offerExpiryDate: string;
  offerStatus: OfferStatus;
  convertedEmployeeId: number | null;
  convertedEmployeeCode: string | null;
  generatedAt: string;
}

export interface UploadedDocPayload {
  docType: DocType;
  fileName: string;
  mimeType: string;
  base64Data: string;
  fileSize?: number;
}

export interface LeadershipMatrixRow {
  id: number;
  employeeCode: string;
  employeeName: string;
  designation: string;
  departmentId: number;
  departmentName: string;
  departmentCode: string;
  companyLevel: CompanyLevel;
  employmentStatus: EmploymentStatus;
  reportingManagerId: number | null;
  reportingManagerName: string | null;
  reportingManagerCode: string | null;
  departmentHead: boolean;
  reportingManager: boolean;
  performanceReviewer: boolean;
  assignedReviewerId: number | null;
  assignedReviewerName: string | null;
  assignedReviewerCode: string | null;
  departmentHeadId: number | null;
  departmentHeadName: string | null;
  directReportsCount: number;
  assignedRevieweesCount: number;
}

export interface LeadershipOverview {
  keyPeople: LeadershipMatrixRow[];
  matrix: LeadershipMatrixRow[];
}

export interface VaultFolderSummary {
  id: number;
  folderId: string;
  employeeId: number;
  employeeCode: string;
  employeeName: string;
  designation: string;
  departmentName: string;
  employmentStatus: EmploymentStatus;
  isLocked: boolean;
  lastAccessedBy: string | null;
  lastAccessedAt: string | null;
  documentCount: number;
  pendingCount: number;
  verifiedCount: number;
}

export interface VaultDocument {
  id: number;
  employeeId: number;
  docType: DocType;
  documentName: string;
  fileUrl: string;
  mimeType: string | null;
  fileSize: number | null;
  verificationStatus: VerificationStatus;
  verifiedBy: number | null;
  verifiedByName: string | null;
  remarks: string | null;
  createdAt: string;
}

export interface VaultUnlockedResponse {
  unlockToken: string;
  folder: {
    id: number;
    folderId: string;
    employeeId: number;
    employeeCode: string;
    employeeName: string;
    departmentName: string;
    designation: string;
    isLocked: boolean;
    lastAccessedBy: string | null;
    lastAccessedAt: string | null;
  };
  documents: VaultDocument[];
}

export interface AuthUser {
  userId: number;
  employeeId: number | null;
  employeeCode: string | null;
  displayName: string;
  email: string;
  role: AuthRole;
  mustChangePassword?: boolean;
  totpEnabled?: boolean;
  designation: string | null;
  departmentName: string | null;
  dobHintDdmmyyyy?: string | null;
  lastLogin: string | null;
}

export interface UserAccountRecord {
  userId: number;
  employeeId: number | null;
  employeeCode: string | null;
  displayName: string;
  email: string;
  role: AuthRole;
  isActive: boolean;
  mustChangePassword: boolean;
  totpEnabled: boolean;
  lastLogin: string | null;
  createdAt: string;
}

export interface ActiveSessionRecord {
  sessionPrefix: string;
  isCurrent: boolean;
  ipAddress: string;
  userAgent: string;
  expiresAt: string;
  createdAt: string;
}

export interface TaxDeclaration {
  id: number;
  employeeId: number;
  employeeCode?: string;
  employeeName?: string;
  taxYear: string;
  filingStatus: 'SINGLE' | 'MARRIED_FILING_JOINTLY' | 'HEAD_OF_HOUSEHOLD';
  workState: string;
  step2MultipleJobs: boolean;
  step3DependentsCredit: number;
  step4aOtherIncome: number;
  step4bDeductions: number;
  step4cExtraWithholding: number;
  retirement401kPct: number;
  healthInsuranceMonthly: number;
  verificationStatus: VerificationStatus;
  estimatedAnnualFederalTax?: number;
  estimatedAnnualStateTax?: number;
  estimatedMonthlyTotalTax?: number;
}

export interface FnfPreview {
  offboardingId: number;
  employeeId: number;
  employeeCode: string;
  employeeName: string;
  workState: string;
  dateOfJoining: string;
  lastWorkingDay: string;
  tenureYears: number;
  proratedFinalSalary: number;
  ptoDays: number;
  ptoPayout: number;
  unpaidApprovedReimbursements: number;
  cobraEligible: boolean;
  stateFinalPayRule: string;
  totalFinalPayable: number;
}

export interface BackgroundJobRecord {
  id: number;
  jobType: string;
  status: 'QUEUED' | 'RUNNING' | 'COMPLETED' | 'FAILED';
  attempts: number;
  lastError: string | null;
  scheduledFor: string;
  completedAt: string | null;
  createdAt: string;
}

export interface CompanySettings {
  id: number;
  companyName: string;
  legalEntityName: string;
  registeredAddress: string;
  ein: string;
  stateTaxId: string;
  sutaAccountNumber: string;
  brandAccentColor: string;
  updatedAt: string;
}

export interface HolidayItem {
  id: string;
  date: string;
  name: string;
  type: 'FEDERAL' | 'STATE' | 'COMPANY';
}

export interface PolicyConfiguration {
  id: number;
  ptoQuota: number;
  sickLeaveQuota: number;
  floatingHolidayQuota: number;
  retirement401kDefaultPct: number;
  retirement401kEmployerMatchPct: number;
  socialSecurityPct: number;
  socialSecurityWageBase: number;
  medicarePct: number;
  additionalMedicarePct: number;
  additionalMedicareThreshold: number;
  futaPct: number;
  sutaPct: number;
  defaultStateTaxPct: number;
  defaultPayFrequency: PayFrequency;
  holidays: HolidayItem[];
  updatedAt: string;
}

export interface AuditLogRecord {
  id: number;
  actorUserId: number | null;
  actorName: string;
  actorRole: string;
  module: string;
  actionType: string;
  targetEntity: string;
  changeSummary: string;
  ipAddress: string;
  createdAt: string;
}

export interface BulkImportRowPreview {
  rowNumber: number;
  employeeCode: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  dobMmddyyyy: string;
  dobIso: string | null;
  designation: string;
  department: string;
  companyLevel: string;
  managerEmail: string;
  joiningDate: string;
  workState: string;
  baseSalary: number;
  bankName: string;
  accountNumberMasked: string;
  abaRoutingNumber: string;
  ssnMasked: string;
  isValid: boolean;
  errors: string[];
}

export interface BulkImportPreviewResponse {
  totalRows: number;
  validCount: number;
  invalidCount: number;
  rows: BulkImportRowPreview[];
}

export interface BulkImportCommitResponse {
  importedCount: number;
  skippedCount: number;
  importedEmployeeCodes: string[];
}

export interface ToastMessage {
  id: string;
  type: 'success' | 'error' | 'info';
  title: string;
  description?: string;
}

