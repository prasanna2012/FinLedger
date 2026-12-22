// Client-side end-to-end encryption for Google Drive ledgers using Web Crypto API (AES-256-GCM + PBKDF2-SHA256).
// Keys and passwords are NEVER stored in localStorage, sessionStorage, or on any server.

export const ENCRYPTED_LEDGER_FORMAT = 'FINLEDGER_E2E_AES_GCM_V1' as const;
export const MIN_STRONG_PASSWORD_LENGTH = 10;
const PBKDF2_ITERATIONS = 310_000;

const COMMON_WEAK_SUBSTRINGS = [
  'password',
  '123456',
  '12345678',
  'qwerty',
  'finledger',
  'admin123',
  'letmein',
  'welcome',
  'abc123',
];

export interface PasswordRuleCheck {
  id: string;
  label: string;
  passed: boolean;
}

export interface PasswordStrengthResult {
  score: number; // 0 to 5
  label: 'Empty' | 'Weak' | 'Fair' | 'Good' | 'Strong';
  checks: PasswordRuleCheck[];
  isStrong: boolean;
  error: string | null;
}

export function evaluatePasswordStrength(password: string): PasswordStrengthResult {
  const value = password || '';
  const lower = value.toLowerCase();
  const hasMinLen = value.length >= MIN_STRONG_PASSWORD_LENGTH;
  const hasUpper = /[A-Z]/.test(value);
  const hasLower = /[a-z]/.test(value);
  const hasNumber = /\d/.test(value);
  const hasSymbol = /[^A-Za-z0-9\s]/.test(value);
  const notCommon = value.length > 0 && !COMMON_WEAK_SUBSTRINGS.some((s) => lower.includes(s));

  const checks: PasswordRuleCheck[] = [
    { id: 'length', label: `${MIN_STRONG_PASSWORD_LENGTH}+ characters`, passed: hasMinLen },
    { id: 'upper', label: 'Uppercase letter (A-Z)', passed: hasUpper },
    { id: 'lower', label: 'Lowercase letter (a-z)', passed: hasLower },
    { id: 'number', label: 'Number (0-9)', passed: hasNumber },
    { id: 'symbol', label: 'Symbol (!@#$...)', passed: hasSymbol },
  ];

  const ruleCount = checks.filter((c) => c.passed).length;
  const isStrong = ruleCount === checks.length && notCommon;

  let score = ruleCount;
  if (value.length > 0 && !notCommon) {
    score = Math.min(score, 2);
  }

  let label: PasswordStrengthResult['label'] = 'Empty';
  if (value.length === 0) label = 'Empty';
  else if (isStrong) label = 'Strong';
  else if (score >= 4) label = 'Good';
  else if (score >= 3) label = 'Fair';
  else label = 'Weak';

  let error: string | null = null;
  if (!hasMinLen) {
    error = `Password must be at least ${MIN_STRONG_PASSWORD_LENGTH} characters long.`;
  } else if (!hasUpper || !hasLower) {
    error = 'Password must include both uppercase (A-Z) and lowercase (a-z) letters.';
  } else if (!hasNumber) {
    error = 'Password must include at least one number (0-9).';
  } else if (!hasSymbol) {
    error = 'Password must include at least one special character (e.g. !@#$%&*).';
  } else if (!notCommon) {
    error = 'Password is too common or easy to guess. Choose a unique passphrase.';
  }

  return { score, label, checks, isStrong, error };
}

export function validateStrongPassword(password: string): void {
  const result = evaluatePasswordStrength(password);
  if (!result.isStrong) {
    throw new Error(result.error || 'Please choose a stronger workspace password.');
  }
}

export interface EncryptedLedgerEnvelope {
  format: typeof ENCRYPTED_LEDGER_FORMAT;
  version: 1;
  workspace: string;
  kdf: 'PBKDF2-SHA256';
  iterations: number;
  salt: string; // base64
  iv: string; // base64
  ciphertext: string; // base64
  updatedAt: string;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(b64);
  const buffer = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function deriveAesKey(
  password: string,
  salt: Uint8Array<ArrayBuffer>,
  iterations: number,
  usage: KeyUsage[],
): Promise<CryptoKey> {
  const enc = new TextEncoder();
  const baseKey = await crypto.subtle.importKey(
    'raw',
    enc.encode(password),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt,
      iterations,
      hash: 'SHA-256',
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    usage,
  );
}

export function isEncryptedEnvelope(value: unknown): value is EncryptedLedgerEnvelope {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return (
    v.format === ENCRYPTED_LEDGER_FORMAT &&
    typeof v.salt === 'string' &&
    typeof v.iv === 'string' &&
    typeof v.ciphertext === 'string' &&
    typeof v.iterations === 'number'
  );
}

export async function encryptLedgerJson(
  payload: unknown,
  password: string,
  workspace: string,
  options?: { enforceStrong?: boolean },
): Promise<EncryptedLedgerEnvelope> {
  if (options?.enforceStrong) {
    validateStrongPassword(password);
  } else if (!password || password.length < 6) {
    throw new Error('Workspace password must be at least 6 characters.');
  }
  const saltBuf = new ArrayBuffer(16);
  const salt = new Uint8Array(saltBuf);
  crypto.getRandomValues(salt);

  const ivBuf = new ArrayBuffer(12);
  const iv = new Uint8Array(ivBuf);
  crypto.getRandomValues(iv);

  const key = await deriveAesKey(password, salt, PBKDF2_ITERATIONS, ['encrypt']);
  const encoded = new TextEncoder().encode(JSON.stringify(payload));
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, encoded);

  return {
    format: ENCRYPTED_LEDGER_FORMAT,
    version: 1,
    workspace,
    kdf: 'PBKDF2-SHA256',
    iterations: PBKDF2_ITERATIONS,
    salt: bytesToBase64(salt),
    iv: bytesToBase64(iv),
    ciphertext: bytesToBase64(new Uint8Array(encrypted)),
    updatedAt: new Date().toISOString(),
  };
}

export async function decryptLedgerJson(
  envelope: EncryptedLedgerEnvelope,
  password: string,
): Promise<unknown> {
  if (!password) {
    throw new Error('Password is required to unlock this encrypted workspace.');
  }
  const salt = base64ToBytes(envelope.salt);
  const iv = base64ToBytes(envelope.iv);
  const ciphertext = base64ToBytes(envelope.ciphertext);
  const iterations = Number(envelope.iterations) || PBKDF2_ITERATIONS;

  const key = await deriveAesKey(password, salt, iterations, ['decrypt']);
  try {
    const decrypted = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ciphertext);
    const jsonText = new TextDecoder().decode(decrypted);
    return JSON.parse(jsonText);
  } catch {
    throw new Error('Incorrect workspace password. Please try again.');
  }
}
