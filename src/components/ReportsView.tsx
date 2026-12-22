import React, { useEffect, useState } from 'react';
import { FileDown, FileJson, FileSpreadsheet, FileText } from 'lucide-react';
import type { CustomerLoanSummary, DateWiseReportRow, MonthlyReportRow } from '../shared/types.ts';
import { api } from '../lib/api.ts';
import {
  exportDateWiseReportCsv,
  exportLoansSummaryCsv,
  exportMonthlyReportCsv,
} from '../lib/exportUtils.ts';
import { formatDate, formatINR, formatMonthKey } from '../lib/format.ts';
import { ExportMenu } from './ExportMenu.tsx';

interface ReportsViewProps {
  onOpenLoan: (loanId: number) => void;
  onNotify: (msg: string, tone?: 'success' | 'error') => void;
}

export const ReportsView: React.FC<ReportsViewProps> = ({ onOpenLoan, onNotify }) => {
  const [tab, setTab] = useState<'monthly' | 'datewise' | 'customer'>('monthly');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [loading, setLoading] = useState(true);
  const [monthly, setMonthly] = useState<MonthlyReportRow[]>([]);
  const [dateWise, setDateWise] = useState<DateWiseReportRow[]>([]);
  const [customerWise, setCustomerWise] = useState<CustomerLoanSummary[]>([]);

  const loadReports = async (from = fromDate, to = toDate) => {
    setLoading(true);
    try {
      const data = await api.getReports(from || undefined, to || undefined);
      setMonthly(data.monthly);
      setDateWise(data.dateWise);
      setCustomerWise(data.customerWise);
    } catch (err: unknown) {
      onNotify(err instanceof Error ? err.message : 'Failed to load reports.', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadReports();
  }, []);

  const handleExportExcel = async () => {
    try {
      await api.downloadExcelExport();
      onNotify('Excel portfolio workbook downloaded.');
    } catch (err: unknown) {
      onNotify(err instanceof Error ? err.message : 'Excel export failed.', 'error');
    }
  };

  const handleExportPdf = async () => {
    try {
      await api.downloadPortfolioPdf();
      onNotify('Portfolio PDF report downloaded.');
    } catch (err: unknown) {
      onNotify(err instanceof Error ? err.message : 'PDF export failed.', 'error');
    }
  };

  return (
    <div className="space-y-5">
      {/* Header Controls */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="inline-flex overflow-x-auto rounded-xl bg-slate-200/70 p-1">
          {(
            [
              { id: 'monthly', label: 'Monthly Collections' },
              { id: 'datewise', label: 'Date-wise Collections' },
              { id: 'customer', label: 'Customer-wise Summary' },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={`min-h-[36px] rounded-lg px-3.5 py-1.5 text-xs font-semibold whitespace-nowrap cursor-pointer ${
                tab === item.id ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleExportExcel}
            className="inline-flex min-h-[40px] items-center gap-2 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 cursor-pointer whitespace-nowrap"
          >
            <FileSpreadsheet className="h-4 w-4 text-emerald-600" />
            <span>Excel (.xlsx)</span>
          </button>
          <button
            type="button"
            onClick={handleExportPdf}
            className="inline-flex min-h-[40px] items-center gap-2 rounded-xl bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800 cursor-pointer whitespace-nowrap"
          >
            <FileDown className="h-4 w-4" />
            <span>PDF</span>
          </button>
          <ExportMenu
            label="More Exports"
            variant="outline"
            align="right"
            options={[
              {
                id: 'csv',
                label:
                  tab === 'monthly'
                    ? 'Monthly Report CSV (.csv)'
                    : tab === 'datewise'
                      ? 'Date-wise CSV (.csv)'
                      : 'Customer Summary CSV (.csv)',
                description: 'Exports the active report table',
                icon: FileText,
                iconClassName: 'text-blue-600',
                onSelect: () => {
                  try {
                    if (tab === 'monthly') {
                      exportMonthlyReportCsv(monthly);
                    } else if (tab === 'datewise') {
                      exportDateWiseReportCsv(dateWise);
                    } else {
                      exportLoansSummaryCsv(customerWise, `FinLedger_Customer_Summary_${new Date().toISOString().slice(0, 10)}.csv`);
                    }
                    onNotify('CSV report downloaded.');
                  } catch (err: unknown) {
                    onNotify(err instanceof Error ? err.message : 'CSV export failed.', 'error');
                  }
                },
              },
              {
                id: 'json',
                label: 'Full JSON Backup (.json)',
                description: 'Complete portable ledger backup',
                icon: FileJson,
                iconClassName: 'text-amber-600',
                onSelect: async () => {
                  try {
                    await api.downloadBackupJson();
                    onNotify('JSON backup downloaded.');
                  } catch (err: unknown) {
                    onNotify(err instanceof Error ? err.message : 'JSON backup failed.', 'error');
                  }
                },
              },
            ]}
          />
        </div>
      </div>

      {/* Date Range Filter for Monthly & Date-wise Reports */}
      {tab !== 'customer' && (
        <div className="flex flex-wrap items-end gap-3 rounded-xl border border-slate-200 bg-white p-4">
          <div>
            <label className="block text-[11px] font-semibold text-slate-500 mb-1">From Date</label>
            <input
              type="date"
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
              className="min-h-[40px] rounded-lg border border-slate-300 px-3 text-xs text-slate-900"
            />
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-slate-500 mb-1">To Date</label>
            <input
              type="date"
              value={toDate}
              onChange={(e) => setToDate(e.target.value)}
              className="min-h-[40px] rounded-lg border border-slate-300 px-3 text-xs text-slate-900"
            />
          </div>
          <button
            type="button"
            onClick={() => loadReports(fromDate, toDate)}
            className="min-h-[40px] rounded-lg bg-emerald-600 px-4 text-xs font-semibold text-white hover:bg-emerald-700 cursor-pointer"
          >
            Apply Range
          </button>
          {(fromDate || toDate) && (
            <button
              type="button"
              onClick={() => {
                setFromDate('');
                setToDate('');
                loadReports('', '');
              }}
              className="min-h-[40px] rounded-lg border border-slate-200 px-3.5 text-xs font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer"
            >
              Reset
            </button>
          )}
        </div>
      )}

      {/* Report Tables */}
      {loading ? (
        <div className="h-64 animate-pulse rounded-xl border border-slate-200 bg-white" />
      ) : tab === 'monthly' ? (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
          {monthly.length === 0 ? (
            <div className="p-10 text-center text-sm text-slate-500">
              No paid installments recorded in this period.
            </div>
          ) : (
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                  <th className="px-4 py-3 font-semibold">Month</th>
                  <th className="px-3 py-3 text-right font-semibold">Paid Installments</th>
                  <th className="px-3 py-3 text-right font-semibold">Interest Collected</th>
                  <th className="px-3 py-3 text-right font-semibold">Principal Recovered</th>
                  <th className="px-4 py-3 text-right font-semibold">Total Collected</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {monthly.map((row) => (
                  <tr key={row.month} className="hover:bg-slate-50">
                    <td className="px-4 py-3 font-semibold text-slate-900">{formatMonthKey(row.month)}</td>
                    <td className="px-3 py-3 text-right font-mono tabular-nums">{row.paidCount}</td>
                    <td className="px-3 py-3 text-right font-mono text-emerald-700 tabular-nums">
                      {formatINR(row.interestCollected)}
                    </td>
                    <td className="px-3 py-3 text-right font-mono text-slate-800 tabular-nums">
                      {formatINR(row.principalRecovered)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono font-bold text-slate-900 tabular-nums">
                      {formatINR(row.totalCollected)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      ) : tab === 'datewise' ? (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
          {dateWise.length === 0 ? (
            <div className="p-10 text-center text-sm text-slate-500">
              No payment receipts recorded for the selected date range.
            </div>
          ) : (
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                  <th className="px-4 py-3 font-semibold">Payment Date</th>
                  <th className="px-3 py-3 font-semibold">Customer</th>
                  <th className="px-3 py-3 font-semibold">Inst #</th>
                  <th className="px-3 py-3 font-semibold">Receipt</th>
                  <th className="px-3 py-3 text-right font-semibold">Interest</th>
                  <th className="px-3 py-3 text-right font-semibold">Principal</th>
                  <th className="px-4 py-3 text-right font-semibold">Total Paid</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {dateWise.map((row, idx) => (
                  <tr key={`${row.accountNumber}-${row.serialNumber}-${idx}`} className="hover:bg-slate-50">
                    <td className="px-4 py-3 whitespace-nowrap font-medium text-slate-900">{formatDate(row.date)}</td>
                    <td className="px-3 py-3 font-semibold text-slate-900">
                      {row.customerName}
                      <span className="ml-1.5 font-normal text-slate-500">{row.accountNumber}</span>
                    </td>
                    <td className="px-3 py-3 font-mono tabular-nums">#{row.serialNumber}</td>
                    <td className="px-3 py-3 font-mono text-slate-500">{row.receiptNumber || '—'}</td>
                    <td className="px-3 py-3 text-right font-mono tabular-nums">{formatINR(row.interestAmount)}</td>
                    <td className="px-3 py-3 text-right font-mono tabular-nums">{formatINR(row.principalDeduction)}</td>
                    <td className="px-4 py-3 text-right font-mono font-semibold text-emerald-700 tabular-nums">
                      {formatINR(row.totalAmount)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
          {customerWise.length === 0 ? (
            <div className="p-10 text-center text-sm text-slate-500">No customer loan accounts yet.</div>
          ) : (
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                  <th className="px-4 py-3 font-semibold">Customer</th>
                  <th className="px-3 py-3 text-right font-semibold">Original</th>
                  <th className="px-3 py-3 text-right font-semibold">Paid / Total</th>
                  <th className="px-3 py-3 text-right font-semibold">Interest Coll.</th>
                  <th className="px-3 py-3 text-right font-semibold">Principal Recov.</th>
                  <th className="px-3 py-3 text-right font-semibold">Total Received</th>
                  <th className="px-4 py-3 text-right font-semibold">Outstanding</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {customerWise.map((c) => (
                  <tr
                    key={c.loanId}
                    onClick={() => onOpenLoan(c.loanId)}
                    className="hover:bg-slate-50 cursor-pointer"
                  >
                    <td className="px-4 py-3">
                      <p className="font-semibold text-slate-900">{c.fullName}</p>
                      <p className="text-[11px] text-slate-500">
                        {c.accountNumber} · {c.loanStatus}
                      </p>
                    </td>
                    <td className="px-3 py-3 text-right font-mono tabular-nums">{formatINR(c.originalPrincipal)}</td>
                    <td className="px-3 py-3 text-right font-mono tabular-nums">
                      {c.paidInstallments} / {c.tenureMonths}
                    </td>
                    <td className="px-3 py-3 text-right font-mono text-emerald-700 tabular-nums">
                      {formatINR(c.totalInterestCollected)}
                    </td>
                    <td className="px-3 py-3 text-right font-mono tabular-nums">
                      {formatINR(c.totalPrincipalRecovered)}
                    </td>
                    <td className="px-3 py-3 text-right font-mono font-semibold text-slate-900 tabular-nums">
                      {formatINR(c.totalAmountReceived)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono font-bold text-slate-900 tabular-nums">
                      {formatINR(c.currentOutstandingPrincipal)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
    </div>
  );
};
