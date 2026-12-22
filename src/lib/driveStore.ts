import Decimal from 'decimal.js';
import type {
  CalculationMethod,
  ClosureType,
  CustomerDocumentRecord,
  CustomerDocumentType,
  CustomerLoanDetail,
  CustomerLoanSummary,
  DashboardMetrics,
  DateWiseReportRow,
  ExcelImportPreviewLoan,
  InstallmentRecord,
  LoanLifecycleStatus,
  MonthlyChartPoint,
  MonthlyReportRow,
  PaymentHistoryRecord,
  PaymentStatus,
} from '../shared/types.ts';
import {
  addMonthsToIsoDate,
  generateInitialSchedule,
  getTodayIsoDate,
  recalculateLoanSchedule,
  toMoneyNumber,
  toMoneyString,
  type RawInstallmentState,
} from '../shared/loanEngine.ts';
import { getCachedGoogleAccessToken } from './firebaseAuth.ts';
import {
  decryptLedgerJson,
  encryptLedgerJson,
  isEncryptedEnvelope,
  validateStrongPassword,
  type EncryptedLedgerEnvelope,
} from './driveCrypto.ts';
import {
  deleteDriveFile,
  downloadDriveFileBlob,
  DriveAuthError,
  findLiveLedgerOnDrive,
  getOrCreateUserDriveFolders,
  listUserDriveWorkspaces,
  uploadDocumentToDrive,
  upsertLiveLedgerOnDrive,
  type DriveFileItem,
  type DriveFolderSet,
} from './googleDrive.ts';

const WORKSPACE_PATTERN = /^[a-z0-9._-]{2,40}$/;

