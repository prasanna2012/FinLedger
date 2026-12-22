import type {
  CustomerDocumentRecord,
  CustomerDocumentType,
  CustomerLoanDetail,
  CustomerLoanSummary,
  DashboardMetrics,
  DateWiseReportRow,
  ExcelImportPreviewLoan,
  ExcelImportPreviewResponse,
  MonthlyReportRow,
} from '../shared/types.ts';
import {
  commitExcelImportInDrive,
  createLoanInDrive,
  deleteCustomerDocumentFromDriveStore,
  deleteLoanInDrive,
  fetchCustomerDocumentBlobFromDriveStore,
  getAllLoanDetailsLocal,
  getBackupObjectLocal,
  getDashboardMetricsLocal,
  getLoanDetailLocal,
  getReportsLocal,
  listCustomerDocumentsLocal,
  listLoansLocal,
  restoreBackupInDrive,
  updateInstallmentInDrive,
  updateLoanInDrive,
  uploadCustomerDocumentToDriveStore,
} from './driveStore.ts';

async function downloadBlobFromPost(
  url: string,
  payload: unknown,
  fallbackFilename: string,
): Promise<void> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(typeof err.error === 'string' ? err.error : 'Export failed');
  }
  const blob = await res.blob();
  const disposition = res.headers.get('Content-Disposition') || '';
  const match = /filename="([^"]+)"/.exec(disposition);
  const filename = match ? match[1] : fallbackFilename;

  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
}

async function downloadBlobFromGet(url: string, fallbackFilename: string): Promise<void> {
  const res = await fetch(url);
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(typeof err.error === 'string' ? err.error : 'Download failed');
  }
  const blob = await res.blob();
  const disposition = res.headers.get('Content-Disposition') || '';
  const match = /filename="([^"]+)"/.exec(disposition);
  const filename = match ? match[1] : fallbackFilename;

  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
}

function triggerJsonDownload(data: unknown, filename: string): void {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
}

