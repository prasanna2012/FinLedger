
import 'dotenv/config';
import express from 'express';
import multer from 'multer';
import path from 'path';
import { createServer as createViteServer } from 'vite';

import firebaseConfig from './firebase-applet-config.json' with { type: 'json' };

import type {
  CustomerLoanDetail,
  CustomerLoanSummary,
  DashboardMetrics,
} from './src/shared/types.ts';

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

// Render provides PORT automatically.
const PORT = Number(process.env.PORT) || 3000;

const app = express();

app.disable('x-powered-by');
app.use(express.json({ limit: '15mb' }));

// Temporary file uploads are held in memory only.
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
});

function getRequestMeta(req: express.Request) {
  const forwarded = req.headers['x-forwarded-for'];

  const rawIp =
    typeof forwarded === 'string'
      ? forwarded.split(',')[0].trim()
      : req.socket.remoteAddress || 'Unavailable';

  const userAgent =
    typeof req.headers['user-agent'] === 'string'
      ? req.headers['user-agent']
      : 'Unavailable';

  return {
    ipAddress: rawIp,
    userAgent,
  };
}

async function verifyFirebaseIdToken(
  idToken: string,
): Promise<{ email: string; displayName: string } | null> {
  const apiKey = (firebaseConfig as { apiKey?: string }).apiKey;

  if (!apiKey || !idToken.trim()) {
    return null;
  }

  try {
    const response = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ idToken }),
      },
    );

    if (!response.ok) {
      return null;
    }

    const data = (await response.json()) as {
      users?: Array<{
        email?: string;
        displayName?: string;
        emailVerified?: boolean;
      }>;
    };

    const user = data.users?.[0];

    if (!user?.email) {
      return null;
    }

    return {
      email: user.email.trim().toLowerCase(),
      displayName: (user.displayName || '').trim(),
    };
  } catch (error) {
    console.error('Firebase token verification failed:', error);
    return null;
  }
}

function safeFilenamePart(raw: string, fallback: string): string {
  const cleaned = String(raw || '')
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .slice(0, 60);

  return cleaned || fallback;
}

// HEALTH CHECK
app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    app: 'FinLedger',
    storage: 'GOOGLE_DRIVE_ONLY',
    emailAlertsConfigured: isEmailNotificationConfigured(),
  });
});

// LOGIN EMAIL NOTIFICATION
app.post('/api/auth/notify-login', async (req, res) => {
  try {
    const { idToken, workspace, overrideEmail } = req.body ?? {};

    if (typeof idToken !== 'string' || !idToken.trim()) {
      res.status(400).json({
        error: 'Verified Google token required.',
      });
      return;
    }

    if (!isEmailNotificationConfigured()) {
      res.json({
        sent: false,
        configured: false,
      });
      return;
    }

    const verified = await verifyFirebaseIdToken(idToken);

    if (!verified) {
      res.status(401).json({
        error: 'Invalid Google sign-in token.',
      });
      return;
    }

    const candidateEmail =
      typeof overrideEmail === 'string' &&
      /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(overrideEmail.trim())
        ? overrideEmail.trim().toLowerCase()
        : verified.email;

    const meta = getRequestMeta(req);

    void sendLoginNotificationEmail({
      toEmail: candidateEmail,
      username:
        typeof workspace === 'string' && workspace.trim()
          ? workspace.trim()
          : verified.email,
      displayName: verified.displayName || verified.email,
      method: 'GOOGLE',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    }).catch((error) => {
      console.error('Login notification email failed:', error);
    });

    res.json({
      sent: true,
      configured: true,
      toEmail: candidateEmail,
    });
  } catch (error) {
    console.error('Login notification error:', error);

    res.status(500).json({
      sent: false,
      configured: isEmailNotificationConfigured(),
    });
  }
});

// EXCEL TEMPLATE DOWNLOAD
app.get('/api/import/template.xlsx', async (_req, res) => {
  try {
    const buffer = await generateSampleTemplateWorkbook();

    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );

    res.setHeader(
      'Content-Disposition',
      'attachment; filename="Book1f_Template.xlsx"',
    );

    res.send(buffer);
  } catch (error) {
    console.error('Template error:', error);

    res.status(500).json({
      error: 'Failed to generate Excel template.',
    });
  }
});

// EXCEL IMPORT PREVIEW
app.post('/api/import/excel/preview', upload.single('file'), async (req, res) => {
  try {
    if (!req.file) {
      res.status(400).json({
        error: 'Please upload an Excel (.xlsx) or CSV (.csv) file.',
      });
      return;
    }

    const preview = await parseExcelWorkbook(
      req.file.buffer,
      req.file.originalname,
    );

    res.json(preview);
  } catch (error: unknown) {
    const message =
      error instanceof Error
        ? error.message
        : 'Failed to parse Excel workbook.';

    res.status(400).json({ error: message });
  }
});