export function sanitizeWorkspaceName(raw: string): string {
  const clean = raw
    .trim()
    .toLowerCase()
    .replace(/^@+/, '')
    .replace(/[^a-z0-9._-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  if (!clean || !WORKSPACE_PATTERN.test(clean)) {
    throw new Error('Workspace name must be 2–40 characters (letters, numbers, dots, underscores, or hyphens).');
  }
  return clean;
}

export interface StoredCustomer {
  id: number;
  fullName: string;
  mobileNumber: string;
  notes: string;
  createdAt: string;
  updatedAt: string;
}

export interface StoredLoan {
  id: number;
  customerId: number;
  accountNumber: string;
  loanStartDate: string;
  firstInstallmentDate: string;
  paymentDueDay: number;
  originalPrincipal: string;
  interestPerLakh: string;
  principalReductionPerLakh: string;
  tenureMonths: number;
  calculationMethod: CalculationMethod;
  loanStatus: LoanLifecycleStatus;
  settlementAmount: string | null;
  settlementDate: string | null;
  closureNotes: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface StoredInstallment {
  id: number;
  loanId: number;
  serialNumber: number;
  dueDate: string;
  status: PaymentStatus;
  actualPaidDate: string | null;
  closureType: ClosureType | null;
  settlementAmount: string | null;
  receiptNumber: string | null;
  notes: string;
  updatedAt: string;
}

export interface StoredHistoryEntry {
  id: number;
  loanId: number;
  installmentId: number | null;
  serialNumber: number | null;
  actionType: string;
  previousStatus: string | null;
  newStatus: string;
  interestDelta: string;
  principalDelta: string;
  totalDelta: string;
  paymentDate: string | null;
  receiptNumber: string | null;
  reason: string;
  performedBy: string;
  createdAt: string;
}

export interface StoredDocumentEntry extends CustomerDocumentRecord {
  driveFileId: string;
}

export interface DriveLedgerDocument {
  version: number;
  storage: 'GOOGLE_DRIVE_ONLY';
  workspace: string;
  exportedAt: string;
  nextIds: {
    customer: number;
    loan: number;
    installment: number;
    history: number;
    document: number;
  };
  customers: StoredCustomer[];
  loans: StoredLoan[];
  installments: StoredInstallment[];
  paymentHistory: StoredHistoryEntry[];
  documents: StoredDocumentEntry[];
}

export type DriveSyncState = 'idle' | 'saving' | 'saved' | 'error';

export interface DriveStoreMeta {
  workspace: string | null;
  folders: DriveFolderSet | null;
  liveFile: DriveFileItem | null;
  isEncrypted: boolean;
  syncState: DriveSyncState;
  lastSavedAt: string | null;
  lastError: string | null;
}

type StoreListener = (meta: DriveStoreMeta) => void;

const MONTH_LABELS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function createEmptyLedger(workspace: string): DriveLedgerDocument {
  return {
    version: 2,
    storage: 'GOOGLE_DRIVE_ONLY',
    workspace,
    exportedAt: new Date().toISOString(),
    nextIds: { customer: 1, loan: 1, installment: 1, history: 1, document: 1 },
    customers: [],
    loans: [],
    installments: [],
    paymentHistory: [],
    documents: [],
  };
}

let activeWorkspace: string | null = null;
let activeFolders: DriveFolderSet | null = null;
let activeLiveFile: DriveFileItem | null = null;
let activePassword: string | null = null; // Strictly in JS memory only — never persisted
let ledger: DriveLedgerDocument | null = null;
let syncState: DriveSyncState = 'idle';
let lastSavedAt: string | null = null;
let lastError: string | null = null;
let persistChain: Promise<void> = Promise.resolve();
let authExpiredHandler: (() => void) | null = null;
const listeners = new Set<StoreListener>();

function emitMeta() {
  const snapshot: DriveStoreMeta = {
    workspace: activeWorkspace,
    folders: activeFolders,
    liveFile: activeLiveFile,
    isEncrypted: Boolean(activePassword),
    syncState,
    lastSavedAt,
    lastError,
  };
  for (const fn of listeners) fn(snapshot);
}

export function subscribeDriveStore(listener: StoreListener): () => void {
  listeners.add(listener);
  listener(getDriveStoreMeta());
  return () => {
    listeners.delete(listener);
  };
}

export function getDriveStoreMeta(): DriveStoreMeta {
  return {
    workspace: activeWorkspace,
    folders: activeFolders,
    liveFile: activeLiveFile,
    isEncrypted: Boolean(activePassword),
    syncState,
    lastSavedAt,
    lastError,
  };
}

export function onDriveAuthExpired(handler: () => void): void {
  authExpiredHandler = handler;
}

export function resetDriveStore(): void {
  activeWorkspace = null;
  activeFolders = null;
  activeLiveFile = null;
  activePassword = null;
  ledger = null;
  syncState = 'idle';
  lastSavedAt = null;
  lastError = null;
  emitMeta();
}

function requireToken(): string {
  const token = getCachedGoogleAccessToken();
  if (!token) {
    authExpiredHandler?.();
    throw new DriveAuthError('Google Drive session expired. Please sign in with Google again.', 401);
  }
  return token;
}

function requireLedger(): DriveLedgerDocument {
  if (!ledger || !activeWorkspace || !activeFolders) {
    throw new Error('No Google Drive workspace is currently open. Please sign in with Google.');
  }
  return ledger;
}

function parseMaybeLegacyLedger(raw: unknown, workspace: string): DriveLedgerDocument {
  const obj = raw as Record<string, unknown>;
  if (!obj || !Array.isArray(obj.customers) || !Array.isArray(obj.loans)) {
    throw new Error('Selected file is not a valid FinLedger JSON ledger.');
  }

  // Already v2 Google Drive–Only format
  if (obj.storage === 'GOOGLE_DRIVE_ONLY' && obj.nextIds && typeof obj.nextIds === 'object') {
    const next = obj.nextIds as Partial<DriveLedgerDocument['nextIds']>;
    const customers = (obj.customers as StoredCustomer[]) || [];
    const loans = (obj.loans as StoredLoan[]) || [];
    const installments = (obj.installments as StoredInstallment[]) || [];
    const paymentHistory = (obj.paymentHistory as StoredHistoryEntry[]) || [];
    const documents = (obj.documents as StoredDocumentEntry[]) || [];
    const maxId = (arr: Array<{ id?: number }>) =>
      arr.reduce((m, r) => (Number(r.id) > m ? Number(r.id) : m), 0) + 1;
    return {
      version: 2,
      storage: 'GOOGLE_DRIVE_ONLY',
      workspace,
      exportedAt: String(obj.exportedAt || new Date().toISOString()),
      nextIds: {
        customer: Math.max(Number(next.customer) || 1, maxId(customers)),
        loan: Math.max(Number(next.loan) || 1, maxId(loans)),
        installment: Math.max(Number(next.installment) || 1, maxId(installments)),
        history: Math.max(Number(next.history) || 1, maxId(paymentHistory)),
        document: Math.max(Number(next.document) || 1, maxId(documents)),
      },
      customers,
      loans,
      installments,
      paymentHistory,
      documents,
    };
  }

  // Legacy SQLite backup JSON format (snake_case or camelCase)
  const doc = createEmptyLedger(workspace);
  const custMap = new Map<number, number>();
  const now = new Date().toISOString();

  for (const rawCust of obj.customers as Array<Record<string, unknown>>) {
    const oldId = Number(rawCust.id);
    const newId = doc.nextIds.customer++;
    if (Number.isFinite(oldId)) custMap.set(oldId, newId);
    doc.customers.push({
      id: newId,
      fullName: String(rawCust.full_name ?? rawCust.fullName ?? 'Customer').trim(),
      mobileNumber: String(rawCust.mobile_number ?? rawCust.mobileNumber ?? '').trim(),
      notes: String(rawCust.notes ?? ''),
      createdAt: String(rawCust.created_at ?? rawCust.createdAt ?? now),
      updatedAt: String(rawCust.updated_at ?? rawCust.updatedAt ?? now),
    });
  }

  const loanMap = new Map<number, number>();
  for (const rawLoan of obj.loans as Array<Record<string, unknown>>) {
    const oldCustId = Number(rawLoan.customer_id ?? rawLoan.customerId);
    const newCustId = custMap.get(oldCustId);
    if (!newCustId) continue;
    const oldLoanId = Number(rawLoan.id);
    const newLoanId = doc.nextIds.loan++;
    if (Number.isFinite(oldLoanId)) loanMap.set(oldLoanId, newLoanId);
    doc.loans.push({
      id: newLoanId,
      customerId: newCustId,
      accountNumber: String(rawLoan.account_number ?? rawLoan.accountNumber ?? generateAccountNumber(doc)),
      loanStartDate: String(rawLoan.loan_start_date ?? rawLoan.loanStartDate ?? getTodayIsoDate()),
      firstInstallmentDate: String(
        rawLoan.first_installment_date ?? rawLoan.firstInstallmentDate ?? addMonthsToIsoDate(getTodayIsoDate(), 1),
      ),
      paymentDueDay: Number(rawLoan.payment_due_day ?? rawLoan.paymentDueDay ?? 1),
      originalPrincipal: toMoneyString(String(rawLoan.original_principal ?? rawLoan.originalPrincipal ?? '100000')),
      interestPerLakh: toMoneyString(String(rawLoan.interest_per_lakh ?? rawLoan.interestPerLakh ?? '3000')),
      principalReductionPerLakh: toMoneyString(
        String(rawLoan.principal_reduction_per_lakh ?? rawLoan.principalReductionPerLakh ?? '2500'),
      ),
      tenureMonths: Math.max(1, Number(rawLoan.tenure_months ?? rawLoan.tenureMonths ?? 36)),
      calculationMethod:
        (rawLoan.calculation_method ?? rawLoan.calculationMethod) === 'REDUCING_BALANCE'
          ? 'REDUCING_BALANCE'
          : 'ORIGINAL_PRINCIPAL_FLAT',
      loanStatus: (String(rawLoan.loan_status ?? rawLoan.loanStatus ?? 'ACTIVE') as LoanLifecycleStatus),
      settlementAmount:
        rawLoan.settlement_amount != null || rawLoan.settlementAmount != null
          ? toMoneyString(String(rawLoan.settlement_amount ?? rawLoan.settlementAmount))
          : null,
      settlementDate:
        rawLoan.settlement_date != null || rawLoan.settlementDate != null
          ? String(rawLoan.settlement_date ?? rawLoan.settlementDate)
          : null,
      closureNotes:
        rawLoan.closure_notes != null || rawLoan.closureNotes != null
          ? String(rawLoan.closure_notes ?? rawLoan.closureNotes)
          : null,
      createdAt: String(rawLoan.created_at ?? rawLoan.createdAt ?? now),
      updatedAt: String(rawLoan.updated_at ?? rawLoan.updatedAt ?? now),
    });
  }

  const instMap = new Map<number, number>();
  const rawInstList = (Array.isArray(obj.installments) ? obj.installments : []) as Array<Record<string, unknown>>;
  for (const rawInst of rawInstList) {
    const oldLoanId = Number(rawInst.loan_id ?? rawInst.loanId);
    const newLoanId = loanMap.get(oldLoanId);
    if (!newLoanId) continue;
    const oldInstId = Number(rawInst.id);
    const newInstId = doc.nextIds.installment++;
    if (Number.isFinite(oldInstId)) instMap.set(oldInstId, newInstId);
    const statusRaw = String(rawInst.status ?? 'NOT_PAID').toUpperCase();
    const status: PaymentStatus =
      statusRaw === 'PAID' || statusRaw === 'CLOSED' ? statusRaw : 'NOT_PAID';
    const closureRaw = rawInst.closure_type ?? rawInst.closureType;
    const closureType: ClosureType | null =
      closureRaw === 'SETTLED' || closureRaw === 'STOPPED' ? closureRaw : null;
    doc.installments.push({
      id: newInstId,
      loanId: newLoanId,
      serialNumber: Number(rawInst.serial_number ?? rawInst.serialNumber ?? 1),
      dueDate: String(rawInst.due_date ?? rawInst.dueDate ?? getTodayIsoDate()),
      status,
      actualPaidDate:
        rawInst.actual_paid_date != null || rawInst.actualPaidDate != null
          ? String(rawInst.actual_paid_date ?? rawInst.actualPaidDate)
          : null,
      closureType,
      settlementAmount:
        rawInst.settlement_amount != null || rawInst.settlementAmount != null
          ? toMoneyString(String(rawInst.settlement_amount ?? rawInst.settlementAmount))
          : null,
      receiptNumber:
        rawInst.receipt_number != null || rawInst.receiptNumber != null
          ? String(rawInst.receipt_number ?? rawInst.receiptNumber)
          : null,
      notes: String(rawInst.notes ?? ''),
      updatedAt: String(rawInst.updated_at ?? rawInst.updatedAt ?? now),
    });
  }

  const rawHistList = (
    Array.isArray(obj.payment_history)
      ? obj.payment_history
      : Array.isArray(obj.paymentHistory)
        ? obj.paymentHistory
        : []
  ) as Array<Record<string, unknown>>;
  for (const h of rawHistList) {
    const oldLoanId = Number(h.loan_id ?? h.loanId);
    const newLoanId = loanMap.get(oldLoanId);
    if (!newLoanId) continue;
    const oldInstId = h.installment_id ?? h.installmentId;
    const newInstId = oldInstId != null ? (instMap.get(Number(oldInstId)) ?? null) : null;
    doc.paymentHistory.push({
      id: doc.nextIds.history++,
      loanId: newLoanId,
      installmentId: newInstId,
      serialNumber: h.serial_number != null || h.serialNumber != null ? Number(h.serial_number ?? h.serialNumber) : null,
      actionType: String(h.action_type ?? h.actionType ?? 'UPDATED'),
      previousStatus:
        h.previous_status != null || h.previousStatus != null ? String(h.previous_status ?? h.previousStatus) : null,
      newStatus: String(h.new_status ?? h.newStatus ?? 'NOT_PAID'),
      interestDelta: toMoneyString(String(h.interest_delta ?? h.interestDelta ?? '0')),
      principalDelta: toMoneyString(String(h.principal_delta ?? h.principalDelta ?? '0')),
      totalDelta: toMoneyString(String(h.total_delta ?? h.totalDelta ?? '0')),
      paymentDate:
        h.payment_date != null || h.paymentDate != null ? String(h.payment_date ?? h.paymentDate) : null,
      receiptNumber:
        h.receipt_number != null || h.receiptNumber != null ? String(h.receipt_number ?? h.receiptNumber) : null,
      reason: String(h.reason ?? ''),
      performedBy: String(h.performed_by ?? h.performedBy ?? workspace),
      createdAt: String(h.created_at ?? h.createdAt ?? now),
    });
  }

  return doc;
}

async function persistLedgerNow(): Promise<DriveFileItem> {
  const token = requireToken();
  const current = requireLedger();
  const folders = activeFolders!;
  const workspace = activeWorkspace!;

  syncState = 'saving';
  lastError = null;
  emitMeta();

  const snapshot: DriveLedgerDocument = {
    ...current,
    exportedAt: new Date().toISOString(),
  };

  let savedFile: DriveFileItem | null = null;
  const runSave = async () => {
    try {
      const payloadToUpload = activePassword
        ? await encryptLedgerJson(snapshot, activePassword, workspace)
        : snapshot;
      savedFile = await upsertLiveLedgerOnDrive(token, folders, workspace, payloadToUpload);
      activeLiveFile = savedFile;
      lastSavedAt = savedFile.modifiedTime || new Date().toISOString();
      syncState = 'saved';
      lastError = null;
      emitMeta();
    } catch (err: unknown) {
      if (err instanceof DriveAuthError) {
        syncState = 'error';
        lastError = err.message;
        emitMeta();
        authExpiredHandler?.();
      } else {
        syncState = 'error';
        lastError = err instanceof Error ? err.message : 'Failed to save to Google Drive.';
        emitMeta();
      }
      throw err;
    }
  };

  persistChain = persistChain.then(runSave, runSave);
  await persistChain;
  return savedFile!;
}

export async function listDriveWorkspaces(): Promise<string[]> {
  const token = requireToken();
  try {
    return await listUserDriveWorkspaces(token);
  } catch (err) {
    if (err instanceof DriveAuthError) authExpiredHandler?.();
    throw err;
  }
}

export interface WorkspaceInspectionResult {
  workspace: string;
  folders: DriveFolderSet;
  liveFile: DriveFileItem | null;
  exists: boolean;
  isEncrypted: boolean;
  encryptedEnvelope?: EncryptedLedgerEnvelope;
  plainPayload?: unknown;
}

export async function inspectDriveWorkspace(
  rawWorkspaceName: string,
): Promise<WorkspaceInspectionResult> {
  const token = requireToken();
  const workspace = sanitizeWorkspaceName(rawWorkspaceName);

  try {
    const folders = await getOrCreateUserDriveFolders(token, workspace);
    const existingLive = await findLiveLedgerOnDrive(token, folders);
    if (!existingLive) {
      return { workspace, folders, liveFile: null, exists: false, isEncrypted: false };
    }
    const blob = await downloadDriveFileBlob(token, existingLive.id);
    const text = await blob.text();
    const parsed = JSON.parse(text);
    if (isEncryptedEnvelope(parsed)) {
      return {
        workspace,
        folders,
        liveFile: existingLive,
        exists: true,
        isEncrypted: true,
        encryptedEnvelope: parsed,
      };
    }
    return {
      workspace,
      folders,
      liveFile: existingLive,
      exists: true,
      isEncrypted: false,
      plainPayload: parsed,
    };
  } catch (err) {
    if (err instanceof DriveAuthError) authExpiredHandler?.();
    throw err;
  }
}

export class WorkspaceLockedError extends Error {
  workspace: string;
  constructor(workspace: string, message = 'This workspace is protected with a password.') {
    super(message);
    this.workspace = workspace;
  }
}

export async function openDriveWorkspace(
  rawWorkspaceName: string,
  options?: {
    password?: string;
    isSignUp?: boolean;
    preInspected?: WorkspaceInspectionResult;
  },
): Promise<{
  workspace: string;
  folders: DriveFolderSet;
  liveFile: DriveFileItem;
  createdNew: boolean;
  isEncrypted: boolean;
}> {
  const token = requireToken();
  const workspace = sanitizeWorkspaceName(rawWorkspaceName);

  try {
    const info =
      options?.preInspected && options.preInspected.workspace === workspace
        ? options.preInspected
        : await inspectDriveWorkspace(workspace);

    if (options?.isSignUp && info.exists) {
      throw new Error(`Workspace "@${workspace}" already exists in your Google Drive. Switch to Sign In to open it, or choose a different name.`);
    }

    if (info.exists && info.liveFile) {
      let decoded: unknown;
      let nextPassword: string | null = null;
      if (info.isEncrypted && info.encryptedEnvelope) {
        if (!options?.password) {
          throw new WorkspaceLockedError(workspace);
        }
        decoded = await decryptLedgerJson(info.encryptedEnvelope, options.password);
        nextPassword = options.password;
      } else {
        decoded = info.plainPayload;
      }

      activeWorkspace = workspace;
      activeFolders = info.folders;
      activePassword = nextPassword;
      ledger = parseMaybeLegacyLedger(decoded, workspace);
      activeLiveFile = info.liveFile;
      lastSavedAt = info.liveFile.modifiedTime || new Date().toISOString();
      syncState = 'saved';
      lastError = null;
      emitMeta();
      return {
        workspace,
        folders: info.folders,
        liveFile: info.liveFile,
        createdNew: false,
        isEncrypted: Boolean(nextPassword),
      };
    }

    const chosenPassword = options?.password?.trim() ? options.password : null;
    if (chosenPassword) {
      validateStrongPassword(chosenPassword);
    }

    activeWorkspace = workspace;
    activeFolders = info.folders;
    activePassword = chosenPassword;
    ledger = createEmptyLedger(workspace);
    const saved = await persistLedgerNow();
    return {
      workspace,
      folders: info.folders,
      liveFile: saved,
      createdNew: true,
      isEncrypted: Boolean(chosenPassword),
    };
  } catch (err) {
    if (err instanceof DriveAuthError) authExpiredHandler?.();
    throw err;
  }
}

export async function setWorkspacePasswordInDrive(newPassword: string | null): Promise<void> {
  requireLedger();
  if (newPassword !== null) {
    validateStrongPassword(newPassword);
  }
  activePassword = newPassword;
  await persistLedgerNow();
}

export async function refreshDriveWorkspaceFromCloud(): Promise<void> {
  if (!activeWorkspace) return;
  await openDriveWorkspace(activeWorkspace, { password: activePassword ?? undefined });
}

function generateAccountNumber(doc: DriveLedgerDocument): string {
  const existing = new Set(doc.loans.map((l) => l.accountNumber));
  let seq = doc.loans.length + 1;
  while (existing.has(`FL-${String(seq).padStart(4, '0')}`)) {
    seq += 1;
  }
  return `FL-${String(seq).padStart(4, '0')}`;
}

function generateReceiptNumber(loanId: number, serialNumber: number): string {
  const stamp = new Date().toISOString().slice(2, 10).replace(/-/g, '');
  const rand = Math.random().toString(36).slice(2, 6).toUpperCase();
  return `RCP-${stamp}-${loanId}-${serialNumber}-${rand}`;
}

function buildLoanDetail(doc: DriveLedgerDocument, loan: StoredLoan): CustomerLoanDetail {
  const customer = doc.customers.find((c) => c.id === loan.customerId);
  const insts = doc.installments
    .filter((i) => i.loanId === loan.id)
    .sort((a, b) => a.serialNumber - b.serialNumber);

  const rawSchedule: RawInstallmentState[] = insts.map((i) => ({
    id: i.id,
    serialNumber: i.serialNumber,
    dueDate: i.dueDate,
    status: i.status,
    actualPaidDate: i.actualPaidDate,
    closureType: i.closureType,
    settlementAmount: i.settlementAmount,
    receiptNumber: i.receiptNumber,
    notes: i.notes,
  }));

  const computed = recalculateLoanSchedule(
    {
      originalPrincipal: loan.originalPrincipal,
      interestPerLakh: loan.interestPerLakh,
      principalReductionPerLakh: loan.principalReductionPerLakh,
      calculationMethod: loan.calculationMethod,
      explicitLoanStatus: loan.loanStatus,
    },
    rawSchedule,
  );

  const loanDocs: CustomerDocumentRecord[] = doc.documents
    .filter((d) => d.loanId === loan.id)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map(({ driveFileId: _ignored, ...rest }) => rest);

  const summary: CustomerLoanSummary = {
    loanId: loan.id,
    customerId: loan.customerId,
    accountNumber: loan.accountNumber,
    fullName: customer?.fullName || 'Unknown Customer',
    mobileNumber: customer?.mobileNumber || '',
    notes: customer?.notes || '',
    loanStartDate: loan.loanStartDate,
    firstInstallmentDate: loan.firstInstallmentDate,
    paymentDueDay: loan.paymentDueDay,
    originalPrincipal: toMoneyNumber(loan.originalPrincipal),
    interestPerLakh: toMoneyNumber(loan.interestPerLakh),
    principalReductionPerLakh: toMoneyNumber(loan.principalReductionPerLakh),
    tenureMonths: loan.tenureMonths,
    calculationMethod: loan.calculationMethod,
    loanStatus: computed.derivedLoanStatus,
    settlementAmount: loan.settlementAmount ? toMoneyNumber(loan.settlementAmount) : null,
    settlementDate: loan.settlementDate,
    closureNotes: loan.closureNotes,
    monthlyInterest: toMoneyNumber(computed.monthlyInterest),
    monthlyPrincipalDeduction: toMoneyNumber(computed.monthlyPrincipalDeduction),
    monthlyInstallment: toMoneyNumber(computed.monthlyInstallment),
    currentOutstandingPrincipal: toMoneyNumber(computed.currentOutstandingPrincipal),
    totalInterestCollected: toMoneyNumber(computed.totalInterestCollected),
    totalPrincipalRecovered: toMoneyNumber(computed.totalPrincipalRecovered),
    totalAmountReceived: toMoneyNumber(computed.totalAmountReceived),
    totalPendingAmount: toMoneyNumber(computed.totalPendingAmount),
    paidInstallments: computed.paidInstallments,
    pendingInstallments: computed.pendingInstallments,
    closedInstallments: computed.closedInstallments,
    overdueInstallments: computed.overdueInstallments,
    nextPaymentDate: computed.nextPaymentDate,
    completionPercent: computed.completionPercent,
    documentCount: loanDocs.length,
    createdAt: loan.createdAt,
  };

  const instMap = new Map(insts.map((i) => [i.id, i]));
  const installments: InstallmentRecord[] = computed.installments.map((ci) => {
    const stored = ci.id ? instMap.get(ci.id) : undefined;
    return {
      id: ci.id ?? 0,
      loanId: loan.id,
      serialNumber: ci.serialNumber,
      dueDate: ci.dueDate,
      openingPrincipal: toMoneyNumber(ci.openingPrincipal),
      interestAmount: toMoneyNumber(ci.interestAmount),
      principalDeduction: toMoneyNumber(ci.principalDeduction),
      totalDue: toMoneyNumber(ci.totalDue),
      status: ci.status,
      actualPaidDate: ci.actualPaidDate,
      closingPrincipal: toMoneyNumber(ci.closingPrincipal),
      closureType: ci.closureType,
      settlementAmount: ci.settlementAmount ? toMoneyNumber(ci.settlementAmount) : null,
      receiptNumber: ci.receiptNumber,
      notes: ci.notes,
      updatedAt: stored?.updatedAt ?? null,
    };
  });

  const history: PaymentHistoryRecord[] = doc.paymentHistory
    .filter((h) => h.loanId === loan.id)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id - a.id)
    .map((h) => ({
      id: h.id,
      loanId: h.loanId,
      installmentId: h.installmentId,
      serialNumber: h.serialNumber,
      actionType: h.actionType,
      previousStatus: h.previousStatus,
      newStatus: h.newStatus,
      interestDelta: toMoneyNumber(h.interestDelta),
      principalDelta: toMoneyNumber(h.principalDelta),
      totalDelta: toMoneyNumber(h.totalDelta),
      paymentDate: h.paymentDate,
      receiptNumber: h.receiptNumber,
      reason: h.reason,
      performedBy: h.performedBy,
      createdAt: h.createdAt,
    }));

  return { summary, installments, history, documents: loanDocs };
}

export function listLoansLocal(params?: { search?: string; status?: string }): CustomerLoanSummary[] {
  const doc = requireLedger();
  const q = (params?.search || '').trim().toLowerCase();
  const statusFilter = (params?.status || 'ALL').toUpperCase();

  let list = doc.loans.map((l) => buildLoanDetail(doc, l).summary);
  if (q) {
    list = list.filter(
      (s) =>
        s.fullName.toLowerCase().includes(q) ||
        s.accountNumber.toLowerCase().includes(q) ||
        s.mobileNumber.toLowerCase().includes(q),
    );
  }
  if (statusFilter && statusFilter !== 'ALL') {
    list = list.filter((s) => s.loanStatus === statusFilter);
  }
  return list.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.loanId - a.loanId);
}

export function getAllLoanDetailsLocal(): CustomerLoanDetail[] {
  const doc = requireLedger();
  return doc.loans.map((l) => buildLoanDetail(doc, l));
}

export function getLoanDetailLocal(loanId: number): CustomerLoanDetail {
  const doc = requireLedger();
  const loan = doc.loans.find((l) => l.id === loanId);
  if (!loan) {
    throw new Error('Loan account not found.');
  }
  return buildLoanDetail(doc, loan);
}

export function getDashboardMetricsLocal(): DashboardMetrics {
  const doc = requireLedger();
  const details = doc.loans.map((l) => buildLoanDetail(doc, l));
  const summaries = details.map((d) => d.summary);
  const currentMonth = getTodayIsoDate().slice(0, 7);

  let totalOriginal = new Decimal(0);
  let totalRecovered = new Decimal(0);
  let totalOutstanding = new Decimal(0);
  let totalInterest = new Decimal(0);
  let totalCollected = new Decimal(0);
  let totalPending = new Decimal(0);
  let overdueInstallments = 0;
  let paidInstallmentsCount = 0;
  let unpaidInstallmentsCount = 0;
  let closedInstallmentsCount = 0;
  let paymentsThisMonth = new Decimal(0);

  const monthlyMap = new Map<string, { interest: Decimal; principal: Decimal; total: Decimal }>();

  for (const d of details) {
    const s = d.summary;
    totalOriginal = totalOriginal.plus(s.originalPrincipal);
    totalRecovered = totalRecovered.plus(s.totalPrincipalRecovered);
    totalOutstanding = totalOutstanding.plus(s.currentOutstandingPrincipal);
    totalInterest = totalInterest.plus(s.totalInterestCollected);
    totalCollected = totalCollected.plus(s.totalAmountReceived);
    totalPending = totalPending.plus(s.totalPendingAmount);
    overdueInstallments += s.overdueInstallments;
    paidInstallmentsCount += s.paidInstallments;
    unpaidInstallmentsCount += s.pendingInstallments;
    closedInstallmentsCount += s.closedInstallments;

    for (const inst of d.installments) {
      const isSettled = inst.status === 'CLOSED' && inst.closureType === 'SETTLED' && (inst.settlementAmount ?? 0) > 0;
      if (inst.status === 'PAID' || isSettled) {
        const payDate = inst.actualPaidDate || inst.dueDate;
        const monthKey = payDate.slice(0, 7);
        if (monthKey === currentMonth) {
          paymentsThisMonth = paymentsThisMonth.plus(inst.totalDue);
        }
        const entry = monthlyMap.get(monthKey) ?? {
          interest: new Decimal(0),
          principal: new Decimal(0),
          total: new Decimal(0),
        };
        entry.interest = entry.interest.plus(inst.interestAmount);
        entry.principal = entry.principal.plus(inst.principalDeduction);
        entry.total = entry.total.plus(inst.totalDue);
        monthlyMap.set(monthKey, entry);
      }
    }
  }

  const sortedMonths = Array.from(monthlyMap.keys()).sort().slice(-12);
  let cumulativeRecovered = new Decimal(0);
  const monthlySeries: MonthlyChartPoint[] = sortedMonths.map((month) => {
    const entry = monthlyMap.get(month)!;
    cumulativeRecovered = cumulativeRecovered.plus(entry.principal);
    const [yr, mo] = month.split('-');
    const label = `${MONTH_LABELS[Math.max(0, Number(mo) - 1)] || mo} ${String(yr).slice(2)}`;
    return {
      month,
      label,
      interestCollected: toMoneyNumber(entry.interest),
      principalRecovered: toMoneyNumber(entry.principal),
      totalCollected: toMoneyNumber(entry.total),
      outstandingSnapshot: toMoneyNumber(Decimal.max(0, totalOriginal.minus(cumulativeRecovered))),
    };
  });

  const outstandingByCustomer = summaries
    .filter((s) => s.currentOutstandingPrincipal > 0 || s.totalPrincipalRecovered > 0)
    .sort((a, b) => b.currentOutstandingPrincipal - a.currentOutstandingPrincipal)
    .slice(0, 8)
    .map((s) => ({
      name: s.fullName,
      accountNumber: s.accountNumber,
      outstanding: s.currentOutstandingPrincipal,
      recovered: s.totalPrincipalRecovered,
    }));

  const loanMap = new Map(summaries.map((s) => [s.loanId, s]));
  const recentPayments = doc.paymentHistory
    .filter((h) => h.newStatus === 'PAID' || Number(h.totalDelta) > 0)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id - a.id)
    .slice(0, 8)
    .map((h) => {
      const s = loanMap.get(h.loanId);
      return {
        id: h.id,
        loanId: h.loanId,
        customerName: s?.fullName || 'Customer',
        accountNumber: s?.accountNumber || '—',
        serialNumber: h.serialNumber,
        actionType: h.actionType,
        totalDelta: toMoneyNumber(h.totalDelta),
        interestDelta: toMoneyNumber(h.interestDelta),
        principalDelta: toMoneyNumber(h.principalDelta),
        paymentDate: h.paymentDate,
        receiptNumber: h.receiptNumber,
        createdAt: h.createdAt,
      };
    });

  return {
    totalBorrowers: doc.customers.length,
    totalLoans: doc.loans.length,
    totalOriginalLoanAmount: toMoneyNumber(totalOriginal),
    totalPrincipalRecovered: toMoneyNumber(totalRecovered),
    totalOutstandingPrincipal: toMoneyNumber(totalOutstanding),
    totalInterestCollected: toMoneyNumber(totalInterest),
    totalAmountCollected: toMoneyNumber(totalCollected),
    totalPendingPayments: toMoneyNumber(totalPending),
    overdueInstallments,
    paymentsReceivedThisMonth: toMoneyNumber(paymentsThisMonth),
    paidInstallmentsCount,
    unpaidInstallmentsCount,
    closedInstallmentsCount,
    monthlySeries,
    outstandingByCustomer,
    recentPayments,
  };
}

