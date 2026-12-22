import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  Cloud,
  CloudUpload,
  Download,
  Eye,
  EyeOff,
  FileText,
  FolderOpen,
  FolderPlus,
  Loader2,
  Lock,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '../lib/api.ts';
import {
  evaluatePasswordStrength,
  MIN_STRONG_PASSWORD_LENGTH,
} from '../lib/driveCrypto.ts';
import {
  getDriveStoreMeta,
  inspectDriveWorkspace,
  listDriveWorkspaces,
  openDriveWorkspace,
  refreshDriveWorkspaceFromCloud,
  sanitizeWorkspaceName,
  setWorkspacePasswordInDrive,
  subscribeDriveStore,
  type DriveStoreMeta,
  type WorkspaceInspectionResult,
} from '../lib/driveStore.ts';
import { PasswordStrengthMeter } from './PasswordStrengthMeter.tsx';
import { getCachedGoogleAccessToken } from '../lib/firebaseAuth.ts';
import {
  deleteDriveFile,
  downloadDriveFileBlob,
  DriveAuthError,
  getDriveStorageQuota,
  listDriveFilesInFolder,
  uploadBackupToDrive,
  type DriveFileItem,
  type DriveStorageQuota,
} from '../lib/googleDrive.ts';

interface GoogleDriveSectionProps {
  workspace: string;
  onWorkspaceChanged: (nextWorkspace: string) => void;
  onRestored: () => void;
  onReconnectNeeded: () => void;
  onNotify: (msg: string, tone?: 'success' | 'error') => void;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(kb >= 100 ? 0 : 1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(mb >= 100 ? 0 : 1)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}

function formatModified(iso: string | null | undefined): string {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleString(undefined, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso.slice(0, 10);
  }
}

export const GoogleDriveSection: React.FC<GoogleDriveSectionProps> = ({
  workspace,
  onWorkspaceChanged,
  onRestored,
  onReconnectNeeded,
  onNotify,
}) => {
  const [meta, setMeta] = useState<DriveStoreMeta>(() => getDriveStoreMeta());
  const [quota, setQuota] = useState<DriveStorageQuota | null>(null);
  const [workspaces, setWorkspaces] = useState<string[]>([]);
  const [backups, setBackups] = useState<DriveFileItem[]>([]);
  const [driveDocs, setDriveDocs] = useState<DriveFileItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [savingSnapshot, setSavingSnapshot] = useState(false);

  const [newWsName, setNewWsName] = useState('');
  const [switchingWs, setSwitchingWs] = useState<string | null>(null);

  const [deleteTarget, setDeleteTarget] = useState<{
    item: DriveFileItem;
    kind: 'backup' | 'document';
  } | null>(null);
  const [deleting, setDeleting] = useState(false);

  const [restoreTarget, setRestoreTarget] = useState<DriveFileItem | null>(null);
  const [restoring, setRestoring] = useState(false);

  const [unlockTarget, setUnlockTarget] = useState<{
    workspace: string;
    info: WorkspaceInspectionResult;
  } | null>(null);
  const [unlockPassword, setUnlockPassword] = useState('');
  const [unlockShowPw, setUnlockShowPw] = useState(false);
  const [unlockError, setUnlockError] = useState('');
  const [unlocking, setUnlocking] = useState(false);

  const [pwModalOpen, setPwModalOpen] = useState(false);
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showNewPw, setShowNewPw] = useState(false);
  const [pwError, setPwError] = useState('');
  const [pwSaving, setPwSaving] = useState(false);
  const [confirmRemovePw, setConfirmRemovePw] = useState(false);

  const onNotifyRef = useRef(onNotify);
  const onReconnectRef = useRef(onReconnectNeeded);
  useEffect(() => {
    onNotifyRef.current = onNotify;
    onReconnectRef.current = onReconnectNeeded;
  }, [onNotify, onReconnectNeeded]);

  useEffect(() => subscribeDriveStore(setMeta), []);

