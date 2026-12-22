import PDFDocument from 'pdfkit';
import type { CustomerLoanDetail, CustomerLoanSummary, DashboardMetrics, InstallmentRecord } from '../shared/types.ts';

function formatINR(amount: number): string {
  const isNeg = amount < 0;
  const abs = Math.abs(amount);
  const formatted = abs.toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return `${isNeg ? '-' : ''}Rs. ${formatted}`;
}

function pdfToBuffer(buildFn: (doc: PDFKit.PDFDocument) => void): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 36, bufferPages: true });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    buildFn(doc);
    doc.end();
  });
}

export function generateCustomerStatementPdf(detail: CustomerLoanDetail): Promise<Buffer> {
  return pdfToBuffer((doc) => {
    const { summary, installments } = detail;
    const generatedOn = new Date().toLocaleDateString('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });

    // Header band
    doc.rect(36, 36, 523, 58).fill('#0f172a');
    doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(16).text('FINLEDGER LOAN STATEMENT', 50, 48);
    doc
      .fillColor('#cbd5e1')
      .font('Helvetica')
      .fontSize(9)
      .text(`Account: ${summary.accountNumber}  |  Generated: ${generatedOn}`, 50, 70);

    // Customer & Loan Information Grid
    const infoTop = 108;
    doc.rect(36, infoTop, 523, 84).strokeColor('#cbd5e1').lineWidth(0.75).stroke();

    const leftX = 48;
    const midX = 225;
    const rightX = 395;

    doc.fillColor('#64748b').font('Helvetica').fontSize(8);
    doc.text('CUSTOMER NAME', leftX, infoTop + 10);
    doc.text('MOBILE NUMBER', leftX, infoTop + 46);
    doc.text('ORIGINAL PRINCIPAL', midX, infoTop + 10);
    doc.text('MONTHLY INSTALLMENT', midX, infoTop + 46);
    doc.text('LOAN START / TENURE', rightX, infoTop + 10);
    doc.text('OUTSTANDING BALANCE', rightX, infoTop + 46);

    doc.fillColor('#0f172a').font('Helvetica-Bold').fontSize(10);
    doc.text(summary.fullName, leftX, infoTop + 22, { width: 165 });
    doc.text(summary.mobileNumber || '-', leftX, infoTop + 58);
    doc.text(formatINR(summary.originalPrincipal), midX, infoTop + 22);
    doc.text(
      `${formatINR(summary.monthlyInstallment)} (${formatINR(summary.monthlyInterest)} + ${formatINR(summary.monthlyPrincipalDeduction)})`,
      midX,
      infoTop + 58,
      { width: 165, lineGap: 1 },
    );
    doc.text(`${summary.loanStartDate} (${summary.tenureMonths} mos)`, rightX, infoTop + 22);
    doc.fillColor('#047857').text(formatINR(summary.currentOutstandingPrincipal), rightX, infoTop + 58);

    // Schedule Table
    let y = infoTop + 102;
    const cols = [
      { label: '#', x: 38, w: 24, align: 'left' as const },
      { label: 'Due Date', x: 64, w: 58, align: 'left' as const },
      { label: 'Opening Bal', x: 124, w: 68, align: 'right' as const },
      { label: 'Interest', x: 194, w: 56, align: 'right' as const },
      { label: 'Principal', x: 252, w: 58, align: 'right' as const },
      { label: 'Installment', x: 312, w: 62, align: 'right' as const },
      { label: 'Status', x: 378, w: 54, align: 'center' as const },
      { label: 'Paid Date', x: 434, w: 56, align: 'left' as const },
      { label: 'Closing Bal', x: 492, w: 65, align: 'right' as const },
    ];

    const drawTableHeader = (topY: number) => {
      doc.rect(36, topY, 523, 20).fill('#f1f5f9');
      doc.fillColor('#0f172a').font('Helvetica-Bold').fontSize(7.5);
      for (const col of cols) {
        doc.text(col.label, col.x, topY + 6, { width: col.w, align: col.align });
      }
      return topY + 22;
    };

    y = drawTableHeader(y);

    for (let idx = 0; idx < installments.length; idx++) {
      const inst = installments[idx];
      if (y > 760) {
        doc.addPage();
        y = drawTableHeader(40);
      }

      if (idx % 2 === 1) {
        doc.rect(36, y - 2, 523, 16).fill('#f8fafc');
      }

      const statusText = inst.status === 'PAID' ? 'PAID' : inst.status === 'CLOSED' ? 'CLOSED' : 'NOT PAID';
      const statusColor = inst.status === 'PAID' ? '#047857' : inst.status === 'CLOSED' ? '#475569' : '#b45309';

      doc.fillColor('#0f172a').font('Helvetica').fontSize(7.5);
      doc.text(String(inst.serialNumber), cols[0].x, y + 2, { width: cols[0].w, align: cols[0].align });
      doc.text(inst.dueDate, cols[1].x, y + 2, { width: cols[1].w, align: cols[1].align });
      doc.text(formatINR(inst.openingPrincipal), cols[2].x, y + 2, { width: cols[2].w, align: cols[2].align });
      doc.text(formatINR(inst.interestAmount), cols[3].x, y + 2, { width: cols[3].w, align: cols[3].align });
      doc.text(formatINR(inst.principalDeduction), cols[4].x, y + 2, { width: cols[4].w, align: cols[4].align });
      doc.text(formatINR(inst.totalDue), cols[5].x, y + 2, { width: cols[5].w, align: cols[5].align });
      doc.fillColor(statusColor).font('Helvetica-Bold').text(statusText, cols[6].x, y + 2, {
        width: cols[6].w,
        align: cols[6].align,
      });
      doc.fillColor('#334155').font('Helvetica').text(inst.actualPaidDate || '-', cols[7].x, y + 2, {
        width: cols[7].w,
        align: cols[7].align,
      });
      doc.fillColor('#0f172a').font('Helvetica-Bold').text(formatINR(inst.closingPrincipal), cols[8].x, y + 2, {
        width: cols[8].w,
        align: cols[8].align,
      });

      y += 16;
    }

    // Final Summary Box
    if (y > 670) {
      doc.addPage();
      y = 48;
    } else {
      y += 14;
    }

    doc.rect(36, y, 523, 92).fill('#f8fafc').strokeColor('#cbd5e1').lineWidth(0.75).stroke();
    doc.fillColor('#0f172a').font('Helvetica-Bold').fontSize(10).text('STATEMENT SUMMARY', 48, y + 10);

    const rowsSummary = [
      ['Total Interest Collected:', formatINR(summary.totalInterestCollected), 'Total Outstanding Principal:', formatINR(summary.currentOutstandingPrincipal)],
      ['Total Principal Recovered:', formatINR(summary.totalPrincipalRecovered), 'Pending Installments:', `${summary.pendingInstallments} (${formatINR(summary.totalPendingAmount)})`],
      ['Total Money Received:', formatINR(summary.totalAmountReceived), 'Loan Status / Completion:', `${summary.loanStatus} (${summary.completionPercent}%)`],
    ];

    let sy = y + 30;
    for (const [l1, v1, l2, v2] of rowsSummary) {
      doc.fillColor('#475569').font('Helvetica').fontSize(8.5).text(l1, 48, sy);
      doc.fillColor('#0f172a').font('Helvetica-Bold').fontSize(8.5).text(v1, 180, sy, { width: 110, align: 'right' });
      doc.fillColor('#475569').font('Helvetica').fontSize(8.5).text(l2, 310, sy);
      doc.fillColor('#0f172a').font('Helvetica-Bold').fontSize(8.5).text(v2, 435, sy, { width: 112, align: 'right' });
      sy += 18;
    }
  });
}

export function generatePaymentReceiptPdf(detail: CustomerLoanDetail, inst: InstallmentRecord): Promise<Buffer> {
  return pdfToBuffer((doc) => {
    const { summary } = detail;
    const generatedOn = new Date().toLocaleDateString('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });

    doc.rect(36, 36, 523, 64).fill('#0f172a');
    doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(16).text('PAYMENT RECEIPT', 52, 50);
    doc
      .fillColor('#94a3b8')
      .font('Helvetica')
      .fontSize(9)
      .text(`Receipt No: ${inst.receiptNumber || `INST-${inst.serialNumber}`}  |  Issued: ${generatedOn}`, 52, 74);

    let y = 122;
    const lines: Array<[string, string]> = [
      ['Customer Name', summary.fullName],
      ['Account Number', summary.accountNumber],
      ['Mobile Number', summary.mobileNumber || '-'],
      ['Installment Serial No', `#${inst.serialNumber} of ${summary.tenureMonths}`],
      ['Scheduled Due Date', inst.dueDate],
      ['Actual Payment Date', inst.actualPaidDate || generatedOn],
      ['Opening Principal Balance', formatINR(inst.openingPrincipal)],
      ['Monthly Interest Paid', formatINR(inst.interestAmount)],
      ['Principal Reduction Applied', formatINR(inst.principalDeduction)],
      ['Total Amount Received', formatINR(inst.totalDue)],
      ['Closing Principal Balance', formatINR(inst.closingPrincipal)],
    ];

    doc.rect(36, y - 10, 523, lines.length * 26 + 20).strokeColor('#cbd5e1').lineWidth(0.75).stroke();

    for (const [label, val] of lines) {
      const isHighlight = label === 'Total Amount Received' || label === 'Closing Principal Balance';
      doc.fillColor('#475569').font('Helvetica').fontSize(10).text(label, 52, y);
      doc
        .fillColor(isHighlight ? '#047857' : '#0f172a')
        .font(isHighlight ? 'Helvetica-Bold' : 'Helvetica')
        .fontSize(10)
        .text(val, 260, y, { width: 280, align: 'right' });
      y += 26;
    }

    doc
      .fillColor('#64748b')
      .font('Helvetica')
      .fontSize(8.5)
      .text('This is a computer-generated payment receipt produced dynamically from verified ledger records.', 36, y + 28);
  });
}

export function generatePortfolioReportPdf(metrics: DashboardMetrics, loans: CustomerLoanSummary[]): Promise<Buffer> {
  return pdfToBuffer((doc) => {
    const generatedOn = new Date().toLocaleDateString('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });

    doc.rect(36, 36, 523, 56).fill('#0f172a');
    doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(16).text('PORTFOLIO FINANCIAL REPORT', 50, 48);
    doc.fillColor('#cbd5e1').font('Helvetica').fontSize(9).text(`Generated: ${generatedOn}`, 50, 70);

    let y = 108;
    const kpis = [
      ['Total Borrowers', String(metrics.totalBorrowers), 'Original Loan Portfolio', formatINR(metrics.totalOriginalLoanAmount)],
      ['Total Principal Recovered', formatINR(metrics.totalPrincipalRecovered), 'Total Outstanding Principal', formatINR(metrics.totalOutstandingPrincipal)],
      ['Total Interest Collected', formatINR(metrics.totalInterestCollected), 'Total Amount Collected', formatINR(metrics.totalAmountCollected)],
      ['Total Pending Payments', formatINR(metrics.totalPendingPayments), 'Overdue Installments', String(metrics.overdueInstallments)],
    ];

    doc.rect(36, y, 523, 96).fill('#f8fafc').strokeColor('#cbd5e1').lineWidth(0.75).stroke();
    let ky = y + 14;
    for (const [l1, v1, l2, v2] of kpis) {
      doc.fillColor('#475569').font('Helvetica').fontSize(8.5).text(l1, 48, ky);
      doc.fillColor('#0f172a').font('Helvetica-Bold').fontSize(8.5).text(v1, 175, ky, { width: 110, align: 'right' });
      doc.fillColor('#475569').font('Helvetica').fontSize(8.5).text(l2, 310, ky);
      doc.fillColor('#0f172a').font('Helvetica-Bold').fontSize(8.5).text(v2, 435, ky, { width: 110, align: 'right' });
      ky += 20;
    }

    y += 112;
    const cols = [
      { label: 'Customer', x: 38, w: 120, align: 'left' as const },
      { label: 'Principal', x: 160, w: 72, align: 'right' as const },
      { label: 'EMI', x: 234, w: 62, align: 'right' as const },
      { label: 'Paid', x: 298, w: 40, align: 'center' as const },
      { label: 'Interest Coll.', x: 340, w: 70, align: 'right' as const },
      { label: 'Princ. Recov.', x: 412, w: 70, align: 'right' as const },
      { label: 'Outstanding', x: 484, w: 73, align: 'right' as const },
    ];

    const drawHeader = (topY: number) => {
      doc.rect(36, topY, 523, 20).fill('#f1f5f9');
      doc.fillColor('#0f172a').font('Helvetica-Bold').fontSize(7.5);
      for (const col of cols) {
        doc.text(col.label, col.x, topY + 6, { width: col.w, align: col.align });
      }
      return topY + 22;
    };

    y = drawHeader(y);
    for (let i = 0; i < loans.length; i++) {
      const l = loans[i];
      if (y > 760) {
        doc.addPage();
        y = drawHeader(40);
      }
      if (i % 2 === 1) {
        doc.rect(36, y - 2, 523, 16).fill('#f8fafc');
      }
      doc.fillColor('#0f172a').font('Helvetica').fontSize(7.5);
      doc.text(l.fullName, cols[0].x, y + 2, { width: cols[0].w, ellipsis: true });
      doc.text(formatINR(l.originalPrincipal), cols[1].x, y + 2, { width: cols[1].w, align: 'right' });
      doc.text(formatINR(l.monthlyInstallment), cols[2].x, y + 2, { width: cols[2].w, align: 'right' });
      doc.text(`${l.paidInstallments}/${l.tenureMonths}`, cols[3].x, y + 2, { width: cols[3].w, align: 'center' });
      doc.text(formatINR(l.totalInterestCollected), cols[4].x, y + 2, { width: cols[4].w, align: 'right' });
      doc.text(formatINR(l.totalPrincipalRecovered), cols[5].x, y + 2, { width: cols[5].w, align: 'right' });
      doc.font('Helvetica-Bold').text(formatINR(l.currentOutstandingPrincipal), cols[6].x, y + 2, {
        width: cols[6].w,
        align: 'right',
      });
      y += 16;
    }
  });
}