export function getReportsLocal(from?: string, to?: string): {
  monthly: MonthlyReportRow[];
  dateWise: DateWiseReportRow[];
  customerWise: CustomerLoanSummary[];
} {
  const doc = requireLedger();
  const details = doc.loans.map((l) => buildLoanDetail(doc, l));
  const monthlyMap = new Map<
    string,
    { paidCount: number; interest: Decimal; principal: Decimal; total: Decimal }
  >();
  const dateWise: DateWiseReportRow[] = [];

  for (const d of details) {
    for (const inst of d.installments) {
      const isSettled = inst.status === 'CLOSED' && inst.closureType === 'SETTLED' && (inst.settlementAmount ?? 0) > 0;
      if (inst.status !== 'PAID' && !isSettled) continue;
      const date = inst.actualPaidDate || inst.dueDate;
      if (from && date < from) continue;
      if (to && date > to) continue;

      const month = date.slice(0, 7);
      const mEntry = monthlyMap.get(month) ?? {
        paidCount: 0,
        interest: new Decimal(0),
        principal: new Decimal(0),
        total: new Decimal(0),
      };
      mEntry.paidCount += 1;
      mEntry.interest = mEntry.interest.plus(inst.interestAmount);
      mEntry.principal = mEntry.principal.plus(inst.principalDeduction);
      mEntry.total = mEntry.total.plus(inst.totalDue);
      monthlyMap.set(month, mEntry);

      dateWise.push({
        date,
        customerName: d.summary.fullName,
        accountNumber: d.summary.accountNumber,
        serialNumber: inst.serialNumber,
        interestAmount: inst.interestAmount,
        principalDeduction: inst.principalDeduction,
        totalAmount: inst.totalDue,
        receiptNumber: inst.receiptNumber,
      });
    }
  }

  const monthly: MonthlyReportRow[] = Array.from(monthlyMap.entries())
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([month, v]) => ({
      month,
      paidCount: v.paidCount,
      interestCollected: toMoneyNumber(v.interest),
      principalRecovered: toMoneyNumber(v.principal),
      totalCollected: toMoneyNumber(v.total),
    }));

  dateWise.sort((a, b) => b.date.localeCompare(a.date));
  const customerWise = details
    .map((d) => d.summary)
    .sort((a, b) => b.currentOutstandingPrincipal - a.currentOutstandingPrincipal);

  return { monthly, dateWise, customerWise };
}