  const loadDriveDetails = useCallback(async () => {
    const token = getCachedGoogleAccessToken();
    const folders = getDriveStoreMeta().folders;
    if (!token || !folders) return;
    setLoading(true);
    try {
      const [quotaInfo, wsList, backupList, docList] = await Promise.all([
        getDriveStorageQuota(token),
        listDriveWorkspaces(),
        listDriveFilesInFolder(token, folders.backupsFolderId),
        listDriveFilesInFolder(token, folders.documentsFolderId),
      ]);
      setQuota(quotaInfo);
      setWorkspaces(wsList);
      setBackups(backupList);
      setDriveDocs(docList);
    } catch (err: unknown) {
      if (err instanceof DriveAuthError) {
        onReconnectRef.current();
      } else {
        onNotifyRef.current(err instanceof Error ? err.message : 'Failed to load Google Drive files.', 'error');
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadDriveDetails();
  }, [workspace, loadDriveDetails]);

  const handleReloadFromCloud = async () => {
    setLoading(true);
    try {
      await refreshDriveWorkspaceFromCloud();
      await loadDriveDetails();
      onRestored();
      onNotify('Reloaded latest ledger directly from Google Drive.');
    } catch (err: unknown) {
      if (err instanceof DriveAuthError) {
        onReconnectNeeded();
      } else {
        onNotify(err instanceof Error ? err.message : 'Failed to reload from Google Drive.', 'error');
      }
    } finally {
      setLoading(false);
    }
  };

  const handleSaveSnapshot = async () => {
    const token = getCachedGoogleAccessToken();
    const folders = meta.folders;
    if (!token || !folders) {
      onReconnectNeeded();
      return;
    }
    setSavingSnapshot(true);
    try {
      const backupObj = await api.getBackupJson();
      const uploaded = await uploadBackupToDrive(token, folders, workspace, backupObj);
      setBackups((prev) => [uploaded, ...prev]);
      const nextQuota = await getDriveStorageQuota(token);
      setQuota(nextQuota);
      onNotify(`Saved snapshot "${uploaded.name}" in Google Drive.`);
    } catch (err: unknown) {
      if (err instanceof DriveAuthError) {
        onReconnectNeeded();
      } else {
        onNotify(err instanceof Error ? err.message : 'Snapshot backup failed.', 'error');
      }
    } finally {
      setSavingSnapshot(false);
    }
  };

  const handleSwitchWorkspace = async (rawName: string) => {
    let clean: string;
    try {
      clean = sanitizeWorkspaceName(rawName);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Invalid workspace name.', 'error');
      return;
    }
    setSwitchingWs(clean);
    try {
      const info = await inspectDriveWorkspace(clean);
      if (info.exists && info.isEncrypted) {
        setUnlockTarget({ workspace: clean, info });
        setUnlockPassword('');
        setUnlockShowPw(false);
        setUnlockError('');
        return;
      }
      const opened = await openDriveWorkspace(clean, { preInspected: info });
      setNewWsName('');
      onWorkspaceChanged(opened.workspace);
      onNotify(
        opened.createdNew
          ? `Created new workspace "@${opened.workspace}" in Google Drive.`
          : `Switched to workspace "@${opened.workspace}".`,
      );
    } catch (err: unknown) {
      if (err instanceof DriveAuthError) {
        onReconnectNeeded();
      } else {
        onNotify(err instanceof Error ? err.message : 'Could not open workspace.', 'error');
      }
    } finally {
      setSwitchingWs(null);
    }
  };

  const handleConfirmUnlock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!unlockTarget) return;
    if (!unlockPassword) {
      setUnlockError('Please enter your workspace password.');
      return;
    }
    setUnlocking(true);
    setUnlockError('');
    try {
      const opened = await openDriveWorkspace(unlockTarget.workspace, {
        password: unlockPassword,
        preInspected: unlockTarget.info,
      });
      setUnlockTarget(null);
      setUnlockPassword('');
      setNewWsName('');
      onWorkspaceChanged(opened.workspace);
      onNotify(`Unlocked and switched to "@${opened.workspace}".`);
    } catch (err: unknown) {
      if (err instanceof DriveAuthError) {
        setUnlockTarget(null);
        onReconnectNeeded();
      } else {
        setUnlockError(err instanceof Error ? err.message : 'Incorrect workspace password.');
      }
    } finally {
      setUnlocking(false);
    }
  };

  const openPasswordModal = () => {
    setNewPassword('');
    setConfirmPassword('');
    setShowNewPw(false);
    setPwError('');
    setConfirmRemovePw(false);
    setPwModalOpen(true);
  };

