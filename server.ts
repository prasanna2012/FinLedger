import 'dotenv/config';
import express from 'express';
import multer from 'multer';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import firebaseConfig from './firebase-applet-config.json' with { type: 'json' };
import type { CustomerLoanDetail, CustomerLoanSummary, DashboardMetrics } from './src/shared/types.ts';
import {
  isEmailNotificationConfigured,
  sendLoginNotificationEmail,
} from './src/server/emailService.ts';
import {
  exportAllLoansToExcel,
  generateSampleTemplateWorkbook,
  parseExcelWorkbook,
  recalculatePreviewLoan,
} from './src/server/excelService.ts';
import {
  generateCustomerStatementPdf,
  generatePaymentReceiptPdf,
  generatePortfolioReportPdf,
} from './src/server/pdfService.ts';


const PORT = Number(process.env.PORT) || 3000;
const app = express();

// 100% Stateless Server — NO SQLite, NO local database, NO filesystem data writes.
// All customer, loan, payment, and document data lives exclusively in the user's Google Drive.
app.use(express.json({ limit: '15mb' }));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
});

function getRequestMeta(req: express.Request): { ipAddress: string; userAgent: string } {
  const forwarded = req.headers['x-forwarded-for'];
  const rawIp = typeof forwarded === 'string'
    ? forwarded.split(',')[0].trim()
    : req.socket.remoteAddress || 'Unavailable';
  const userAgent = typeof req.headers['user-agent'] === 'string'
    ? req.headers['user-agent']
    : 'Unavailable';
  return { ipAddress: rawIp, userAgent };
}

async function verifyFirebaseIdToken(idToken: string): Promise<{ email: string; displayName: string } | null> {
  const apiKey = (firebaseConfig as { apiKey?: string }).apiKey;
  if (!apiKey || !idToken.trim()) return null;
  try {
    const resp = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken }),
      },
    );
    if (!resp.ok) return null;
    const data = (await resp.json()) as {
      users?: Array<{ email?: string; displayName?: string; emailVerified?: boolean }>;
    };
    const user = data.users?.[0];
    if (!user?.email) return null;
    return {
      email: user.email.trim().toLowerCase(),
      displayName: (user.displayName || '').trim(),
    };
  } catch {
    return null;
  }
}

function safeFilenamePart(raw: string, fallback: string): string {
  const cleaned = String(raw || '').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 60);
  return cleaned || fallback;
}

// --- STATELESS STATUS ---
app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    storage: 'GOOGLE_DRIVE_ONLY',
    emailAlertsConfigured: isEmailNotificationConfigured(),
  });
});

// --- OPTIONAL STATELESS LOGIN EMAIL ALERT (NO DB) ---
app.post('/api/auth/notify-login', async (req, res) => {
  try {
    const { idToken, workspace, overrideEmail } = req.body ?? {};
    if (typeof idToken !== 'string' || !idToken.trim()) {
      res.status(400).json({ error: 'Verified Google token required.' });
      return;
    }
    if (!isEmailNotificationConfigured()) {
      res.json({ sent: false, configured: false });
      return;
    }
    const verified = await verifyFirebaseIdToken(idToken);
    if (!verified) {
      res.status(401).json({ error: 'Invalid Google sign-in token.' });
      return;
    }
    const candidateEmail =
      typeof overrideEmail === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(overrideEmail.trim())
        ? overrideEmail.trim().toLowerCase()
        : verified.email;
    const meta = getRequestMeta(req);
    void sendLoginNotificationEmail({
      toEmail: candidateEmail,
      username: typeof workspace === 'string' && workspace.trim() ? workspace.trim() : verified.email,
      displayName: verified.displayName || verified.email,
      method: 'GOOGLE',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });
    res.json({ sent: true, configured: true, toEmail: candidateEmail });
  } catch {
    res.json({ sent: false, configured: isEmailNotificationConfigured() });
  }
});

// --- STATELESS EXCEL IMPORT / TEMPLATE ---
app.get('/api/import/template.xlsx', async (_req, res) => {
  try {
    const buffer = await generateSampleTemplateWorkbook();
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader('Content-Disposition', 'attachment; filename="Book1f_Template.xlsx"');
    res.send(buffer);
  } catch (err) {
    console.error('Template error:', err);
    res.status(500).json({ error: 'Failed to generate Excel template.' });
  }
});

app.post('/api/import/excel/preview', upload.single('file'), async (req, res) => {
  try {
    if (!req.file) {
      res.status(400).json({ error: 'Please upload an Excel (.xlsx) or CSV (.csv) file.' });
      return;
    }
    const preview = await parseExcelWorkbook(req.file.buffer, req.file.originalname);
    res.json(preview);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Failed to parse Excel workbook.';
    res.status(400).json({ error: message });
  }
});

