import React, { useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Cloud,
  Eye,
  EyeOff,
  FolderOpen,
  FolderPlus,
  Loader2,
  Lock,
  UserPlus,
} from 'lucide-react';
import { api } from '../lib/api.ts';
import {
  evaluatePasswordStrength,
  MIN_STRONG_PASSWORD_LENGTH,
} from '../lib/driveCrypto.ts';
import {
  inspectDriveWorkspace,
  listDriveWorkspaces,
  openDriveWorkspace,
  sanitizeWorkspaceName,
  type WorkspaceInspectionResult,
} from '../lib/driveStore.ts';
import { googleSignInPopup, signOutGoogle } from '../lib/firebaseAuth.ts';
import { PasswordStrengthMeter } from './PasswordStrengthMeter.tsx';

export interface AuthenticatedDriveSession {
  workspace: string;
  email: string;
  displayName: string;
  idToken: string;
  createdNew: boolean;
}

interface AuthGateProps {
  initialNotice?: string | null;
  onAuthenticated: (session: AuthenticatedDriveSession) => void;
}

const GoogleLogo: React.FC = () => (
  <svg
    version="1.1"
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 48 48"
    className="h-5 w-5 shrink-0"
    aria-hidden="true"
  >
    <path
      fill="#EA4335"
      d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
    />
    <path
      fill="#4285F4"
      d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
    />
    <path
      fill="#FBBC05"
      d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
    />
    <path
      fill="#34A853"
      d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
    />
    <path fill="none" d="M0 0h48v48H0z" />
  </svg>
);

interface PendingGoogleAuth {
  email: string;
  displayName: string;
  idToken: string;
  workspaces: string[];
}

