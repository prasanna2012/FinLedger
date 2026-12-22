import assert from 'node:assert/strict';
import {
  generateInitialSchedule,
  recalculateLoanSchedule,
  toMoneyNumber,
} from '../src/shared/loanEngine.ts';
import { generateSampleTemplateWorkbook, parseExcelWorkbook } from '../src/server/excelService.ts';
import { generateCustomerStatementPdf, generatePaymentReceiptPdf } from '../src/server/pdfService.ts';
import type { CustomerLoanDetail } from '../src/shared/types.ts';

async function runTests() {
  // TEST 1 & 2: ₹1,00,000 flat rule
  const baseTerms = {
    originalPrincipal: 100000,
    interestPerLakh: 3000,
    principalReductionPerLakh: 2500,
    tenureMonths: 36,
    loanStartDate: '2025-01-01',
    firstInstallmentDate: '2025-02-01',
    paymentDueDay: 1,
    calculationMethod: 'ORIGINAL_PRINCIPAL_FLAT' as const,
  };
  const schedule = generateInitialSchedule(baseTerms);
  assert.equal(schedule.length, 36);

  const calc0 = recalculateLoanSchedule(baseTerms, schedule);
  assert.equal(toMoneyNumber(calc0.monthlyInterest), 3000);
  assert.equal(toMoneyNumber(calc0.monthlyPrincipalDeduction), 2500);
  assert.equal(toMoneyNumber(calc0.monthlyInstallment), 5500);

  schedule[0].status = 'PAID';
  schedule[0].actualPaidDate = '2025-02-01';
  const calc1 = recalculateLoanSchedule(baseTerms, schedule);
  assert.equal(toMoneyNumber(calc1.currentOutstandingPrincipal), 97500);
  assert.equal(toMoneyNumber(calc1.installments[0].closingPrincipal), 97500);
  assert.equal(toMoneyNumber(calc1.installments[1].openingPrincipal), 97500);

  for (let i = 1; i < 10; i++) {
    schedule[i].status = 'PAID';
    schedule[i].actualPaidDate = schedule[i].dueDate;
  }
  const calc10 = recalculateLoanSchedule(baseTerms, schedule);
  assert.equal(toMoneyNumber(calc10.totalPrincipalRecovered), 25000);
  assert.equal(toMoneyNumber(calc10.currentOutstandingPrincipal), 75000);
  assert.equal(toMoneyNumber(calc10.totalInterestCollected), 30000);
  assert.equal(toMoneyNumber(calc10.totalAmountReceived), 55000);

  // CLOSED (STOPPED) must never deduct principal
  schedule[10].status = 'CLOSED';
  schedule[10].closureType = 'STOPPED';
  const calcStopped = recalculateLoanSchedule(baseTerms, schedule);
  assert.equal(toMoneyNumber(calcStopped.currentOutstandingPrincipal), 75000);
  assert.equal(toMoneyNumber(calcStopped.totalPrincipalRecovered), 25000);

  // Floor at 0 for 45 paid installments on ₹1,00,000
  const terms45 = { ...baseTerms, tenureMonths: 45 };
  const sched45 = generateInitialSchedule(terms45);
  for (const r of sched45) {
    r.status = 'PAID';
    r.actualPaidDate = r.dueDate;
  }
  const calc45 = recalculateLoanSchedule(terms45, sched45);
  assert.equal(toMoneyNumber(calc45.currentOutstandingPrincipal), 0);
  assert.equal(toMoneyNumber(calc45.totalPrincipalRecovered), 100000);
  assert.ok(calc45.installments.every((inst) => toMoneyNumber(inst.closingPrincipal) >= 0));

  // Excel template & discrepancy check
  const tplBuf = await generateSampleTemplateWorkbook();
  const preview = await parseExcelWorkbook(tplBuf, 'Book1f_Template.xlsx');
  assert.equal(preview.loans.length, 1);
  assert.equal(preview.loans[0].recalculatedOutstandingPrincipal, 82500);
  assert.ok(preview.totalDiscrepancies >= 1);

  // Stateless PDF statement & receipt generation
  const detail: CustomerLoanDetail = {
    summary: {
      loanId: 1,
      customerId: 1,
      accountNumber: 'FL-0001',
      fullName: 'Validation Borrower',
      mobileNumber: '9000000001',
      notes: '',
      loanStartDate: baseTerms.loanStartDate,
      firstInstallmentDate: baseTerms.firstInstallmentDate,
      paymentDueDay: 1,
      originalPrincipal: 100000,
      interestPerLakh: 3000,
      principalReductionPerLakh: 2500,
      tenureMonths: 36,
      calculationMethod: 'ORIGINAL_PRINCIPAL_FLAT',
      loanStatus: calc10.derivedLoanStatus,
      settlementAmount: null,
      settlementDate: null,
      closureNotes: null,
      monthlyInterest: 3000,
      monthlyPrincipalDeduction: 2500,
      monthlyInstallment: 5500,
      currentOutstandingPrincipal: 75000,
      totalInterestCollected: 30000,
      totalPrincipalRecovered: 25000,
      totalAmountReceived: 55000,
      totalPendingAmount: toMoneyNumber(calc10.totalPendingAmount),
      paidInstallments: 10,
      pendingInstallments: 25,
      closedInstallments: 1,
      overdueInstallments: 0,
      nextPaymentDate: null,
      completionPercent: 25,
      createdAt: new Date().toISOString(),
    },
    installments: calc10.installments.map((inst, idx) => ({
      id: idx + 1,
      loanId: 1,
      serialNumber: inst.serialNumber,
      dueDate: inst.dueDate,
      openingPrincipal: toMoneyNumber(inst.openingPrincipal),
      interestAmount: toMoneyNumber(inst.interestAmount),
      principalDeduction: toMoneyNumber(inst.principalDeduction),
      totalDue: toMoneyNumber(inst.totalDue),
      status: inst.status,
      actualPaidDate: inst.actualPaidDate,
      closingPrincipal: toMoneyNumber(inst.closingPrincipal),
      closureType: inst.closureType,
      settlementAmount: inst.settlementAmount ? toMoneyNumber(inst.settlementAmount) : null,
      receiptNumber: inst.receiptNumber,
      notes: inst.notes,
      updatedAt: null,
    })),
    history: [],
  };

  const stmtPdf = await generateCustomerStatementPdf(detail);
  assert.equal(stmtPdf.subarray(0, 5).toString('ascii'), '%PDF-');
  const rcptPdf = await generatePaymentReceiptPdf(detail, detail.installments[0]);
  assert.equal(rcptPdf.subarray(0, 5).toString('ascii'), '%PDF-');

  console.log('ALL SHARED ENGINE, EXCEL & PDF VALIDATION TESTS PASSED!');
}

runTests().catch((err) => {
  console.error('VALIDATION FAILED:', err);
  process.exit(1);
});
