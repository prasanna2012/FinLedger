import React, { useMemo, useRef, useState } from 'react';
import Decimal from 'decimal.js';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  Loader2,
  Paperclip,
  Plus,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type {
  CalculationMethod,
  CustomerDocumentType,
  CustomerLoanSummary,
  ExcelImportPreviewLoan,
  ExcelImportPreviewResponse,
} from '../shared/types.ts';
import { api } from '../lib/api.ts';
import { addOneMonthIso, formatDate, formatINR, todayIso } from '../lib/format.ts';

export interface PendingDocumentUpload {
  id: string;
  file: File;
  docType: CustomerDocumentType;
  title: string;
}

const MAX_DOC_SIZE_BYTES = 10 * 1024 * 1024;
const DOC_ACCEPT = '.pdf,.jpg,.jpeg,.png,.webp,.gif,.doc,.docx,.xlsx,.csv,.txt';
const DOC_TYPE_OPTIONS: Array<{ value: CustomerDocumentType; label: string }> = [
  { value: 'AADHAAR', label: 'Aadhaar Card' },
  { value: 'PAN', label: 'PAN Card' },
  { value: 'PHOTO', label: 'Customer Photo' },
  { value: 'AGREEMENT', label: 'Loan Agreement' },
  { value: 'CHEQUE', label: 'Security Cheque' },
  { value: 'PROMISSORY_NOTE', label: 'Promissory Note' },
  { value: 'ADDRESS_PROOF', label: 'Address Proof' },
  { value: 'OTHER', label: 'Other Document' },
];

interface LoanFormModalProps {
  initialLoan?: CustomerLoanSummary | null;
  onClose: () => void;
  onSubmit: (
    payload: Record<string, unknown>,
    pendingDocuments: PendingDocumentUpload[],
  ) => Promise<void>;
  onImportLoans?: (loans: ExcelImportPreviewLoan[]) => Promise<void>;
  onNotify?: (msg: string, tone?: 'success' | 'error') => void;
}