export const AuthGate: React.FC<AuthGateProps> = ({ initialNotice, onAuthenticated }) => {
  const [mode, setMode] = useState<'signin' | 'signup'>('signin');
  const [googleSubmitting, setGoogleSubmitting] = useState(false);
  const [busyWorkspace, setBusyWorkspace] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingGoogleAuth | null>(null);

  // Unlock encrypted workspace on Sign In
  const [lockedTarget, setLockedTarget] = useState<WorkspaceInspectionResult | null>(null);
  const [unlockPassword, setUnlockPassword] = useState('');
  const [showUnlockPassword, setShowUnlockPassword] = useState(false);

  // Sign Up new encrypted workspace
  const [newWorkspaceName, setNewWorkspaceName] = useState('');
  const [protectWithPassword, setProtectWithPassword] = useState(true);
  const [signupPassword, setSignupPassword] = useState('');
  const [signupConfirm, setSignupConfirm] = useState('');
  const [showSignupPassword, setShowSignupPassword] = useState(false);

  const [error, setError] = useState<string | null>(initialNotice ?? null);

  const finalizeSession = (
    authCtx: PendingGoogleAuth,
    workspace: string,
    createdNew: boolean,
  ) => {
    void api.sendLoginAlert({
      idToken: authCtx.idToken,
      workspace,
    });
    onAuthenticated({
      workspace,
      email: authCtx.email,
      displayName: authCtx.displayName || authCtx.email,
      idToken: authCtx.idToken,
      createdNew,
    });
  };

  const handleGoogleConnect = async (targetMode: 'signin' | 'signup') => {
    setError(null);
    setMode(targetMode);
    setGoogleSubmitting(true);
    try {
      const result = await googleSignInPopup();
      if (!result.accessToken) {
        throw new Error('Google Drive permission was not granted. Please try again and allow Drive access.');
      }
      const email = (result.user.email || '').trim().toLowerCase();
      const displayName = (result.user.displayName || email.split('@')[0] || 'User').trim();
      const workspaces = await listDriveWorkspaces();

      const ctx: PendingGoogleAuth = {
        email,
        displayName,
        idToken: result.idToken,
        workspaces,
      };
      setPending(ctx);
      setLockedTarget(null);
      setUnlockPassword('');
      if (targetMode === 'signup' || workspaces.length === 0) {
        const defaultName = (email.split('@')[0] || 'main')
          .toLowerCase()
          .replace(/[^a-z0-9._-]/g, '-')
          .slice(0, 32);
        setNewWorkspaceName(workspaces.includes(defaultName) ? `${defaultName}-2` : defaultName || 'main');
      }
    } catch (err: unknown) {
      const typedErr = err as Error & { code?: string };
      if (typedErr.code === 'auth/popup-closed-by-user') {
        setError('Google sign-in window was closed before completing.');
      } else if (typedErr.code === 'auth/popup-blocked') {
        setError('Pop-up was blocked by your browser. Please allow pop-ups and try again.');
      } else if (typedErr.code === 'auth/unauthorized-domain') {
        setError('This domain is not yet authorized in Firebase Authentication → Authorized domains.');
      } else {
        setError(typedErr.message || 'Google Drive connection failed. Please try again.');
      }
    } finally {
      setGoogleSubmitting(false);
    }
  };

  const handleSelectExistingWorkspace = async (authCtx: PendingGoogleAuth, wsName: string) => {
    setError(null);
    setBusyWorkspace(wsName);
    try {
      const info = await inspectDriveWorkspace(wsName);
      if (info.exists && info.isEncrypted) {
        setLockedTarget(info);
        setUnlockPassword('');
        return;
      }
      const opened = await openDriveWorkspace(wsName, { preInspected: info });
      finalizeSession(authCtx, opened.workspace, opened.createdNew);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not open workspace.');
    } finally {
      setBusyWorkspace(null);
    }
  };

  const handleUnlockSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pending || !lockedTarget) return;
    setError(null);
    setBusyWorkspace(lockedTarget.workspace);
    try {
      const opened = await openDriveWorkspace(lockedTarget.workspace, {
        password: unlockPassword,
        preInspected: lockedTarget,
      });
      finalizeSession(pending, opened.workspace, opened.createdNew);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Incorrect workspace password.');
    } finally {
      setBusyWorkspace(null);
    }
  };

  const handleSignUpCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pending) return;
    setError(null);

    let cleanName: string;
    try {
      cleanName = sanitizeWorkspaceName(newWorkspaceName);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid workspace name.');
      return;
    }

    if (protectWithPassword) {
      const strength = evaluatePasswordStrength(signupPassword);
      if (!strength.isStrong) {
        setError(strength.error || 'Please choose a stronger workspace password.');
        return;
      }
      if (signupPassword !== signupConfirm) {
        setError('Passwords do not match.');
        return;
      }
    }

    setBusyWorkspace(cleanName);
    try {
      const opened = await openDriveWorkspace(cleanName, {
        isSignUp: true,
        password: protectWithPassword ? signupPassword : undefined,
      });
      finalizeSession(pending, opened.workspace, opened.createdNew);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not create workspace in Google Drive.');
    } finally {
      setBusyWorkspace(null);
    }
  };

  const handleSwitchAccount = async () => {
    setPending(null);
    setLockedTarget(null);
    setUnlockPassword('');
    setSignupPassword('');
    setSignupConfirm('');
    setNewWorkspaceName('');
    setError(null);
    await signOutGoogle();
  };

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col lg:flex-row">
      {/* Left Brand Panel */}
      <div className="bg-slate-900 text-white px-6 py-10 lg:w-[46%] lg:min-h-screen lg:px-14 lg:py-16 flex flex-col items-center justify-center">
        <div className="flex items-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-emerald-600 text-white font-display font-bold text-xl">
            ₹
          </div>
          <span className="font-display text-2xl font-bold tracking-tight">FinLedger</span>
        </div>
      </div>

      {/* Right Auth Card */}
      <div className="flex-1 flex items-center justify-center px-6 py-10 lg:px-16">
        <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-7 sm:p-9 shadow-sm">
          {/* Step 3: Password unlock for an encrypted Google Drive workspace */}
          {pending && lockedTarget ? (
            <div>
              <div className="flex items-center gap-2 text-emerald-700">
                <Lock className="h-5 w-5" />
                <span className="text-xs font-semibold tracking-wide">Protected Workspace</span>
              </div>

              <h2 className="mt-3 font-display text-2xl font-bold text-slate-900">
                Unlock @{lockedTarget.workspace}
              </h2>
              <p className="mt-1.5 text-sm text-slate-500">
                This Google Drive ledger is encrypted with AES-256. Enter your workspace password to decrypt and open it on this device.
              </p>

              {error && (
                <div className="mt-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
                  {error}
                </div>
              )}

              <form onSubmit={(e) => void handleUnlockSubmit(e)} className="mt-5 space-y-4">
                <div>
                  <label htmlFor="unlock-password" className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Workspace Password
                  </label>
                  <div className="relative">
                    <input
                      id="unlock-password"
                      type={showUnlockPassword ? 'text' : 'password'}
                      required
                      autoFocus
                      value={unlockPassword}
                      onChange={(e) => setUnlockPassword(e.target.value)}
                      autoComplete="current-password"
                      placeholder="Enter your workspace password"
                      className="w-full min-h-[44px] rounded-xl border border-slate-300 bg-white pl-3.5 pr-11 py-2.5 text-sm text-slate-900 outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20"
                    />
                    <button
                      type="button"
                      onClick={() => setShowUnlockPassword((p) => !p)}
                      aria-label={showUnlockPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-2 top-1/2 -translate-y-1/2 flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:text-slate-700 cursor-pointer"
                    >
                      {showUnlockPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={busyWorkspace !== null}
                  className="inline-flex w-full min-h-[46px] items-center justify-center gap-2 rounded-xl bg-emerald-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-60 cursor-pointer"
                >
                  {busyWorkspace ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      <span>Decrypting...</span>
                    </>
                  ) : (
                    <>
                      <span>Unlock &amp; Open</span>
                      <ArrowRight className="h-4 w-4" />
                    </>
                  )}
                </button>
              </form>

              <button
                type="button"
                onClick={() => {
                  setLockedTarget(null);
                  setUnlockPassword('');
                  setError(null);
                }}
                className="mt-4 inline-flex w-full min-h-[40px] items-center justify-center gap-1.5 text-xs font-medium text-slate-500 hover:text-slate-800 cursor-pointer"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                <span>Back to Workspaces</span>
              </button>
            </div>
          ) : !pending ? (
            /* Step 1: Primary Sign In / Sign Up Screen */
            <div>
              <div className="flex items-center gap-2 text-emerald-700">
                {mode === 'signup' ? <UserPlus className="h-5 w-5" /> : <Cloud className="h-5 w-5" />}
                <span className="text-xs font-semibold tracking-wide">
                  {mode === 'signup' ? 'Step 1 of 2 — Connect Google Drive' : 'Private Google Drive Sign In'}
                </span>
              </div>

              <h2 className="mt-3 font-display text-2xl font-bold text-slate-900">
                {mode === 'signup' ? 'Create your free account' : 'Sign in to FinLedger'}
              </h2>
              <p className="mt-1.5 text-sm text-slate-500">
                {mode === 'signup'
                  ? 'Connect your own Google Drive, then create a private password-protected workspace folder just for you.'
                  : 'Sign in with Google to open and unlock your encrypted workspace inside your own Google Drive.'}
              </p>

              {/* Sign In / Sign Up Tabs */}
              <div className="mt-6 grid grid-cols-2 gap-1 rounded-xl bg-slate-100 p-1">
                <button
                  type="button"
                  onClick={() => {
                    setMode('signin');
                    setError(null);
                  }}
                  className={`min-h-[40px] rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                    mode === 'signin'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Sign In
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMode('signup');
                    setError(null);
                  }}
                  className={`min-h-[40px] rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                    mode === 'signup'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Sign Up
                </button>
              </div>

              {error && (
                <div className="mt-5 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
                  {error}
                </div>
              )}

              <button
                type="button"
                disabled={googleSubmitting}
                onClick={() => void handleGoogleConnect(mode)}
                className="mt-6 flex w-full min-h-[48px] items-center justify-center gap-3 rounded-xl border border-slate-300 bg-white px-5 py-2.5 text-sm font-semibold text-slate-800 shadow-xs transition-colors hover:bg-slate-50 hover:border-slate-400 disabled:opacity-60 cursor-pointer"
              >
                {googleSubmitting ? (
                  <Loader2 className="h-4 w-4 animate-spin text-slate-600" />
                ) : (
                  <GoogleLogo />
                )}
                <span>
                  {googleSubmitting
                    ? 'Connecting to Google Drive...'
                    : mode === 'signup'
                      ? 'Sign up with Google'
                      : 'Sign in with Google'}
                </span>
              </button>
            </div>
          ) : (
            /* Step 2: Connected — Sign In Workspace Picker OR Sign Up New Encrypted Workspace */
            <div>
              <div className="grid grid-cols-2 gap-1 rounded-xl bg-slate-100 p-1 mb-5">
                <button
                  type="button"
                  onClick={() => {
                    setMode('signin');
                    setError(null);
                  }}
                  className={`min-h-[38px] rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                    mode === 'signin'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Sign In ({pending.workspaces.length})
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMode('signup');
                    setError(null);
                  }}
                  className={`min-h-[38px] rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                    mode === 'signup'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Create New
                </button>
              </div>

              <p className="text-xs text-slate-500">
                Google Drive connected: <span className="font-semibold text-slate-800">{pending.email}</span>
              </p>

              {error && (
                <div className="mt-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
                  {error}
                </div>
              )}

              {mode === 'signin' ? (
                <div className="mt-4">
                  <div className="flex items-center gap-2 text-slate-900 mb-3">
                    <FolderOpen className="h-4 w-4 text-emerald-600" />
                    <h2 className="font-display text-lg font-bold">Your Google Drive Workspaces</h2>
                  </div>

                  {pending.workspaces.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-5 text-center space-y-3">
                      <p className="text-xs text-slate-600">
                        No workspaces found in your Google Drive yet. Create your first private workspace to get started!
                      </p>
                      <button
                        type="button"
                        onClick={() => {
                          setMode('signup');
                          setError(null);
                        }}
                        className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-emerald-600 px-4 text-xs font-semibold text-white hover:bg-emerald-700 cursor-pointer"
                      >
                        <FolderPlus className="h-4 w-4" />
                        <span>Create New Workspace</span>
                      </button>
                    </div>
                  ) : (
                    <ul className="space-y-2 max-h-64 overflow-y-auto">
                      {pending.workspaces.map((ws) => (
                        <li key={ws}>
                          <button
                            type="button"
                            disabled={busyWorkspace !== null}
                            onClick={() => void handleSelectExistingWorkspace(pending, ws)}
                            className="flex w-full min-h-[54px] items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-left transition-colors hover:border-emerald-500 hover:bg-emerald-50/50 disabled:opacity-60 cursor-pointer"
                          >
                            <div className="min-w-0">
                              <p className="truncate font-mono text-sm font-semibold text-slate-900">
                                @{ws}
                              </p>
                              <p className="truncate text-[11px] text-slate-500">
                                My Drive / FinLedger Private / @{ws}
                              </p>
                            </div>
                            {busyWorkspace === ws ? (
                              <Loader2 className="h-4 w-4 animate-spin text-emerald-600 shrink-0" />
                            ) : (
                              <ArrowRight className="h-4 w-4 text-slate-400 shrink-0" />
                            )}
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              ) : (
                <form onSubmit={(e) => void handleSignUpCreate(e)} className="mt-4 space-y-4">
                  <div className="flex items-center gap-2 text-slate-900">
                    <FolderPlus className="h-4 w-4 text-emerald-600" />
                    <h2 className="font-display text-lg font-bold">Step 2 of 2 — Setup Workspace</h2>
                  </div>

                  <div>
                    <label htmlFor="signup-workspace" className="block text-xs font-semibold text-slate-700 mb-1.5">
                      Workspace Name *
                    </label>
                    <input
                      id="signup-workspace"
                      type="text"
                      required
                      minLength={2}
                      maxLength={40}
                      value={newWorkspaceName}
                      onChange={(e) => setNewWorkspaceName(e.target.value.toLowerCase().replace(/\s+/g, '-'))}
                      placeholder="e.g., my-loan-ledger"
                      className="w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3.5 font-mono text-sm text-slate-900 outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20"
                    />
                    <p className="mt-1 text-[11px] text-slate-500">
                      Creates <span className="font-mono">My Drive / FinLedger Private / @{newWorkspaceName || 'name'}</span>
                    </p>
                  </div>

                  <label className="flex items-start gap-2.5 rounded-xl border border-emerald-200 bg-emerald-50/60 p-3 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={protectWithPassword}
                      onChange={(e) => setProtectWithPassword(e.target.checked)}
                      className="mt-0.5 h-4 w-4 accent-emerald-600"
                    />
                    <span className="text-xs text-slate-700 leading-snug">
                      <strong className="text-slate-900">Protect with AES-256 password lock</strong> (recommended) — encrypts your ledger inside Google Drive.
                    </span>
                  </label>

                  {protectWithPassword && (
                    <>
                      <div>
                        <label htmlFor="signup-password" className="block text-xs font-semibold text-slate-700 mb-1.5">
                          Workspace Password *
                        </label>
                        <div className="relative">
                          <input
                            id="signup-password"
                            type={showSignupPassword ? 'text' : 'password'}
                            required
                            minLength={MIN_STRONG_PASSWORD_LENGTH}
                            value={signupPassword}
                            onChange={(e) => setSignupPassword(e.target.value)}
                            autoComplete="new-password"
                            placeholder={`Min ${MIN_STRONG_PASSWORD_LENGTH} chars (A-Z, a-z, 0-9, symbol)`}
                            className="w-full min-h-[44px] rounded-xl border border-slate-300 bg-white pl-3.5 pr-11 py-2.5 text-sm text-slate-900 outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20"
                          />
                          <button
                            type="button"
                            onClick={() => setShowSignupPassword((p) => !p)}
                            aria-label={showSignupPassword ? 'Hide password' : 'Show password'}
                            className="absolute right-2 top-1/2 -translate-y-1/2 flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:text-slate-700 cursor-pointer"
                          >
                            {showSignupPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                          </button>
                        </div>
                        <div className="mt-2">
                          <PasswordStrengthMeter password={signupPassword} />
                        </div>
                      </div>

                      <div>
                        <label htmlFor="signup-confirm" className="block text-xs font-semibold text-slate-700 mb-1.5">
                          Confirm Password *
                        </label>
                        <input
                          id="signup-confirm"
                          type={showSignupPassword ? 'text' : 'password'}
                          required
                          minLength={MIN_STRONG_PASSWORD_LENGTH}
                          value={signupConfirm}
                          onChange={(e) => setSignupConfirm(e.target.value)}
                          autoComplete="new-password"
                          placeholder="Re-enter password"
                          className="w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20"
                        />
                        <p className="mt-1 text-[11px] text-amber-700">
                          Save this password safely—because there is no server database, forgotten passwords cannot be reset.
                        </p>
                      </div>
                    </>
                  )}

                  <button
                    type="submit"
                    disabled={busyWorkspace !== null}
                    className="inline-flex w-full min-h-[46px] items-center justify-center gap-2 rounded-xl bg-emerald-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-60 cursor-pointer"
                  >
                    {busyWorkspace ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        <span>Creating encrypted workspace...</span>
                      </>
                    ) : (
                      <>
                        <span>Create Private Workspace</span>
                        <ArrowRight className="h-4 w-4" />
                      </>
                    )}
                  </button>
                </form>
              )}

              <button
                type="button"
                disabled={busyWorkspace !== null}
                onClick={() => void handleSwitchAccount()}
                className="mt-4 inline-flex w-full min-h-[40px] items-center justify-center gap-1.5 text-xs font-medium text-slate-500 hover:text-slate-800 cursor-pointer"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                <span>Use a different Google account</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
