import React, { useCallback, useEffect, useState } from 'react';
import {
  BarChart3,
  FileSpreadsheet,
  LayoutDashboard,
  Loader2,
  LogOut,
  Plus,
  Settings,
  Users,
  X,
} from 'lucide-react';
import type {
  CustomerLoanDetail,
  CustomerLoanSummary,
  DashboardMetrics,
  ExcelImportPreviewLoan,
} from './shared/types.ts';
import { api } from './lib/api.ts';
import {
  getDriveStoreMeta,
  onDriveAuthExpired,
  resetDriveStore,
  subscribeDriveStore,
  type DriveStoreMeta,
} from './lib/driveStore.ts';
import { clearCachedGoogleAccessToken, signOutGoogle } from './lib/firebaseAuth.ts';
import { AuthGate, type AuthenticatedDriveSession } from './components/AuthGate.tsx';
import { DashboardView } from './components/DashboardView.tsx';
import { CustomerListView } from './components/CustomerListView.tsx';
import { CustomerDetailView } from './components/CustomerDetailView.tsx';
import { LoanFormModal, type PendingDocumentUpload } from './components/LoanFormModal.tsx';
import { ExcelImportView } from './components/ExcelImportView.tsx';
import { ReportsView } from './components/ReportsView.tsx';
import { SettingsBackupView } from './components/SettingsBackupView.tsx';
import { OfflineIndicator, PWAInstallButton } from './components/PWAInstallButton.tsx';

type NavTab = 'dashboard' | 'customers' | 'reports' | 'import' | 'settings';

const NAV_ITEMS: Array<{
  id: NavTab;
  label: string;
  shortLabel: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'dashboard', label: 'Dashboard', shortLabel: 'Home', icon: LayoutDashboard },
  { id: 'customers', label: 'Customers', shortLabel: 'Loans', icon: Users },
  { id: 'reports', label: 'Reports', shortLabel: 'Reports', icon: BarChart3 },
  { id: 'import', label: 'Excel Import', shortLabel: 'Import', icon: FileSpreadsheet },
  { id: 'settings', label: 'Google Drive', shortLabel: 'Drive', icon: Settings },
];

