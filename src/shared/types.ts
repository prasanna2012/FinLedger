export type PaymentStatus = 'PAID' | 'NOT_PAID' | 'CLOSED';
export type CalculationMethod = 'ORIGINAL_PRINCIPAL_FLAT' | 'REDUCING_BALANCE';
export type LoanLifecycleStatus = 'ACTIVE' | 'SETTLED' | 'STOPPED' | 'COMPLETED';
export type ClosureType = 'SETTLED' | 'STOPPED';

export interface CustomerLoanSummary {
  loanId: number;
  customerId: number;
  accountNumber: string;
  fullName: string;
  mobileNumber: string;
  notes: string;
  loanStartDate: string;
  firstInstallmentDate: string;
  paymentDueDay: number;
  originalPrincipal: number;
  interestPerLakh: number;
  principalReductionPerLakh: number;
  tenureMonths: number;
  calculationMethod: CalculationMethod;
  loanStatus: LoanLifecycleStatus;
  settlementAmount: number | null;
  settlementDate: string | null;
  closureNotes: string | null;
  monthlyInterest: number;
  monthlyPrincipalDeduction: number;
  monthlyInstallment: number;
  currentOutstandingPrincipal: number;
  totalInterestCollected: number;
  totalPrincipalRecovered: number;
  totalAmountReceived: number;
  totalPendingAmount: number;
  paidInstallments: number;
  pendingInstallments: number;
  closedInstallments: number;
  overdueInstallments: number;
  nextPaymentDate: string | null;
  completionPercent: number;
  documentCount?: number;
  createdAt: string;
}

export interface InstallmentRecord {
  id: number;
  loanId: number;
  serialNumber: number;
  dueDate: string;
  openingPrincipal: number;
  interestAmount: number;
  principalDeduction: number;
  totalDue: number;
  status: PaymentStatus;
  actualPaidDate: string | null;
  closingPrincipal: number;
  closureType: ClosureType | null;
  settlementAmount: number | null;
  receiptNumber: string | null;
  notes: string;
  updatedAt: string | null;
}

export interface PaymentHistoryRecord {
  id: number;
  loanId: number;
  installmentId: number | null;
  serialNumber: number | null;
  actionType: string;
  previousStatus: string | null;
  newStatus: string;
  interestDelta: number;
  principalDelta: number;
  totalDelta: number;
  paymentDate: string | null;
  receiptNumber: string | null;
  reason: string;
  performedBy: string;
  createdAt: string;
}

export type CustomerDocumentType =
  | 'AADHAAR'
  | 'PAN'
  | 'PHOTO'
  | 'AGREEMENT'
  | 'CHEQUE'
  | 'PROMISSORY_NOTE'
  | 'ADDRESS_PROOF'
  | 'OTHER';

export interface CustomerDocumentRecord {
  id: number;
  customerId: number;
  loanId: number | null;
  docType: CustomerDocumentType;
  title: string;
  originalFilename: string;
  mimeType: string;
  sizeBytes: number;
  notes: string;
  uploadedBy: string;
  createdAt: string;
}

export interface CustomerLoanDetail {
  summary: CustomerLoanSummary;
  installments: InstallmentRecord[];
  history: PaymentHistoryRecord[];
  documents?: CustomerDocumentRecord[];
}

export interface MonthlyChartPoint {
  month: string;
  label: string;
  interestCollected: number;
  principalRecovered: number;
  totalCollected: number;
  outstandingSnapshot: number;
}

export interface DashboardMetrics {
  totalBorrowers: number;
  totalLoans: number;
  totalOriginalLoanAmount: number;
  totalPrincipalRecovered: number;
  totalOutstandingPrincipal: number;
  totalInterestCollected: number;
  totalAmountCollected: number;
  totalPendingPayments: number;
  overdueInstallments: number;
  paymentsReceivedThisMonth: number;
  paidInstallmentsCount: number;
  unpaidInstallmentsCount: number;
  closedInstallmentsCount: number;
  monthlySeries: MonthlyChartPoint[];
  outstandingByCustomer: Array<{
    name: string;
    accountNumber: string;
    outstanding: number;
    recovered: number;
  }>;
  recentPayments: Array<{
    id: number;
    loanId: number;
    customerName: string;
    accountNumber: string;
    serialNumber: number | null;
    actionType: string;
    totalDelta: number;
    interestDelta: number;
    principalDelta: number;
    paymentDate: string | null;
    receiptNumber: string | null;
    createdAt: string;
  }>;
}

export interface ExcelImportPreviewLoan {
  tempId: string;
  customerName: string;
  mobileNumber: string;
  loanStartDate: string;
  firstInstallmentDate: string;
  originalPrincipal: number;
  interestPerLakh: number;
  principalReductionPerLakh: number;
  tenureMonths: number;
  calculationMethod: CalculationMethod;
  installments: Array<{
    serialNumber: number;
    dueDate: string;
    status: PaymentStatus;
    actualPaidDate: string | null;
    excelReportedBalance: number | null;
    recalculatedClosingBalance: number;
    interestAmount: number;
    principalDeduction: number;
    totalDue: number;
    hasDiscrepancy: boolean;
    discrepancyAmount: number;
  }>;
  paidCount: number;
  notPaidCount: number;
  closedCount: number;
  excelFinalBalance: number | null;
  recalculatedOutstandingPrincipal: number;
  recalculatedInterestCollected?: number;
  recalculatedPrincipalRecovered?: number;
  recalculatedTotalReceived?: number;
  discrepancyCount: number;
  warnings: string[];
}

export interface ExcelImportPreviewResponse {
  filename: string;
  sheetCount: number;
  loans: ExcelImportPreviewLoan[];
  totalDiscrepancies: number;
  parseWarnings: string[];
}

export interface MonthlyReportRow {
  month: string;
  paidCount: number;
  interestCollected: number;
  principalRecovered: number;
  totalCollected: number;
}

export interface DateWiseReportRow {
  date: string;
  customerName: string;
  accountNumber: string;
  serialNumber: number;
  interestAmount: number;
  principalDeduction: number;
  totalAmount: number;
  receiptNumber: string | null;
}

export type UserRole = 'ADMIN' | 'STAFF';
export type AuthProvider = 'LOCAL' | 'GOOGLE';

export interface UserAccountRecord {
  id: number;
  username: string;
  displayName: string;
  email: string | null;
  authProvider: AuthProvider;
  passwordConfigured?: boolean;
  role: UserRole;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface GoogleLinkedAccount {
  username: string;
  displayName: string;
  email: string;
  role: UserRole;
  isActive: boolean;
  passwordConfigured: boolean;
}

export interface UserStorageStats {
  username: string;
  relativeDbPath: string;
  relativeDocsPath: string;
  dbBytes: number;
  docsBytes: number;
  totalBytes: number;
  storageQuotaMb: number | null;
  quotaBytes: number | null;
  usagePercent: number | null;
  documentCount: number;
  customerCount: number;
  loanCount: number;
  measuredAt: string;
}

export interface AuthStatus {
  authenticated: boolean;
  needsSetup: boolean;
  envPasscodeConfigured: boolean;
  username: string | null;
  displayName?: string | null;
  email?: string | null;
  notificationEmail?: string | null;
  emailAlertsConfigured?: boolean;
  authProvider?: AuthProvider | null;
  passwordConfigured?: boolean;
  storageDbPath?: string | null;
  storageDocsPath?: string | null;
  role: UserRole | null;
}