  const handleSavePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setPwError('');
    const strength = evaluatePasswordStrength(newPassword);
    if (!strength.isStrong) {
      setPwError(strength.error || 'Please choose a stronger workspace password.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setPwError('Passwords do not match.');
      return;
    }
    setPwSaving(true);
    try {
      await setWorkspacePasswordInDrive(newPassword);
      setPwModalOpen(false);
      setNewPassword('');
      setConfirmPassword('');
      onNotify(
        meta.isEncrypted
          ? `Updated AES-256 password for "@${workspace}".`
          : `Enabled AES-256 password encryption for "@${workspace}".`,
      );
    } catch (err: unknown) {
      if (err instanceof DriveAuthError) {
        setPwModalOpen(false);
        onReconnectNeeded();
      } else {
        setPwError(err instanceof Error ? err.message : 'Failed to update password.');
      }
    } finally {
      setPwSaving(false);
    }
  };

  const handleRemovePassword = async () => {
    setPwSaving(true);
    setPwError('');
    try {
      await setWorkspacePasswordInDrive(null);
      setPwModalOpen(false);
      setConfirmRemovePw(false);
      onNotify(`Removed password encryption for "@${workspace}".`);
    } catch (err: unknown) {
      if (err instanceof DriveAuthError) {
        setPwModalOpen(false);
        onReconnectNeeded();
      } else {
        setPwError(err instanceof Error ? err.message : 'Failed to remove password.');
      }
    } finally {
      setPwSaving(false);
    }
  };

  const handleDownloadDriveFile = async (item: DriveFileItem) => {
    const token = getCachedGoogleAccessToken();
    if (!token) {
      onReconnectNeeded();
      return;
    }
    try {
      const blob = await downloadDriveFileBlob(token, item.id);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = item.name;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err: unknown) {
      if (err instanceof DriveAuthError) {
        onReconnectNeeded();
      } else {
        onNotify(err instanceof Error ? err.message : 'Download failed.', 'error');
      }
    }
  };

  const handleConfirmRestore = async () => {
    const token = getCachedGoogleAccessToken();
    if (!token || !restoreTarget) return;
    setRestoring(true);
    try {
      const blob = await downloadDriveFileBlob(token, restoreTarget.id);
      const text = await blob.text();
      const parsed = JSON.parse(text);
      const res = await api.restoreBackup(parsed);
      setRestoreTarget(null);
      onNotify(
        `Restored ${res.customersRestored} customer(s) and ${res.loansRestored} loan(s) into Google Drive.`,
      );
      onRestored();
      void loadDriveDetails();
    } catch (err: unknown) {
      if (err instanceof DriveAuthError) {
        onReconnectNeeded();
      } else {
        onNotify(err instanceof Error ? err.message : 'Restore failed.', 'error');
      }
    } finally {
      setRestoring(false);
    }
  };

  const handleConfirmDelete = async () => {
    const token = getCachedGoogleAccessToken();
    if (!token || !deleteTarget) return;
    setDeleting(true);
    try {
      await deleteDriveFile(token, deleteTarget.item.id);
      if (deleteTarget.kind === 'backup') {
        setBackups((prev) => prev.filter((f) => f.id !== deleteTarget.item.id));
      } else {
        setDriveDocs((prev) => prev.filter((f) => f.id !== deleteTarget.item.id));
      }
      const nextQuota = await getDriveStorageQuota(token);
      setQuota(nextQuota);
      onNotify(`Deleted "${deleteTarget.item.name}" from Google Drive.`);
      setDeleteTarget(null);
    } catch (err: unknown) {
      if (err instanceof DriveAuthError) {
        onReconnectNeeded();
      } else {
        onNotify(err instanceof Error ? err.message : 'Delete failed.', 'error');
      }
    } finally {
      setDeleting(false);
    }
  };

  const usagePct =
    quota && quota.limitBytes && quota.limitBytes > 0
      ? Math.min(100, Math.round((quota.usageBytes / quota.limitBytes) * 1000) / 10)
      : null;

