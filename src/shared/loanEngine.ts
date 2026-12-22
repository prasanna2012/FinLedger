import Decimal from 'decimal.js';
import type { CalculationMethod, ClosureType, LoanLifecycleStatus, PaymentStatus } from './types.ts';

Decimal.set({ precision: 20, rounding: Decimal.ROUND_HALF_UP });

export interface LoanTermsInput {
  originalPrincipal: string | number | Decimal;
  interestPerLakh: string | number | Decimal;
  principalReductionPerLakh: string | number | Decimal;
  tenureMonths: number;
  loanStartDate: string; // YYYY-MM-DD
  firstInstallmentDate: string; // YYYY-MM-DD
  paymentDueDay: number; // 1..31
  calculationMethod: CalculationMethod;
}

export interface RawInstallmentState {
  id?: number;
  serialNumber: number;
  dueDate: string;
  status: PaymentStatus;
  actualPaidDate: string | null;
  closureType: ClosureType | null;
  settlementAmount: string | number | null;
  receiptNumber?: string | null;
  notes?: string;
}

export interface ComputedInstallment {
  id?: number;
  serialNumber: number;
  dueDate: string;
  openingPrincipal: string;
  interestAmount: string;
  principalDeduction: string;
  totalDue: string;
  status: PaymentStatus;
  actualPaidDate: string | null;
  closingPrincipal: string;
  closureType: ClosureType | null;
  settlementAmount: string | null;
  receiptNumber: string | null;
  notes: string;
}

export interface LoanComputationResult {
  monthlyInterest: string;
  monthlyPrincipalDeduction: string;
  monthlyInstallment: string;
  currentOutstandingPrincipal: string;
  totalInterestCollected: string;
  totalPrincipalRecovered: string;
  totalAmountReceived: string;
  totalPendingAmount: string;
  paidInstallments: number;
  pendingInstallments: number;
  closedInstallments: number;
  overdueInstallments: number;
  nextPaymentDate: string | null;
  completionPercent: number;
  derivedLoanStatus: LoanLifecycleStatus;
  installments: ComputedInstallment[];
}

export function toMoneyString(value: Decimal.Value): string {
  return new Decimal(value).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);
}

export function toMoneyNumber(value: Decimal.Value): number {
  return Number(new Decimal(value).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2));
}

