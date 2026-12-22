import type {
  CustomerLoanDetail,
  CustomerLoanSummary,
  DateWiseReportRow,
  MonthlyReportRow,
} from '../shared/types.ts';

function sanitizeFilenamePart(raw: string, fallback: string): string {
  const cleaned = String(raw || '').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 60);
  return cleaned || fallback;
}

/**
 * Neutralize spreadsheet formula injection characters before RFC-4180 CSV quoting.
 */
function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let str = String(value);
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function buildCsvContent(headers: string[], rows: Array<Array<unknown>>): string {
  const lines: string[] = [headers.map(escapeCsvCell).join(',')];
  for (const row of rows) {
    lines.push(row.map(escapeCsvCell).join(','));
  }
  // UTF-8 BOM helps Microsoft Excel display the ₹ symbol and Unicode names properly
  return `\uFEFF${lines.join('\r\n')}`;
}

function triggerFileDownload(blob: Blob, filename: string): void {
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
}

export function downloadCsv(filename: string, headers: string[], rows: Array<Array<unknown>>): void {
  const csv = buildCsvContent(headers, rows);
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  triggerFileDownload(blob, filename);
}

export function downloadJson(filename: string, data: unknown): void {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json;charset=utf-8' });
  triggerFileDownload(blob, filename);
}

export function exportLoansSummaryCsv(loans: CustomerLoanSummary[], filename = 'FinLedger_Customers.csv'): void {
  const headers = [
    'Account No',
    'Customer Name',
    'Mobile',
    'Loan Start Date',
    'Original Principal',
    'Monthly Interest',
    'Monthly Principal',
    'Monthly Installment',
    'Paid Installments',
    'Tenure Months',
    'Interest Collected',
    'Principal Recovered',
    'Total Received',
    'Outstanding Principal',
    'Pending Amount',
    'Overdue Count',
    'Status',
  ];
  const rows = loans.map((l) => [
    l.accountNumber,
    l.fullName,
    l.mobileNumber,
    l.loanStartDate,
    l.originalPrincipal,
    l.monthlyInterest,
    l.monthlyPrincipalDeduction,
    l.monthlyInstallment,
    l.paidInstallments,
    l.tenureMonths,
    l.totalInterestCollected,
    l.totalPrincipalRecovered,
    l.totalAmountReceived,
    l.currentOutstandingPrincipal,
    l.totalPendingAmount,
    l.overdueInstallments,
    l.loanStatus,
  ]);
  downloadCsv(filename, headers, rows);
}

export function exportCustomerScheduleCsv(detail: CustomerLoanDetail): void {
  const acc = sanitizeFilenamePart(detail.summary.accountNumber, 'Account');
  const headers = [
    'Serial No',
    'Due Date',
    'Opening Principal',
    'Interest',
    'Principal Deduction',
    'Total Due',
    'Status',
    'Closure Type',
    'Settlement Amount',
    'Actual Paid Date',
    'Closing Principal',
    'Receipt No',
  ];
  const rows = detail.installments.map((inst) => [
    inst.serialNumber,
    inst.dueDate,
    inst.openingPrincipal,
    inst.interestAmount,
    inst.principalDeduction,
    inst.totalDue,
    inst.status,
    inst.closureType || '',
    inst.settlementAmount ?? '',
    inst.actualPaidDate || '',
    inst.closingPrincipal,
    inst.receiptNumber || '',
  ]);
  downloadCsv(`Schedule_${acc}.csv`, headers, rows);
}

export function exportCustomerJson(detail: CustomerLoanDetail): void {
  const acc = sanitizeFilenamePart(detail.summary.accountNumber, 'Account');
  downloadJson(`Customer_${acc}.json`, detail);
}

export function exportMonthlyReportCsv(rows: MonthlyReportRow[]): void {
  downloadCsv(
    `FinLedger_Monthly_Report_${new Date().toISOString().slice(0, 10)}.csv`,
    ['Month', 'Paid Installments', 'Interest Collected', 'Principal Recovered', 'Total Collected'],
    rows.map((r) => [r.month, r.paidCount, r.interestCollected, r.principalRecovered, r.totalCollected]),
  );
}

export function exportDateWiseReportCsv(rows: DateWiseReportRow[]): void {
  downloadCsv(
    `FinLedger_DateWise_Report_${new Date().toISOString().slice(0, 10)}.csv`,
    ['Payment Date', 'Customer Name', 'Account No', 'Installment #', 'Receipt No', 'Interest', 'Principal', 'Total Paid'],
    rows.map((r) => [
      r.date,
      r.customerName,
      r.accountNumber,
      r.serialNumber,
      r.receiptNumber || '',
      r.interestAmount,
      r.principalDeduction,
      r.totalAmount,
    ]),
  );
}