export async function createLoanInDrive(payload: Record<string, unknown>): Promise<CustomerLoanDetail> {
  const doc = requireLedger();
  const now = new Date().toISOString();

  const fullName = String(payload.fullName || '').trim();
  if (!fullName) throw new Error('Customer name is required.');
  const originalPrincipal = new Decimal(String(payload.originalPrincipal || 0));
  if (originalPrincipal.lte(0)) throw new Error('Original principal must be greater than zero.');

  const loanStartDate = /^\d{4}-\d{2}-\d{2}$/.test(String(payload.loanStartDate || ''))
    ? String(payload.loanStartDate)
    : getTodayIsoDate();
  const firstInstallmentDate = /^\d{4}-\d{2}-\d{2}$/.test(String(payload.firstInstallmentDate || ''))
    ? String(payload.firstInstallmentDate)
    : addMonthsToIsoDate(loanStartDate, 1);
  const paymentDueDay = Math.max(
    1,
    Math.min(31, Number(payload.paymentDueDay) || Number(firstInstallmentDate.slice(8, 10)) || 1),
  );
  const tenureMonths = Math.max(1, Math.min(360, Math.floor(Number(payload.tenureMonths) || 36)));
  const interestPerLakh = toMoneyString(Math.max(0, Number(payload.interestPerLakh ?? 3000)));
  const principalReductionPerLakh = toMoneyString(Math.max(0, Number(payload.principalReductionPerLakh ?? 2500)));
  const calculationMethod: CalculationMethod =
    payload.calculationMethod === 'REDUCING_BALANCE' ? 'REDUCING_BALANCE' : 'ORIGINAL_PRINCIPAL_FLAT';

  const customer: StoredCustomer = {
    id: doc.nextIds.customer++,
    fullName,
    mobileNumber: String(payload.mobileNumber || '').trim(),
    notes: String(payload.notes || '').trim(),
    createdAt: now,
    updatedAt: now,
  };
  doc.customers.push(customer);

  const loan: StoredLoan = {
    id: doc.nextIds.loan++,
    customerId: customer.id,
    accountNumber: String(payload.accountNumber || '').trim() || generateAccountNumber(doc),
    loanStartDate,
    firstInstallmentDate,
    paymentDueDay,
    originalPrincipal: toMoneyString(originalPrincipal),
    interestPerLakh,
    principalReductionPerLakh,
    tenureMonths,
    calculationMethod,
    loanStatus: 'ACTIVE',
    settlementAmount: null,
    settlementDate: null,
    closureNotes: null,
    createdAt: now,
    updatedAt: now,
  };
  doc.loans.push(loan);

  const schedule = generateInitialSchedule({
    originalPrincipal: loan.originalPrincipal,
    interestPerLakh: loan.interestPerLakh,
    principalReductionPerLakh: loan.principalReductionPerLakh,
    tenureMonths: loan.tenureMonths,
    loanStartDate: loan.loanStartDate,
    firstInstallmentDate: loan.firstInstallmentDate,
    paymentDueDay: loan.paymentDueDay,
    calculationMethod: loan.calculationMethod,
  });

  for (const row of schedule) {
    doc.installments.push({
      id: doc.nextIds.installment++,
      loanId: loan.id,
      serialNumber: row.serialNumber,
      dueDate: row.dueDate,
      status: 'NOT_PAID',
      actualPaidDate: null,
      closureType: null,
      settlementAmount: null,
      receiptNumber: null,
      notes: '',
      updatedAt: now,
    });
  }

  doc.paymentHistory.push({
    id: doc.nextIds.history++,
    loanId: loan.id,
    installmentId: null,
    serialNumber: null,
    actionType: 'LOAN_CREATED',
    previousStatus: null,
    newStatus: 'ACTIVE',
    interestDelta: '0.00',
    principalDelta: '0.00',
    totalDelta: '0.00',
    paymentDate: loan.loanStartDate,
    receiptNumber: null,
    reason: 'Loan account created in Google Drive',
    performedBy: activeWorkspace || 'drive-user',
    createdAt: now,
  });

  await persistLedgerNow();
  return buildLoanDetail(doc, loan);
}

