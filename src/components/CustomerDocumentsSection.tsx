import React, { useEffect, useRef, useState } from 'react';
import {
  Download,
  Eye,
  File,
  FileSpreadsheet,
  FileText,
  Image as ImageIcon,
  Loader2,
  Paperclip,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { CustomerDocumentRecord, CustomerDocumentType } from '../shared/types.ts';
import { api } from '../lib/api.ts';
import { formatDate } from '../lib/format.ts';

interface CustomerDocumentsSectionProps {
  loanId: number;
  customerName: string;
  documents: CustomerDocumentRecord[];
  onDocumentsChange: (next: CustomerDocumentRecord[]) => void;
  onNotify: (msg: string, tone?: 'success' | 'error') => void;
}

const MAX_SIZE_BYTES = 10 * 1024 * 1024;
const ACCEPTED_EXTENSIONS = '.pdf,.jpg,.jpeg,.png,.webp,.gif,.doc,.docx,.xlsx,.csv,.txt';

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

function getDocTypeLabel(docType: CustomerDocumentType): string {
  return DOC_TYPE_OPTIONS.find((opt) => opt.value === docType)?.label ?? 'Document';
}

function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 1024) return `${Math.max(0, Math.round(bytes))} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function isPreviewableMime(mimeType: string): boolean {
  return mimeType === 'application/pdf' || mimeType.startsWith('image/');
}

function DocumentIcon({ mimeType }: { mimeType: string }) {
  if (mimeType.startsWith('image/')) {
    return <ImageIcon className="h-5 w-5 text-emerald-700" />;
  }
  if (mimeType === 'application/pdf' || mimeType.includes('word') || mimeType === 'text/plain') {
    return <FileText className="h-5 w-5 text-slate-700" />;
  }
  if (mimeType.includes('sheet') || mimeType.includes('excel') || mimeType === 'text/csv') {
    return <FileSpreadsheet className="h-5 w-5 text-emerald-700" />;
  }
  return <File className="h-5 w-5 text-slate-600" />;
}

interface QueuedDocument {
  id: string;
  file: File;
  docType: CustomerDocumentType;
  title: string;
}

export const CustomerDocumentsSection: React.FC<CustomerDocumentsSectionProps> = ({
  loanId,
  customerName,
  documents,
  onDocumentsChange,
  onNotify,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [docType, setDocType] = useState<CustomerDocumentType>('AADHAAR');
  const [notes, setNotes] = useState('');
  const [queuedFiles, setQueuedFiles] = useState<QueuedDocument[]>([]);
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<{ current: number; total: number } | null>(null);

  const [previewDoc, setPreviewDoc] = useState<CustomerDocumentRecord | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);

  const [deleteTarget, setDeleteTarget] = useState<CustomerDocumentRecord | null>(null);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    let active = true;
    let createdUrl: string | null = null;

    if (!previewDoc) {
      setPreviewUrl(null);
      setPreviewError(null);
      setPreviewLoading(false);
      return;
    }

    setPreviewLoading(true);
    setPreviewError(null);
    setPreviewUrl(null);

    api
      .fetchCustomerDocumentBlobUrl(loanId, previewDoc.id)
      .then((url) => {
        if (!active) {
          URL.revokeObjectURL(url);
          return;
        }
        createdUrl = url;
        setPreviewUrl(url);
      })
      .catch((err: unknown) => {
        if (!active) return;
        setPreviewError(err instanceof Error ? err.message : 'Unable to load preview.');
      })
      .finally(() => {
        if (active) setPreviewLoading(false);
      });

    return () => {
      active = false;
      if (createdUrl) {
        URL.revokeObjectURL(createdUrl);
      }
    };
  }, [loanId, previewDoc]);

  const validateAndQueueFiles = (fileList: FileList | File[] | null) => {
    if (!fileList || fileList.length === 0) return;
    const files = Array.from(fileList);
    const valid: QueuedDocument[] = [];
    const rejected: string[] = [];

    for (const file of files) {
      if (file.size === 0) {
        rejected.push(`${file.name} (empty)`);
        continue;
      }
      if (file.size > MAX_SIZE_BYTES) {
        rejected.push(`${file.name} (over 10 MB)`);
        continue;
      }
      valid.push({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        file,
        docType,
        title: file.name.replace(/\.[^.]+$/, ''),
      });
    }

    if (valid.length > 0) {
      setQueuedFiles((prev) => [...prev, ...valid]);
    }
    if (rejected.length > 0) {
      onNotify(`Skipped: ${rejected.join(', ')}.`, 'error');
    }
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const updateQueuedItem = (id: string, patch: Partial<Pick<QueuedDocument, 'docType' | 'title'>>) => {
    setQueuedFiles((prev) => prev.map((item) => (item.id === id ? { ...item, ...patch } : item)));
  };

  const handleUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (queuedFiles.length === 0) {
      onNotify('Please choose one or more document files to upload.', 'error');
      return;
    }

    setUploading(true);
    const total = queuedFiles.length;
    const uploaded: CustomerDocumentRecord[] = [];
    const failed: QueuedDocument[] = [];
    let lastError = '';

    for (let i = 0; i < total; i++) {
      const item = queuedFiles[i];
      setUploadProgress({ current: i + 1, total });
      try {
        const res = await api.uploadCustomerDocument(loanId, item.file, {
          docType: item.docType,
          title: item.title.trim(),
          notes: notes.trim(),
        });
        uploaded.push(res.document);
      } catch (err: unknown) {
        failed.push(item);
        lastError = err instanceof Error ? err.message : 'Upload failed.';
      }
    }

    if (uploaded.length > 0) {
      onDocumentsChange([...uploaded.reverse(), ...documents]);
    }
    setQueuedFiles(failed);
    if (failed.length === 0) {
      setNotes('');
      onNotify(
        uploaded.length === 1
          ? `"${uploaded[0].title}" uploaded for ${customerName}.`
          : `Uploaded ${uploaded.length} documents for ${customerName}.`,
      );
    } else if (uploaded.length > 0) {
      onNotify(
        `Uploaded ${uploaded.length} of ${total} documents. ${failed.length} failed: ${lastError}`,
        'error',
      );
    } else {
      onNotify(lastError || 'Document upload failed.', 'error');
    }

    setUploadProgress(null);
    setUploading(false);
  };

  const handleDownload = async (doc: CustomerDocumentRecord) => {
    try {
      await api.downloadCustomerDocument(loanId, doc.id, doc.originalFilename);
      onNotify(`Downloaded "${doc.title}".`);
    } catch (err: unknown) {
      onNotify(err instanceof Error ? err.message : 'Download failed.', 'error');
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await api.deleteCustomerDocument(loanId, deleteTarget.id);
      if (previewDoc?.id === deleteTarget.id) {
        setPreviewDoc(null);
      }
      onDocumentsChange(documents.filter((d) => d.id !== deleteTarget.id));
      onNotify(`Deleted "${deleteTarget.title}".`);
      setDeleteTarget(null);
    } catch (err: unknown) {
      onNotify(err instanceof Error ? err.message : 'Could not delete document.', 'error');
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Upload Form */}
      <form
        onSubmit={handleUpload}
        className="rounded-2xl border border-slate-200 bg-white p-5 sm:p-6 no-print"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="font-display text-base font-bold text-slate-900">
              Upload Customer Documents
            </h3>
            <p className="mt-0.5 text-xs text-slate-500">
              Select or drop multiple KYC proofs, signed agreements, cheques, or photos at once. Max 10 MB per file.
            </p>
          </div>
          <span className="text-xs font-medium text-slate-500 whitespace-nowrap shrink-0">
            {documents.length} saved
          </span>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label
              htmlFor="doc-type-select"
              className="mb-1.5 block text-xs font-semibold text-slate-700"
            >
              Default Document Type
            </label>
            <select
              id="doc-type-select"
              value={docType}
              onChange={(e) => setDocType(e.target.value as CustomerDocumentType)}
              className="w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
            >
              {DOC_TYPE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="doc-notes-input"
              className="mb-1.5 block text-xs font-semibold text-slate-700"
            >
              Notes for This Batch (Optional)
            </label>
            <input
              id="doc-notes-input"
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="e.g., Verified original copies"
              maxLength={300}
              className="w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-900"
            />
          </div>
        </div>

        <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-center">
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              validateAndQueueFiles(e.dataTransfer.files);
            }}
            className={`flex-1 rounded-xl border border-dashed px-4 py-3 transition-colors ${
              dragging
                ? 'border-emerald-500 bg-emerald-50/70'
                : 'border-slate-300 bg-slate-50/70'
            }`}
          >
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept={ACCEPTED_EXTENSIONS}
              onChange={(e) => validateAndQueueFiles(e.target.files)}
              className="sr-only"
              id="customer-document-file-input"
            />
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-center gap-2.5 min-w-0">
                <Paperclip className="h-4 w-4 shrink-0 text-slate-500" />
                {queuedFiles.length > 0 ? (
                  <p className="truncate text-xs font-medium text-slate-800">
                    {queuedFiles.length} {queuedFiles.length === 1 ? 'file' : 'files'} queued
                    <span className="ml-1.5 font-mono text-slate-500 tabular-nums">
                      ({formatFileSize(queuedFiles.reduce((sum, q) => sum + q.file.size, 0))})
                    </span>
                  </p>
                ) : (
                  <p className="text-xs text-slate-500">
                    Drag &amp; drop or choose multiple files (PDF, images, Word, Excel, CSV, TXT)
                  </p>
                )}
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {queuedFiles.length > 0 && (
                  <button
                    type="button"
                    disabled={uploading}
                    onClick={() => {
                      setQueuedFiles([]);
                      if (fileInputRef.current) fileInputRef.current.value = '';
                    }}
                    className="min-h-[36px] rounded-lg px-2.5 text-xs font-semibold text-slate-600 hover:bg-slate-200/70 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                  >
                    Clear All
                  </button>
                )}
                <button
                  type="button"
                  disabled={uploading}
                  onClick={() => fileInputRef.current?.click()}
                  className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                >
                  {queuedFiles.length > 0 ? 'Add More Files' : 'Choose Files'}
                </button>
              </div>
            </div>
          </div>

          <button
            type="submit"
            disabled={uploading || queuedFiles.length === 0}
            className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-emerald-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer whitespace-nowrap shrink-0"
          >
            {uploading ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Upload className="h-4 w-4" />
            )}
            <span>
              {uploading && uploadProgress
                ? `Uploading ${uploadProgress.current}/${uploadProgress.total}...`
                : queuedFiles.length > 1
                  ? `Upload ${queuedFiles.length} Documents`
                  : 'Upload Document'}
            </span>
          </button>
        </div>

        {queuedFiles.length > 0 && (
          <ul className="mt-3 space-y-2">
            {queuedFiles.map((item) => (
              <li
                key={item.id}
                className="grid grid-cols-1 gap-2 rounded-xl border border-slate-200 bg-slate-50/70 p-2.5 sm:grid-cols-[170px_1fr_auto] sm:items-center"
              >
                <select
                  value={item.docType}
                  disabled={uploading}
                  onChange={(e) =>
                    updateQueuedItem(item.id, { docType: e.target.value as CustomerDocumentType })
                  }
                  aria-label={`Document type for ${item.file.name}`}
                  className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-2.5 text-xs text-slate-900"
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
                    value={item.title}
                    disabled={uploading}
                    onChange={(e) => updateQueuedItem(item.id, { title: e.target.value })}
                    placeholder="Document title"
                    maxLength={120}
                    className="w-full min-h-[38px] rounded-lg border border-slate-300 bg-white px-3 text-xs text-slate-900"
                  />
                  <p className="truncate px-1 text-[11px] text-slate-500">
                    {item.file.name} · <span className="font-mono tabular-nums">{formatFileSize(item.file.size)}</span>
                  </p>
                </div>
                <button
                  type="button"
                  disabled={uploading}
                  onClick={() => setQueuedFiles((prev) => prev.filter((q) => q.id !== item.id))}
                  aria-label={`Remove ${item.file.name} from queue`}
                  className="flex h-9 w-9 items-center justify-center rounded-lg text-red-600 hover:bg-red-50 disabled:opacity-50 cursor-pointer justify-self-end"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </form>

      {/* Documents List */}
      <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
        {documents.length === 0 ? (
          <div className="px-6 py-12 text-center">
            <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-xl bg-slate-100 text-slate-500">
              <Paperclip className="h-5 w-5" />
            </div>
            <p className="mt-3 text-sm font-semibold text-slate-900">No documents uploaded yet</p>
            <p className="mt-1 text-xs text-slate-500">
              Add Aadhaar, PAN, customer photo, loan agreement, security cheque, or address proof above.
            </p>
          </div>
        ) : (
          <ul className="divide-y divide-slate-100">
            {documents.map((doc) => {
              const canPreview = isPreviewableMime(doc.mimeType);
              return (
                <li
                  key={doc.id}
                  className="flex flex-col gap-3 p-4 transition-colors hover:bg-slate-50/70 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="flex items-start gap-3 min-w-0">
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-slate-100">
                      <DocumentIcon mimeType={doc.mimeType} />
                    </div>
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold text-slate-900">{doc.title}</p>
                      <p className="mt-0.5 text-xs text-slate-500 break-words">
                        <span className="font-medium text-slate-700">
                          {getDocTypeLabel(doc.docType)}
                        </span>
                        {' · '}
                        <span className="font-mono tabular-nums">
                          {formatFileSize(doc.sizeBytes)}
                        </span>
                        {' · '}
                        <span>{formatDate(doc.createdAt.slice(0, 10))}</span>
                        {' · '}
                        <span className="break-all">{doc.originalFilename}</span>
                      </p>
                      {doc.notes && (
                        <p className="mt-1 text-xs text-slate-600">{doc.notes}</p>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-2 sm:shrink-0 no-print">
                    {canPreview && (
                      <button
                        type="button"
                        onClick={() => setPreviewDoc(doc)}
                        className="inline-flex flex-1 sm:flex-none min-h-[40px] items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer whitespace-nowrap"
                      >
                        <Eye className="h-3.5 w-3.5" />
                        <span>Preview</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => handleDownload(doc)}
                      className="inline-flex flex-1 sm:flex-none min-h-[40px] items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer whitespace-nowrap"
                    >
                      <Download className="h-3.5 w-3.5" />
                      <span>Download</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setDeleteTarget(doc)}
                      aria-label={`Delete ${doc.title}`}
                      className="inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-xl border border-red-200 bg-white px-2.5 text-red-600 hover:bg-red-50 cursor-pointer"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {/* Preview Modal */}
      {previewDoc && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/60 backdrop-blur-xs sm:items-center sm:p-4 no-print"
          role="dialog"
          aria-modal="true"
          aria-label={`Preview ${previewDoc.title}`}
        >
          <div className="flex max-h-[92vh] w-full flex-col overflow-hidden rounded-t-3xl border border-slate-200 bg-white shadow-2xl sm:max-w-4xl sm:rounded-2xl">
            <div className="flex items-center justify-between gap-3 border-b border-slate-200 px-5 py-3.5">
              <div className="min-w-0">
                <h3 className="truncate font-display text-base font-bold text-slate-900">
                  {previewDoc.title}
                </h3>
                <p className="truncate text-xs text-slate-500">
                  {getDocTypeLabel(previewDoc.docType)} · {formatFileSize(previewDoc.sizeBytes)} ·{' '}
                  {previewDoc.originalFilename}
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => handleDownload(previewDoc)}
                  className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 cursor-pointer whitespace-nowrap"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>Download</span>
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewDoc(null)}
                  aria-label="Close preview"
                  className="flex h-9 w-9 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 cursor-pointer"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-auto bg-slate-100 p-4">
              {previewLoading && (
                <div className="flex min-h-[300px] flex-col items-center justify-center gap-2 text-slate-500">
                  <Loader2 className="h-6 w-6 animate-spin" />
                  <p className="text-xs font-medium">Loading document preview...</p>
                </div>
              )}

              {!previewLoading && previewError && (
                <div className="flex min-h-[260px] flex-col items-center justify-center gap-3 text-center">
                  <p className="text-sm font-medium text-red-600">{previewError}</p>
                  <button
                    type="button"
                    onClick={() => handleDownload(previewDoc)}
                    className="min-h-[40px] rounded-xl border border-slate-300 bg-white px-4 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                  >
                    Download Instead
                  </button>
                </div>
              )}

              {!previewLoading && !previewError && previewUrl && (
                previewDoc.mimeType === 'application/pdf' ? (
                  <iframe
                    src={previewUrl}
                    title={previewDoc.title}
                    className="h-[72vh] w-full rounded-xl border border-slate-200 bg-white"
                  />
                ) : (
                  <div className="flex min-h-[300px] items-center justify-center">
                    <img
                      src={previewUrl}
                      alt={previewDoc.title}
                      className="max-h-[72vh] max-w-full rounded-xl border border-slate-200 bg-white object-contain"
                    />
                  </div>
                )
              )}
            </div>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {deleteTarget && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/50 backdrop-blur-xs sm:items-center sm:p-4 no-print"
          role="dialog"
          aria-modal="true"
          aria-label="Delete document confirmation"
        >
          <div className="w-full rounded-t-3xl border border-slate-200 bg-white p-6 shadow-2xl sm:max-w-md sm:rounded-2xl">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-lg font-bold text-slate-900">Delete Document?</h3>
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                aria-label="Cancel deletion"
                className="flex h-9 w-9 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <p className="mt-3 text-sm text-slate-600 leading-relaxed">
              This will permanently remove <strong>{deleteTarget.title}</strong> ({deleteTarget.originalFilename}) from {customerName}&apos;s account.
            </p>
            <div className="mt-6 flex gap-3">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                disabled={deleting}
                className="flex-1 min-h-[44px] rounded-xl border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-700 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmDelete}
                disabled={deleting}
                className="flex-1 min-h-[44px] rounded-xl bg-red-600 px-4 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-60 cursor-pointer"
              >
                {deleting ? 'Deleting...' : 'Delete'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