app.post('/api/import/excel/recalculate', (req, res) => {
  try {
    const { loan } = req.body ?? {};
    if (!loan || typeof loan !== 'object') {
      res.status(400).json({ error: 'Loan preview payload is required.' });
      return;
    }
    const recalculated = recalculatePreviewLoan(loan);
    res.json({ loan: recalculated });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Failed to recalculate loan preview.';
    res.status(400).json({ error: message });
  }
});

// --- STATELESS EXPORTS (PDF & EXCEL GENERATED IN MEMORY, NEVER STORED) ---
app.post('/api/export/excel', async (req, res) => {
  try {
    const details = req.body?.details;
    if (!Array.isArray(details)) {
      res.status(400).json({ error: 'Loan details array is required.' });
      return;
    }
    const buffer = await exportAllLoansToExcel(details as CustomerLoanDetail[]);
    const rawName = typeof req.body?.filename === 'string' ? req.body.filename : '';
    const baseName = rawName ? safeFilenamePart(rawName.replace(/\.xlsx$/i, ''), 'FinLedger_Loan_Portfolio') : 'FinLedger_Loan_Portfolio';
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader('Content-Disposition', `attachment; filename="${baseName}.xlsx"`);
    res.send(buffer);
  } catch (err) {
    console.error('Excel export error:', err);
    res.status(500).json({ error: 'Failed to generate Excel export.' });
  }
});

app.post('/api/export/statement.pdf', async (req, res) => {
  try {
    const detail = req.body?.detail as CustomerLoanDetail | undefined;
    if (!detail?.summary || !Array.isArray(detail.installments)) {
      res.status(400).json({ error: 'Valid loan detail payload is required.' });
      return;
    }
    const pdf = await generateCustomerStatementPdf(detail);
    const acc = safeFilenamePart(detail.summary.accountNumber, 'Account');
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="Statement_${acc}.pdf"`);
    res.send(pdf);
  } catch (err) {
    console.error('Statement PDF error:', err);
    res.status(500).json({ error: 'Failed to generate statement PDF.' });
  }
});

app.post('/api/export/receipt.pdf', async (req, res) => {
  try {
    const detail = req.body?.detail as CustomerLoanDetail | undefined;
    const installmentId = Number(req.body?.installmentId);
    if (!detail?.summary || !Array.isArray(detail.installments)) {
      res.status(400).json({ error: 'Valid loan detail payload is required.' });
      return;
    }
    const inst = detail.installments.find((i) => i.id === installmentId);
    if (!inst) {
      res.status(404).json({ error: 'Installment not found.' });
      return;
    }
    const pdf = await generatePaymentReceiptPdf(detail, inst);
    const rec = safeFilenamePart(inst.receiptNumber || `INST-${inst.serialNumber}`, 'Receipt');
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="Receipt_${rec}.pdf"`);
    res.send(pdf);
  } catch (err) {
    console.error('Receipt PDF error:', err);
    res.status(500).json({ error: 'Failed to generate receipt PDF.' });
  }
});

app.post('/api/export/portfolio.pdf', async (req, res) => {
  try {
    const metrics = req.body?.metrics as DashboardMetrics | undefined;
    const loans = req.body?.loans as CustomerLoanSummary[] | undefined;
    if (!metrics || !Array.isArray(loans)) {
      res.status(400).json({ error: 'Portfolio metrics and loans are required.' });
      return;
    }
    const pdf = await generatePortfolioReportPdf(metrics, loans);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'attachment; filename="FinLedger_Portfolio_Report.pdf"');
    res.send(pdf);
  } catch (err) {
    console.error('Portfolio PDF error:', err);
    res.status(500).json({ error: 'Failed to generate portfolio PDF.' });
  }
});

// --- VITE DEV / STATIC SERVING ---
async function startServer() {
  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: false,
      },
      appType: 'spa',
    });
    app.get('/@vite/client', async (_req, res, next) => {
      try {
        const result = await vite.transformRequest('/@vite/client');
        if (!result) {
          next();
          return;
        }
        const patched = result.code
          .replace(
            'transport.connect(createHMRHandler(handleMessage));',
            '/* HMR WebSocket disabled in middleware mode */',
          )
          .replace(
            'else throw new SendBeforeConnectError("send was called before connect");',
            'else return;',
          );
        res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache');
        res.send(patched);
      } catch (err) {
        next(err);
      }
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`FinLedger stateless Google Drive server running at http://localhost:3000:${PORT}`);
  });
}

startServer();