export async function updateLoanInDrive(
  loanId: number,
  payload: Record<string, unknown>,
): Promise<CustomerLoanDetail> {
  const doc = requireLedger();
  const loan = doc.loans.find((l) => l.id === loanId);
  if (!loan) throw new Error('Loan account not found.');
  const customer = doc.customers.find((c) => c.id === loan.customerId);
  const now = new Date().toISOString();

  if (customer) {
    if (payload.fullName !== undefined) customer.fullName = String(payload.fullName).trim() || customer.fullName;
    if (payload.mobileNumber !== undefined) customer.mobileNumber = String(payload.mobileNumber).trim();
    if (payload.notes !== undefined) customer.notes = String(payload.notes).trim();
    customer.updatedAt = now;
  }

  if (payload.originalPrincipal !== undefined) {
    const p = new Decimal(String(payload.originalPrincipal));
    if (p.lte(0)) throw new Error('Original principal must be greater than zero.');
    loan.originalPrincipal = toMoneyString(p);
  }
  if (payload.interestPerLakh !== undefined) {
    loan.interestPerLakh = toMoneyString(Math.max(0, Number(payload.interestPerLakh)));
  }
  if (payload.principalReductionPerLakh !== undefined) {
    loan.principalReductionPerLakh = toMoneyString(Math.max(0, Number(payload.principalReductionPerLakh)));
  }
  if (payload.loanStartDate && /^\d{4}-\d{2}-\d{2}$/.test(String(payload.loanStartDate))) {
    loan.loanStartDate = String(payload.loanStartDate);
  }
  if (payload.firstInstallmentDate && /^\d{4}-\d{2}-\d{2}$/.test(String(payload.firstInstallmentDate))) {
    loan.firstInstallmentDate = String(payload.firstInstallmentDate);
  }
  if (payload.paymentDueDay !== undefined) {
    loan.paymentDueDay = Math.max(1, Math.min(31, Number(payload.paymentDueDay) || loan.paymentDueDay));
  }
  if (payload.calculationMethod === 'REDUCING_BALANCE' || payload.calculationMethod === 'ORIGINAL_PRINCIPAL_FLAT') {
    loan.calculationMethod = payload.calculationMethod;
  }
  if (payload.tenureMonths !== undefined) {
    const newTenure = Math.max(1, Math.min(360, Math.floor(Number(payload.tenureMonths))));
    const existing = doc.installments
      .filter((i) => i.loanId === loan.id)
      .sort((a, b) => a.serialNumber - b.serialNumber);
    if (newTenure > existing.length) {
      for (let s = existing.length + 1; s <= newTenure; s++) {
        doc.installments.push({
          id: doc.nextIds.installment++,
          loanId: loan.id,
          serialNumber: s,
          dueDate: addMonthsToIsoDate(loan.firstInstallmentDate, s - 1, loan.paymentDueDay),
          status: 'NOT_PAID',
          actualPaidDate: null,
          closureType: null,
          settlementAmount: null,
          receiptNumber: null,
          notes: '',
          updatedAt: now,
        });
      }
    } else if (newTenure < existing.length) {
      const removable = new Set(
        existing
          .filter((i) => i.serialNumber > newTenure && i.status === 'NOT_PAID')
          .map((i) => i.id),
      );
      doc.installments = doc.installments.filter((i) => !removable.has(i.id));
    }
    loan.tenureMonths = newTenure;
  }
  loan.updatedAt = now;

  // Update due dates for NOT_PAID installments when start date or due day changes
  const loanInsts = doc.installments
    .filter((i) => i.loanId === loan.id)
    .sort((a, b) => a.serialNumber - b.serialNumber);
  for (const inst of loanInsts) {
    if (inst.status === 'NOT_PAID') {
      inst.dueDate =
        inst.serialNumber === 1
          ? loan.firstInstallmentDate
          : addMonthsToIsoDate(loan.firstInstallmentDate, inst.serialNumber - 1, loan.paymentDueDay);
      inst.updatedAt = now;
    }
  }

  doc.paymentHistory.push({
    id: doc.nextIds.history++,
    loanId: loan.id,
    installmentId: null,
    serialNumber: null,
    actionType: 'LOAN_UPDATED',
    previousStatus: null,
    newStatus: buildLoanDetail(doc, loan).summary.loanStatus,
    interestDelta: '0.00',
    principalDelta: '0.00',
    totalDelta: '0.00',
    paymentDate: getTodayIsoDate(),
    receiptNumber: null,
    reason: 'Loan terms updated',
    performedBy: activeWorkspace || 'drive-user',
    createdAt: now,
  });

  await persistLedgerNow();
  return buildLoanDetail(doc, loan);
}

