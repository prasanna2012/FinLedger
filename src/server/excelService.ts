import crypto from 'crypto';
import Decimal from 'decimal.js';
import ExcelJS from 'exceljs';
import type {
  CustomerLoanDetail,
  ExcelImportPreviewLoan,
  ExcelImportPreviewResponse,
  PaymentStatus,
} from '../shared/types.ts';
import {
  addMonthsToIsoDate,
  getTodayIsoDate,
  recalculateLoanSchedule,
  toMoneyNumber,
  type RawInstallmentState,
} from '../shared/loanEngine.ts';

function extractCellPrimitive(cell: ExcelJS.Cell): unknown {
  const val = cell.value;
  if (val === null || val === undefined) return null;
  if (val instanceof Date) return val;
  if (typeof val === 'object') {
    if ('error' in val) return null;
    if ('result' in val) {
      const res = (val as { result?: unknown }).result;
      if (res === undefined || res === null) return null;
      if (typeof res === 'object' && res !== null && 'error' in res) return null;
      if (typeof res === 'object' && res !== null && 'richText' in res && Array.isArray((res as { richText: Array<{ text: string }> }).richText)) {
        return (res as { richText: Array<{ text: string }> }).richText.map((rt) => rt.text).join('');
      }
      return res;
    }
    if ('richText' in val && Array.isArray(val.richText)) {
      return val.richText.map((rt) => rt.text).join('');
    }
    if ('text' in val && typeof val.text === 'string') return val.text;
    // Formula cell without cached result
    if ('formula' in val || 'sharedFormula' in val) {
      return null;
    }
    return null;
  }
  return val;
}

