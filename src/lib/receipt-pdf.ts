/**
 * Receipt PDF, generated entirely on the device (works in Airplane Mode).
 * jsPDF and qrcode are imported lazily so they are not in the main bundle (keeps first load small).
 * The QR code points to /verify, which checks the receipt against the server when the checker is online.
 */
import { formatFCFA } from '@/core/money';
import type { Payment } from '@/core/types';

export interface ReceiptContext {
  payment: Payment;
  studentName: string;
  className: string;
  schoolName: string;
}

export async function buildReceiptPdf({ payment: p, studentName, className, schoolName }: ReceiptContext): Promise<Blob> {
  const [{ jsPDF }, qrMod] = await Promise.all([import('jspdf'), import('qrcode')]);
  // qrcode is CommonJS: depending on the bundler, toDataURL is a named export or on `default`.
  const QR = (qrMod as unknown as { toDataURL?: typeof qrMod.toDataURL; default?: typeof qrMod }).toDataURL
    ? qrMod
    : (qrMod as unknown as { default: typeof qrMod }).default;
  const W = 105; // A6 portrait: easy to print on any printer, fine on thermal rolls too
  const doc = new jsPDF({ unit: 'mm', format: [W, 148] });
  const green: [number, number, number] = [11, 93, 59];
  const gold: [number, number, number] = [201, 162, 39];

  // Header band
  doc.setFillColor(...green).rect(0, 0, W, 24, 'F');
  doc.setTextColor(255, 255, 255).setFont('helvetica', 'bold').setFontSize(13);
  doc.text(schoolName.toUpperCase(), W / 2, 11, { align: 'center', maxWidth: W - 10 });
  doc.setFontSize(9).setFont('helvetica', 'normal');
  doc.text('OFFICIAL FEE RECEIPT', W / 2, 18, { align: 'center' });
  doc.setFillColor(...gold).rect(0, 24, W, 1.5, 'F');

  // Receipt number + date
  doc.setTextColor(0, 0, 0).setFont('helvetica', 'bold').setFontSize(12);
  doc.text(p.receipt_no, 8, 36);
  doc.setFont('helvetica', 'normal').setFontSize(8.5).setTextColor(70, 70, 70);
  doc.text(new Date(p.created_at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }), W - 8, 36, { align: 'right' });

  // Detail rows
  const rows: [string, string][] = [
    ['Student', studentName],
    ['Class', className],
    ['Term', `${p.term}, ${p.academic_year}`],
    ['Method', p.method + (p.reference ? ` (Ref: ${p.reference})` : '')],
  ];
  let y = 46;
  doc.setFontSize(9);
  for (const [k, v] of rows) {
    doc.setTextColor(110, 110, 110).setFont('helvetica', 'normal').text(k, 8, y);
    doc.setTextColor(0, 0, 0).setFont('helvetica', 'bold').text(v, 30, y, { maxWidth: W - 38 });
    y += 8;
  }

  // Amount box
  y += 2;
  doc.setDrawColor(...gold).setLineWidth(0.6).roundedRect(8, y, W - 16, 22, 2, 2, 'S');
  doc.setTextColor(110, 110, 110).setFont('helvetica', 'normal').setFontSize(8.5).text('AMOUNT PAID', W / 2, y + 7, { align: 'center' });
  doc.setTextColor(...green).setFont('helvetica', 'bold').setFontSize(18).text(formatFCFA(p.amount), W / 2, y + 17, { align: 'center' });
  y += 30;

  doc.setTextColor(0, 0, 0).setFontSize(9).setFont('helvetica', 'normal');
  doc.text('Balance remaining', 8, y);
  doc.setFont('helvetica', 'bold').text(formatFCFA(Math.max(0, p.balance_after)), W - 8, y, { align: 'right' });
  y += 7;
  doc.setFont('helvetica', 'normal').setTextColor(110, 110, 110).setFontSize(8);
  doc.text(`Received by: ${p.bursar_name}`, 8, y);

  // QR: scan to verify against the school's records
  const base = (process.env.NEXT_PUBLIC_APP_URL || (typeof location !== 'undefined' ? location.origin : '')).replace(/\/$/, '');
  const url = `${base}/verify?s=${encodeURIComponent(p.school_id)}&r=${encodeURIComponent(p.receipt_no)}`;
  const qr = await QR.toDataURL(url, { margin: 0, width: 220, errorCorrectionLevel: 'M' });
  doc.addImage(qr, 'PNG', W - 8 - 26, 112, 26, 26);
  doc.setFontSize(7).setTextColor(110, 110, 110);
  doc.text('Scan to verify this receipt', 8, 128);
  doc.text('Fees once paid are non-refundable unless authorised by the school.', 8, 133, { maxWidth: 60 });

  return doc.output('blob');
}

/** Opens the PDF for viewing/printing/sharing. Prefers the native share sheet on phones. */
export async function deliverPdf(blob: Blob, filename: string): Promise<void> {
  const file = new File([blob], filename, { type: 'application/pdf' });
  const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean };
  if (nav.canShare?.({ files: [file] })) {
    try {
      await nav.share({ files: [file], title: filename });
      return;
    } catch {
      /* user cancelled or share failed: fall through to opening it */
    }
  }
  const url = URL.createObjectURL(blob);
  const w = window.open(url, '_blank');
  if (!w) {
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
  }
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
