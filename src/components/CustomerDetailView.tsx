import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  Clock,
  FileDown,
  FileJson,
  FileSpreadsheet,
  FileText,
  History,
  Paperclip,
  Pencil,
  Printer,
  Receipt,
  RotateCcw,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import type { ClosureType, CustomerLoanDetail, InstallmentRecord } from '../shared/types.ts';
import { api } from '../lib/api.ts';
import { exportCustomerJson, exportCustomerScheduleCsv } from '../lib/exportUtils.ts';
import { formatDate, formatINR, todayIso } from '../lib/format.ts';
import { CustomerDocumentsSection } from './CustomerDocumentsSection.tsx';
import { ExportMenu } from './ExportMenu.tsx';

interface CustomerDetailViewProps {
  detail: CustomerLoanDetail;
  initialTab?: 'schedule' | 'documents' | 'history';
  onBack: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onRefreshDetail: (updated: CustomerLoanDetail) => void;
  onNotify: (msg: string, tone?: 'success' | 'error') => void;
  canDelete?: boolean;
}

type ActionModalState =
  | { kind: 'MARK_PAID'; inst: InstallmentRecord }
  | { kind: 'REVERSE'; inst: InstallmentRecord }
  | { kind: 'CLOSE'; inst: InstallmentRecord }
  | null;