export async function deleteLoanInDrive(loanId: number): Promise<void> {
  const doc = requireLedger();
  const loan = doc.loans.find((l) => l.id === loanId);
  if (!loan) throw new Error('Loan account not found.');

  // Delete attached document files from Google Drive (best-effort)
  const token = getCachedGoogleAccessToken();
  const docsToDelete = doc.documents.filter((d) => d.loanId === loanId);
  if (token) {
    for (const d of docsToDelete) {
      if (!d.driveFileId) continue;
      try {
        await deleteDriveFile(token, d.driveFileId);
      } catch {
        // Ignore if user already trashed file in Drive
      }
    }
  }

  doc.documents = doc.documents.filter((d) => d.loanId !== loanId);
  doc.installments = doc.installments.filter((i) => i.loanId !== loanId);
  doc.paymentHistory = doc.paymentHistory.filter((h) => h.loanId !== loanId);
  doc.loans = doc.loans.filter((l) => l.id !== loanId);

  const otherLoansForCustomer = doc.loans.some((l) => l.customerId === loan.customerId);
  if (!otherLoansForCustomer) {
    doc.customers = doc.customers.filter((c) => c.id !== loan.customerId);
  }

  await persistLedgerNow();
}

export async function updateInstallmentInDrive(
  loanId: number,
  installmentId: number,
  payload: Record<string, unknown>,
): Promise<CustomerLoanDetail> {
  const doc = requireLedger();
  const loan = doc.loans.find((l) => l.id === loanId);
  if (!loan) throw new Error('Loan account not found.');
  const inst = doc.installments.find((i) => i.id === installmentId && i.loanId === loanId);
  if (!inst) throw new Error('Installment not found.');

  const prevDetail = buildLoanDetail(doc, loan);
  const prevStatus = inst.status;
  const now = new Date().toISOString();

  const nextStatusRaw = String(payload.status || inst.status).toUpperCase();
  const nextStatus: PaymentStatus =
    nextStatusRaw === 'PAID' || nextStatusRaw === 'CLOSED' ? nextStatusRaw : 'NOT_PAID';

  inst.status = nextStatus;
  if (payload.notes !== undefined) {
    inst.notes = String(payload.notes || '').trim();
  }

  if (nextStatus === 'PAID') {
    inst.actualPaidDate =
      typeof payload.actualPaidDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(payload.actualPaidDate)
        ? payload.actualPaidDate
        : getTodayIsoDate();
    inst.closureType = null;
    inst.settlementAmount = null;
    inst.receiptNumber = inst.receiptNumber || generateReceiptNumber(loanId, inst.serialNumber);
  } else if (nextStatus === 'NOT_PAID') {
    inst.actualPaidDate = null;
    inst.closureType = null;
    inst.settlementAmount = null;
    inst.receiptNumber = null;
  } else {
    const closureType: ClosureType = payload.closureType === 'SETTLED' ? 'SETTLED' : 'STOPPED';
    inst.closureType = closureType;
    if (closureType === 'SETTLED' && payload.settlementAmount !== undefined && String(payload.settlementAmount).trim() !== '') {
      inst.settlementAmount = toMoneyString(Math.max(0, Number(payload.settlementAmount)));
      inst.actualPaidDate =
        typeof payload.actualPaidDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(payload.actualPaidDate)
          ? payload.actualPaidDate
          : getTodayIsoDate();
      inst.receiptNumber = inst.receiptNumber || generateReceiptNumber(loanId, inst.serialNumber);
      loan.settlementAmount = inst.settlementAmount;
      loan.settlementDate = inst.actualPaidDate;
      loan.closureNotes = inst.notes || String(payload.reason || '');
    } else {
      inst.settlementAmount = null;
      inst.actualPaidDate = null;
      if (closureType === 'STOPPED') {
        loan.closureNotes = inst.notes || String(payload.reason || '');
      }
    }
  }
  inst.updatedAt = now;

  const nextDetail = buildLoanDetail(doc, loan);
  loan.loanStatus = nextDetail.summary.loanStatus;
  loan.updatedAt = now;

  const interestDelta = new Decimal(nextDetail.summary.totalInterestCollected).minus(
    prevDetail.summary.totalInterestCollected,
  );
  const principalDelta = new Decimal(nextDetail.summary.totalPrincipalRecovered).minus(
    prevDetail.summary.totalPrincipalRecovered,
  );
  const totalDelta = new Decimal(nextDetail.summary.totalAmountReceived).minus(
    prevDetail.summary.totalAmountReceived,
  );

  doc.paymentHistory.push({
    id: doc.nextIds.history++,
    loanId: loan.id,
    installmentId: inst.id,
    serialNumber: inst.serialNumber,
    actionType:
      nextStatus === 'PAID'
        ? 'MARKED_PAID'
        : nextStatus === 'NOT_PAID'
          ? 'MARKED_UNPAID'
          : inst.closureType === 'SETTLED'
            ? 'SETTLED_CLOSURE'
            : 'STOPPED_CLOSURE',
    previousStatus: prevStatus,
    newStatus: nextStatus,
    interestDelta: toMoneyString(interestDelta),
    principalDelta: toMoneyString(principalDelta),
    totalDelta: toMoneyString(totalDelta),
    paymentDate: inst.actualPaidDate,
    receiptNumber: inst.receiptNumber,
    reason: String(payload.reason || '').trim(),
    performedBy: activeWorkspace || 'drive-user',
    createdAt: now,
  });

  await persistLedgerNow();
  return nextDetail;
}