  return (
    <section className="lg:col-span-2 rounded-2xl border border-slate-200 bg-white p-6 space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-50 text-emerald-700 shrink-0">
            <Cloud className="h-5 w-5" />
          </div>
          <div>
            <h2 className="font-display text-base font-bold text-slate-900">
              Google Drive Storage (Only Database)
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              100% of your customers, loans, payments, and uploaded documents are stored directly inside your own Google Drive (<span className="font-mono text-slate-700">My Drive / FinLedger Private / @{workspace}</span>). No other database is used.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={loading}
            onClick={() => void handleReloadFromCloud()}
            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60 cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Reload from Drive</span>
          </button>
          <button
            type="button"
            disabled={savingSnapshot || loading}
            onClick={() => void handleSaveSnapshot()}
            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-slate-900 px-3 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-60 cursor-pointer"
          >
            <CloudUpload className="h-3.5 w-3.5" />
            <span>{savingSnapshot ? 'Saving...' : 'Save Snapshot'}</span>
          </button>
        </div>
      </div>

      {/* Live Quota + ledger-live.json status */}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs font-semibold text-slate-900">
              {quota?.email || 'Connected Google Drive'}
            </p>
            <span className="font-mono text-[11px] text-slate-600">
              {quota
                ? quota.limitBytes
                  ? `${formatBytes(quota.usageBytes)} / ${formatBytes(quota.limitBytes)} used`
                  : `${formatBytes(quota.usageBytes)} used · Unlimited`
                : 'Checking space...'}
            </span>
          </div>
          {usagePct !== null && (
            <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200">
              <div
                className={`h-full rounded-full transition-all ${
                  usagePct >= 90 ? 'bg-red-500' : usagePct >= 75 ? 'bg-amber-500' : 'bg-emerald-600'
                }`}
                style={{ width: `${usagePct}%` }}
              />
            </div>
          )}
          <p className="flex items-center gap-1.5 text-[11px] text-slate-500">
            <FolderOpen className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
            <span className="font-mono truncate">
              {meta.folders?.folderPathLabel || `My Drive / FinLedger Private / @${workspace}`}
            </span>
          </p>
        </div>

        <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-4 flex items-start justify-between gap-3">
          <div className="flex items-start gap-2.5 min-w-0">
            {meta.syncState === 'saving' ? (
              <Loader2 className="h-4 w-4 animate-spin text-emerald-700 mt-0.5 shrink-0" />
            ) : (
              <CheckCircle2 className="h-4 w-4 text-emerald-600 mt-0.5 shrink-0" />
            )}
            <div className="min-w-0">
              <p className="text-xs font-semibold text-slate-900">
                {meta.syncState === 'saving'
                  ? 'Saving live ledger to Google Drive...'
                  : meta.syncState === 'error'
                    ? 'Google Drive save error'
                    : 'Live Ledger Active in Google Drive'}
              </p>
              <p className="mt-0.5 text-[11px] text-slate-600">
                {meta.syncState === 'error'
                  ? meta.lastError || 'Please reload or reconnect Google Drive.'
                  : `ledger-live.json (${formatBytes(meta.liveFile?.sizeBytes || 0)}) · Last saved ${formatModified(meta.lastSavedAt || meta.liveFile?.modifiedTime)}`}
              </p>
              <p className="mt-1.5 inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-800">
                {meta.isEncrypted ? (
                  <>
                    <Lock className="h-3 w-3 shrink-0" />
                    <span>AES-256 Password Protected</span>
                  </>
                ) : (
                  <>
                    <ShieldCheck className="h-3 w-3 shrink-0 text-slate-500" />
                    <span className="text-slate-600">Protected by Google Account only</span>
                  </>
                )}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={openPasswordModal}
            className="inline-flex min-h-[34px] shrink-0 items-center gap-1.5 rounded-lg border border-emerald-300 bg-white px-2.5 text-[11px] font-semibold text-emerald-800 hover:bg-emerald-50 cursor-pointer"
          >
            <Lock className="h-3 w-3" />
            <span>{meta.isEncrypted ? 'Change Password' : 'Set Password'}</span>
          </button>
        </div>
      </div>

      {/* Workspace Folder Switcher */}
      <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-4 space-y-3">
        <p className="text-xs font-semibold text-slate-900">Workspaces in Your Google Drive</p>
        <div className="flex flex-wrap items-center gap-2">
          {workspaces.map((ws) => {
            const isCurrent = ws === workspace;
            return (
              <button
                key={ws}
                type="button"
                disabled={isCurrent || switchingWs !== null}
                onClick={() => void handleSwitchWorkspace(ws)}
                className={`min-h-[34px] rounded-lg px-3 font-mono text-xs font-semibold transition-colors cursor-pointer ${
                  isCurrent
                    ? 'bg-emerald-600 text-white'
                    : 'border border-slate-300 bg-white text-slate-700 hover:border-emerald-500'
                }`}
              >
                @{ws}
              </button>
            );
          })}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleSwitchWorkspace(newWsName);
            }}
            className="flex items-center gap-1.5"
          >
            <input
              type="text"
              value={newWsName}
              onChange={(e) => setNewWsName(e.target.value.toLowerCase().replace(/\s+/g, '-'))}
              placeholder="new-workspace"
              className="h-[34px] w-36 rounded-lg border border-slate-300 bg-white px-2.5 font-mono text-xs text-slate-900"
            />
            <button
              type="submit"
              disabled={!newWsName.trim() || switchingWs !== null}
              className="inline-flex h-[34px] items-center gap-1 rounded-lg border border-emerald-300 bg-emerald-50 px-2.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-100 disabled:opacity-50 cursor-pointer"
            >
              <FolderPlus className="h-3.5 w-3.5" />
              <span>Create</span>
            </button>
          </form>
        </div>
      </div>

      {/* Saved Snapshots & Customer Documents in Drive */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="rounded-xl border border-slate-200 overflow-hidden">
          <div className="flex items-center justify-between bg-slate-50 px-4 py-2.5 border-b border-slate-200">
            <p className="text-xs font-semibold text-slate-900">Saved Snapshot Backups</p>
            <span className="text-[11px] text-slate-500">{backups.length}</span>
          </div>
          {loading ? (
            <div className="p-5 text-center text-xs text-slate-500">Loading backups...</div>
          ) : backups.length === 0 ? (
            <div className="p-5 text-center text-xs text-slate-500">
              No snapshot backups yet. Click &ldquo;Save Snapshot&rdquo; to archive a point-in-time copy in Drive.
            </div>
          ) : (
            <ul className="divide-y divide-slate-100 max-h-64 overflow-y-auto">
              {backups.map((item) => (
                <li key={item.id} className="flex items-center justify-between gap-2 px-4 py-3">
                  <div className="min-w-0">
                    <p className="truncate font-mono text-[11px] font-semibold text-slate-900">
                      {item.name}
                    </p>
                    <p className="text-[11px] text-slate-500">
                      {formatBytes(item.sizeBytes)} · {formatModified(item.modifiedTime)}
                    </p>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => setRestoreTarget(item)}
                      className="inline-flex h-8 items-center gap-1 rounded-lg border border-amber-200 bg-amber-50 px-2.5 text-[11px] font-semibold text-amber-800 hover:bg-amber-100 cursor-pointer"
                    >
                      <RotateCcw className="h-3 w-3" />
                      <span>Restore</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDownloadDriveFile(item)}
                      aria-label={`Download ${item.name}`}
                      className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50 cursor-pointer"
                    >
                      <Download className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setDeleteTarget({ item, kind: 'backup' })}
                      aria-label={`Delete ${item.name}`}
                      className="flex h-8 w-8 items-center justify-center rounded-lg border border-red-200 text-red-600 hover:bg-red-50 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="rounded-xl border border-slate-200 overflow-hidden">
          <div className="flex items-center justify-between bg-slate-50 px-4 py-2.5 border-b border-slate-200">
            <p className="text-xs font-semibold text-slate-900">Customer Documents in Drive</p>
            <span className="text-[11px] text-slate-500">{driveDocs.length}</span>
          </div>
          {loading ? (
            <div className="p-5 text-center text-xs text-slate-500">Loading documents...</div>
          ) : driveDocs.length === 0 ? (
            <div className="p-5 text-center text-xs text-slate-500">
              Uploaded customer documents appear automatically inside your Google Drive <span className="font-mono">documents/</span> folder.
            </div>
          ) : (
            <ul className="divide-y divide-slate-100 max-h-64 overflow-y-auto">
              {driveDocs.map((item) => (
                <li key={item.id} className="flex items-center justify-between gap-2 px-4 py-3">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <FileText className="h-4 w-4 text-slate-400 shrink-0" />
                    <div className="min-w-0">
                      <p className="truncate text-xs font-semibold text-slate-900">{item.name}</p>
                      <p className="text-[11px] text-slate-500 truncate">
                        {item.appProperties?.customerName ? `${item.appProperties.customerName} · ` : ''}
                        {formatBytes(item.sizeBytes)} · {formatModified(item.modifiedTime)}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => void handleDownloadDriveFile(item)}
                      aria-label={`Download ${item.name}`}
                      className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50 cursor-pointer"
                    >
                      <Download className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setDeleteTarget({ item, kind: 'document' })}
                      aria-label={`Delete ${item.name}`}
                      className="flex h-8 w-8 items-center justify-center rounded-lg border border-red-200 text-red-600 hover:bg-red-50 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      {/* Confirm Restore Modal */}
      {restoreTarget && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/50 backdrop-blur-xs sm:items-center sm:p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full rounded-t-3xl border border-slate-200 bg-white p-6 shadow-2xl sm:max-w-md sm:rounded-2xl">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-lg font-bold text-slate-900">Restore Snapshot?</h3>
              <button
                type="button"
                onClick={() => setRestoreTarget(null)}
                aria-label="Close"
                className="flex h-9 w-9 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <p className="mt-2 text-sm text-slate-600">
              Restoring <span className="font-mono text-xs font-semibold text-slate-900">{restoreTarget.name}</span> will replace <span className="font-mono text-xs">ledger-live.json</span> inside <span className="font-mono text-xs">@{workspace}</span>.
            </p>
            <div className="mt-5 flex gap-3">
              <button
                type="button"
                onClick={() => setRestoreTarget(null)}
                className="flex-1 min-h-[44px] rounded-xl border border-slate-300 bg-white text-sm font-semibold text-slate-700 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={restoring}
                onClick={() => void handleConfirmRestore()}
                className="flex-1 min-h-[44px] rounded-xl bg-amber-700 text-sm font-semibold text-white hover:bg-amber-800 disabled:opacity-60 cursor-pointer"
              >
                {restoring ? 'Restoring...' : 'Confirm Restore'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Confirm Delete Modal */}
      {deleteTarget && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/50 backdrop-blur-xs sm:items-center sm:p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full rounded-t-3xl border border-slate-200 bg-white p-6 shadow-2xl sm:max-w-md sm:rounded-2xl">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-lg font-bold text-slate-900">Delete from Google Drive?</h3>
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                aria-label="Close"
                className="flex h-9 w-9 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <p className="mt-2 text-sm text-slate-600">
              Permanently delete <span className="font-mono text-xs font-semibold text-slate-900">{deleteTarget.item.name}</span> from your Google Drive?
            </p>
            <div className="mt-5 flex gap-3">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="flex-1 min-h-[44px] rounded-xl border border-slate-300 bg-white text-sm font-semibold text-slate-700 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={() => void handleConfirmDelete()}
                className="flex-1 min-h-[44px] rounded-xl bg-red-600 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-60 cursor-pointer"
              >
                {deleting ? 'Deleting...' : 'Delete File'}
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Unlock Encrypted Workspace Modal */}
      {unlockTarget && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/50 backdrop-blur-xs sm:items-center sm:p-4"
          role="dialog"
          aria-modal="true"
        >
          <form
            onSubmit={(e) => void handleConfirmUnlock(e)}
            className="w-full rounded-t-3xl border border-slate-200 bg-white p-6 shadow-2xl sm:max-w-md sm:rounded-2xl space-y-4"
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Lock className="h-5 w-5 text-emerald-700" />
                <h3 className="font-display text-lg font-bold text-slate-900">
                  Unlock @{unlockTarget.workspace}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setUnlockTarget(null)}
                aria-label="Close"
                className="flex h-9 w-9 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <p className="text-xs text-slate-600">
              This workspace is encrypted with AES-256-GCM inside your Google Drive. Enter its password to decrypt and open it.
            </p>
            <div className="relative">
              <input
                type={unlockShowPw ? 'text' : 'password'}
                value={unlockPassword}
                onChange={(e) => {
                  setUnlockPassword(e.target.value);
                  if (unlockError) setUnlockError('');
                }}
                placeholder="Workspace password"
                autoFocus
                className="w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3.5 pr-11 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setUnlockShowPw((v) => !v)}
                aria-label={unlockShowPw ? 'Hide password' : 'Show password'}
                className="absolute right-2 top-1/2 -translate-y-1/2 flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 cursor-pointer"
              >
                {unlockShowPw ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
            {unlockError && (
              <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-700">
                {unlockError}
              </p>
            )}
            <div className="flex gap-3 pt-1">
              <button
                type="button"
                onClick={() => setUnlockTarget(null)}
                className="flex-1 min-h-[44px] rounded-xl border border-slate-300 bg-white text-sm font-semibold text-slate-700 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={unlocking || !unlockPassword}
                className="flex-1 min-h-[44px] rounded-xl bg-emerald-600 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-60 cursor-pointer"
              >
                {unlocking ? 'Unlocking...' : 'Unlock Workspace'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Set / Change / Remove Workspace Password Modal */}
      {pwModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/50 backdrop-blur-xs sm:items-center sm:p-4"
          role="dialog"
          aria-modal="true"
        >
          <form
            onSubmit={(e) => void handleSavePassword(e)}
            className="w-full rounded-t-3xl border border-slate-200 bg-white p-6 shadow-2xl sm:max-w-md sm:rounded-2xl space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-display text-lg font-bold text-slate-900">
                {meta.isEncrypted ? 'Change Workspace Password' : 'Enable Password Encryption'}
              </h3>
              <button
                type="button"
                onClick={() => setPwModalOpen(false)}
                aria-label="Close"
                className="flex h-9 w-9 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <p className="text-xs text-slate-600">
              Your ledger in <span className="font-mono font-semibold text-slate-900">@{workspace}</span> is encrypted on your device with AES-256-GCM before saving to Google Drive. Keep your password safe — there is no server database to reset it.
            </p>
            <div className="space-y-3">
              <div className="relative">
                <input
                  type={showNewPw ? 'text' : 'password'}
                  minLength={MIN_STRONG_PASSWORD_LENGTH}
                  value={newPassword}
                  onChange={(e) => {
                    setNewPassword(e.target.value);
                    if (pwError) setPwError('');
                  }}
                  placeholder={`New password (min ${MIN_STRONG_PASSWORD_LENGTH} chars)`}
                  className="w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3.5 pr-11 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => setShowNewPw((v) => !v)}
                  aria-label={showNewPw ? 'Hide password' : 'Show password'}
                  className="absolute right-2 top-1/2 -translate-y-1/2 flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 cursor-pointer"
                >
                  {showNewPw ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
              <PasswordStrengthMeter password={newPassword} />
              <input
                type={showNewPw ? 'text' : 'password'}
                minLength={MIN_STRONG_PASSWORD_LENGTH}
                value={confirmPassword}
                onChange={(e) => {
                  setConfirmPassword(e.target.value);
                  if (pwError) setPwError('');
                }}
                placeholder="Confirm new password"
                className="w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3.5 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none"
              />
            </div>
            {pwError && (
              <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-700">
                {pwError}
              </p>
            )}
            <div className="flex gap-3 pt-1">
              <button
                type="button"
                onClick={() => setPwModalOpen(false)}
                className="flex-1 min-h-[44px] rounded-xl border border-slate-300 bg-white text-sm font-semibold text-slate-700 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={pwSaving}
                className="flex-1 min-h-[44px] rounded-xl bg-emerald-600 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-60 cursor-pointer"
              >
                {pwSaving ? 'Encrypting...' : meta.isEncrypted ? 'Update Password' : 'Enable Encryption'}
              </button>
            </div>
            {meta.isEncrypted && (
              <div className="border-t border-slate-200 pt-3">
                {!confirmRemovePw ? (
                  <button
                    type="button"
                    disabled={pwSaving}
                    onClick={() => setConfirmRemovePw(true)}
                    className="w-full text-center text-xs font-semibold text-red-600 hover:text-red-700 cursor-pointer"
                  >
                    Remove password encryption
                  </button>
                ) : (
                  <div className="rounded-xl border border-red-200 bg-red-50 p-3 space-y-2.5">
                    <p className="text-[11px] text-red-800">
                      This will re-save <span className="font-mono font-semibold">ledger-live.json</span> without password encryption (still private to your Google account).
                    </p>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => setConfirmRemovePw(false)}
                        className="flex-1 min-h-[36px] rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700 cursor-pointer"
                      >
                        Keep Lock
                      </button>
                      <button
                        type="button"
                        disabled={pwSaving}
                        onClick={() => void handleRemovePassword()}
                        className="flex-1 min-h-[36px] rounded-lg bg-red-600 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-60 cursor-pointer"
                      >
                        {pwSaving ? 'Removing...' : 'Confirm Remove'}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </form>
        </div>
      )}
    </section>
  );
};
