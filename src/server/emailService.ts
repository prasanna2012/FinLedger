import nodemailer, { type Transporter } from 'nodemailer';

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getSmtpConfig(): {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
  from: string;
} | null {
  const host = (process.env.SMTP_HOST || '').trim();
  const user = (process.env.SMTP_USER || '').trim();
  const pass = process.env.SMTP_PASS || '';
  if (!host || !user || !pass) {
    return null;
  }
  const parsedPort = Number(process.env.SMTP_PORT || '465');
  const port = Number.isFinite(parsedPort) && parsedPort > 0 ? parsedPort : 465;
  const secureEnv = (process.env.SMTP_SECURE || '').trim().toLowerCase();
  const secure = secureEnv ? secureEnv === 'true' || secureEnv === '1' : port === 465;
  const from = (process.env.SMTP_FROM || user).trim();
  return { host, port, secure, user, pass, from };
}

export function isEmailNotificationConfigured(): boolean {
  return getSmtpConfig() !== null;
}

export interface LoginAlertParams {
  toEmail: string;
  username: string;
  displayName?: string;
  method: 'PASSWORD' | 'GOOGLE' | 'GOOGLE_SIGNUP';
  ipAddress?: string;
  userAgent?: string;
  loginTime?: Date;
}

let cachedTransporter: Transporter | null = null;
let cachedConfigKey = '';

function getTransporter(): { transporter: Transporter; from: string } | null {
  const cfg = getSmtpConfig();
  if (!cfg) return null;

  const key = `${cfg.host}:${cfg.port}:${cfg.secure}:${cfg.user}`;
  if (!cachedTransporter || cachedConfigKey !== key) {
    cachedTransporter = nodemailer.createTransport({
      host: cfg.host,
      port: cfg.port,
      secure: cfg.secure,
      auth: {
        user: cfg.user,
        pass: cfg.pass,
      },
      connectionTimeout: 8000,
      greetingTimeout: 8000,
      socketTimeout: 10000,
    });
    cachedConfigKey = key;
  }

  return { transporter: cachedTransporter, from: cfg.from };
}

export function isValidEmailAddress(raw: string): boolean {
  const clean = String(raw || '').trim();
  if (!clean || clean.length > 160) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(clean);
}

export async function sendLoginNotificationEmail(params: LoginAlertParams): Promise<boolean> {
  const toEmail = String(params.toEmail || '').trim();
  if (!isValidEmailAddress(toEmail)) {
    return false;
  }

  const mailer = getTransporter();
  if (!mailer) {
    return false;
  }

  const loginTime = params.loginTime ?? new Date();
  const formattedUtc = loginTime.toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
  const methodLabel =
    params.method === 'GOOGLE_SIGNUP'
      ? 'Google Sign-Up (new account created)'
      : params.method === 'GOOGLE'
        ? 'Sign in with Google'
        : 'Username & Password';
  const cleanIp = String(params.ipAddress || 'Unavailable').replace(/[\r\n]/g, '').slice(0, 80);
  const cleanAgent = String(params.userAgent || 'Unavailable').replace(/[\r\n]/g, '').slice(0, 180);
  const cleanUsername = String(params.username || '').trim().slice(0, 60);
  const greetingName = String(params.displayName || cleanUsername).trim().slice(0, 80);

  const subject =
    params.method === 'GOOGLE_SIGNUP'
      ? `FinLedger Account Created — @${cleanUsername}`
      : `FinLedger Login Alert — @${cleanUsername}`;

  const textBody = [
    `Hello ${greetingName},`,
    '',
    params.method === 'GOOGLE_SIGNUP'
      ? `Your new FinLedger account (@${cleanUsername}) was created and signed in.`
      : `A new sign-in to your FinLedger account (@${cleanUsername}) just occurred.`,
    '',
    `Account: @${cleanUsername}`,
    `Method: ${methodLabel}`,
    `Time: ${formattedUtc}`,
    `IP Address: ${cleanIp}`,
    `Device / Browser: ${cleanAgent}`,
    '',
    'Your private loan ledger and documents remain isolated in your own private database.',
    'If this was not you, sign in immediately and change your password in Backup & Admin.',
  ].join('\n');

  const htmlBody = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; color: #0f172a; max-width: 520px; margin: 0 auto; padding: 24px; border: 1px solid #e2e8f0; border-radius: 12px;">
      <h2 style="margin: 0 0 12px; font-size: 18px; color: #0f172a;">
        ${escapeHtml(params.method === 'GOOGLE_SIGNUP' ? 'New FinLedger Account Created' : 'New Sign-In to FinLedger')}
      </h2>
      <p style="margin: 0 0 16px; font-size: 14px; color: #334155;">
        Hello ${escapeHtml(greetingName)},
      </p>
      <p style="margin: 0 0 16px; font-size: 14px; color: #334155;">
        ${
          params.method === 'GOOGLE_SIGNUP'
            ? `Your new FinLedger account <strong>@${escapeHtml(cleanUsername)}</strong> was just created and signed in.`
            : `We detected a sign-in to your private FinLedger account <strong>@${escapeHtml(cleanUsername)}</strong>.`
        }
      </p>
      <table style="width: 100%; border-collapse: collapse; margin: 0 0 18px; font-size: 13px; background: #f8fafc; border-radius: 8px; overflow: hidden;">
        <tr>
          <td style="padding: 8px 12px; color: #64748b; width: 38%;">Account</td>
          <td style="padding: 8px 12px; color: #0f172a; font-weight: 600;">@${escapeHtml(cleanUsername)}</td>
        </tr>
        <tr>
          <td style="padding: 8px 12px; color: #64748b;">Sign-in Method</td>
          <td style="padding: 8px 12px; color: #0f172a;">${escapeHtml(methodLabel)}</td>
        </tr>
        <tr>
          <td style="padding: 8px 12px; color: #64748b;">Date &amp; Time</td>
          <td style="padding: 8px 12px; color: #0f172a;">${escapeHtml(formattedUtc)}</td>
        </tr>
        <tr>
          <td style="padding: 8px 12px; color: #64748b;">IP Address</td>
          <td style="padding: 8px 12px; color: #0f172a; font-family: monospace;">${escapeHtml(cleanIp)}</td>
        </tr>
        <tr>
          <td style="padding: 8px 12px; color: #64748b;">Device / Browser</td>
          <td style="padding: 8px 12px; color: #0f172a;">${escapeHtml(cleanAgent)}</td>
        </tr>
      </table>
      <p style="margin: 0; font-size: 12px; color: #64748b; line-height: 1.5;">
        If this was you, no action is needed. If you do not recognize this sign-in, open FinLedger and change your password right away under <strong>Backup &amp; Admin</strong>.
      </p>
    </div>
  `;

  try {
    await mailer.transporter.sendMail({
      from: mailer.from,
      to: toEmail,
      subject,
      text: textBody,
      html: htmlBody,
    });
    return true;
  } catch (err) {
    console.error('Login notification email failed:', err instanceof Error ? err.message : 'SMTP error');
    return false;
  }
}