export async function commitExcelImportInDrive(
  loansToImport: ExcelImportPreviewLoan[],
): Promise<{ importedCount: number; loanIds: number[] }> {
  const doc = requireLedger();
  const now = new Date().toISOString();
  const loanIds: number[] = [];

  for (const item of loansToImport) {
    const customer: StoredCustomer = {
      id: doc.nextIds.customer++,
      fullName: item.customerName.trim() || 'Imported Customer',
      mobileNumber: (item.mobileNumber || '').trim(),
      notes: 'Imported from Excel',
      createdAt: now,
      updatedAt: now,
    };
    doc.customers.push(customer);

    const dueDay = Number((item.firstInstallmentDate || '2025-01-01').slice(8, 10)) || 1;
    const loan: StoredLoan = {
      id: doc.nextIds.loan++,
      customerId: customer.id,
      accountNumber: generateAccountNumber(doc),
      loanStartDate: item.loanStartDate || getTodayIsoDate(),
      firstInstallmentDate: item.firstInstallmentDate || addMonthsToIsoDate(getTodayIsoDate(), 1),
      paymentDueDay: dueDay,
      originalPrincipal: toMoneyString(item.originalPrincipal),
      interestPerLakh: toMoneyString(item.interestPerLakh),
      principalReductionPerLakh: toMoneyString(item.principalReductionPerLakh),
      tenureMonths: Math.max(1, item.tenureMonths || item.installments.length || 36),
      calculationMethod: item.calculationMethod || 'ORIGINAL_PRINCIPAL_FLAT',
      loanStatus: 'ACTIVE',
      settlementAmount: null,
      settlementDate: null,
      closureNotes: null,
      createdAt: now,
      updatedAt: now,
    };
    doc.loans.push(loan);
    loanIds.push(loan.id);

    for (const row of item.installments) {
      doc.installments.push({
        id: doc.nextIds.installment++,
        loanId: loan.id,
        serialNumber: row.serialNumber,
        dueDate: row.dueDate,
        status: row.status,
        actualPaidDate: row.status === 'PAID' ? row.actualPaidDate || row.dueDate : null,
        closureType: row.status === 'CLOSED' ? 'STOPPED' : null,
        settlementAmount: null,
        receiptNumber: row.status === 'PAID' ? generateReceiptNumber(loan.id, row.serialNumber) : null,
        notes: row.hasDiscrepancy ? 'Imported with balance recalculated' : '',
        updatedAt: now,
      });
    }

    const detail = buildLoanDetail(doc, loan);
    loan.loanStatus = detail.summary.loanStatus;

    doc.paymentHistory.push({
      id: doc.nextIds.history++,
      loanId: loan.id,
      installmentId: null,
      serialNumber: null,
      actionType: 'EXCEL_IMPORTED',
      previousStatus: null,
      newStatus: loan.loanStatus,
      interestDelta: '0.00',
      principalDelta: '0.00',
      totalDelta: '0.00',
      paymentDate: getTodayIsoDate(),
      receiptNumber: null,
      reason: `Imported ${item.installments.length} installments from Excel`,
      performedBy: activeWorkspace || 'drive-user',
      createdAt: now,
    });
  }

  await persistLedgerNow();
  return { importedCount: loanIds.length, loanIds };
}