export function getTodayIsoDate(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function addMonthsToIsoDate(baseIsoDate: string, monthsToAdd: number, preferredDueDay?: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(baseIsoDate);
  if (!match) {
    throw new Error(`Invalid ISO date: ${baseIsoDate}`);
  }
  const baseYear = Number(match[1]);
  const baseMonthIndex = Number(match[2]) - 1;
  const baseDay = preferredDueDay && preferredDueDay >= 1 && preferredDueDay <= 31 ? preferredDueDay : Number(match[3]);

  const totalMonths = baseYear * 12 + baseMonthIndex + monthsToAdd;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonthIndex = totalMonths % 12;

  const lastDayOfTargetMonth = new Date(Date.UTC(targetYear, targetMonthIndex + 1, 0)).getUTCDate();
  const clampedDay = Math.min(baseDay, lastDayOfTargetMonth);

  return `${targetYear}-${String(targetMonthIndex + 1).padStart(2, '0')}-${String(clampedDay).padStart(2, '0')}`;
}

export function calculateBaseMonthlyFigures(
  originalPrincipal: Decimal.Value,
  interestPerLakh: Decimal.Value,
  principalReductionPerLakh: Decimal.Value,
): {
  monthlyInterest: Decimal;
  monthlyPrincipalDeduction: Decimal;
  monthlyInstallment: Decimal;
} {
  const principal = new Decimal(originalPrincipal);
  const units = principal.div(100000);
  const monthlyInterest = units.mul(new Decimal(interestPerLakh)).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  const monthlyPrincipalDeduction = units
    .mul(new Decimal(principalReductionPerLakh))
    .toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  const monthlyInstallment = monthlyInterest.plus(monthlyPrincipalDeduction).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

  return {
    monthlyInterest,
    monthlyPrincipalDeduction,
    monthlyInstallment,
  };
}

export function generateInitialSchedule(terms: LoanTermsInput): RawInstallmentState[] {
  const list: RawInstallmentState[] = [];
  for (let i = 0; i < terms.tenureMonths; i++) {
    const dueDate =
      i === 0
        ? terms.firstInstallmentDate
        : addMonthsToIsoDate(terms.firstInstallmentDate, i, terms.paymentDueDay);
    list.push({
      serialNumber: i + 1,
      dueDate,
      status: 'NOT_PAID',
      actualPaidDate: null,
      closureType: null,
      settlementAmount: null,
      receiptNumber: null,
      notes: '',
    });
  }
  return list;
}

export function recalculateLoanSchedule(
  terms: {
    originalPrincipal: Decimal.Value;
    interestPerLakh: Decimal.Value;
    principalReductionPerLakh: Decimal.Value;
    calculationMethod: CalculationMethod;
    explicitLoanStatus?: LoanLifecycleStatus;
  },
  rawInstallments: RawInstallmentState[],
  referenceToday: string = getTodayIsoDate(),
): LoanComputationResult {
  const originalPrincipal = new Decimal(terms.originalPrincipal);
  const interestPerLakh = new Decimal(terms.interestPerLakh);
  const principalReductionPerLakh = new Decimal(terms.principalReductionPerLakh);

  const base = calculateBaseMonthlyFigures(originalPrincipal, interestPerLakh, principalReductionPerLakh);

  const sorted = [...rawInstallments].sort((a, b) => a.serialNumber - b.serialNumber);

  let runningPrincipal = originalPrincipal;
  let totalInterestCollected = new Decimal(0);
  let totalPrincipalRecovered = new Decimal(0);
  let totalAmountReceived = new Decimal(0);
  let totalPendingAmount = new Decimal(0);

  let paidInstallments = 0;
  let pendingInstallments = 0;
  let closedInstallments = 0;
  let overdueInstallments = 0;
  let nextPaymentDate: string | null = null;
  let hasSettledClosure = false;
  let hasStoppedClosure = false;

  const computedInstallments: ComputedInstallment[] = [];

  for (const row of sorted) {
    const openingPrincipal = Decimal.max(0, runningPrincipal);

    const scheduledInterest =
      terms.calculationMethod === 'REDUCING_BALANCE'
        ? openingPrincipal.div(100000).mul(interestPerLakh).toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
        : base.monthlyInterest;

    const scheduledPrincipalDeduction = Decimal.min(openingPrincipal, base.monthlyPrincipalDeduction).toDecimalPlaces(
      2,
      Decimal.ROUND_HALF_UP,
    );

    const scheduledTotalDue = scheduledInterest.plus(scheduledPrincipalDeduction).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

    let closingPrincipal = openingPrincipal;
    let displayInterest = scheduledInterest;
    let displayPrincipalDeduction = scheduledPrincipalDeduction;
    let displayTotalDue = scheduledTotalDue;

    if (row.status === 'PAID') {
      const actualPrincipal = scheduledPrincipalDeduction;
      const actualInterest = scheduledInterest;
      const actualTotal = actualInterest.plus(actualPrincipal);

      closingPrincipal = Decimal.max(0, openingPrincipal.minus(actualPrincipal));
      runningPrincipal = closingPrincipal;

      totalInterestCollected = totalInterestCollected.plus(actualInterest);
      totalPrincipalRecovered = totalPrincipalRecovered.plus(actualPrincipal);
      totalAmountReceived = totalAmountReceived.plus(actualTotal);
      paidInstallments += 1;
    } else if (row.status === 'NOT_PAID') {
      closingPrincipal = openingPrincipal;
      pendingInstallments += 1;
      totalPendingAmount = totalPendingAmount.plus(scheduledTotalDue);

      if (!hasSettledClosure && !hasStoppedClosure) {
        if (!nextPaymentDate) {
          nextPaymentDate = row.dueDate;
        }
        if (row.dueDate < referenceToday) {
          overdueInstallments += 1;
        }
      }
    } else if (row.status === 'CLOSED') {
      closedInstallments += 1;
      const explicitSettlement =
        row.closureType === 'SETTLED' && row.settlementAmount !== null && row.settlementAmount !== undefined && String(row.settlementAmount).trim() !== ''
          ? Decimal.max(0, new Decimal(row.settlementAmount))
          : null;

      if (row.closureType === 'SETTLED' && explicitSettlement && explicitSettlement.gt(0)) {
        hasSettledClosure = true;
        const settledPrincipal = Decimal.min(openingPrincipal, explicitSettlement);
        const settledInterest = Decimal.max(0, explicitSettlement.minus(settledPrincipal));

        closingPrincipal = Decimal.max(0, openingPrincipal.minus(settledPrincipal));
        runningPrincipal = closingPrincipal;

        displayPrincipalDeduction = settledPrincipal;
        displayInterest = settledInterest;
        displayTotalDue = explicitSettlement;

        totalPrincipalRecovered = totalPrincipalRecovered.plus(settledPrincipal);
        totalInterestCollected = totalInterestCollected.plus(settledInterest);
        totalAmountReceived = totalAmountReceived.plus(explicitSettlement);
      } else {
        if (row.closureType === 'STOPPED') {
          hasStoppedClosure = true;
        }
        closingPrincipal = openingPrincipal;
        displayPrincipalDeduction = new Decimal(0);
        displayInterest = new Decimal(0);
        displayTotalDue = new Decimal(0);
      }
    }

    computedInstallments.push({
      id: row.id,
      serialNumber: row.serialNumber,
      dueDate: row.dueDate,
      openingPrincipal: toMoneyString(openingPrincipal),
      interestAmount: toMoneyString(displayInterest),
      principalDeduction: toMoneyString(displayPrincipalDeduction),
      totalDue: toMoneyString(displayTotalDue),
      status: row.status,
      actualPaidDate: row.actualPaidDate ?? null,
      closingPrincipal: toMoneyString(closingPrincipal),
      closureType: row.closureType ?? null,
      settlementAmount:
        row.settlementAmount !== null && row.settlementAmount !== undefined && String(row.settlementAmount).trim() !== ''
          ? toMoneyString(row.settlementAmount)
          : null,
      receiptNumber: row.receiptNumber ?? null,
      notes: row.notes ?? '',
    });
  }

  const currentOutstandingPrincipal = Decimal.max(0, runningPrincipal);
  const completionPercent = originalPrincipal.gt(0)
    ? Math.min(
        100,
        Math.max(
          0,
          Number(totalPrincipalRecovered.div(originalPrincipal).mul(100).toDecimalPlaces(1, Decimal.ROUND_HALF_UP).toFixed(1)),
        ),
      )
    : 0;

  let derivedLoanStatus: LoanLifecycleStatus = 'ACTIVE';
  if (hasSettledClosure) {
    derivedLoanStatus = 'SETTLED';
  } else if (hasStoppedClosure || terms.explicitLoanStatus === 'STOPPED') {
    derivedLoanStatus = 'STOPPED';
  } else if (currentOutstandingPrincipal.eq(0) && originalPrincipal.gt(0)) {
    derivedLoanStatus = 'COMPLETED';
  } else if (terms.explicitLoanStatus === 'SETTLED') {
    derivedLoanStatus = 'SETTLED';
  }

  return {
    monthlyInterest: toMoneyString(base.monthlyInterest),
    monthlyPrincipalDeduction: toMoneyString(base.monthlyPrincipalDeduction),
    monthlyInstallment: toMoneyString(base.monthlyInstallment),
    currentOutstandingPrincipal: toMoneyString(currentOutstandingPrincipal),
    totalInterestCollected: toMoneyString(totalInterestCollected),
    totalPrincipalRecovered: toMoneyString(totalPrincipalRecovered),
    totalAmountReceived: toMoneyString(totalAmountReceived),
    totalPendingAmount: toMoneyString(totalPendingAmount),
    paidInstallments,
    pendingInstallments,
    closedInstallments,
    overdueInstallments,
    nextPaymentDate: derivedLoanStatus === 'ACTIVE' ? nextPaymentDate : null,
    completionPercent,
    derivedLoanStatus,
    installments: computedInstallments,
  };
}