export const LoanFormModal: React.FC<LoanFormModalProps> = ({
  initialLoan,
  onClose,
  onSubmit,
  onImportLoans,
  onNotify,
}) => {
  const defaultStart = initialLoan?.loanStartDate ?? todayIso();
  const defaultFirstInst = initialLoan?.firstInstallmentDate ?? addOneMonthIso(defaultStart);

  const [fullName, setFullName] = useState(initialLoan?.fullName ?? '');
  const [mobileNumber, setMobileNumber] = useState(initialLoan?.mobileNumber ?? '');
  const [loanStartDate, setLoanStartDate] = useState(defaultStart);
  const [firstInstallmentDate, setFirstInstallmentDate] = useState(defaultFirstInst);
  const [paymentDueDay, setPaymentDueDay] = useState(
    String(initialLoan?.paymentDueDay ?? Number(defaultFirstInst.slice(8, 10))),
  );
  const [originalPrincipal, setOriginalPrincipal] = useState(
    String(initialLoan?.originalPrincipal ?? 100000),
  );
  const [interestPerLakh, setInterestPerLakh] = useState(
    String(initialLoan?.interestPerLakh ?? 3000),
  );
  const [principalReductionPerLakh, setPrincipalReductionPerLakh] = useState(
    String(initialLoan?.principalReductionPerLakh ?? 2500),
  );
  const [tenureMonths, setTenureMonths] = useState(String(initialLoan?.tenureMonths ?? 36));
  const [calculationMethod, setCalculationMethod] = useState<CalculationMethod>(
    initialLoan?.calculationMethod ?? 'ORIGINAL_PRINCIPAL_FLAT',
  );
  const [notes, setNotes] = useState(initialLoan?.notes ?? '');
  const [pendingDocs, setPendingDocs] = useState<PendingDocumentUpload[]>([]);
  const [draftDocType, setDraftDocType] = useState<CustomerDocumentType>('AADHAAR');
  const [draftDocTitle, setDraftDocTitle] = useState('');
  const docFileInputRef = useRef<HTMLInputElement | null>(null);
  const [entryMode, setEntryMode] = useState<'manual' | 'excel'>('manual');
  const [excelParsing, setExcelParsing] = useState(false);
  const [excelCommitting, setExcelCommitting] = useState(false);
  const [excelPreview, setExcelPreview] = useState<ExcelImportPreviewResponse | null>(null);
  const [selectedImportIds, setSelectedImportIds] = useState<Record<string, boolean>>({});
  const [filledFromFile, setFilledFromFile] = useState<string | null>(null);
  const excelInputRef = useRef<HTMLInputElement | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const preview = useMemo(() => {
    try {
      const p = new Decimal(originalPrincipal || 0);
      const ipl = new Decimal(interestPerLakh || 0);
      const prl = new Decimal(principalReductionPerLakh || 0);
      if (p.lte(0)) return { interest: 0, principal: 0, total: 0 };
      const units = p.div(100000);
      const interest = Number(units.mul(ipl).toDecimalPlaces(2).toFixed(2));
      const principal = Number(units.mul(prl).toDecimalPlaces(2).toFixed(2));
      return {
        interest,
        principal,
        total: Number(new Decimal(interest).plus(principal).toFixed(2)),
      };
    } catch {
      return { interest: 0, principal: 0, total: 0 };
    }
  }, [originalPrincipal, interestPerLakh, principalReductionPerLakh]);

  const handleStartDateChange = (nextDate: string) => {
    setLoanStartDate(nextDate);
    if (!initialLoan && nextDate) {
      const nextInst = addOneMonthIso(nextDate);
      setFirstInstallmentDate(nextInst);
      setPaymentDueDay(String(Number(nextInst.slice(8, 10)) || 1));
    }
  };

  const handleFirstInstallmentChange = (nextDate: string) => {
    setFirstInstallmentDate(nextDate);
    if (nextDate && /^\d{4}-\d{2}-\d{2}$/.test(nextDate)) {
      setPaymentDueDay(String(Number(nextDate.slice(8, 10)) || 1));
    }
  };

  const handleAddDocumentFiles = (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const files = Array.from(fileList);
    const valid: PendingDocumentUpload[] = [];
    const rejected: string[] = [];

    for (const file of files) {
      if (file.size === 0) {
        rejected.push(`${file.name} (empty)`);
        continue;
      }
      if (file.size > MAX_DOC_SIZE_BYTES) {
        rejected.push(`${file.name} (over 10 MB)`);
        continue;
      }
      valid.push({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        file,
        docType: draftDocType,
        title:
          files.length === 1 && draftDocTitle.trim()
            ? draftDocTitle.trim()
            : file.name.replace(/\.[^.]+$/, ''),
      });
    }

    if (valid.length > 0) {
      setPendingDocs((prev) => [...prev, ...valid]);
    }
    if (rejected.length > 0) {
      setError(`Skipped file(s): ${rejected.join(', ')}.`);
    } else {
      setError(null);
    }
    setDraftDocTitle('');
    if (docFileInputRef.current) docFileInputRef.current.value = '';
  };

  const updatePendingDoc = (
    id: string,
    patch: Partial<Pick<PendingDocumentUpload, 'docType' | 'title'>>,
  ) => {
    setPendingDocs((prev) => prev.map((item) => (item.id === id ? { ...item, ...patch } : item)));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await onSubmit(
        {
          fullName: fullName.trim(),
          mobileNumber: mobileNumber.trim(),
          loanStartDate,
          firstInstallmentDate,
          paymentDueDay: Number(paymentDueDay) || 1,
          originalPrincipal: Number(originalPrincipal),
          interestPerLakh: Number(interestPerLakh),
          principalReductionPerLakh: Number(principalReductionPerLakh),
          tenureMonths: Number(tenureMonths),
          calculationMethod,
          notes: notes.trim(),
        },
        pendingDocs,
      );
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to save loan.');
    } finally {
      setSubmitting(false);
    }
  };

  const applyExcelLoanToForm = (loan: ExcelImportPreviewLoan, sourceLabel?: string) => {
    setFullName(loan.customerName || '');
    setMobileNumber(loan.mobileNumber || '');
    setOriginalPrincipal(String(loan.originalPrincipal || 100000));
    setInterestPerLakh(String(loan.interestPerLakh ?? 3000));
    setPrincipalReductionPerLakh(String(loan.principalReductionPerLakh ?? 2500));
    setTenureMonths(String(loan.tenureMonths || 36));
    if (loan.loanStartDate && /^\d{4}-\d{2}-\d{2}$/.test(loan.loanStartDate)) {
      setLoanStartDate(loan.loanStartDate);
    }
    if (loan.firstInstallmentDate && /^\d{4}-\d{2}-\d{2}$/.test(loan.firstInstallmentDate)) {
      setFirstInstallmentDate(loan.firstInstallmentDate);
      setPaymentDueDay(String(Number(loan.firstInstallmentDate.slice(8, 10)) || 1));
    }
    setCalculationMethod(loan.calculationMethod || 'ORIGINAL_PRINCIPAL_FLAT');
    setFilledFromFile(sourceLabel || loan.customerName);
    setEntryMode('manual');
    setError(null);
  };

  const handleExcelFileSelected = async (file: File | null) => {
    if (!file) return;
    setError(null);
    setExcelParsing(true);
    try {
      const result = await api.previewExcelImport(file);
      if (result.loans.length === 0) {
        setExcelPreview(null);
        setError('No customer loan rows were detected in this file. Try downloading the sample template.');
        return;
      }
      setExcelPreview(result);
      const sel: Record<string, boolean> = {};
      for (const l of result.loans) sel[l.tempId] = true;
      setSelectedImportIds(sel);
      if (result.loans.length === 1) {
        const only = result.loans[0];
        setFullName(only.customerName || '');
        setMobileNumber(only.mobileNumber || '');
        setOriginalPrincipal(String(only.originalPrincipal || 100000));
        setInterestPerLakh(String(only.interestPerLakh ?? 3000));
        setPrincipalReductionPerLakh(String(only.principalReductionPerLakh ?? 2500));
        setTenureMonths(String(only.tenureMonths || 36));
        if (only.loanStartDate && /^\d{4}-\d{2}-\d{2}$/.test(only.loanStartDate)) {
          setLoanStartDate(only.loanStartDate);
        }
        if (only.firstInstallmentDate && /^\d{4}-\d{2}-\d{2}$/.test(only.firstInstallmentDate)) {
          setFirstInstallmentDate(only.firstInstallmentDate);
          setPaymentDueDay(String(Number(only.firstInstallmentDate.slice(8, 10)) || 1));
        }
        setCalculationMethod(only.calculationMethod || 'ORIGINAL_PRINCIPAL_FLAT');
        setFilledFromFile(result.filename);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to read Excel/CSV file.');
    } finally {
      setExcelParsing(false);
      if (excelInputRef.current) excelInputRef.current.value = '';
    }
  };

  const handleDownloadSample = async () => {
    try {
      await api.downloadImportTemplate();
      onNotify?.('Sample Book1f_Template.xlsx downloaded.');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to download sample template.');
    }
  };

  const handleCommitExcelInsideModal = async () => {
    if (!excelPreview || !onImportLoans) return;
    const chosen = excelPreview.loans.filter((l) => selectedImportIds[l.tempId]);
    if (chosen.length === 0) {
      setError('Select at least one customer account to import.');
      return;
    }
    setError(null);
    setExcelCommitting(true);
    try {
      await onImportLoans(chosen);
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to import Excel accounts.');
    } finally {
      setExcelCommitting(false);
    }
  };

  const selectedCount = excelPreview
    ? excelPreview.loans.filter((l) => selectedImportIds[l.tempId]).length
    : 0;

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/50 backdrop-blur-xs sm:items-center sm:p-4">
      <div className="flex max-h-[92vh] w-full flex-col rounded-t-3xl border border-slate-200 bg-white shadow-2xl sm:max-w-2xl sm:rounded-2xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
          <div>
            <h2 className="font-display text-lg font-bold text-slate-900">
              {initialLoan ? 'Edit Customer Loan' : 'New Customer Loan Account'}
            </h2>
            <p className="text-xs text-slate-500">
              Enter details manually or import from Excel (.xlsx / .csv). Stored strictly in your Google Drive.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-10 w-10 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 cursor-pointer"
            aria-label="Close dialog"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Manual vs Import from Excel mode tabs (Create mode only) */}
        {!initialLoan && (
          <div className="border-b border-slate-200 bg-slate-50 px-6 py-3">
            <div className="grid grid-cols-2 gap-1 rounded-xl bg-slate-200/70 p-1">
              <button
                type="button"
                onClick={() => {
                  setEntryMode('manual');
                  setError(null);
                }}
                className={`min-h-[38px] rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                  entryMode === 'manual' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Manual Entry
              </button>
              <button
                type="button"
                onClick={() => {
                  setEntryMode('excel');
                  setError(null);
                }}
                className={`inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                  entryMode === 'excel' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <FileSpreadsheet className="h-3.5 w-3.5 text-emerald-600" />
                <span>Import from Excel / CSV</span>
              </button>
            </div>
          </div>
        )}

        {!initialLoan && entryMode === 'excel' ? (
          <div className="overflow-y-auto px-6 py-5 space-y-4">
            {error && (
              <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
                {error}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4">
              <p className="text-xs text-slate-600 max-w-sm">
                Upload an <strong>.xlsx</strong> or <strong>.csv</strong> file to auto-fill customer info or import one or more customers with their full payment history.
              </p>
              <button
                type="button"
                onClick={() => void handleDownloadSample()}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer whitespace-nowrap"
              >
                <Download className="h-3.5 w-3.5 text-emerald-600" />
                <span>Sample (.xlsx)</span>
              </button>
            </div>

            <input
              ref={excelInputRef}
              type="file"
              accept=".xlsx,.csv"
              onChange={(e) => void handleExcelFileSelected(e.target.files?.[0] ?? null)}
              className="hidden"
            />

            {!excelPreview ? (
              <button
                type="button"
                disabled={excelParsing}
                onClick={() => excelInputRef.current?.click()}
                className="flex w-full flex-col items-center justify-center rounded-2xl border-2 border-dashed border-slate-300 bg-slate-50/70 px-6 py-10 text-center transition-colors hover:border-emerald-500 hover:bg-emerald-50/30 cursor-pointer disabled:opacity-60"
              >
                <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-slate-200 bg-white text-emerald-600">
                  {excelParsing ? (
                    <Loader2 className="h-6 w-6 animate-spin" />
                  ) : (
                    <Upload className="h-6 w-6" />
                  )}
                </div>
                <p className="mt-3 text-sm font-semibold text-slate-900">
                  {excelParsing ? 'Reading workbook and recalculating balances...' : 'Choose Excel (.xlsx) or CSV file'}
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  Supports single-sheet customer tables and multi-sheet per-customer workbooks
                </p>
              </button>
            ) : (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50/60 px-4 py-3 text-xs">
                  <div>
                    <p className="font-semibold text-slate-900">{excelPreview.filename}</p>
                    <p className="text-slate-600">
                      Found {excelPreview.loans.length} customer account(s) across {excelPreview.sheetCount} sheet(s)
                      {excelPreview.totalDiscrepancies > 0
                        ? ` · ${excelPreview.totalDiscrepancies} mismatch(es) corrected`
                        : ' · All balances verified'}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => excelInputRef.current?.click()}
                    className="font-semibold text-emerald-800 underline hover:text-emerald-900 cursor-pointer"
                  >
                    Upload different file
                  </button>
                </div>

                {excelPreview.parseWarnings.length > 0 && (
                  <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 space-y-0.5">
                    {excelPreview.parseWarnings.map((w, i) => (
                      <p key={i}>• {w}</p>
                    ))}
                  </div>
                )}

                <ul className="space-y-2.5 max-h-72 overflow-y-auto pr-0.5">
                  {excelPreview.loans.map((loan) => {
                    const checked = Boolean(selectedImportIds[loan.tempId]);
                    return (
                      <li
                        key={loan.tempId}
                        className="rounded-xl border border-slate-200 bg-white p-4 space-y-3"
                      >
                        <div className="flex items-start justify-between gap-3">
                          <label className="flex items-start gap-2.5 cursor-pointer min-w-0">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(e) =>
                                setSelectedImportIds((prev) => ({
                                  ...prev,
                                  [loan.tempId]: e.target.checked,
                                }))
                              }
                              className="mt-1 h-4 w-4 accent-emerald-600"
                            />
                            <div className="min-w-0">
                              <p className="truncate font-display text-sm font-bold text-slate-900">
                                {loan.customerName}
                              </p>
                              <p className="text-[11px] text-slate-500">
                                {loan.mobileNumber ? `${loan.mobileNumber} · ` : ''}
                                Start {formatDate(loan.loanStartDate)} · {loan.paidCount} Paid · {loan.notPaidCount} Pending
                                {loan.closedCount > 0 ? ` · ${loan.closedCount} Closed` : ''}
                              </p>
                            </div>
                          </label>
                          <button
                            type="button"
                            onClick={() => applyExcelLoanToForm(loan, excelPreview.filename)}
                            className="shrink-0 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                          >
                            Fill Form
                          </button>
                        </div>

                        <div className="grid grid-cols-3 gap-2 rounded-lg bg-slate-50 p-2.5 text-[11px]">
                          <div>
                            <p className="text-slate-500">Principal</p>
                            <p className="font-mono font-semibold text-slate-900 tabular-nums">
                              {formatINR(loan.originalPrincipal)}
                            </p>
                          </div>
                          <div>
                            <p className="text-slate-500">Collected</p>
                            <p className="font-mono font-semibold text-emerald-700 tabular-nums">
                              {formatINR(loan.recalculatedTotalReceived ?? 0)}
                            </p>
                          </div>
                          <div>
                            <p className="text-slate-500">Outstanding</p>
                            <p className="font-mono font-semibold text-slate-900 tabular-nums">
                              {formatINR(loan.recalculatedOutstandingPrincipal)}
                            </p>
                          </div>
                        </div>

                        {loan.discrepancyCount > 0 ? (
                          <p className="inline-flex items-center gap-1 text-[11px] font-semibold text-amber-700">
                            <AlertTriangle className="h-3.5 w-3.5" />
                            <span>{loan.discrepancyCount} Excel balance mismatch(es) recalculated</span>
                          </p>
                        ) : (
                          <p className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700">
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            <span>Balance matches confirmed payments</span>
                          </p>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}

            <div className="flex flex-col-reverse gap-3 border-t border-slate-200 pt-4 sm:flex-row sm:justify-end">
              <button
                type="button"
                onClick={onClose}
                className="min-h-[44px] rounded-xl border border-slate-300 bg-white px-5 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Cancel
              </button>
              {excelPreview && onImportLoans && (
                <button
                  type="button"
                  disabled={excelCommitting || selectedCount === 0}
                  onClick={() => void handleCommitExcelInsideModal()}
                  className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-emerald-600 px-6 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-60 cursor-pointer"
                >
                  {excelCommitting ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      <span>Importing...</span>
                    </>
                  ) : (
                    <span>Import Selected ({selectedCount})</span>
                  )}
                </button>
              )}
            </div>
          </div>
        ) : (
        <form onSubmit={handleSubmit} className="overflow-y-auto px-6 py-5 space-y-5">
          {error && (
            <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
              {error}
            </div>
          )}

          {!initialLoan && filledFromFile && (
            <div className="flex items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50/70 px-4 py-2.5 text-xs text-emerald-900">
              <span>
                Auto-filled from <strong>{filledFromFile}</strong>. Review any fields and save when ready.
              </span>
              <button
                type="button"
                onClick={() => setFilledFromFile(null)}
                className="text-emerald-700 hover:text-emerald-900 font-semibold cursor-pointer"
              >
                Dismiss
              </button>
            </div>
          )}

          {/* Live Calculation Strip */}
          <div className="grid grid-cols-3 gap-3 rounded-xl bg-slate-900 p-4 text-white">
            <div>
              <p className="text-[11px] text-slate-400">Monthly Interest</p>
              <p className="mt-0.5 font-mono text-sm sm:text-base font-semibold tabular-nums">
                {formatINR(preview.interest)}
              </p>
            </div>
            <div>
              <p className="text-[11px] text-slate-400">Principal Deduction</p>
              <p className="mt-0.5 font-mono text-sm sm:text-base font-semibold tabular-nums">
                {formatINR(preview.principal)}
              </p>
            </div>
            <div>
              <p className="text-[11px] text-slate-400">Monthly Installment</p>
              <p className="mt-0.5 font-mono text-sm sm:text-base font-semibold text-emerald-400 tabular-nums">
                {formatINR(preview.total)}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                Customer Full Name *
              </label>
              <input
                type="text"
                required
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder="e.g., Suresh Sharma"
                className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3.5 py-2 text-sm text-slate-900 outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                Mobile Number
              </label>
              <input
                type="tel"
                value={mobileNumber}
                onChange={(e) => setMobileNumber(e.target.value)}
                placeholder="e.g., 9876543210"
                className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3.5 py-2 text-sm text-slate-900 outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                Original Principal (₹) *
              </label>
              <input
                type="number"
                required
                min="1"
                step="0.01"
                value={originalPrincipal}
                onChange={(e) => setOriginalPrincipal(e.target.value)}
                className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3.5 py-2 font-mono text-sm text-slate-900 tabular-nums outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                Loan Tenure (Months) *
              </label>
              <input
                type="number"
                required
                min="1"
                max="360"
                value={tenureMonths}
                onChange={(e) => setTenureMonths(e.target.value)}
                className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3.5 py-2 font-mono text-sm text-slate-900 tabular-nums outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                Interest per ₹1,00,000 (₹/mo) *
              </label>
              <input
                type="number"
                required
                min="0"
                step="0.01"
                value={interestPerLakh}
                onChange={(e) => setInterestPerLakh(e.target.value)}
                className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3.5 py-2 font-mono text-sm text-slate-900 tabular-nums outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                Principal Reduction per ₹1,00,000 (₹/mo) *
              </label>
              <input
                type="number"
                required
                min="0"
                step="0.01"
                value={principalReductionPerLakh}
                onChange={(e) => setPrincipalReductionPerLakh(e.target.value)}
                className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3.5 py-2 font-mono text-sm text-slate-900 tabular-nums outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                Loan Start Date *
              </label>
              <input
                type="date"
                required
                value={loanStartDate}
                onChange={(e) => handleStartDateChange(e.target.value)}
                className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3.5 py-2 text-sm text-slate-900 outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                First Installment Date *
              </label>
              <input
                type="date"
                required
                value={firstInstallmentDate}
                onChange={(e) => handleFirstInstallmentChange(e.target.value)}
                className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3.5 py-2 text-sm text-slate-900 outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                Monthly Payment Due Day (1–31) *
              </label>
              <input
                type="number"
                required
                min="1"
                max="31"
                value={paymentDueDay}
                onChange={(e) => setPaymentDueDay(e.target.value)}
                className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3.5 py-2 font-mono text-sm text-slate-900 tabular-nums outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                Calculation Method
              </label>
              <select
                value={calculationMethod}
                onChange={(e) => setCalculationMethod(e.target.value as CalculationMethod)}
                className="w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-900 outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20"
              >
                <option value="ORIGINAL_PRINCIPAL_FLAT">Original Principal (Default Rule)</option>
                <option value="REDUCING_BALANCE">Reducing Balance Interest</option>
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1.5">Notes (Optional)</label>
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Guarantor details, reference, or remarks"
              className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3.5 py-2 text-sm text-slate-900 outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20"
            />
          </div>

          {/* Optional Customer Documents Section */}
          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Paperclip className="h-4 w-4 text-slate-500" />
                <span className="text-xs font-semibold text-slate-800">
                  Customer Documents (Optional)
                </span>
              </div>
              <span className="text-[11px] text-slate-500">
                {pendingDocs.length > 0
                  ? `${pendingDocs.length} selected`
                  : 'Select 1 or more files · max 10 MB each'}
              </span>
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_1fr_auto]">
              <select
                value={draftDocType}
                onChange={(e) => setDraftDocType(e.target.value as CustomerDocumentType)}
                className="min-h-[40px] rounded-lg border border-slate-300 bg-white px-2.5 text-xs text-slate-900"
                aria-label="Default document type"
              >
                {DOC_TYPE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
              <input
                type="text"
                value={draftDocTitle}
                onChange={(e) => setDraftDocTitle(e.target.value)}
                placeholder="Label (for single file)"
                maxLength={120}
                className="min-h-[40px] rounded-lg border border-slate-300 bg-white px-3 text-xs text-slate-900"
              />
              <input
                ref={docFileInputRef}
                type="file"
                multiple
                accept={DOC_ACCEPT}
                onChange={(e) => handleAddDocumentFiles(e.target.files)}
                className="sr-only"
                id="loan-modal-doc-file"
              />
              <button
                type="button"
                onClick={() => docFileInputRef.current?.click()}
                className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer whitespace-nowrap"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Add Files</span>
              </button>
            </div>

            {pendingDocs.length > 0 && (
              <ul className="space-y-2">
                {pendingDocs.map((doc) => (
                  <li
                    key={doc.id}
                    className="grid grid-cols-1 gap-2 rounded-lg border border-slate-200 bg-white p-2.5 sm:grid-cols-[150px_1fr_auto] sm:items-center"
                  >
                    <select
                      value={doc.docType}
                      onChange={(e) =>
                        updatePendingDoc(doc.id, { docType: e.target.value as CustomerDocumentType })
                      }
                      aria-label={`Document type for ${doc.file.name}`}
                      className="min-h-[36px] rounded-lg border border-slate-200 bg-slate-50 px-2 text-xs text-slate-800"
                    >
                      {DOC_TYPE_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                    <div className="min-w-0 space-y-0.5">
                      <input
                        type="text"
                        value={doc.title}
                        onChange={(e) => updatePendingDoc(doc.id, { title: e.target.value })}
                        placeholder="Document label"
                        maxLength={120}
                        className="w-full min-h-[36px] rounded-lg border border-slate-200 px-2.5 text-xs text-slate-900"
                      />
                      <p className="truncate px-1 text-[11px] text-slate-500">{doc.file.name}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setPendingDocs((prev) => prev.filter((d) => d.id !== doc.id))}
                      aria-label={`Remove ${doc.title}`}
                      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-red-600 hover:bg-red-50 cursor-pointer justify-self-end"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="flex flex-col-reverse gap-3 border-t border-slate-200 pt-4 sm:flex-row sm:justify-end">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[44px] rounded-xl border border-slate-300 bg-white px-5 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="min-h-[44px] rounded-xl bg-emerald-600 px-6 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-60 cursor-pointer"
            >
              {submitting ? 'Saving...' : initialLoan ? 'Save & Recalculate' : 'Create Loan & Generate Schedule'}
            </button>
          </div>
        </form>
        )}
      </div>
    </div>
  );
};
