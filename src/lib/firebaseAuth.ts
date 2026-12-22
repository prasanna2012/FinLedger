import { initializeApp, getApps } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  type User,
} from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';

export const SCOPES = [
  'https://www.googleapis.com/auth/userinfo.email',
  'https://www.googleapis.com/auth/userinfo.profile',
  'https://www.googleapis.com/auth/drive.file',
];

const app = getApps().length > 0 ? getApps()[0] : initializeApp(firebaseConfig);
const auth = getAuth(app);

const provider = new GoogleAuthProvider();
for (const scope of SCOPES) {
  provider.addScope(scope);
}
provider.setCustomParameters({ prompt: 'select_account' });

// OAuth access token is cached strictly in JS memory — never in localStorage/sessionStorage
let isSigningIn = false;
let cachedAccessToken: string | null = null;

export function initGoogleAuth(
  onSignedInUser: (user: User, idToken: string) => void,
  onSignedOut: () => void,
): () => void {
  return onAuthStateChanged(auth, async (user: User | null) => {
    if (isSigningIn) return;
    if (user) {
      try {
        const idToken = await user.getIdToken();
        onSignedInUser(user, idToken);
      } catch {
        cachedAccessToken = null;
        onSignedOut();
      }
    } else {
      cachedAccessToken = null;
      onSignedOut();
    }
  });
}

export async function googleSignInPopup(): Promise<{
  user: User;
  idToken: string;
  accessToken: string | null;
}> {
  isSigningIn = true;
  try {
    const result = await signInWithPopup(auth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    cachedAccessToken = credential?.accessToken ?? null;
    const idToken = await result.user.getIdToken();
    return { user: result.user, idToken, accessToken: cachedAccessToken };
  } finally {
    isSigningIn = false;
  }
}

export function getCachedGoogleAccessToken(): string | null {
  return cachedAccessToken;
}

export function clearCachedGoogleAccessToken(): void {
  cachedAccessToken = null;
}

export async function signOutGoogle(): Promise<void> {
  cachedAccessToken = null;
  try {
    await auth.signOut();
  } catch {
    // ignore sign-out error if no Firebase session exists
  }
}