function parseNumber(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null;
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  let cleaned = String(val)
    .replace(/₹/g, '')
    .replace(/INR/gi, '')
    .replace(/Rs\.?/gi, '')
    .replace(/\/-/g, '')
    .replace(/,/g, '')
    .replace(/\s+/g, '')
    .trim();
  if (!cleaned) return null;
  // Handle accounting negatives like (2500)
  if (/^\(.+\)$/.test(cleaned)) {
    cleaned = '-' + cleaned.slice(1, -1);
  }
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

const MONTH_MAP: Record<string, number> = {
  jan: 1, january: 1,
  feb: 2, february: 2,
  mar: 3, march: 3,
  apr: 4, april: 4,
  may: 5,
  jun: 6, june: 6,
  jul: 7, july: 7,
  aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  oct: 10, october: 10,
  nov: 11, november: 11,
  dec: 12, december: 12,
};

function parseIsoDate(val: unknown): string | null {
  if (val === null || val === undefined || val === '') return null;
  if (val instanceof Date && !Number.isNaN(val.getTime())) {
    const y = val.getUTCFullYear();
    const m = String(val.getUTCMonth() + 1).padStart(2, '0');
    const d = String(val.getUTCDate()).padStart(2, '0');
    if (y >= 1990 && y <= 2100) return `${y}-${m}-${d}`;
    return null;
  }
  if (typeof val === 'number' && val > 20000 && val < 90000) {
    const epoch = new Date(Date.UTC(1899, 11, 30));
    epoch.setUTCDate(epoch.getUTCDate() + Math.floor(val));
    const y = epoch.getUTCFullYear();
    const m = String(epoch.getUTCMonth() + 1).padStart(2, '0');
    const d = String(epoch.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  const str = String(val).trim();
  if (!str) return null;

  // YYYY-MM-DD or YYYY/MM/DD
  const isoMatch = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/.exec(str);
  if (isoMatch) {
    const y = Number(isoMatch[1]);
    const m = Number(isoMatch[2]);
    const d = Number(isoMatch[3]);
    if (m >= 1 && m <= 12 && d >= 1 && d <= 31) {
      return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
  }

  // DD/MM/YYYY or DD-MM-YYYY or DD.MM.YY (Indian standard DD/MM first unless second part > 12)
  const dmyMatch = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/.exec(str);
  if (dmyMatch) {
    let part1 = Number(dmyMatch[1]);
    let part2 = Number(dmyMatch[2]);
    let year = Number(dmyMatch[3]);
    if (year < 100) year += 2000;
    // If part2 > 12 and part1 <= 12, it must be MM/DD/YYYY
    if (part2 > 12 && part1 <= 12) {
      const tmp = part1;
      part1 = part2;
      part2 = tmp;
    }
    if (part2 >= 1 && part2 <= 12 && part1 >= 1 && part1 <= 31 && year >= 1990 && year <= 2100) {
      return `${year}-${String(part2).padStart(2, '0')}-${String(part1).padStart(2, '0')}`;
    }
  }

  // DD-MMM-YYYY or DD MMM YY (e.g. 14-Feb-2025, 1 Feb 25)
  const dMonY = /^(\d{1,2})[\s/-]+([a-zA-Z]{3,9})[\s,/-]+(\d{2,4})$/.exec(str);
  if (dMonY) {
    const day = Number(dMonY[1]);
    const month = MONTH_MAP[dMonY[2].toLowerCase()];
    let year = Number(dMonY[3]);
    if (year < 100) year += 2000;
    if (month && day >= 1 && day <= 31 && year >= 1990 && year <= 2100) {
      return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    }
  }

  // MMM-YY or MMM YYYY (e.g. Feb-25, February 2025)
  const monY = /^([a-zA-Z]{3,9})[\s/-]+(\d{2,4})$/.exec(str);
  if (monY) {
    const month = MONTH_MAP[monY[1].toLowerCase()];
    let year = Number(monY[2]);
    if (year < 100) year += 2000;
    if (month && year >= 1990 && year <= 2100) {
      return `${year}-${String(month).padStart(2, '0')}-01`;
    }
  }

  return null;
}

function normalizeStatus(
  val: unknown,
  actualPaidDate: string | null = null,
  paidAmountHint: number | null = null,
): PaymentStatus {
  const s = String(val ?? '')
    .trim()
    .toUpperCase()
    .replace(/[_-]+/g, ' ');

  if (s) {
    if (s === 'CLOSED' || s.includes('CLOSE') || s.includes('SETTLED') || s.includes('STOP') || s.includes('FOREC')) {
      return 'CLOSED';
    }
    if (
      s === 'NOT PAID' ||
      s === 'UNPAID' ||
      s.includes('NOT PAID') ||
      s.includes('UNPAID') ||
      s.includes('PENDING') ||
      s.includes('OVERDUE') ||
      s.includes('NOT RECD') ||
      s.includes('NOT RECEIVED') ||
      s === 'DUE' ||
      s === 'NO' ||
      s === 'N' ||
      s === 'NP' ||
      s === '0' ||
      s === '-' ||
      s === 'FALSE'
    ) {
      return 'NOT_PAID';
    }
    if (
      s === 'PAID' ||
      s.includes('PAID') ||
      s.includes('RECEIVED') ||
      s.includes('RECD') ||
      s.includes('DONE') ||
      s.includes('CLEAR') ||
      s.includes('COMPLET') ||
      s === 'CASH' ||
      s === 'UPI' ||
      s === 'BANK' ||
      s === 'ONLINE' ||
      s === 'NEFT' ||
      s === 'IMPS' ||
      s === 'CHEQUE' ||
      s === 'YES' ||
      s === 'Y' ||
      s === 'P' ||
      s === 'OK' ||
      s === '1' ||
      s === 'TRUE' ||
      s === '✓' ||
      s === '✔'
    ) {
      return 'PAID';
    }
  }

  // If status cell is blank/missing, infer PAID if an actual payment date is present
  if (actualPaidDate) {
    return 'PAID';
  }
  // If status cell is blank and a dedicated paid amount column has > 0
  if (!s && paidAmountHint !== null && paidAmountHint > 0) {
    return 'PAID';
  }
  return 'NOT_PAID';
}

interface ParsedRow {
  serialNumber: number;
  customerName?: string;
  mobileNumber?: string;
  loanStartDate?: string | null;
  originalPrincipal?: number | null;
  openingPrincipal?: number | null;
  dueDate: string | null;
  interestAmount: number | null;
  principalDeduction: number | null;
  installmentAmount: number | null;
  paidAmountCol: number | null;
  status: PaymentStatus;
  actualPaidDate: string | null;
  excelBalance: number | null;
}

function buildPreviewLoan(params: {
  customerName: string;
  mobileNumber: string;
  loanStartDate: string;
  originalPrincipal: number;
  interestPerLakh: number;
  principalReductionPerLakh: number;
  tenureMonths: number;
  rows: ParsedRow[];
  warnings: string[];
}): ExcelImportPreviewLoan {
  const sortedRows = [...params.rows].sort((a, b) => a.serialNumber - b.serialNumber);
  const firstInstallmentDate =
    sortedRows.find((r) => r.dueDate)?.dueDate || addMonthsToIsoDate(params.loanStartDate, 1);
  const dueDay = Number(firstInstallmentDate.slice(8, 10)) || 1;
  const tenureMonths = Math.max(sortedRows.length, params.tenureMonths || 36);

  const rowBySerial = new Map<number, ParsedRow>();
  sortedRows.forEach((r, idx) => {
    const key = r.serialNumber > 0 && !rowBySerial.has(r.serialNumber) ? r.serialNumber : idx + 1;
    rowBySerial.set(key, r);
  });

  const rawSchedule: RawInstallmentState[] = [];
  const excelBalanceMap = new Map<number, number | null>();

  for (let i = 0; i < tenureMonths; i++) {
    const serial = i + 1;
    const row = rowBySerial.get(serial);
    const fallbackDue = i === 0 ? firstInstallmentDate : addMonthsToIsoDate(firstInstallmentDate, i, dueDay);
    if (row) {
      excelBalanceMap.set(serial, row.excelBalance);
      rawSchedule.push({
        serialNumber: serial,
        dueDate: row.dueDate || fallbackDue,
        status: row.status,
        actualPaidDate: row.status === 'PAID' ? row.actualPaidDate || row.dueDate || fallbackDue : null,
        closureType: row.status === 'CLOSED' ? 'STOPPED' : null,
        settlementAmount: null,
      });
    } else {
      excelBalanceMap.set(serial, null);
      rawSchedule.push({
        serialNumber: serial,
        dueDate: fallbackDue,
        status: 'NOT_PAID',
        actualPaidDate: null,
        closureType: null,
        settlementAmount: null,
      });
    }
  }

  const computed = recalculateLoanSchedule(
    {
      originalPrincipal: params.originalPrincipal,
      interestPerLakh: params.interestPerLakh,
      principalReductionPerLakh: params.principalReductionPerLakh,
      calculationMethod: 'ORIGINAL_PRINCIPAL_FLAT',
    },
    rawSchedule,
  );

  let discrepancyCount = 0;
  let excelFinalBalance: number | null = null;

  const installments = computed.installments.map((inst) => {
    const excelBal = excelBalanceMap.get(inst.serialNumber) ?? null;
    if (excelBal !== null) {
      excelFinalBalance = excelBal;
    }
    const recalcBal = toMoneyNumber(inst.closingPrincipal);
    const diff =
      excelBal !== null
        ? Number(new Decimal(excelBal).minus(recalcBal).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2))
        : 0;
    const hasDiscrepancy = excelBal !== null && Math.abs(diff) >= 0.01;
    if (hasDiscrepancy) discrepancyCount += 1;

    return {
      serialNumber: inst.serialNumber,
      dueDate: inst.dueDate,
      status: inst.status,
      actualPaidDate: inst.actualPaidDate,
      excelReportedBalance: excelBal,
      recalculatedClosingBalance: recalcBal,
      interestAmount: toMoneyNumber(inst.interestAmount),
      principalDeduction: toMoneyNumber(inst.principalDeduction),
      totalDue: toMoneyNumber(inst.totalDue),
      hasDiscrepancy,
      discrepancyAmount: diff,
    };
  });

  if (discrepancyCount > 0) {
    params.warnings.push(
      `Flagged ${discrepancyCount} row(s) where Excel's principal balance differed from the confirmed payment recalculation.`,
    );
  }

  return {
    tempId: crypto.randomUUID(),
    customerName: params.customerName,
    mobileNumber: params.mobileNumber,
    loanStartDate: params.loanStartDate,
    firstInstallmentDate,
    originalPrincipal: params.originalPrincipal,
    interestPerLakh: params.interestPerLakh,
    principalReductionPerLakh: params.principalReductionPerLakh,
    tenureMonths,
    calculationMethod: 'ORIGINAL_PRINCIPAL_FLAT',
    installments,
    paidCount: computed.paidInstallments,
    notPaidCount: computed.pendingInstallments,
    closedCount: computed.closedInstallments,
    excelFinalBalance,
    recalculatedOutstandingPrincipal: toMoneyNumber(computed.currentOutstandingPrincipal),
    recalculatedInterestCollected: toMoneyNumber(computed.totalInterestCollected),
    recalculatedPrincipalRecovered: toMoneyNumber(computed.totalPrincipalRecovered),
    recalculatedTotalReceived: toMoneyNumber(computed.totalAmountReceived),
    discrepancyCount,
    warnings: params.warnings,
  };
}

export function recalculatePreviewLoan(loan: ExcelImportPreviewLoan): ExcelImportPreviewLoan {
  const originalPrincipal = Math.max(1, Number(loan.originalPrincipal) || 100000);
  const interestPerLakh = Math.max(0, Number(loan.interestPerLakh) || 0);
  const principalReductionPerLakh = Math.max(0, Number(loan.principalReductionPerLakh) || 0);
  const tenureMonths = Math.max(1, Math.min(360, Math.floor(Number(loan.tenureMonths) || loan.installments.length || 36)));
  const firstInstallmentDate = /^\d{4}-\d{2}-\d{2}$/.test(loan.firstInstallmentDate)
    ? loan.firstInstallmentDate
    : addMonthsToIsoDate(loan.loanStartDate || getTodayIsoDate(), 1);
  const dueDay = Number(firstInstallmentDate.slice(8, 10)) || 1;

  const existingBySerial = new Map<number, ExcelImportPreviewLoan['installments'][number]>();
  for (const inst of loan.installments) {
    existingBySerial.set(inst.serialNumber, inst);
  }

  const rawSchedule: RawInstallmentState[] = [];
  for (let i = 0; i < tenureMonths; i++) {
    const serial = i + 1;
    const prev = existingBySerial.get(serial);
    const fallbackDue = i === 0 ? firstInstallmentDate : addMonthsToIsoDate(firstInstallmentDate, i, dueDay);
    const status: PaymentStatus = prev?.status || 'NOT_PAID';
    const dueDate = prev?.dueDate || fallbackDue;
    rawSchedule.push({
      serialNumber: serial,
      dueDate,
      status,
      actualPaidDate: status === 'PAID' ? prev?.actualPaidDate || dueDate : null,
      closureType: status === 'CLOSED' ? 'STOPPED' : null,
      settlementAmount: null,
    });
  }

  const computed = recalculateLoanSchedule(
    {
      originalPrincipal,
      interestPerLakh,
      principalReductionPerLakh,
      calculationMethod: loan.calculationMethod || 'ORIGINAL_PRINCIPAL_FLAT',
    },
    rawSchedule,
  );

  let discrepancyCount = 0;
  let excelFinalBalance: number | null = null;

  const installments = computed.installments.map((inst) => {
    const prev = existingBySerial.get(inst.serialNumber);
    const excelBal = prev?.excelReportedBalance ?? null;
    if (excelBal !== null) {
      excelFinalBalance = excelBal;
    }
    const recalcBal = toMoneyNumber(inst.closingPrincipal);
    const diff =
      excelBal !== null
        ? Number(new Decimal(excelBal).minus(recalcBal).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2))
        : 0;
    const hasDiscrepancy = excelBal !== null && Math.abs(diff) >= 0.01;
    if (hasDiscrepancy) discrepancyCount += 1;

    return {
      serialNumber: inst.serialNumber,
      dueDate: inst.dueDate,
      status: inst.status,
      actualPaidDate: inst.actualPaidDate,
      excelReportedBalance: excelBal,
      recalculatedClosingBalance: recalcBal,
      interestAmount: toMoneyNumber(inst.interestAmount),
      principalDeduction: toMoneyNumber(inst.principalDeduction),
      totalDue: toMoneyNumber(inst.totalDue),
      hasDiscrepancy,
      discrepancyAmount: diff,
    };
  });

  const nonDiscrepancyWarnings = loan.warnings.filter(
    (w) => !w.startsWith('Flagged '),
  );
  if (discrepancyCount > 0) {
    nonDiscrepancyWarnings.push(
      `Flagged ${discrepancyCount} row(s) where Excel's principal balance differed from the confirmed payment recalculation.`,
    );
  }

  return {
    ...loan,
    originalPrincipal,
    interestPerLakh,
    principalReductionPerLakh,
    tenureMonths,
    firstInstallmentDate,
    installments,
    paidCount: computed.paidInstallments,
    notPaidCount: computed.pendingInstallments,
    closedCount: computed.closedInstallments,
    excelFinalBalance,
    recalculatedOutstandingPrincipal: toMoneyNumber(computed.currentOutstandingPrincipal),
    recalculatedInterestCollected: toMoneyNumber(computed.totalInterestCollected),
    recalculatedPrincipalRecovered: toMoneyNumber(computed.totalPrincipalRecovered),
    recalculatedTotalReceived: toMoneyNumber(computed.totalAmountReceived),
    discrepancyCount,
    warnings: nonDiscrepancyWarnings,
  };
}

function matchHeaderColumns(texts: string[]): { matchedHeaders: number; cols: Record<string, number> } {
  let matchedHeaders = 0;
  const cols: Record<string, number> = {};

  for (let c = 1; c < texts.length; c++) {
    const h = (texts[c] || '')
      .toLowerCase()
      .replace(/\(.*?\)/g, ' ')
      .replace(/[₹_.:/]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!h) continue;

    if (
      /^(s no|sr no|sl no|no|serial|inst no|emi no|#)$/.test(h) ||
      h.includes('serial') ||
      h.includes('installment no') ||
      h.includes('emi no')
    ) {
      if (!cols.serial) {
        cols.serial = c;
        matchedHeaders++;
      }
    } else if (
      h.includes('customer') ||
      h.includes('borrower') ||
      h.includes('party') ||
      h.includes('client') ||
      h === 'name'
    ) {
      if (!cols.customer) {
        cols.customer = c;
        matchedHeaders++;
      }
    } else if (h.includes('mobile') || h.includes('phone') || h.includes('contact')) {
      if (!cols.mobile) cols.mobile = c;
    } else if (h.includes('loan date') || h.includes('start date') || h.includes('disbursement')) {
      if (!cols.loanDate) {
        cols.loanDate = c;
        matchedHeaders++;
      }
    } else if (
      h.includes('paid date') ||
      h.includes('payment date') ||
      h.includes('actual date') ||
      h.includes('paid on') ||
      h.includes('receipt date') ||
      h.includes('recd date') ||
      h.includes('collection date')
    ) {
      if (!cols.paidDate) {
        cols.paidDate = c;
        matchedHeaders++;
      }
    } else if (
      h.includes('due date') ||
      h.includes('installment date') ||
      h.includes('inst date') ||
      h.includes('emi date') ||
      h.includes('schedule date') ||
      h === 'date' ||
      h === 'month'
    ) {
      if (!cols.dueDate) {
        cols.dueDate = c;
        matchedHeaders++;
      }
    } else if (
      h.includes('original principal') ||
      h.includes('loan amount') ||
      h.includes('loan amt') ||
      h.includes('sanctioned') ||
      h.includes('principal amount')
    ) {
      if (!cols.originalPrincipal) {
        cols.originalPrincipal = c;
        matchedHeaders++;
      }
    } else if (h.includes('opening') || h === 'op bal' || h === 'op principal') {
      if (!cols.opening) {
        cols.opening = c;
        matchedHeaders++;
      }
    } else if (
      h.includes('principal deduction') ||
      h.includes('principal reduction') ||
      h.includes('principal paid') ||
      h.includes('principal recd') ||
      h.includes('prin ded') ||
      h.includes('deduction') ||
      h.includes('reduction') ||
      h === 'principal' ||
      h === 'prin'
    ) {
      if (!cols.principalDeduction) {
        cols.principalDeduction = c;
        matchedHeaders++;
      }
    } else if (
      h.includes('closing') ||
      h.includes('remaining') ||
      h.includes('balance') ||
      h.includes('outstanding') ||
      h === 'bal' ||
      h === 'cl bal'
    ) {
      if (!cols.balance) {
        cols.balance = c;
        matchedHeaders++;
      }
    } else if (h.includes('interest') || h === 'int') {
      if (!cols.interest) {
        cols.interest = c;
        matchedHeaders++;
      }
    } else if (h.includes('paid amount') || h.includes('amount paid') || h.includes('received') || h.includes('collection')) {
      if (!cols.paidAmountCol) {
        cols.paidAmountCol = c;
        matchedHeaders++;
      }
    } else if (
      h.includes('installment') ||
      h.includes('total due') ||
      h.includes('emi') ||
      h === 'total' ||
      h === 'amount' ||
      h === 'amt'
    ) {
      if (!cols.installmentAmount) {
        cols.installmentAmount = c;
        matchedHeaders++;
      }
    } else if (h.includes('status') || h.includes('paid not paid') || h === 'paid' || h.includes('remarks')) {
      if (!cols.status) {
        cols.status = c;
        matchedHeaders++;
      }
    }
  }

  return { matchedHeaders, cols };
}

function getNextNonEmptyCell(row: ExcelJS.Row, startCol: number, maxLookahead = 4): unknown {
  for (let offset = 1; offset <= maxLookahead; offset++) {
    const val = extractCellPrimitive(row.getCell(startCol + offset));
    if (val !== null && val !== undefined && String(val).trim() !== '') {
      return val;
    }
  }
  return null;
}

function parseCsvToWorkbook(buffer: Buffer): ExcelJS.Workbook {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Imported CSV');
  const text = buffer.toString('utf8');
  const lines = text.split(/\r?\n/);
  for (const line of lines) {
    if (!line.trim()) {
      ws.addRow([]);
      continue;
    }
    const cells: string[] = [];
    let current = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === ',' && !inQuotes) {
        cells.push(current.trim());
        current = '';
      } else {
        current += ch;
      }
    }
    cells.push(current.trim());
    ws.addRow(cells);
  }
  return wb;
}

export async function parseExcelWorkbook(buffer: Buffer, filename: string): Promise<ExcelImportPreviewResponse> {
  const lowerName = filename.toLowerCase();
  if (lowerName.endsWith('.xls') && !lowerName.endsWith('.xlsx')) {
    throw new Error('Legacy .xls format is not supported directly. Please save as .xlsx or .csv in Excel and upload again.');
  }

  let workbook: ExcelJS.Workbook;
  if (lowerName.endsWith('.csv')) {
    workbook = parseCsvToWorkbook(buffer);
  } else {
    workbook = new ExcelJS.Workbook();
    try {
      await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
    } catch {
      throw new Error('Could not read Excel file. Ensure it is a valid .xlsx or .csv workbook.');
    }
  }

  const loans: ExcelImportPreviewLoan[] = [];
  const parseWarnings: string[] = [];

  for (const sheet of workbook.worksheets) {
    if (sheet.rowCount < 2) continue;

    let sheetCustomerName = '';
    let sheetMobile = '';
    let sheetPrincipal: number | null = null;
    let sheetLoanDate: string | null = null;
    let sheetInterestPerLakh: number | null = null;
    let sheetPrincipalRedPerLakh: number | null = null;
    let sheetTenure: number | null = null;

    let headerRowIndex = -1;
    const colMap: Record<string, number> = {};

    const maxScanRow = Math.min(25, sheet.rowCount);
    for (let r = 1; r <= maxScanRow; r++) {
      const row = sheet.getRow(r);
      const texts: string[] = [];
      row.eachCell({ includeEmpty: false }, (cell, colNumber) => {
        const raw = extractCellPrimitive(cell);
        const text = String(raw ?? '').trim();
        texts[colNumber] = text;

        // Handle "Key: Value" inside single cell
        const colonIdx = text.indexOf(':');
        let label = text.toLowerCase().trim();
        let inlineVal: unknown = null;
        if (colonIdx > 0 && colonIdx < text.length - 1) {
          label = text.slice(0, colonIdx).toLowerCase().trim();
          inlineVal = text.slice(colonIdx + 1).trim();
        }
        const nextVal = inlineVal ?? getNextNonEmptyCell(row, colNumber);

        if (
          (label === 'customer' ||
            label === 'customer name' ||
            label === 'name' ||
            label === 'borrower' ||
            label === 'borrower name' ||
            label === 'party name' ||
            label === 'client name') &&
          nextVal
        ) {
          if (!sheetCustomerName) sheetCustomerName = String(nextVal).trim();
        }
        if ((label.includes('mobile') || label.includes('phone') || label.includes('contact')) && nextVal) {
          if (!sheetMobile) sheetMobile = String(nextVal).trim();
        }
        if (
          (label.includes('original principal') ||
            label === 'loan amount' ||
            label === 'loan amt' ||
            label === 'principal amount' ||
            label === 'principal' ||
            label === 'sanctioned amount' ||
            label === 'loan') &&
          nextVal
        ) {
          const num = parseNumber(nextVal);
          if (num && num > 0 && !sheetPrincipal) sheetPrincipal = num;
        }
        if (
          (label === 'loan date' ||
            label === 'start date' ||
            label === 'loan start date' ||
            label === 'disbursement date' ||
            label === 'date') &&
          nextVal
        ) {
          const dt = parseIsoDate(nextVal);
          if (dt && !sheetLoanDate) sheetLoanDate = dt;
        }
        if (label.includes('interest per lakh') && nextVal) {
          const num = parseNumber(nextVal);
          if (num !== null) sheetInterestPerLakh = num;
        }
        if ((label.includes('principal reduction') || label.includes('principal deduction')) && nextVal) {
          const num = parseNumber(nextVal);
          if (num !== null) sheetPrincipalRedPerLakh = num;
        }
        if ((label === 'tenure' || label === 'tenure months' || label === 'months') && nextVal) {
          const num = parseNumber(nextVal);
          if (num && num >= 1 && num <= 360) sheetTenure = Math.floor(num);
        }
      });

      const { matchedHeaders, cols } = matchHeaderColumns(texts);
      if (matchedHeaders >= 3) {
        headerRowIndex = r;
        Object.assign(colMap, cols);
        break;
      }
    }

    if (headerRowIndex === -1) {
      parseWarnings.push(`Skipped sheet "${sheet.name}": could not identify installment table headers.`);
      continue;
    }

    const parsedRows: ParsedRow[] = [];
    let autoSerial = 1;

    for (let r = headerRowIndex + 1; r <= sheet.rowCount; r++) {
      const row = sheet.getRow(r);
      const getVal = (key: string) => (colMap[key] ? extractCellPrimitive(row.getCell(colMap[key])) : null);

      const rawCustomer = getVal('customer');
      const rawDue = getVal('dueDate');
      const rawStatus = getVal('status');
      const rawPaidDate = getVal('paidDate');
      const rawAmount = getVal('installmentAmount');
      const rawPaidAmtCol = getVal('paidAmountCol');
      const rawBalance = getVal('balance');
      const rawSerial = getVal('serial');
      const rawInterest = getVal('interest');
      const rawPrincDed = getVal('principalDeduction');
      const rawOpening = getVal('opening');
      const rawOrigPrin = getVal('originalPrincipal');

      // Skip summary / total rows anywhere in the first 3 columns
      const rowPrefixText = [1, 2, 3]
        .map((c) => String(extractCellPrimitive(row.getCell(c)) ?? '').trim().toLowerCase())
        .join(' ');
      if (/\b(total|grand total|sub total|summary)\b/.test(rowPrefixText)) continue;

      if (
        !rawCustomer &&
        !rawDue &&
        !rawStatus &&
        !rawAmount &&
        !rawPaidAmtCol &&
        !rawBalance &&
        !rawSerial &&
        !rawInterest &&
        !rawPrincDed
      ) {
        continue;
      }

      const parsedPaidDate = parseIsoDate(rawPaidDate);
      const parsedPaidAmt = parseNumber(rawPaidAmtCol);
      const parsedSerial = parseNumber(rawSerial);

      const parsedRow: ParsedRow = {
        serialNumber: parsedSerial && parsedSerial > 0 ? Math.floor(parsedSerial) : autoSerial,
        customerName: rawCustomer ? String(rawCustomer).trim() : undefined,
        mobileNumber: getVal('mobile') ? String(getVal('mobile')).trim() : undefined,
        loanStartDate: parseIsoDate(getVal('loanDate')),
        originalPrincipal: parseNumber(rawOrigPrin),
        openingPrincipal: parseNumber(rawOpening),
        dueDate: parseIsoDate(rawDue),
        interestAmount: parseNumber(rawInterest),
        principalDeduction: parseNumber(rawPrincDed),
        installmentAmount: parseNumber(rawAmount) ?? parsedPaidAmt,
        paidAmountCol: parsedPaidAmt,
        status: normalizeStatus(rawStatus, parsedPaidDate, parsedPaidAmt),
        actualPaidDate: parsedPaidDate,
        excelBalance: parseNumber(rawBalance),
      };
      parsedRows.push(parsedRow);
      autoSerial += 1;
    }

    if (parsedRows.length === 0) continue;

    // Group rows by customer if the table contains a customer column with values
    const hasCustomerCol = Boolean(colMap.customer) && parsedRows.some((r) => r.customerName);
    const groups = new Map<string, ParsedRow[]>();

    if (hasCustomerCol) {
      for (const pr of parsedRows) {
        const key = pr.customerName || sheetCustomerName || sheet.name;
        const arr = groups.get(key) ?? [];
        arr.push(pr);
        groups.set(key, arr);
      }
    } else {
      const cleanSheetName = /^sheet\s*\d+$/i.test(sheet.name.trim()) ? '' : sheet.name.trim();
      const name = sheetCustomerName || cleanSheetName || `Imported Customer ${loans.length + 1}`;
      groups.set(name, parsedRows);
    }

    for (const [customerName, groupRows] of groups.entries()) {
      const warnings: string[] = [];
      const normalizedRows = groupRows.map((r, idx) => ({
        ...r,
        serialNumber: hasCustomerCol ? idx + 1 : r.serialNumber,
      }));

      // Infer original principal in strict priority order:
      // 1) Sheet metadata / explicit Original Principal column
      // 2) First row's Opening Principal
      // 3) Reconstructed from first row's Closing Balance + Principal Deduction (if PAID)
      // 4) Inferred from Installment Amount using default ₹5,500 per lakh
      let originalPrincipal =
        sheetPrincipal ??
        normalizedRows.find((r) => r.originalPrincipal && r.originalPrincipal > 0)?.originalPrincipal ??
        normalizedRows.find((r) => r.openingPrincipal && r.openingPrincipal > 0)?.openingPrincipal ??
        null;

      if (!originalPrincipal && normalizedRows[0]?.excelBalance !== null) {
        const r0 = normalizedRows[0];
        if (r0.status === 'PAID' && r0.principalDeduction && r0.principalDeduction > 0) {
          originalPrincipal = Number(new Decimal(r0.excelBalance!).plus(r0.principalDeduction).toFixed(2));
          warnings.push(`Derived original principal (₹${originalPrincipal}) from first row balance + principal deduction.`);
        } else if (r0.status === 'NOT_PAID' && r0.excelBalance && r0.excelBalance > 0) {
          originalPrincipal = r0.excelBalance;
          warnings.push(`Derived original principal (₹${originalPrincipal}) from first unpaid row balance.`);
        }
      }

      if (!originalPrincipal) {
        const sampleInst = normalizedRows.find((r) => r.installmentAmount && r.installmentAmount > 0)?.installmentAmount;
        if (sampleInst) {
          originalPrincipal = Number(new Decimal(sampleInst).div(5500).mul(100000).toDecimalPlaces(0).toFixed(0));
          warnings.push(`Inferred original principal (₹${originalPrincipal}) from installment amount.`);
        } else {
          originalPrincipal = 100000;
          warnings.push('Original principal not found in sheet; defaulted to ₹1,00,000 (editable before saving).');
        }
      }

      // Infer interest per lakh and principal reduction per lakh
      let interestPerLakh = sheetInterestPerLakh ?? 3000;
      let principalReductionPerLakh = sheetPrincipalRedPerLakh ?? 2500;
      const units = new Decimal(originalPrincipal).div(100000);

      const sampleInterestRow = normalizedRows.find((r) => r.interestAmount && r.interestAmount > 0);
      const samplePrincRow = normalizedRows.find((r) => r.principalDeduction && r.principalDeduction > 0);
      const sampleInstRow = normalizedRows.find((r) => r.installmentAmount && r.installmentAmount > 0);

      let detectedInterest = sampleInterestRow?.interestAmount ?? null;
      let detectedPrinc = samplePrincRow?.principalDeduction ?? null;

      // Cross-derive missing component from installment total if one is present
      if (detectedInterest !== null && detectedPrinc === null && sampleInterestRow?.installmentAmount) {
        const diff = sampleInterestRow.installmentAmount - detectedInterest;
        if (diff >= 0) detectedPrinc = diff;
      } else if (detectedPrinc !== null && detectedInterest === null && samplePrincRow?.installmentAmount) {
        const diff = samplePrincRow.installmentAmount - detectedPrinc;
        if (diff >= 0) detectedInterest = diff;
      } else if (detectedPrinc === null && normalizedRows[0]?.openingPrincipal && normalizedRows[0]?.excelBalance !== null && normalizedRows[0]?.status === 'PAID') {
        const diff = normalizedRows[0].openingPrincipal - normalizedRows[0].excelBalance;
        if (diff > 0) detectedPrinc = diff;
      }

      if (detectedInterest !== null && !sheetInterestPerLakh && units.gt(0)) {
        interestPerLakh = Number(new Decimal(detectedInterest).div(units).toDecimalPlaces(2).toFixed(2));
      }
      if (detectedPrinc !== null && !sheetPrincipalRedPerLakh && units.gt(0)) {
        principalReductionPerLakh = Number(new Decimal(detectedPrinc).div(units).toDecimalPlaces(2).toFixed(2));
      }
      // If neither interest nor principal columns exist, only EMI exists and it differs from standard 5500/L:
      if (detectedInterest === null && detectedPrinc === null && !sheetInterestPerLakh && !sheetPrincipalRedPerLakh && sampleInstRow?.installmentAmount && units.gt(0)) {
        const perLakhTotal = new Decimal(sampleInstRow.installmentAmount).div(units);
        if (perLakhTotal.minus(5500).abs().gt(1)) {
          // Preserve 30:25 default ratio when scaling custom EMI
          interestPerLakh = Number(perLakhTotal.mul(3000).div(5500).toDecimalPlaces(2).toFixed(2));
          principalReductionPerLakh = Number(perLakhTotal.minus(interestPerLakh).toDecimalPlaces(2).toFixed(2));
        }
      }

      const firstDue = normalizedRows.find((r) => r.dueDate)?.dueDate;
      const loanStartDate =
        sheetLoanDate ||
        normalizedRows.find((r) => r.loanStartDate)?.loanStartDate ||
        (firstDue ? addMonthsToIsoDate(firstDue, -1) : getTodayIsoDate());

      const mobileNumber = sheetMobile || normalizedRows.find((r) => r.mobileNumber)?.mobileNumber || '';
      const tenureMonths = sheetTenure ?? Math.max(normalizedRows.length, 36);

      loans.push(
        buildPreviewLoan({
          customerName,
          mobileNumber,
          loanStartDate,
          originalPrincipal,
          interestPerLakh,
          principalReductionPerLakh,
          tenureMonths,
          rows: normalizedRows,
          warnings,
        }),
      );
    }
  }

  const totalDiscrepancies = loans.reduce((sum, l) => sum + l.discrepancyCount, 0);

  return {
    filename,
    sheetCount: workbook.worksheets.length,
    loans,
    totalDiscrepancies,
    parseWarnings,
  };
}

export async function generateSampleTemplateWorkbook(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'FinLedger';

  const sheet = wb.addWorksheet('Rajesh Kumar');
  sheet.addRow(['Customer Name', 'Rajesh Kumar']);
  sheet.addRow(['Mobile', '9876543210']);
  sheet.addRow(['Loan Date', '2025-01-01']);
  sheet.addRow(['Original Principal', 100000]);
  sheet.addRow(['Interest Per Lakh', 3000]);
  sheet.addRow(['Principal Reduction Per Lakh', 2500]);
  sheet.addRow([]);
  sheet.addRow([
    'Serial No',
    'Due Date',
    'Opening Principal',
    'Interest',
    'Principal Deduction',
    'Installment Amount',
    'Payment Status',
    'Actual Paid Date',
    'Closing Balance',
  ]);

  let bal = 100000;
  for (let i = 1; i <= 10; i++) {
    const due = addMonthsToIsoDate('2025-02-01', i - 1, 1);
    const isPaid = i <= 7;
    const closing = isPaid ? bal - 2500 : bal;
    const reportedExcelBalance = i === 8 ? bal - 2500 : closing;
    sheet.addRow([i, due, bal, 3000, 2500, 5500, isPaid ? 'PAID' : 'NOT PAID', isPaid ? due : '', reportedExcelBalance]);
    bal = closing;
  }

  const arrBuf = await wb.xlsx.writeBuffer();
  return Buffer.from(arrBuf);
}

export async function exportAllLoansToExcel(details: CustomerLoanDetail[]): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'FinLedger Loan Management System';
  wb.created = new Date();

  const summaries = details.map((d) => d.summary);

  const summarySheet = wb.addWorksheet('Portfolio Summary');
  summarySheet.columns = [
    { header: 'Account No', key: 'accountNumber', width: 16 },
    { header: 'Customer Name', key: 'fullName', width: 24 },
    { header: 'Mobile', key: 'mobileNumber', width: 15 },
    { header: 'Loan Start Date', key: 'loanStartDate', width: 15 },
    { header: 'Original Principal (₹)', key: 'originalPrincipal', width: 20 },
    { header: 'Monthly Interest (₹)', key: 'monthlyInterest', width: 18 },
    { header: 'Monthly Principal (₹)', key: 'monthlyPrincipalDeduction', width: 18 },
    { header: 'Monthly Installment (₹)', key: 'monthlyInstallment', width: 20 },
    { header: 'Paid / Tenure', key: 'paidRatio', width: 14 },
    { header: 'Interest Collected (₹)', key: 'totalInterestCollected', width: 20 },
    { header: 'Principal Recovered (₹)', key: 'totalPrincipalRecovered', width: 20 },
    { header: 'Total Received (₹)', key: 'totalAmountReceived', width: 18 },
    { header: 'Outstanding Principal (₹)', key: 'currentOutstandingPrincipal', width: 22 },
    { header: 'Pending Amount (₹)', key: 'totalPendingAmount', width: 18 },
    { header: 'Status', key: 'loanStatus', width: 12 },
  ];

  const headerRow = summarySheet.getRow(1);
  headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  headerRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F172A' } };

  for (const s of summaries) {
    summarySheet.addRow({
      ...s,
      paidRatio: `${s.paidInstallments} / ${s.tenureMonths}`,
    });
  }

  const usedNames = new Set<string>(['Portfolio Summary']);
  for (const detail of details) {
    const s = detail.summary;

    const baseName = `${s.fullName}`.replace(/[\\/*?:[\]]/g, '').trim().slice(0, 24) || `Loan-${s.loanId}`;
    let sheetName = baseName;
    let counter = 2;
    while (usedNames.has(sheetName)) {
      sheetName = `${baseName.slice(0, 20)} (${counter++})`;
    }
    usedNames.add(sheetName);

    const ws = wb.addWorksheet(sheetName);
    ws.addRow(['Customer Name', detail.summary.fullName, 'Account No', detail.summary.accountNumber]);
    ws.addRow(['Mobile', detail.summary.mobileNumber, 'Loan Start Date', detail.summary.loanStartDate]);
    ws.addRow([
      'Original Principal (₹)',
      detail.summary.originalPrincipal,
      'Outstanding Principal (₹)',
      detail.summary.currentOutstandingPrincipal,
    ]);
    ws.addRow([
      'Total Interest Collected (₹)',
      detail.summary.totalInterestCollected,
      'Total Principal Recovered (₹)',
      detail.summary.totalPrincipalRecovered,
    ]);
    ws.addRow([]);

    const tblHeader = ws.addRow([
      'S.No',
      'Due Date',
      'Opening Principal (₹)',
      'Interest (₹)',
      'Principal Deduction (₹)',
      'Total Due (₹)',
      'Status',
      'Actual Paid Date',
      'Closing Principal (₹)',
      'Receipt No',
    ]);
    tblHeader.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    tblHeader.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F172A' } };

    for (const inst of detail.installments) {
      ws.addRow([
        inst.serialNumber,
        inst.dueDate,
        inst.openingPrincipal,
        inst.interestAmount,
        inst.principalDeduction,
        inst.totalDue,
        inst.status.replace('_', ' '),
        inst.actualPaidDate || '-',
        inst.closingPrincipal,
        inst.receiptNumber || '-',
      ]);
    }

    ws.columns.forEach((col) => {
      col.width = 18;
    });
  }

  const arrBuf = await wb.xlsx.writeBuffer();
  return Buffer.from(arrBuf);
}
