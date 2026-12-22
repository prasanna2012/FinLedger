import React, { useRef, useState } from 'react';
import {
  DatabaseBackup,
  Download,
  LogOut,
  ShieldCheck,
  Upload,
} from 'lucide-react';
import { api } from '../lib/api.ts';
import { PWAInstallButton } from './PWAInstallButton.tsx';
import { GoogleDriveSection } from './GoogleDriveSection.tsx';

interface SettingsBackupViewProps {
  workspace: string;
  email: string;
  displayName: string;
  onWorkspaceChanged: (nextWorkspace: string) => void;
  onRestored: () => void;
  onReconnectNeeded: () => void;
  onLogout: () => void;
  onNotify: (msg: string, tone?: 'success' | 'error') => void;
}

export const SettingsBackupView: React.FC<SettingsBackupViewProps> = ({
  workspace,
  email,
  displayName,
  onWorkspaceChanged,
  onRestored,
  onReconnectNeeded,
  onLogout,
  onNotify,
}) => {
  const restoreInputRef = useRef<HTMLInputElement | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [pendingBackup, setPendingBackup] = useState<unknown | null>(null);
  const [pendingFilename, setPendingFilename] = useState('');

  const handleDownloadBackup = async () => {
    try {
      await api.downloadBackupJson();
      onNotify('JSON ledger backup downloaded from Google Drive.');
    } catch (err: unknown) {
      onNotify(err instanceof Error ? err.message : 'Backup download failed.', 'error');
    }
  };

  const handleSelectBackupFile = async (file: File | null) => {
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      if (!parsed || !Array.isArray(parsed.customers) || !Array.isArray(parsed.loans)) {
        throw new Error('Selected JSON is not a valid FinLedger backup.');
      }
      setPendingBackup(parsed);
      setPendingFilename(file.name);
    } catch (err: unknown) {
      onNotify(err instanceof Error ? err.message : 'Invalid backup file.', 'error');
    } finally {
      if (restoreInputRef.current) restoreInputRef.current.value = '';
    }
  };

  const handleConfirmRestore = async () => {
    if (!pendingBackup) return;
    setRestoring(true);
    try {
      const res = await api.restoreBackup(pendingBackup);
      setPendingBackup(null);
      setPendingFilename('');
      onNotify(
        `Restored ${res.customersRestored} customer(s) and ${res.loansRestored} loan(s) directly to Google Drive.`,
      );
      onRestored();
    } catch (err: unknown) {
      onNotify(err instanceof Error ? err.message : 'Restore failed.', 'error');
    } finally {
      setRestoring(false);
    }
  };

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
      {/* Primary Google Drive Storage Section */}
      <GoogleDriveSection
        workspace={workspace}
        onWorkspaceChanged={onWorkspaceChanged}
        onRestored={onRestored}
        onReconnectNeeded={onReconnectNeeded}
        onNotify={onNotify}
      />

      {/* Local JSON Export / Import */}
      <section className="rounded-2xl border border-slate-200 bg-white p-6 space-y-5">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-slate-100 text-slate-700 shrink-0">
            <DatabaseBackup className="h-5 w-5" />
          </div>
          <div>
            <h2 className="font-display text-base font-bold text-slate-900">
              Export / Import JSON File
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Download a portable JSON copy from Google Drive or import an older FinLedger backup directly into <span className="font-mono">@{workspace}</span>.
            </p>
          </div>
        </div>

        <div className="flex flex-col gap-3 sm:flex-row">
          <button
            type="button"
            onClick={() => void handleDownloadBackup()}
            className="inline-flex flex-1 min-h-[44px] items-center justify-center gap-2 rounded-xl bg-slate-900 px-4 py-2.5 text-xs font-semibold text-white hover:bg-slate-800 cursor-pointer"
          >
            <Download className="h-4 w-4" />
            <span>Download JSON Backup</span>
          </button>

          <input
            ref={restoreInputRef}
            type="file"
            accept=".json,application/json"
            onChange={(e) => void handleSelectBackupFile(e.target.files?.[0] ?? null)}
            className="hidden"
          />
          <button
            type="button"
            onClick={() => restoreInputRef.current?.click()}
            className="inline-flex flex-1 min-h-[44px] items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-xs font-semibold text-slate-800 hover:bg-slate-50 cursor-pointer"
          >
            <Upload className="h-4 w-4 text-emerald-600" />
            <span>Import JSON to Drive</span>
          </button>
        </div>

        {pendingBackup !== null && (
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 space-y-3">
            <p className="text-xs font-semibold text-amber-900">
              Confirm Import: {pendingFilename}
            </p>
            <p className="text-xs text-amber-800">
              This replaces <span className="font-mono">ledger-live.json</span> inside your Google Drive workspace (<span className="font-mono">@{workspace}</span>).
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setPendingBackup(null)}
                className="min-h-[38px] rounded-lg border border-amber-300 bg-white px-3.5 text-xs font-semibold text-amber-900 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={restoring}
                onClick={() => void handleConfirmRestore()}
                className="min-h-[38px] rounded-lg bg-amber-700 px-4 text-xs font-semibold text-white hover:bg-amber-800 disabled:opacity-60 cursor-pointer"
              >
                {restoring ? 'Importing...' : 'Confirm Replace & Save to Drive'}
              </button>
            </div>
          </div>
        )}
      </section>

      {/* Privacy & Session Card */}
      <section className="rounded-2xl border border-slate-200 bg-white p-6 space-y-5">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-50 text-emerald-700 shrink-0">
            <ShieldCheck className="h-5 w-5" />
          </div>
          <div>
            <h2 className="font-display text-base font-bold text-slate-900">
              Privacy &amp; Session
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Signed in as <span className="font-semibold text-slate-700">{displayName}</span> ({email}).
            </p>
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs text-slate-600 space-y-1.5">
          <p className="font-semibold text-slate-900">Where is your data stored?</p>
          <p>
            <strong className="text-slate-800">Only in your Google Drive.</strong> FinLedger has no SQLite database, no server-side customer storage, and writes nothing to your laptop unless you download a PDF, Excel, or JSON file.
          </p>
          <p>
            <strong className="text-slate-800">Who can view it?</strong> Only your Google account inside <span className="font-mono text-[11px]">My Drive / FinLedger Private / @{workspace}</span>.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 pt-1">
          <PWAInstallButton />
          <button
            type="button"
            onClick={onLogout}
            className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-4 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
          >
            <LogOut className="h-4 w-4" />
            <span>Sign Out</span>
          </button>
        </div>
      </section>
    </div>
  );
};