export const api = {
  getServerHealth: async (): Promise<{ ok: boolean; storage: string; emailAlertsConfigured: boolean }> => {
    const res = await fetch('/api/health');
    if (!res.ok) return { ok: false, storage: 'GOOGLE_DRIVE_ONLY', emailAlertsConfigured: false };
    return res.json();
  },

  sendLoginAlert: async (params: {
    idToken: string;
    workspace: string;
    overrideEmail?: string;
  }): Promise<{ sent: boolean; configured: boolean; toEmail?: string }> => {
    const res = await fetch('/api/auth/notify-login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    if (!res.ok) return { sent: false, configured: false };
    return res.json();
  },

  getDashboard: async (): Promise<DashboardMetrics> => getDashboardMetricsLocal(),

  listLoans: async (params?: { search?: string; status?: string }): Promise<{ loans: CustomerLoanSummary[] }> => ({
    loans: listLoansLocal(params),
  }),

  getLoan: async (loanId: number): Promise<CustomerLoanDetail> => getLoanDetailLocal(loanId),

  createLoan: async (payload: Record<string, unknown>): Promise<CustomerLoanDetail> =>
    createLoanInDrive(payload),

  updateLoan: async (loanId: number, payload: Record<string, unknown>): Promise<CustomerLoanDetail> =>
    updateLoanInDrive(loanId, payload),

  deleteLoan: async (loanId: number): Promise<{ ok: boolean }> => {
    await deleteLoanInDrive(loanId);
    return { ok: true };
  },

  updateInstallment: async (
    loanId: number,
    installmentId: number,
    payload: Record<string, unknown>,
  ): Promise<CustomerLoanDetail> => updateInstallmentInDrive(loanId, installmentId, payload),

  getReports: async (
    from?: string,
    to?: string,
  ): Promise<{
    monthly: MonthlyReportRow[];
    dateWise: DateWiseReportRow[];
    customerWise: CustomerLoanSummary[];
  }> => getReportsLocal(from, to),

  previewExcelImport: async (file: File): Promise<ExcelImportPreviewResponse> => {
    const formData = new FormData();
    formData.append('file', file);
    const res = await fetch('/api/import/excel/preview', {
      method: 'POST',
      body: formData,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(typeof data.error === 'string' ? data.error : 'Excel preview failed');
    }
    return data as ExcelImportPreviewResponse;
  },

  recalculateExcelPreview: async (loan: ExcelImportPreviewLoan): Promise<{ loan: ExcelImportPreviewLoan }> => {
    const res = await fetch('/api/import/excel/recalculate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ loan }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(typeof data.error === 'string' ? data.error : 'Recalculation failed');
    }
    return data as { loan: ExcelImportPreviewLoan };
  },

  commitExcelImport: async (loans: ExcelImportPreviewLoan[]): Promise<{ importedCount: number; loanIds: number[] }> =>
    commitExcelImportInDrive(loans),

  restoreBackup: async (
    backupJson: unknown,
  ): Promise<{ customersRestored: number; loansRestored: number; installmentsRestored: number }> =>
    restoreBackupInDrive(backupJson),

  downloadCustomerStatementPdf: async (loanId: number, accountNumber: string): Promise<void> => {
    const detail = getLoanDetailLocal(loanId);
    await downloadBlobFromPost('/api/export/statement.pdf', { detail }, `Statement_${accountNumber}.pdf`);
  },

  downloadReceiptPdf: async (loanId: number, installmentId: number, receiptNo: string): Promise<void> => {
    const detail = getLoanDetailLocal(loanId);
    await downloadBlobFromPost('/api/export/receipt.pdf', { detail, installmentId }, `Receipt_${receiptNo}.pdf`);
  },

  downloadExcelExport: async (): Promise<void> => {
    const details = getAllLoanDetailsLocal();
    await downloadBlobFromPost('/api/export/excel', { details }, 'FinLedger_Loan_Portfolio.xlsx');
  },

  downloadCustomerExcelExport: async (loanId: number, accountNumber: string): Promise<void> => {
    const detail = getLoanDetailLocal(loanId);
    const filename = `Ledger_${accountNumber}.xlsx`;
    await downloadBlobFromPost('/api/export/excel', { details: [detail], filename }, filename);
  },

  downloadPortfolioPdf: async (): Promise<void> => {
    const metrics = getDashboardMetricsLocal();
    const loans = listLoansLocal();
    await downloadBlobFromPost('/api/export/portfolio.pdf', { metrics, loans }, 'FinLedger_Portfolio_Report.pdf');
  },

  downloadImportTemplate: async (): Promise<void> => {
    await downloadBlobFromGet('/api/import/template.xlsx', 'Book1f_Template.xlsx');
  },

  downloadBackupJson: async (): Promise<void> => {
    const backup = getBackupObjectLocal();
    const safeWs = (backup.workspace || 'ledger').replace(/[^a-zA-Z0-9._-]/g, '_');
    triggerJsonDownload(backup, `finledger-${safeWs}-${new Date().toISOString().slice(0, 10)}.json`);
  },

  getBackupJson: async (): Promise<Record<string, unknown>> =>
    getBackupObjectLocal() as unknown as Record<string, unknown>,

  listCustomerDocuments: async (loanId: number): Promise<{ documents: CustomerDocumentRecord[] }> => ({
    documents: listCustomerDocumentsLocal(loanId),
  }),

  uploadCustomerDocument: async (
    loanId: number,
    file: File,
    meta: { docType: CustomerDocumentType; title: string; notes: string },
  ): Promise<{ document: CustomerDocumentRecord }> => {
    const document = await uploadCustomerDocumentToDriveStore(loanId, file, meta);
    return { document };
  },

  deleteCustomerDocument: async (loanId: number, docId: number): Promise<{ ok: boolean }> => {
    await deleteCustomerDocumentFromDriveStore(loanId, docId);
    return { ok: true };
  },

  downloadCustomerDocument: async (loanId: number, docId: number, filename: string): Promise<void> => {
    const blob = await fetchCustomerDocumentBlobFromDriveStore(loanId, docId);
    const objectUrl = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = objectUrl;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
  },

  fetchCustomerDocumentBlob: async (loanId: number, docId: number): Promise<Blob> =>
    fetchCustomerDocumentBlobFromDriveStore(loanId, docId),

  fetchCustomerDocumentBlobUrl: async (loanId: number, docId: number): Promise<string> => {
    const blob = await fetchCustomerDocumentBlobFromDriveStore(loanId, docId);
    return URL.createObjectURL(blob);
  },
};