export default function App() {
  const [session, setSession] = useState<AuthenticatedDriveSession | null>(null);
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const [driveMeta, setDriveMeta] = useState<DriveStoreMeta>(() => getDriveStoreMeta());
  const [activeTab, setActiveTab] = useState<NavTab>('dashboard');

  const [metrics, setMetrics] = useState<DashboardMetrics | null>(null);
  const [dashboardLoading, setDashboardLoading] = useState(false);

  const [loans, setLoans] = useState<CustomerLoanSummary[]>([]);
  const [loansLoading, setLoansLoading] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');

  const [selectedLoanDetail, setSelectedLoanDetail] = useState<CustomerLoanDetail | null>(null);
  const [detailInitialTab, setDetailInitialTab] = useState<'schedule' | 'documents' | 'history'>('schedule');
  const [detailLoading, setDetailLoading] = useState(false);

  const [loanModalOpen, setLoanModalOpen] = useState(false);
  const [editingLoan, setEditingLoan] = useState<CustomerLoanSummary | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<CustomerLoanSummary | null>(null);
  const [deleting, setDeleting] = useState(false);

  const [toast, setToast] = useState<{ message: string; tone: 'success' | 'error' } | null>(null);

  const notify = useCallback((message: string, tone: 'success' | 'error' = 'success') => {
    setToast({ message, tone });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 4200);
    return () => clearTimeout(t);
  }, [toast]);

  const handleReconnectNeeded = useCallback(async (notice = 'Your Google Drive session expired. Please reconnect to continue.') => {
    clearCachedGoogleAccessToken();
    resetDriveStore();
    await signOutGoogle();
    setSelectedLoanDetail(null);
    setSession(null);
    setAuthNotice(notice);
  }, []);

  useEffect(() => {
    onDriveAuthExpired(() => {
      void handleReconnectNeeded();
    });
    return subscribeDriveStore(setDriveMeta);
  }, [handleReconnectNeeded]);

  const fetchDashboard = useCallback(async () => {
    setDashboardLoading(true);
    try {
      const data = await api.getDashboard();
      setMetrics(data);
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : 'Failed to load dashboard.', 'error');
    } finally {
      setDashboardLoading(false);
    }
  }, [notify]);

  const fetchLoans = useCallback(
    async (search = searchQuery, status = statusFilter) => {
      setLoansLoading(true);
      try {
        const res = await api.listLoans({ search, status });
        setLoans(res.loans);
      } catch (err: unknown) {
        notify(err instanceof Error ? err.message : 'Failed to load customers.', 'error');
      } finally {
        setLoansLoading(false);
      }
    },
    [notify, searchQuery, statusFilter],
  );

  const openLoanDetail = useCallback(
    async (loanId: number, initialTab: 'schedule' | 'documents' | 'history' = 'schedule') => {
      setDetailInitialTab(initialTab);
      setDetailLoading(true);
      setActiveTab('customers');
      try {
        const detail = await api.getLoan(loanId);
        setSelectedLoanDetail(detail);
      } catch (err: unknown) {
        notify(err instanceof Error ? err.message : 'Failed to open loan account.', 'error');
      } finally {
        setDetailLoading(false);
      }
    },
    [notify],
  );

  useEffect(() => {
    if (session) {
      void fetchDashboard();
      void fetchLoans('', 'ALL');
    }
  }, [session?.workspace]);

  useEffect(() => {
    if (!session) return;
    const timer = setTimeout(() => {
      void fetchLoans(searchQuery, statusFilter);
    }, 150);
    return () => clearTimeout(timer);
  }, [searchQuery, statusFilter, session?.workspace]);

  const handleSaveLoan = async (
    payload: Record<string, unknown>,
    pendingDocuments: PendingDocumentUpload[] = [],
  ) => {
    let savedDetail: CustomerLoanDetail;
    if (editingLoan) {
      savedDetail = await api.updateLoan(editingLoan.loanId, payload);
      notify(`Updated ${savedDetail.summary.fullName} in Google Drive.`);
    } else {
      savedDetail = await api.createLoan(payload);
      notify(`Created ${savedDetail.summary.accountNumber} and saved to Google Drive.`);
    }

    if (pendingDocuments.length > 0) {
      const uploadedDocs = [...(savedDetail.documents ?? [])];
      let failedCount = 0;
      for (const item of pendingDocuments) {
        try {
          const res = await api.uploadCustomerDocument(savedDetail.summary.loanId, item.file, {
            docType: item.docType,
            title: item.title,
            notes: '',
          });
          uploadedDocs.unshift(res.document);
        } catch {
          failedCount += 1;
        }
      }
      savedDetail = {
        ...savedDetail,
        documents: uploadedDocs,
        summary: {
          ...savedDetail.summary,
          documentCount: uploadedDocs.length,
        },
      };
      if (failedCount > 0) {
        notify(`${failedCount} document(s) could not be uploaded to Google Drive.`, 'error');
      } else {
        notify(`Saved ${savedDetail.summary.fullName} and ${pendingDocuments.length} document(s) to Google Drive.`);
      }
    }

    if (editingLoan) {
      if (selectedLoanDetail && selectedLoanDetail.summary.loanId === editingLoan.loanId) {
        setSelectedLoanDetail(savedDetail);
      }
    } else {
      setDetailInitialTab(pendingDocuments.length > 0 ? 'documents' : 'schedule');
      setSelectedLoanDetail(savedDetail);
      setActiveTab('customers');
    }
    setEditingLoan(null);
    await Promise.all([fetchDashboard(), fetchLoans()]);
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await api.deleteLoan(deleteTarget.loanId);
      notify(`Deleted ${deleteTarget.accountNumber} from Google Drive.`);
      if (selectedLoanDetail?.summary.loanId === deleteTarget.loanId) {
        setSelectedLoanDetail(null);
      }
      setDeleteTarget(null);
      await Promise.all([fetchDashboard(), fetchLoans()]);
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : 'Delete failed.', 'error');
    } finally {
      setDeleting(false);
    }
  };

  const handleLogout = async () => {
    resetDriveStore();
    await signOutGoogle();
    setSelectedLoanDetail(null);
    setMetrics(null);
    setLoans([]);
    setSession(null);
    setAuthNotice(null);
    setActiveTab('dashboard');
  };

  if (!session) {
    return (
      <>
        <AuthGate
          initialNotice={authNotice}
          onAuthenticated={(nextSession) => {
            setAuthNotice(null);
            setActiveTab('dashboard');
            setSelectedLoanDetail(null);
            setSession(nextSession);
            notify(
              nextSession.createdNew
                ? `Created workspace "@${nextSession.workspace}" in your Google Drive.`
                : `Opened workspace "@${nextSession.workspace}" from your Google Drive.`,
            );
          }}
        />
        <OfflineIndicator />
      </>
    );
  }

  const pageTitle =
    selectedLoanDetail && activeTab === 'customers'
      ? selectedLoanDetail.summary.fullName
      : activeTab === 'dashboard'
        ? 'Financial Dashboard'
        : activeTab === 'customers'
          ? 'Customer Loan Accounts'
          : activeTab === 'reports'
            ? 'Financial Reports & Exports'
            : activeTab === 'import'
              ? 'Excel Import & Audit'
              : 'Google Drive Storage';

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col lg:flex-row">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:w-64 lg:flex-col lg:fixed lg:inset-y-0 bg-slate-900 text-slate-200 border-r border-slate-800 no-print">
        <div className="flex h-16 items-center gap-3 px-6 border-b border-slate-800">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-emerald-600 text-white font-display font-bold">
            ₹
          </div>
          <span className="font-display text-lg font-bold tracking-tight text-white">FinLedger</span>
        </div>

        <nav className="flex-1 px-3 py-5 space-y-1">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setActiveTab(item.id);
                  setSelectedLoanDetail(null);
                }}
                className={`flex w-full min-h-[44px] items-center gap-3 rounded-xl px-3.5 py-2.5 text-sm font-medium transition-colors cursor-pointer ${
                  active
                    ? 'bg-emerald-600 text-white'
                    : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="border-t border-slate-800 p-4 space-y-2">
          <div className="px-2">
            <p className="text-xs font-semibold text-white truncate font-mono">
              @{session.workspace}
            </p>
            <p className="text-[11px] text-slate-400 truncate">
              {session.email}
            </p>
          </div>
          <button
            type="button"
            onClick={() => void handleLogout()}
            className="flex w-full min-h-[40px] items-center gap-2.5 rounded-lg px-2.5 text-xs font-medium text-slate-400 hover:bg-slate-800 hover:text-white cursor-pointer"
          >
            <LogOut className="h-4 w-4" />
            <span>Sign Out</span>
          </button>
        </div>
      </aside>

      {/* Main Content Shell */}
      <div className="flex-1 flex flex-col lg:pl-64 min-w-0">
        <header className="sticky top-0 z-30 flex h-14 sm:h-16 items-center justify-between gap-4 border-b border-slate-200 bg-white/95 px-4 sm:px-6 lg:px-8 backdrop-blur-md no-print">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-900 text-emerald-400 font-display text-sm font-bold lg:hidden shrink-0">
              ₹
            </div>
            <h1 className="font-display text-base sm:text-lg font-bold text-slate-900 truncate">
              {pageTitle}
            </h1>
            {driveMeta.syncState === 'saving' && (
              <span className="hidden sm:inline-flex items-center gap-1.5 text-[11px] font-medium text-emerald-700 shrink-0">
                <Loader2 className="h-3 w-3 animate-spin" />
                <span>Saving to Drive...</span>
              </span>
            )}
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <PWAInstallButton compact />
            <button
              type="button"
              onClick={() => {
                setEditingLoan(null);
                setLoanModalOpen(true);
              }}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 sm:px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Plus className="h-4 w-4" />
              <span>New Loan</span>
            </button>
          </div>
        </header>

        <main className="flex-1 px-4 py-5 pb-24 sm:px-6 lg:px-8 lg:py-7 lg:pb-10 max-w-[1400px] w-full mx-auto">
          {activeTab === 'dashboard' && (
            <DashboardView
              metrics={metrics}
              loading={dashboardLoading}
              onAddLoan={() => {
                setEditingLoan(null);
                setLoanModalOpen(true);
              }}
              onOpenImport={() => setActiveTab('import')}
              onOpenLoan={openLoanDetail}
            />
          )}

          {activeTab === 'customers' &&
            (detailLoading ? (
              <div className="space-y-4">
                <div className="h-40 animate-pulse rounded-2xl border border-slate-200 bg-white" />
                <div className="h-96 animate-pulse rounded-2xl border border-slate-200 bg-white" />
              </div>
            ) : selectedLoanDetail ? (
              <CustomerDetailView
                detail={selectedLoanDetail}
                initialTab={detailInitialTab}
                canDelete={true}
                onBack={() => {
                  setSelectedLoanDetail(null);
                  void fetchDashboard();
                  void fetchLoans();
                }}
                onEdit={() => {
                  setEditingLoan(selectedLoanDetail.summary);
                  setLoanModalOpen(true);
                }}
                onDelete={() => setDeleteTarget(selectedLoanDetail.summary)}
                onRefreshDetail={(updated) => {
                  setSelectedLoanDetail(updated);
                  void fetchDashboard();
                  void fetchLoans();
                }}
                onNotify={notify}
              />
            ) : (
              <CustomerListView
                loans={loans}
                loading={loansLoading}
                search={searchQuery}
                statusFilter={statusFilter}
                canDelete={true}
                onSearchChange={setSearchQuery}
                onStatusFilterChange={setStatusFilter}
                onSelectLoan={(loanId) => void openLoanDetail(loanId, 'schedule')}
                onOpenDocuments={(loanId) => void openLoanDetail(loanId, 'documents')}
                onEditLoan={(loan) => {
                  setEditingLoan(loan);
                  setLoanModalOpen(true);
                }}
                onDeleteLoan={(loan) => setDeleteTarget(loan)}
                onAddLoan={() => {
                  setEditingLoan(null);
                  setLoanModalOpen(true);
                }}
                onOpenImport={() => setActiveTab('import')}
                onNotify={notify}
              />
            ))}

          {activeTab === 'reports' && (
            <ReportsView onOpenLoan={(id) => void openLoanDetail(id)} onNotify={notify} />
          )}

          {activeTab === 'import' && (
            <ExcelImportView
              onImportSuccess={async () => {
                await Promise.all([fetchDashboard(), fetchLoans()]);
                setActiveTab('customers');
              }}
              onNotify={notify}
            />
          )}

          {activeTab === 'settings' && (
            <SettingsBackupView
              workspace={session.workspace}
              email={session.email}
              displayName={session.displayName}
              onWorkspaceChanged={(nextWorkspace) => {
                setSelectedLoanDetail(null);
                setSession((prev) => (prev ? { ...prev, workspace: nextWorkspace } : prev));
              }}
              onRestored={async () => {
                setSelectedLoanDetail(null);
                await Promise.all([fetchDashboard(), fetchLoans()]);
              }}
              onReconnectNeeded={() => void handleReconnectNeeded()}
              onLogout={() => void handleLogout()}
              onNotify={notify}
            />
          )}
        </main>
      </div>

      {/* Mobile Fixed Bottom Navigation Bar */}
      <nav
        aria-label="Mobile Navigation"
        className="fixed bottom-0 left-0 right-0 z-40 border-t border-slate-200 bg-white/95 backdrop-blur-md pb-safe lg:hidden no-print"
      >
        <div className="grid grid-cols-5 h-16 items-center">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setActiveTab(item.id);
                  setSelectedLoanDetail(null);
                }}
                className={`flex h-full flex-col items-center justify-center gap-1 transition-colors cursor-pointer ${
                  active ? 'text-emerald-700' : 'text-slate-500'
                }`}
              >
                <Icon className="h-5 w-5" />
                <span className="text-[10px] font-semibold tracking-tight">{item.shortLabel}</span>
              </button>
            );
          })}
        </div>
      </nav>

      {/* Create / Edit Loan Modal */}
      {loanModalOpen && (
        <LoanFormModal
          initialLoan={editingLoan}
          onClose={() => {
            setLoanModalOpen(false);
            setEditingLoan(null);
          }}
          onSubmit={handleSaveLoan}
          onImportLoans={async (imported: ExcelImportPreviewLoan[]) => {
            const res = await api.commitExcelImport(imported);
            notify(`Imported ${res.importedCount} customer account(s) into Google Drive.`);
            await Promise.all([fetchDashboard(), fetchLoans()]);
            if (res.loanIds.length === 1) {
              await openLoanDetail(res.loanIds[0], 'schedule');
            } else {
              setSelectedLoanDetail(null);
              setActiveTab('customers');
            }
          }}
          onNotify={notify}
        />
      )}

      {/* Delete Confirmation Modal */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-xs no-print">
          <div className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl">
            <h3 className="font-display text-lg font-bold text-slate-900">Delete Loan Account?</h3>
            <p className="mt-2 text-sm text-slate-600">
              Permanently remove <strong>{deleteTarget.fullName}</strong> ({deleteTarget.accountNumber}), its installment history, and its attached Google Drive documents? This cannot be undone.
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
                {deleting ? 'Deleting...' : 'Delete'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Toast Notification */}
      {toast && (
        <div
          role="status"
          className={`fixed right-4 top-16 z-50 flex max-w-sm items-center gap-3 rounded-xl px-4 py-3 text-xs font-semibold text-white shadow-lg no-print ${
            toast.tone === 'error' ? 'bg-red-600' : 'bg-slate-900'
          }`}
        >
          <span className="flex-1">{toast.message}</span>
          <button
            type="button"
            onClick={() => setToast(null)}
            className="text-white/70 hover:text-white cursor-pointer"
            aria-label="Dismiss notification"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      <OfflineIndicator />
    </div>
  );
}
