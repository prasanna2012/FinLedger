import React, { useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Download, FileSpreadsheet, Upload } from 'lucide-react';
import type { ExcelImportPreviewLoan, ExcelImportPreviewResponse, PaymentStatus } from '../shared/types.ts';
import { api } from '../lib/api.ts';
import { formatDate, formatINR } from '../lib/format.ts';

interface ExcelImportViewProps {
  onImportSuccess: () => void;
  onNotify: (msg: string, tone?: 'success' | 'error') => void;
}

export const ExcelImportView: React.FC<ExcelImportViewProps> = ({ onImportSuccess, onNotify }) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [parsing, setParsing] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [recalcBusyId, setRecalcBusyId] = useState<string | null>(null);
  const [preview, setPreview] = useState<ExcelImportPreviewResponse | null>(null);
  const [selectedIds, setSelectedIds] = useState<Record<string, boolean>>({});
  const [expandedLoanId, setExpandedLoanId] = useState<string | null>(null);

  const handleFileSelected = async (file: File | null) => {
    if (!file) return;
    setParsing(true);
    try {
      const result = await api.previewExcelImport(file);
      setPreview(result);
      const initialSel: Record<string, boolean> = {};
      for (const l of result.loans) initialSel[l.tempId] = true;
      setSelectedIds(initialSel);
      setExpandedLoanId(result.loans[0]?.tempId ?? null);
      if (result.loans.length === 0) {
        onNotify('No loan rows were detected in the uploaded workbook.', 'error');
      } else {
        onNotify(`Parsed ${result.loans.length} loan account(s) from ${result.filename}. Review totals before saving.`);
      }
    } catch (err: unknown) {
      onNotify(err instanceof Error ? err.message : 'Failed to read Excel file.', 'error');
    } finally {
      setParsing(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleDownloadTemplate = async () => {
    try {
      await api.downloadImportTemplate();
      onNotify('Sample Book1f_Template.xlsx downloaded.');
    } catch (err: unknown) {
      onNotify(err instanceof Error ? err.message : 'Unable to download template.', 'error');
    }
  };

  const applyAndRecalculateLoan = async (updatedDraft: ExcelImportPreviewLoan) => {
    if (!preview) return;
    setPreview({
      ...preview,
      loans: preview.loans.map((l) => (l.tempId === updatedDraft.tempId ? updatedDraft : l)),
    });
    setRecalcBusyId(updatedDraft.tempId);
    try {
      const res = await api.recalculateExcelPreview(updatedDraft);
      setPreview((prev) => {
        if (!prev) return prev;
        const nextLoans = prev.loans.map((l) => (l.tempId === updatedDraft.tempId ? res.loan : l));
        return {
          ...prev,
          loans: nextLoans,
          totalDiscrepancies: nextLoans.reduce((sum, item) => sum + item.discrepancyCount, 0),
        };
      });
    } catch (err: unknown) {
      onNotify(err instanceof Error ? err.message : 'Recalculation failed.', 'error');
    } finally {
      setRecalcBusyId((cur) => (cur === updatedDraft.tempId ? null : cur));
    }
  };

  const updateLoanField = (
    loan: ExcelImportPreviewLoan,
    field: keyof ExcelImportPreviewLoan,
    value: string | number,
    recalc = true,
  ) => {
    const nextLoan = { ...loan, [field]: value };
    if (!recalc) {
      setPreview((prev) =>
        prev
          ? {
              ...prev,
              loans: prev.loans.map((l) => (l.tempId === loan.tempId ? nextLoan : l)),
            }
          : prev,
      );
      return;
    }
    void applyAndRecalculateLoan(nextLoan);
  };

  const updateInstallmentStatusInPreview = (
    loan: ExcelImportPreviewLoan,
    serialNumber: number,
    nextStatus: PaymentStatus,
  ) => {
    const nextInstallments = loan.installments.map((inst) =>
      inst.serialNumber === serialNumber
        ? {
            ...inst,
            status: nextStatus,
            actualPaidDate: nextStatus === 'PAID' ? inst.actualPaidDate || inst.dueDate : null,
          }
        : inst,
    );
    void applyAndRecalculateLoan({ ...loan, installments: nextInstallments });
  };

  const handleCommit = async () => {
    if (!preview) return;
    const chosen = preview.loans.filter((l) => selectedIds[l.tempId]);
    if (chosen.length === 0) {
      onNotify('Select at least one customer account to save.', 'error');
      return;
    }
    setCommitting(true);
    try {
      const res = await api.commitExcelImport(chosen);
      onNotify(`Successfully imported ${res.importedCount} loan account(s) with recalculated balances.`);
      setPreview(null);
      onImportSuccess();
    } catch (err: unknown) {
      onNotify(err instanceof Error ? err.message : 'Import commit failed.', 'error');
    } finally {
      setCommitting(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Upload Card */}
      <section className="rounded-2xl border border-slate-200 bg-white p-6">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="font-display text-lg font-bold text-slate-900">Import Book1f.xlsx Workbook</h2>
            <p className="mt-1 text-sm text-slate-500">
              Upload your Excel (.xlsx) or CSV workbook to preserve payment history, recalculate principal balances from confirmed Paid rows, and audit any formula inconsistencies before saving.
            </p>
          </div>
          <button
            type="button"
            onClick={handleDownloadTemplate}
            className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Download className="h-4 w-4 text-emerald-600" />
            <span>Sample Template (.xlsx)</span>
          </button>
        </div>

        <div className="mt-5">
          <input
            ref={fileInputRef}
            type="file"
            accept=".xlsx,.csv"
            onChange={(e) => handleFileSelected(e.target.files?.[0] ?? null)}
            className="hidden"
          />
          <button
            type="button"
            disabled={parsing}
            onClick={() => fileInputRef.current?.click()}
            className="flex w-full flex-col items-center justify-center rounded-2xl border-2 border-dashed border-slate-300 bg-slate-50/70 px-6 py-10 text-center transition-colors hover:border-emerald-500 hover:bg-emerald-50/30 cursor-pointer disabled:opacity-60"
          >
            <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-white border border-slate-200 text-emerald-600">
              {parsing ? <FileSpreadsheet className="h-6 w-6 animate-pulse" /> : <Upload className="h-6 w-6" />}
            </div>
            <p className="mt-3 text-sm font-semibold text-slate-900">
              {parsing ? 'Auditing workbook and recalculating balances...' : 'Choose Excel (.xlsx) or CSV file to preview'}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Supports multi-sheet per-customer workbooks (like Book1f.xlsx) or single-sheet customer tables
            </p>
          </button>
        </div>
      </section>

      {/* Validation Preview */}
      {preview && (
        <section className="space-y-4">
          <div className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-5 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h3 className="font-display text-base font-bold text-slate-900">
                Preview: {preview.filename}
              </h3>
              <p className="mt-0.5 text-xs text-slate-500">
                {preview.loans.length} account(s) detected across {preview.sheetCount} sheet(s)
                {' · '}
                {preview.totalDiscrepancies > 0 ? (
                  <span className="font-semibold text-amber-700">
                    {preview.totalDiscrepancies} Excel balance discrepancy(ies) flagged and corrected
                  </span>
                ) : (
                  <span className="font-semibold text-emerald-700">All Excel balances match recalculation</span>
                )}
              </p>
            </div>
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={() => setPreview(null)}
                className="min-h-[42px] rounded-xl border border-slate-300 bg-white px-4 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Discard
              </button>
              <button
                type="button"
                disabled={committing || Boolean(recalcBusyId) || preview.loans.length === 0}
                onClick={handleCommit}
                className="min-h-[42px] rounded-xl bg-emerald-600 px-5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-60 cursor-pointer"
              >
                {committing ? 'Importing...' : 'Confirm & Import Selected'}
              </button>
            </div>
          </div>

          {preview.parseWarnings.length > 0 && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900 space-y-1">
              {preview.parseWarnings.map((w, i) => (
                <p key={i}>{w}</p>
              ))}
            </div>
          )}

          {preview.loans.map((loan) => {
            const checked = Boolean(selectedIds[loan.tempId]);
            const expanded = expandedLoanId === loan.tempId;
            return (
              <div key={loan.tempId} className="rounded-xl border border-slate-200 bg-white overflow-hidden">
                <div className="p-5">
                  <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
                    <label className="flex items-start gap-3 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) =>
                          setSelectedIds((prev) => ({ ...prev, [loan.tempId]: e.target.checked }))
                        }
                        className="mt-1 h-4 w-4 rounded border-slate-300"
                      />
                      <div>
                        <p className="font-display text-base font-bold text-slate-900">{loan.customerName}</p>
                        <p className="text-xs text-slate-500">
                          Start {formatDate(loan.loanStartDate)} · {loan.paidCount} Paid · {loan.notPaidCount} Not Paid · {loan.closedCount} Closed
                        </p>
                      </div>
                    </label>

                    <div className="flex flex-wrap items-center gap-4 text-xs">
                      <div>
                        <span className="text-slate-500">Excel Balance: </span>
                        <span className="font-mono font-semibold text-slate-700 tabular-nums">
                          {loan.excelFinalBalance !== null ? formatINR(loan.excelFinalBalance) : 'N/A'}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-500">Recalculated Balance: </span>
                        <span className="font-mono font-bold text-emerald-700 tabular-nums">
                          {recalcBusyId === loan.tempId ? 'Updating...' : formatINR(loan.recalculatedOutstandingPrincipal)}
                        </span>
                      </div>
                      {loan.discrepancyCount > 0 ? (
                        <span className="inline-flex items-center gap-1 font-semibold text-amber-700">
                          <AlertTriangle className="h-3.5 w-3.5" />
                          <span>{loan.discrepancyCount} mismatch(es)</span>
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 font-semibold text-emerald-700">
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          <span>Verified</span>
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() => setExpandedLoanId(expanded ? null : loan.tempId)}
                        className="font-semibold text-slate-700 underline hover:text-slate-900 cursor-pointer"
                      >
                        {expanded ? 'Hide Rows' : 'Inspect & Edit Rows'}
                      </button>
                    </div>
                  </div>

                  {/* Verified Financial Answers Strip */}
                  <div className="mt-4 grid grid-cols-2 gap-3 rounded-xl bg-slate-50 p-3.5 sm:grid-cols-4 text-xs">
                    <div>
                      <p className="text-slate-500">Interest Collected</p>
                      <p className="mt-0.5 font-mono font-semibold text-emerald-700 tabular-nums">
                        {formatINR(loan.recalculatedInterestCollected ?? 0)}
                      </p>
                    </div>
                    <div>
                      <p className="text-slate-500">Principal Recovered</p>
                      <p className="mt-0.5 font-mono font-semibold text-slate-900 tabular-nums">
                        {formatINR(loan.recalculatedPrincipalRecovered ?? 0)}
                      </p>
                    </div>
                    <div>
                      <p className="text-slate-500">Total Money Received</p>
                      <p className="mt-0.5 font-mono font-semibold text-slate-900 tabular-nums">
                        {formatINR(loan.recalculatedTotalReceived ?? 0)}
                      </p>
                    </div>
                    <div>
                      <p className="text-slate-500">Outstanding Principal</p>
                      <p className="mt-0.5 font-mono font-bold text-slate-900 tabular-nums">
                        {formatINR(loan.recalculatedOutstandingPrincipal)}
                      </p>
                    </div>
                  </div>

                  {/* Quick Editable Parameters before saving (auto-recalculates on server) */}
                  <div className="mt-4 grid grid-cols-2 gap-3 border-t border-slate-100 pt-4 sm:grid-cols-3 lg:grid-cols-6">
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-500 mb-1">Customer Name</label>
                      <input
                        type="text"
                        value={loan.customerName}
                        onChange={(e) => updateLoanField(loan, 'customerName', e.target.value, false)}
                        className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-500 mb-1">Original Principal (₹)</label>
                      <input
                        type="number"
                        min="1"
                        value={loan.originalPrincipal}
                        onChange={(e) => updateLoanField(loan, 'originalPrincipal', Number(e.target.value))}
                        className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 font-mono text-xs tabular-nums"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-500 mb-1">Interest / Lakh (₹)</label>
                      <input
                        type="number"
                        min="0"
                        value={loan.interestPerLakh}
                        onChange={(e) => updateLoanField(loan, 'interestPerLakh', Number(e.target.value))}
                        className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 font-mono text-xs tabular-nums"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-500 mb-1">Principal Red. / Lakh (₹)</label>
                      <input
                        type="number"
                        min="0"
                        value={loan.principalReductionPerLakh}
                        onChange={(e) =>
                          updateLoanField(loan, 'principalReductionPerLakh', Number(e.target.value))
                        }
                        className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 font-mono text-xs tabular-nums"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-500 mb-1">Tenure (Months)</label>
                      <input
                        type="number"
                        min="1"
                        max="360"
                        value={loan.tenureMonths}
                        onChange={(e) => updateLoanField(loan, 'tenureMonths', Number(e.target.value))}
                        className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 font-mono text-xs tabular-nums"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-500 mb-1">Mobile Number</label>
                      <input
                        type="text"
                        value={loan.mobileNumber}
                        onChange={(e) => updateLoanField(loan, 'mobileNumber', e.target.value, false)}
                        placeholder="Optional"
                        className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs"
                      />
                    </div>
                  </div>

                  {loan.warnings.length > 0 && (
                    <div className="mt-3 text-xs text-amber-800 space-y-0.5">
                      {loan.warnings.map((w, idx) => (
                        <p key={idx}>• {w}</p>
                      ))}
                    </div>
                  )}
                </div>

                {expanded && (
                  <div className="overflow-x-auto border-t border-slate-200">
                    <table className="w-full border-collapse text-left text-xs">
                      <thead>
                        <tr className="bg-slate-50 text-slate-600 border-b border-slate-200">
                          <th className="px-4 py-2.5 font-semibold">#</th>
                          <th className="px-3 py-2.5 font-semibold">Due Date</th>
                          <th className="px-3 py-2.5 font-semibold">Status</th>
                          <th className="px-3 py-2.5 text-right font-semibold">Interest</th>
                          <th className="px-3 py-2.5 text-right font-semibold">Principal Ded.</th>
                          <th className="px-3 py-2.5 text-right font-semibold">Installment</th>
                          <th className="px-3 py-2.5 text-right font-semibold">Excel Balance</th>
                          <th className="px-3 py-2.5 text-right font-semibold">Recalculated Balance</th>
                          <th className="px-4 py-2.5 font-semibold">Audit Check</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {loan.installments.map((inst) => (
                          <tr
                            key={inst.serialNumber}
                            className={inst.hasDiscrepancy ? 'bg-amber-50/70' : undefined}
                          >
                            <td className="px-4 py-2 font-mono tabular-nums">{inst.serialNumber}</td>
                            <td className="px-3 py-2 whitespace-nowrap">{formatDate(inst.dueDate)}</td>
                            <td className="px-3 py-2">
                              <select
                                value={inst.status}
                                onChange={(e) =>
                                  updateInstallmentStatusInPreview(
                                    loan,
                                    inst.serialNumber,
                                    e.target.value as PaymentStatus,
                                  )
                                }
                                className={`rounded-md border border-slate-200 bg-white px-2 py-1 text-xs font-semibold ${
                                  inst.status === 'PAID'
                                    ? 'text-emerald-700'
                                    : inst.status === 'CLOSED'
                                      ? 'text-slate-600'
                                      : 'text-amber-700'
                                }`}
                              >
                                <option value="PAID">PAID</option>
                                <option value="NOT_PAID">NOT PAID</option>
                                <option value="CLOSED">CLOSED</option>
                              </select>
                            </td>
                            <td className="px-3 py-2 text-right font-mono tabular-nums">
                              {formatINR(inst.interestAmount)}
                            </td>
                            <td className="px-3 py-2 text-right font-mono tabular-nums">
                              {formatINR(inst.principalDeduction)}
                            </td>
                            <td className="px-3 py-2 text-right font-mono tabular-nums">
                              {formatINR(inst.totalDue)}
                            </td>
                            <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-600">
                              {inst.excelReportedBalance !== null ? formatINR(inst.excelReportedBalance) : '—'}
                            </td>
                            <td className="px-3 py-2 text-right font-mono font-semibold tabular-nums text-slate-900">
                              {formatINR(inst.recalculatedClosingBalance)}
                            </td>
                            <td className="px-4 py-2 whitespace-nowrap">
                              {inst.hasDiscrepancy ? (
                                <span className="font-semibold text-amber-800">
                                  Diff {inst.discrepancyAmount > 0 ? '+' : ''}
                                  {formatINR(inst.discrepancyAmount)} (Fixed)
                                </span>
                              ) : (
                                <span className="text-slate-500">OK</span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            );
          })}
        </section>
      )}
    </div>
  );
};
