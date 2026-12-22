import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import {
  exportAllLoansToExcel,
  parseExcelWorkbook,
  recalculatePreviewLoan,
} from '../src/server/excelService.ts';
import type { CustomerLoanDetail } from '../src/shared/types.ts';

async function runExcelImportTests() {
  const wb = new ExcelJS.Workbook();
  const s1 = wb.addWorksheet('Suresh Patel');
  s1.addRow(['Customer Name: Suresh Patel', '', 'Mobile', '9811112233']);
  s1.addRow(['Principal Amount', '', 'Rs. 2,00,000/-']);
  s1.addRow(['Loan Date', '01/01/2025']);
  s1.addRow([]);
  s1.addRow([
    'Sl No',
    'Due Date',
    'Opening Principal',
    'Interest',
    'Principal',
    'EMI',
    'Remarks',
    'Paid On',
    'Closing Balance',
  ]);
  const rows1 = [
    [1, '01/02/2025', '2,00,000', '6,000', '5,000', '11,000', 'Paid', '02/02/2025', '1,95,000'],
    [2, '01/03/2025', '1,95,000', '6,000', '5,000', '11,000', 'Cash', '01/03/2025', '1,90,000'],
    [3, '01/04/2025', '1,90,000', '6,000', '5,000', '11,000', '', '03/04/2025', '1,85,000'],
    [4, '01/05/2025', '1,85,000', '6,000', '5,000', '11,000', 'UPI', '01/05/2025', '1,80,000'],
    [5, '01/06/2025', '1,80,000', '6,000', '5,000', '11,000', 'PAID', '01/06/2025', '1,75,000'],
    [6, '01/07/2025', '1,75,000', '6,000', '5,000', '11,000', 'Not Paid', '', '1,70,000'],
  ];
  for (const r of rows1) s1.addRow(r);

  const s2 = wb.addWorksheet('Combined Sheet');
  s2.addRow(['Party Name', 'Due Date', 'Original Principal', 'Interest', 'Principal Deduction', 'Total', 'Status', 'Balance']);
  s2.addRow(['Anita Verma', '15-Feb-2025', 100000, 3000, 2500, { formula: 'D2+E2', result: 5500 }, 'YES', 97500]);
  s2.addRow(['Anita Verma', '15-Mar-2025', 100000, 3000, 2500, 5500, 'PENDING', 97500]);

  const buf = Buffer.from(await wb.xlsx.writeBuffer());
  const preview = await parseExcelWorkbook(buf, 'Book1f.xlsx');

  assert.equal(preview.loans.length, 2, 'Should parse both Suresh Patel and Anita Verma');

  const suresh = preview.loans.find((l) => l.customerName === 'Suresh Patel')!;
  assert.ok(suresh, 'Suresh Patel must be present');
  assert.equal(suresh.originalPrincipal, 200000);
  assert.equal(suresh.interestPerLakh, 3000);
  assert.equal(suresh.principalReductionPerLakh, 2500);
  assert.equal(suresh.paidCount, 5);
  assert.equal(suresh.recalculatedPrincipalRecovered, 25000);
  assert.equal(suresh.recalculatedInterestCollected, 30000);
  assert.equal(suresh.recalculatedTotalReceived, 55000);
  assert.equal(suresh.recalculatedOutstandingPrincipal, 175000);
  assert.equal(suresh.discrepancyCount, 1);

  const anita = preview.loans.find((l) => l.customerName === 'Anita Verma')!;
  assert.ok(anita, 'Anita Verma must be present');
  assert.equal(anita.paidCount, 1);
  assert.equal(anita.recalculatedOutstandingPrincipal, 97500);
  assert.equal(anita.discrepancyCount, 0);

  const edited = recalculatePreviewLoan({ ...anita, originalPrincipal: 200000 });
  assert.equal(edited.recalculatedOutstandingPrincipal, 195000);
  assert.equal(edited.recalculatedInterestCollected, 6000);

  // Verify stateless Excel export produces a valid workbook buffer
  const sampleDetail: CustomerLoanDetail = {
    summary: {
      loanId: 1,
      customerId: 1,
      accountNumber: 'FL-0001',
      fullName: suresh.customerName,
      mobileNumber: suresh.mobileNumber,
      notes: '',
      loanStartDate: suresh.loanStartDate,
      firstInstallmentDate: suresh.firstInstallmentDate,
      paymentDueDay: 1,
      originalPrincipal: 200000,
      interestPerLakh: 3000,
      principalReductionPerLakh: 2500,
      tenureMonths: 36,
      calculationMethod: 'ORIGINAL_PRINCIPAL_FLAT',
      loanStatus: 'ACTIVE',
      settlementAmount: null,
      settlementDate: null,
      closureNotes: null,
      monthlyInterest: 6000,
      monthlyPrincipalDeduction: 5000,
      monthlyInstallment: 11000,
      currentOutstandingPrincipal: 175000,
      totalInterestCollected: 30000,
      totalPrincipalRecovered: 25000,
      totalAmountReceived: 55000,
      totalPendingAmount: 341000,
      paidInstallments: 5,
      pendingInstallments: 31,
      closedInstallments: 0,
      overdueInstallments: 0,
      nextPaymentDate: '2025-07-01',
      completionPercent: 12.5,
      createdAt: new Date().toISOString(),
    },
    installments: suresh.installments.map((i, idx) => ({
      id: idx + 1,
      loanId: 1,
      serialNumber: i.serialNumber,
      dueDate: i.dueDate,
      openingPrincipal: 200000,
      interestAmount: i.interestAmount,
      principalDeduction: i.principalDeduction,
      totalDue: i.totalDue,
      status: i.status,
      actualPaidDate: i.actualPaidDate,
      closingPrincipal: i.recalculatedClosingBalance,
      closureType: null,
      settlementAmount: null,
      receiptNumber: null,
      notes: '',
      updatedAt: null,
    })),
    history: [],
  };
  const exportBuf = await exportAllLoansToExcel([sampleDetail]);
  assert.ok(exportBuf.byteLength > 1000, 'Stateless Excel export must generate a valid workbook');

  console.log('STATELESS EXCEL IMPORT & EXPORT TESTS PASSED!');
}

runExcelImportTests().catch((err) => {
  console.error('EXCEL TEST FAILED:', err);
  process.exit(1);
});