// EXCEL IMPORT RECALCULATION
app.post('/api/import/excel/recalculate', (req, res) => {
  try {
    const { loan } = req.body ?? {};

    if (!loan || typeof loan !== 'object') {
      res.status(400).json({
        error: 'Loan preview payload is required.',
      });
      return;
    }

    const recalculated = recalculatePreviewLoan(loan);

    res.json({ loan: recalculated });
  } catch (error: unknown) {
    const message =
      error instanceof Error
        ? error.message
        : 'Failed to recalculate loan preview.';

    res.status(400).json({ error: message });
  }
});

// EXCEL EXPORT
app.post('/api/export/excel', async (req, res) => {
  try {
    const details = req.body?.details;

    if (!Array.isArray(details)) {
      res.status(400).json({
        error: 'Loan details array is required.',
      });
      return;
    }

    const buffer = await exportAllLoansToExcel(
      details as CustomerLoanDetail[],
    );

    const rawName =
      typeof req.body?.filename === 'string'
        ? req.body.filename
        : '';

    const baseName = rawName
      ? safeFilenamePart(
          rawName.replace(/\.xlsx$/i, ''),
          'FinLedger_Loan_Portfolio',
        )
      : 'FinLedger_Loan_Portfolio';

    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );

    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${baseName}.xlsx"`,
    );

    res.send(buffer);
  } catch (error) {
    console.error('Excel export error:', error);

    res.status(500).json({
      error: 'Failed to generate Excel export.',
    });
  }
});

// CUSTOMER STATEMENT PDF
app.post('/api/export/statement.pdf', async (req, res) => {
  try {
    const detail = req.body?.detail as
      | CustomerLoanDetail
      | undefined;

    if (!detail?.summary || !Array.isArray(detail.installments)) {
      res.status(400).json({
        error: 'Valid loan detail payload is required.',
      });
      return;
    }

    const pdf = await generateCustomerStatementPdf(detail);

    const account = safeFilenamePart(
      detail.summary.accountNumber,
      'Account',
    );

    res.setHeader('Content-Type', 'application/pdf');

    res.setHeader(
      'Content-Disposition',
      `attachment; filename="Statement_${account}.pdf"`,
    );

    res.send(pdf);
  } catch (error) {
    console.error('Statement PDF error:', error);

    res.status(500).json({
      error: 'Failed to generate statement PDF.',
    });
  }
});

// PAYMENT RECEIPT PDF
app.post('/api/export/receipt.pdf', async (req, res) => {
  try {
    const detail = req.body?.detail as
      | CustomerLoanDetail
      | undefined;

    const installmentId = Number(req.body?.installmentId);

    if (!detail?.summary || !Array.isArray(detail.installments)) {
      res.status(400).json({
        error: 'Valid loan detail payload is required.',
      });
      return;
    }

    const installment = detail.installments.find(
      (item) => item.id === installmentId,
    );

    if (!installment) {
      res.status(404).json({
        error: 'Installment not found.',
      });
      return;
    }

    const pdf = await generatePaymentReceiptPdf(
      detail,
      installment,
    );

    const receipt = safeFilenamePart(
      installment.receiptNumber ||
        `INST-${installment.serialNumber}`,
      'Receipt',
    );

    res.setHeader('Content-Type', 'application/pdf');

    res.setHeader(
      'Content-Disposition',
      `attachment; filename="Receipt_${receipt}.pdf"`,
    );

    res.send(pdf);
  } catch (error) {
    console.error('Receipt PDF error:', error);

    res.status(500).json({
      error: 'Failed to generate receipt PDF.',
    });
  }
});

// PORTFOLIO REPORT PDF
app.post('/api/export/portfolio.pdf', async (req, res) => {
  try {
    const metrics = req.body?.metrics as
      | DashboardMetrics
      | undefined;

    const loans = req.body?.loans as
      | CustomerLoanSummary[]
      | undefined;

    if (!metrics || !Array.isArray(loans)) {
      res.status(400).json({
        error: 'Portfolio metrics and loans are required.',
      });
      return;
    }

    const pdf = await generatePortfolioReportPdf(metrics, loans);

    res.setHeader('Content-Type', 'application/pdf');

    res.setHeader(
      'Content-Disposition',
      'attachment; filename="FinLedger_Portfolio_Report.pdf"',
    );

    res.send(pdf);
  } catch (error) {
    console.error('Portfolio PDF error:', error);

    res.status(500).json({
      error: 'Failed to generate portfolio report.',
    });
  }
});

// PRODUCTION AND DEVELOPMENT FRONTEND
async function startServer() {
  const isProduction = process.env.NODE_ENV === 'production';

  if (isProduction) {
    const distDir = path.resolve(process.cwd(), 'dist');

    app.use(express.static(distDir));

    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: false,
      },
      appType: 'spa',
    });

    app.use(vite.middlewares);
  }

  // Handle unknown API endpoints.
  app.use('/api', (_req, res) => {
    res.status(404).json({
      error: 'API endpoint not found.',
    });
  });

  // General error handler.
  app.use(
    (
      error: Error,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction,
    ) => {
      console.error('Server error:', error);

      if (res.headersSent) {
        return;
      }

      res.status(500).json({
        error: 'Internal server error.',
      });
    },
  );

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`FinLedger server running on port ${PORT}`);
  });
}

startServer().catch((error) => {
  console.error('Failed to start FinLedger:', error);
  process.exit(1);
});