export function getBackupObjectLocal(): DriveLedgerDocument {
  const doc = requireLedger();
  return { ...doc, exportedAt: new Date().toISOString() };
}

export async function restoreBackupInDrive(raw: unknown): Promise<{
  customersRestored: number;
  loansRestored: number;
  installmentsRestored: number;
}> {
  const workspace = activeWorkspace || 'default';
  const nextDoc = parseMaybeLegacyLedger(raw, workspace);
  // Preserve existing Drive document metadata if restoring a backup that predates them
  if (nextDoc.documents.length === 0 && ledger?.documents.length) {
    nextDoc.documents = ledger.documents.filter((d) =>
      nextDoc.loans.some((l) => l.id === d.loanId),
    );
  }
  ledger = nextDoc;
  await persistLedgerNow();
  return {
    customersRestored: nextDoc.customers.length,
    loansRestored: nextDoc.loans.length,
    installmentsRestored: nextDoc.installments.length,
  };
}

export function listCustomerDocumentsLocal(loanId: number): CustomerDocumentRecord[] {
  const doc = requireLedger();
  return doc.documents
    .filter((d) => d.loanId === loanId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map(({ driveFileId: _ignored, ...rest }) => rest);
}

export async function uploadCustomerDocumentToDriveStore(
  loanId: number,
  file: File,
  meta: { docType: CustomerDocumentType; title: string; notes: string },
): Promise<CustomerDocumentRecord> {
  const token = requireToken();
  const doc = requireLedger();
  const folders = activeFolders!;
  const loan = doc.loans.find((l) => l.id === loanId);
  if (!loan) throw new Error('Loan account not found.');
  const customer = doc.customers.find((c) => c.id === loan.customerId);

  const localDocId = doc.nextIds.document++;
  const createdFile = await uploadDocumentToDrive(token, folders, file, {
    filename: file.name,
    mimeType: file.type || 'application/octet-stream',
    localDocId,
    customerName: customer?.fullName || 'Customer',
    accountNumber: loan.accountNumber,
    docType: meta.docType,
  });

  const entry: StoredDocumentEntry = {
    id: localDocId,
    customerId: loan.customerId,
    loanId: loan.id,
    docType: meta.docType,
    title: meta.title.trim() || file.name.replace(/\.[^.]+$/, ''),
    originalFilename: file.name,
    mimeType: file.type || 'application/octet-stream',
    sizeBytes: file.size,
    notes: meta.notes.trim(),
    uploadedBy: activeWorkspace || 'drive-user',
    createdAt: new Date().toISOString(),
    driveFileId: createdFile.id,
  };
  doc.documents.unshift(entry);
  await persistLedgerNow();

  const { driveFileId: _ignored, ...publicRec } = entry;
  return publicRec;
}

export async function deleteCustomerDocumentFromDriveStore(
  loanId: number,
  docId: number,
): Promise<void> {
  const token = requireToken();
  const doc = requireLedger();
  const target = doc.documents.find((d) => d.loanId === loanId && d.id === docId);
  if (!target) throw new Error('Document not found.');

  if (target.driveFileId) {
    try {
      await deleteDriveFile(token, target.driveFileId);
    } catch (err) {
      if (err instanceof DriveAuthError) {
        authExpiredHandler?.();
        throw err;
      }
      // Continue removing metadata if already deleted directly in Google Drive
    }
  }

  doc.documents = doc.documents.filter((d) => !(d.loanId === loanId && d.id === docId));
  await persistLedgerNow();
}

export async function fetchCustomerDocumentBlobFromDriveStore(
  loanId: number,
  docId: number,
): Promise<Blob> {
  const token = requireToken();
  const doc = requireLedger();
  const target = doc.documents.find((d) => d.loanId === loanId && d.id === docId);
  if (!target || !target.driveFileId) {
    throw new Error('Document not found in Google Drive.');
  }
  try {
    return await downloadDriveFileBlob(token, target.driveFileId);
  } catch (err) {
    if (err instanceof DriveAuthError) authExpiredHandler?.();
    throw err;
  }
}