export const CustomerDetailView: React.FC<CustomerDetailViewProps> = ({
  detail,
  initialTab = 'schedule',
  onBack,
  onEdit,
  onDelete,
  onRefreshDetail,
  onNotify,
  canDelete = true,
}) => {
  const { summary, installments, history } = detail;
  const documents = detail.documents ?? [];
  const [activeTab, setActiveTab] = useState<'schedule' | 'documents' | 'history'>(initialTab);

  useEffect(() => {
    setActiveTab(initialTab);
  }, [detail.summary.loanId, initialTab]);
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'PAID' | 'NOT_PAID' | 'CLOSED'>('ALL');
  const [modal, setModal] = useState<ActionModalState>(null);

  // Modal form fields
  const [paidDate, setPaidDate] = useState(todayIso());
  const [closureType, setClosureType] = useState<ClosureType>('STOPPED');
  const [settlementAmount, setSettlementAmount] = useState('');
  const [closeRemaining, setCloseRemaining] = useState(true);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);

  const openMarkPaid = (inst: InstallmentRecord) => {
    setPaidDate(todayIso());
    setReason('');
    setModal({ kind: 'MARK_PAID', inst });
  };

  const openReverse = (inst: InstallmentRecord) => {
    setReason('');
    setModal({ kind: 'REVERSE', inst });
  };

  const openClose = (inst: InstallmentRecord) => {
    setClosureType('STOPPED');
    setSettlementAmount(String(inst.openingPrincipal));
    setPaidDate(todayIso());
    setCloseRemaining(true);
    setReason('');
    setModal({ kind: 'CLOSE', inst });
  };

  const handleConfirmAction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!modal) return;
    setBusy(true);
    try {
      let updated: CustomerLoanDetail;
      if (modal.kind === 'MARK_PAID') {
        updated = await api.updateInstallment(summary.loanId, modal.inst.id, {
          status: 'PAID',
          actualPaidDate: paidDate,
          reason: reason.trim() || 'Installment marked paid',
        });
        onNotify(`Installment #${modal.inst.serialNumber} marked Paid.`);
      } else if (modal.kind === 'REVERSE') {
        updated = await api.updateInstallment(summary.loanId, modal.inst.id, {
          status: 'NOT_PAID',
          actualPaidDate: null,
          reason: reason.trim() || 'Payment reversed by administrator',
        });
        onNotify(`Installment #${modal.inst.serialNumber} reverted to Not Paid and balances recalculated.`);
      } else {
        updated = await api.updateInstallment(summary.loanId, modal.inst.id, {
          status: 'CLOSED',
          closureType,
          settlementAmount: closureType === 'SETTLED' ? Number(settlementAmount || 0) : null,
          actualPaidDate: closureType === 'SETTLED' ? paidDate : null,
          closeRemainingInstallments: closeRemaining,
          reason:
            reason.trim() ||
            (closureType === 'SETTLED'
              ? `Loan fully settled with ₹${settlementAmount}`
              : 'Account stopped without deducting principal'),
        });
        onNotify(
          closureType === 'SETTLED'
            ? 'Final settlement recorded and loan closed.'
            : 'Installment marked Closed (account stopped without principal deduction).',
        );
      }
      onRefreshDetail(updated);
      setModal(null);
    } catch (err: unknown) {
      onNotify(err instanceof Error ? err.message : 'Unable to update installment.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleDownloadStatement = async () => {
    try {
      await api.downloadCustomerStatementPdf(summary.loanId, summary.accountNumber);
      onNotify('PDF statement downloaded.');
    } catch (err: unknown) {
      onNotify(err instanceof Error ? err.message : 'PDF download failed.', 'error');
    }
  };

  const handleDownloadReceipt = async (inst: InstallmentRecord) => {
    try {
      await api.downloadReceiptPdf(
        summary.loanId,
        inst.id,
        inst.receiptNumber || `INST_${inst.serialNumber}`,
      );
      onNotify(`Receipt downloaded for installment #${inst.serialNumber}.`);
    } catch (err: unknown) {
      onNotify(err instanceof Error ? err.message : 'Receipt download failed.', 'error');
    }
  };

  const filteredInstallments = installments.filter((inst) =>
    statusFilter === 'ALL' ? true : inst.status === statusFilter,
  );

  const today = todayIso();

  return (
    <div className="space-y-6">
      {/* Top Action Bar */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between no-print">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex min-h-[40px] w-fit items-center gap-2 text-sm font-semibold text-slate-600 hover:text-slate-900 cursor-pointer"
        >
          <ArrowLeft className="h-4 w-4" />
          <span>Back to Customers</span>
        </button>

        <div className="flex flex-wrap items-center gap-2">
          <ExportMenu
            label="Export"
            variant="dark"
            align="right"
            options={[
              {
                id: 'pdf',
                label: 'Statement PDF (.pdf)',
                description: 'Official formatted loan statement',
                icon: FileDown,
                iconClassName: 'text-red-600',
                onSelect: handleDownloadStatement,
              },
              {
                id: 'xlsx',
                label: 'Excel Workbook (.xlsx)',
                description: 'Customer summary & full schedule',
                icon: FileSpreadsheet,
                iconClassName: 'text-emerald-600',
                onSelect: async () => {
                  try {
                    await api.downloadCustomerExcelExport(summary.loanId, summary.accountNumber);
                    onNotify('Customer Excel workbook downloaded.');
                  } catch (err: unknown) {
                    onNotify(err instanceof Error ? err.message : 'Excel export failed.', 'error');
                  }
                },
              },
              {
                id: 'csv',
                label: 'Schedule CSV (.csv)',
                description: 'Spreadsheet-compatible table',
                icon: FileText,
                iconClassName: 'text-blue-600',
                onSelect: () => {
                  try {
                    exportCustomerScheduleCsv(detail);
                    onNotify('Customer schedule CSV downloaded.');
                  } catch (err: unknown) {
                    onNotify(err instanceof Error ? err.message : 'CSV export failed.', 'error');
                  }
                },
              },
              {
                id: 'json',
                label: 'Customer JSON (.json)',
                description: 'Full record, schedule & history',
                icon: FileJson,
                iconClassName: 'text-amber-600',
                onSelect: () => {
                  try {
                    exportCustomerJson(detail);
                    onNotify('Customer JSON downloaded.');
                  } catch (err: unknown) {
                    onNotify(err instanceof Error ? err.message : 'JSON export failed.', 'error');
                  }
                },
              },
            ]}
          />
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex min-h-[40px] items-center gap-2 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer whitespace-nowrap"
          >
            <Printer className="h-4 w-4" />
            <span>Print</span>
          </button>
          <button
            type="button"
            onClick={onEdit}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer whitespace-nowrap"
          >
            <Pencil className="h-3.5 w-3.5" />
            <span>Edit</span>
          </button>
          {canDelete && (
            <button
              type="button"
              onClick={onDelete}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-red-200 bg-white px-3.5 py-2 text-xs font-semibold text-red-600 hover:bg-red-50 cursor-pointer whitespace-nowrap"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>Delete</span>
            </button>
          )}
        </div>
      </div>

      {/* Customer Account Overview Card */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 sm:p-6">
        <div className="flex flex-col gap-4 border-b border-slate-100 pb-5 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <h2 className="font-display text-2xl font-bold text-slate-900">{summary.fullName}</h2>
            <p className="mt-1 text-xs text-slate-500">
              {summary.accountNumber}
              {summary.mobileNumber ? ` · ${summary.mobileNumber}` : ''}
              {' · '}
              Started {formatDate(summary.loanStartDate)}
              {' · '}
              {summary.calculationMethod === 'REDUCING_BALANCE'
                ? 'Reducing Balance'
                : 'Original Principal Rule'}
              {' · '}
              <span className="font-semibold text-slate-800">{summary.loanStatus}</span>
            </p>
          </div>

          <div className="w-full lg:w-64">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-slate-500">Loan Completion Progress</span>
              <span className="font-mono font-semibold text-emerald-700 tabular-nums">
                {summary.completionPercent}%
              </span>
            </div>
            <div className="mt-1.5 h-2.5 w-full overflow-hidden rounded-full bg-slate-100">
              <div
                className="h-full rounded-full bg-emerald-600 transition-all"
                style={{ width: `${Math.min(100, summary.completionPercent)}%` }}
              />
            </div>
            <p className="mt-1 text-[11px] text-slate-500">
              Next payment: {summary.nextPaymentDate ? formatDate(summary.nextPaymentDate) : 'None scheduled'}
            </p>
          </div>
        </div>

        {/* All Individual Customer KPIs */}
        <div className="mt-5 grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
          <div>
            <p className="text-xs text-slate-500">Original Loan</p>
            <p className="mt-1 font-mono text-base sm:text-lg font-semibold text-slate-900 tabular-nums">
              {formatINR(summary.originalPrincipal)}
            </p>
            <p className="text-[11px] text-slate-500">
              EMI {formatINR(summary.monthlyInstallment)}/mo
            </p>
          </div>
          <div>
            <p className="text-xs text-slate-500">Outstanding Principal</p>
            <p className="mt-1 font-mono text-base sm:text-lg font-semibold text-slate-900 tabular-nums">
              {formatINR(summary.currentOutstandingPrincipal)}
            </p>
            <p className="text-[11px] text-slate-500">
              Unpaid due {formatINR(summary.totalPendingAmount)}
            </p>
          </div>
          <div>
            <p className="text-xs text-slate-500">Interest Collected</p>
            <p className="mt-1 font-mono text-base sm:text-lg font-semibold text-emerald-700 tabular-nums">
              {formatINR(summary.totalInterestCollected)}
            </p>
            <p className="text-[11px] text-slate-500">
              {formatINR(summary.monthlyInterest)}/mo ({formatINR(summary.interestPerLakh)}/L)
            </p>
          </div>
          <div>
            <p className="text-xs text-slate-500">Principal Recovered</p>
            <p className="mt-1 font-mono text-base sm:text-lg font-semibold text-emerald-700 tabular-nums">
              {formatINR(summary.totalPrincipalRecovered)}
            </p>
            <p className="text-[11px] text-slate-500">
              {formatINR(summary.monthlyPrincipalDeduction)}/mo ({formatINR(summary.principalReductionPerLakh)}/L)
            </p>
          </div>
          <div className="col-span-2 sm:col-span-1">
            <p className="text-xs text-slate-500">Total Amount Received</p>
            <p className="mt-1 font-mono text-base sm:text-lg font-semibold text-slate-900 tabular-nums">
              {formatINR(summary.totalAmountReceived)}
            </p>
            <p className="text-[11px] text-slate-500">
              {summary.paidInstallments} paid · {summary.pendingInstallments} pending
            </p>
          </div>
        </div>
      </section>

      {/* Schedule vs Documents vs History Tab Switcher */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between no-print">
        <div className="inline-flex max-w-full overflow-x-auto rounded-xl bg-slate-200/70 p-1">
          <button
            type="button"
            onClick={() => setActiveTab('schedule')}
            className={`min-h-[36px] shrink-0 whitespace-nowrap rounded-lg px-4 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
              activeTab === 'schedule' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
            }`}
          >
            Monthly Schedule ({installments.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('documents')}
            className={`inline-flex min-h-[36px] shrink-0 whitespace-nowrap items-center gap-1.5 rounded-lg px-4 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
              activeTab === 'documents' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
            }`}
          >
            <Paperclip className="h-3.5 w-3.5" />
            <span>Documents ({documents.length})</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('history')}
            className={`inline-flex min-h-[36px] shrink-0 whitespace-nowrap items-center gap-1.5 rounded-lg px-4 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
              activeTab === 'history' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
            }`}
          >
            <History className="h-3.5 w-3.5" />
            <span>Payment &amp; Correction History ({history.length})</span>
          </button>
        </div>

        {activeTab === 'schedule' && (
          <div className="flex items-center gap-1 overflow-x-auto rounded-xl bg-slate-200/70 p-1">
            {(['ALL', 'PAID', 'NOT_PAID', 'CLOSED'] as const).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setStatusFilter(st)}
                className={`min-h-[34px] rounded-lg px-3 py-1 text-xs font-semibold whitespace-nowrap cursor-pointer ${
                  statusFilter === st ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                }`}
              >
                {st === 'ALL' ? 'All' : st === 'NOT_PAID' ? 'Not Paid' : st === 'PAID' ? 'Paid' : 'Closed'}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Monthly Statement Table (Desktop) + Adaptive Mobile Cards */}
      {activeTab === 'schedule' ? (
        <>
          {/* Desktop Table */}
          <div className="hidden overflow-x-auto rounded-xl border border-slate-200 bg-white md:block">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                  <th className="px-4 py-3 font-semibold">#</th>
                  <th className="px-3 py-3 font-semibold">Due Date</th>
                  <th className="px-3 py-3 text-right font-semibold">Opening Principal</th>
                  <th className="px-3 py-3 text-right font-semibold">Interest</th>
                  <th className="px-3 py-3 text-right font-semibold">Principal Ded.</th>
                  <th className="px-3 py-3 text-right font-semibold">Total Due</th>
                  <th className="px-3 py-3 font-semibold">Status</th>
                  <th className="px-3 py-3 font-semibold">Paid Date</th>
                  <th className="px-3 py-3 text-right font-semibold">Closing Principal</th>
                  <th className="px-4 py-3 text-right font-semibold no-print">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredInstallments.map((inst) => {
                  const isOverdue = inst.status === 'NOT_PAID' && inst.dueDate < today && summary.loanStatus === 'ACTIVE';
                  return (
                    <tr key={inst.id} className="hover:bg-slate-50/80 transition-colors">
                      <td className="px-4 py-3 font-mono font-semibold text-slate-700 tabular-nums">
                        {inst.serialNumber}
                      </td>
                      <td className="px-3 py-3 text-slate-700 whitespace-nowrap">
                        {formatDate(inst.dueDate)}
                        {isOverdue && <span className="ml-1.5 text-[11px] font-semibold text-red-600">Overdue</span>}
                      </td>
                      <td className="px-3 py-3 text-right font-mono text-slate-700 tabular-nums">
                        {formatINR(inst.openingPrincipal)}
                      </td>
                      <td className="px-3 py-3 text-right font-mono text-slate-700 tabular-nums">
                        {formatINR(inst.interestAmount)}
                      </td>
                      <td className="px-3 py-3 text-right font-mono text-slate-700 tabular-nums">
                        {formatINR(inst.principalDeduction)}
                      </td>
                      <td className="px-3 py-3 text-right font-mono font-semibold text-slate-900 tabular-nums">
                        {formatINR(inst.totalDue)}
                      </td>
                      <td className="px-3 py-3 whitespace-nowrap">
                        <StatusLabel status={inst.status} closureType={inst.closureType} />
                      </td>
                      <td className="px-3 py-3 text-slate-600 whitespace-nowrap">
                        {formatDate(inst.actualPaidDate)}
                      </td>
                      <td className="px-3 py-3 text-right font-mono font-semibold text-slate-900 tabular-nums">
                        {formatINR(inst.closingPrincipal)}
                      </td>
                      <td className="px-4 py-2.5 text-right whitespace-nowrap no-print">
                        <div className="inline-flex items-center gap-1.5">
                          {inst.status !== 'PAID' ? (
                            <button
                              type="button"
                              onClick={() => openMarkPaid(inst)}
                              className="min-h-[32px] rounded-lg bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-700 cursor-pointer"
                            >
                              Mark Paid
                            </button>
                          ) : (
                            <>
                              <button
                                type="button"
                                onClick={() => handleDownloadReceipt(inst)}
                                className="inline-flex min-h-[32px] items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                                title="Download payment receipt PDF"
                              >
                                <Receipt className="h-3.5 w-3.5 text-emerald-600" />
                                <span>Receipt</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => openReverse(inst)}
                                className="inline-flex min-h-[32px] items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-amber-700 hover:bg-amber-50 cursor-pointer"
                                title="Reverse payment to Not Paid"
                              >
                                <RotateCcw className="h-3.5 w-3.5" />
                                <span>Reverse</span>
                              </button>
                            </>
                          )}
                          {inst.status !== 'CLOSED' ? (
                            <button
                              type="button"
                              onClick={() => openClose(inst)}
                              className="min-h-[32px] rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-100 cursor-pointer"
                            >
                              Close
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => openReverse(inst)}
                              className="min-h-[32px] rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer"
                            >
                              Reopen
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Mobile Adaptive Installment Cards */}
          <div className="space-y-3 md:hidden">
            {filteredInstallments.map((inst) => {
              const isOverdue = inst.status === 'NOT_PAID' && inst.dueDate < today && summary.loanStatus === 'ACTIVE';
              return (
                <div key={inst.id} className="rounded-xl border border-slate-200 bg-white p-4">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <p className="text-sm font-bold text-slate-900">
                        Installment #{inst.serialNumber}
                        <span className="ml-2 text-xs font-normal text-slate-500">
                          Due {formatDate(inst.dueDate)}
                        </span>
                      </p>
                      {isOverdue && <p className="text-xs font-semibold text-red-600 mt-0.5">Overdue</p>}
                    </div>
                    <StatusLabel status={inst.status} closureType={inst.closureType} />
                  </div>

                  <div className="mt-3 grid grid-cols-3 gap-2 border-t border-slate-100 pt-3 text-xs">
                    <div>
                      <p className="text-slate-500">Interest</p>
                      <p className="font-mono font-semibold text-slate-900 tabular-nums">
                        {formatINR(inst.interestAmount)}
                      </p>
                    </div>
                    <div>
                      <p className="text-slate-500">Principal</p>
                      <p className="font-mono font-semibold text-slate-900 tabular-nums">
                        {formatINR(inst.principalDeduction)}
                      </p>
                    </div>
                    <div>
                      <p className="text-slate-500">Total Due</p>
                      <p className="font-mono font-semibold text-emerald-700 tabular-nums">
                        {formatINR(inst.totalDue)}
                      </p>
                    </div>
                  </div>

                  <div className="mt-2.5 flex items-center justify-between text-xs text-slate-500">
                    <span>
                      Bal: <strong className="font-mono text-slate-800 tabular-nums">{formatINR(inst.openingPrincipal)}</strong> →{' '}
                      <strong className="font-mono text-slate-900 tabular-nums">{formatINR(inst.closingPrincipal)}</strong>
                    </span>
                    {inst.actualPaidDate && <span>Paid {formatDate(inst.actualPaidDate)}</span>}
                  </div>

                  <div className="mt-3.5 flex gap-2 border-t border-slate-100 pt-3 no-print">
                    {inst.status !== 'PAID' ? (
                      <button
                        type="button"
                        onClick={() => openMarkPaid(inst)}
                        className="flex-1 min-h-[44px] rounded-xl bg-emerald-600 px-3 text-xs font-semibold text-white hover:bg-emerald-700 cursor-pointer"
                      >
                        Mark Paid
                      </button>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={() => handleDownloadReceipt(inst)}
                          className="flex-1 inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-800 cursor-pointer"
                        >
                          <Receipt className="h-4 w-4 text-emerald-600" />
                          <span>Receipt</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => openReverse(inst)}
                          className="flex-1 min-h-[44px] rounded-xl border border-amber-200 bg-amber-50/50 px-3 text-xs font-semibold text-amber-800 cursor-pointer"
                        >
                          Reverse
                        </button>
                      </>
                    )}
                    {inst.status !== 'CLOSED' ? (
                      <button
                        type="button"
                        onClick={() => openClose(inst)}
                        className="min-h-[44px] rounded-xl border border-slate-200 bg-white px-4 text-xs font-semibold text-slate-600 cursor-pointer"
                      >
                        Close
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => openReverse(inst)}
                        className="min-h-[44px] rounded-xl border border-slate-200 bg-white px-4 text-xs font-semibold text-slate-700 cursor-pointer"
                      >
                        Reopen
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </>
      ) : activeTab === 'documents' ? (
        <CustomerDocumentsSection
          loanId={summary.loanId}
          customerName={summary.fullName}
          documents={documents}
          onDocumentsChange={(next) => onRefreshDetail({ ...detail, documents: next })}
          onNotify={onNotify}
        />
      ) : (
        /* Payment & Correction Audit History */
        <div className="rounded-xl border border-slate-200 bg-white divide-y divide-slate-100">
          {history.length === 0 ? (
            <div className="p-10 text-center text-sm text-slate-500">No transaction history recorded yet.</div>
          ) : (
            history.map((h) => (
              <div key={h.id} className="flex flex-col gap-2 p-4 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <p className="text-sm font-semibold text-slate-900">
                    {h.actionType.replace(/_/g, ' ')}
                    {h.serialNumber ? ` · Installment #${h.serialNumber}` : ''}
                  </p>
                  <p className="mt-0.5 text-xs text-slate-500">
                    {h.previousStatus ? `${h.previousStatus} → ${h.newStatus}` : h.newStatus}
                    {h.paymentDate ? ` · Date ${formatDate(h.paymentDate)}` : ''}
                    {h.receiptNumber ? ` · ${h.receiptNumber}` : ''}
                    {' · By '}
                    {h.performedBy}
                  </p>
                  {h.reason && <p className="mt-1 text-xs text-slate-600">{h.reason}</p>}
                </div>
                <div className="text-left sm:text-right shrink-0">
                  <p
                    className={`font-mono text-sm font-semibold tabular-nums ${
                      h.totalDelta < 0
                        ? 'text-red-600'
                        : h.totalDelta > 0
                          ? 'text-emerald-700'
                          : 'text-slate-500'
                    }`}
                  >
                    {h.totalDelta >= 0 ? '+' : ''}
                    {formatINR(h.totalDelta)}
                  </p>
                  <p className="text-[11px] text-slate-500 font-mono tabular-nums">
                    Int {h.interestDelta >= 0 ? '+' : ''}
                    {formatINR(h.interestDelta)} · Prin {h.principalDelta >= 0 ? '+' : ''}
                    {formatINR(h.principalDelta)}
                  </p>
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {/* Payment Status / Closure / Reversal Modal */}
      {modal && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/50 backdrop-blur-xs sm:items-center sm:p-4 no-print">
          <div className="w-full rounded-t-3xl border border-slate-200 bg-white p-6 shadow-2xl sm:max-w-md sm:rounded-2xl">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-lg font-bold text-slate-900">
                {modal.kind === 'MARK_PAID'
                  ? `Mark Installment #${modal.inst.serialNumber} Paid`
                  : modal.kind === 'REVERSE'
                    ? `Reverse Installment #${modal.inst.serialNumber}`
                    : `Close Installment #${modal.inst.serialNumber}`}
              </h3>
              <button
                type="button"
                onClick={() => setModal(null)}
                className="flex h-9 w-9 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleConfirmAction} className="mt-4 space-y-4">
              {modal.kind === 'MARK_PAID' && (
                <>
                  <div className="rounded-xl bg-slate-50 p-3.5 text-xs space-y-1">
                    <div className="flex justify-between">
                      <span className="text-slate-500">Interest Collected</span>
                      <span className="font-mono font-semibold text-slate-900 tabular-nums">
                        {formatINR(modal.inst.interestAmount)}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-500">Principal Deduction</span>
                      <span className="font-mono font-semibold text-slate-900 tabular-nums">
                        {formatINR(modal.inst.principalDeduction)}
                      </span>
                    </div>
                    <div className="flex justify-between border-t border-slate-200 pt-1.5">
                      <span className="font-semibold text-slate-700">Total Installment</span>
                      <span className="font-mono font-bold text-emerald-700 tabular-nums">
                        {formatINR(modal.inst.totalDue)}
                      </span>
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                      Actual Payment Date *
                    </label>
                    <input
                      type="date"
                      required
                      value={paidDate}
                      onChange={(e) => setPaidDate(e.target.value)}
                      className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3.5 py-2 text-sm text-slate-900"
                    />
                  </div>
                </>
              )}

              {modal.kind === 'REVERSE' && (
                <p className="text-sm text-slate-600 leading-relaxed">
                  Reverting installment #{modal.inst.serialNumber} to <strong>Not Paid</strong> will reverse its interest and principal collections and dynamically recalculate all subsequent balances without creating duplicate records.
                </p>
              )}

              {modal.kind === 'CLOSE' && (
                <>
                  <p className="text-xs text-slate-600 leading-relaxed">
                    Choose how this closure should be treated. Principal is never deducted automatically when stopping an account.
                  </p>

                  <div className="space-y-2">
                    <label className="flex items-start gap-3 rounded-xl border border-slate-200 p-3 cursor-pointer hover:bg-slate-50">
                      <input
                        type="radio"
                        name="closureType"
                        checked={closureType === 'STOPPED'}
                        onChange={() => setClosureType('STOPPED')}
                        className="mt-1"
                      />
                      <div>
                        <p className="text-sm font-semibold text-slate-900">Account Stopped Only</p>
                        <p className="text-xs text-slate-500">
                          Stops installment billing without deducting principal or adding collection totals.
                        </p>
                      </div>
                    </label>

                    <label className="flex items-start gap-3 rounded-xl border border-slate-200 p-3 cursor-pointer hover:bg-slate-50">
                      <input
                        type="radio"
                        name="closureType"
                        checked={closureType === 'SETTLED'}
                        onChange={() => setClosureType('SETTLED')}
                        className="mt-1"
                      />
                      <div>
                        <p className="text-sm font-semibold text-slate-900">Fully Settled Loan</p>
                        <p className="text-xs text-slate-500">
                          Record the actual final settlement amount received and close the loan account.
                        </p>
                      </div>
                    </label>
                  </div>

                  {closureType === 'SETTLED' && (
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                          Final Settlement Amount (₹) *
                        </label>
                        <input
                          type="number"
                          required
                          min="0"
                          step="0.01"
                          value={settlementAmount}
                          onChange={(e) => setSettlementAmount(e.target.value)}
                          className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3.5 py-2 font-mono text-sm tabular-nums"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                          Settlement Date *
                        </label>
                        <input
                          type="date"
                          required
                          value={paidDate}
                          onChange={(e) => setPaidDate(e.target.value)}
                          className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3.5 py-2 text-sm"
                        />
                      </div>
                    </div>
                  )}

                  <label className="flex items-center gap-2.5 text-xs text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={closeRemaining}
                      onChange={(e) => setCloseRemaining(e.target.checked)}
                      className="h-4 w-4 rounded border-slate-300"
                    />
                    <span>Also mark all remaining unpaid future installments as Closed</span>
                  </label>
                </>
              )}

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Remarks / Audit Reason (Optional)
                </label>
                <input
                  type="text"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder={
                    modal.kind === 'REVERSE'
                      ? 'e.g., Marked paid by mistake'
                      : modal.kind === 'CLOSE'
                        ? 'e.g., Full cash settlement received'
                        : 'e.g., UPI / Cash received'
                  }
                  className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3.5 py-2 text-sm text-slate-900"
                />
              </div>

              <div className="flex gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setModal(null)}
                  className="flex-1 min-h-[44px] rounded-xl border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-700 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className={`flex-1 min-h-[44px] rounded-xl px-4 text-sm font-semibold text-white cursor-pointer disabled:opacity-60 ${
                    modal.kind === 'REVERSE'
                      ? 'bg-amber-600 hover:bg-amber-700'
                      : modal.kind === 'CLOSE'
                        ? 'bg-slate-900 hover:bg-slate-800'
                        : 'bg-emerald-600 hover:bg-emerald-700'
                  }`}
                >
                  {busy ? 'Updating...' : 'Confirm'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

const StatusLabel: React.FC<{ status: InstallmentRecord['status']; closureType: ClosureType | null }> = ({
  status,
  closureType,
}) => {
  if (status === 'PAID') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700">
        <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
        <span>Paid</span>
      </span>
    );
  }
  if (status === 'CLOSED') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600">
        <XCircle className="h-3.5 w-3.5 shrink-0" />
        <span>{closureType === 'SETTLED' ? 'Closed (Settled)' : 'Closed'}</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-700">
      <Clock className="h-3.5 w-3.5 shrink-0" />
      <span>Not Paid</span>
    </span>
  );
};
