"use client";

import { useEffect, useState } from "react";
import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";
import { useLockBody } from "@/lib/useLockBody";
import { createClient } from "@/lib/supabase/client";
import { InvoiceSettingsData, DEFAULT_SETTINGS as DEFAULT_INVOICE_SETTINGS } from "@/lib/invoiceSettings";
import { formatDate } from "@/lib/date-utils";
import { formatYmdLocal, addDaysYmd } from "@/lib/businessDates";

interface InvoiceItem {
  id?: string;
  name: string;
  category?: string;
  quantity: number;
  unit_price: number;
  total_price: number;
  sessions?: number | null;
  validity_days?: number | null;
  billing_plan_item_id?: string | null;
}

interface PlanLite {
  invoice_item_id: string;
  valid_from?: string | null;
  valid_until?: string | null;
  sessions_total?: number | null;
}

interface InvoiceData {
  id: string;
  invoice_number: string;
  customer_name: string;
  customer_email?: string | null;
  customer_phone?: string | null;
  subtotal: number;
  discount_type?: string | null;
  discount_value?: number;
  discount_amount: number;
  grand_total: number;
  payment_status: string;
  payment_method?: string | null;
  amount_paid: number;
  transaction_reference?: string | null;
  notes?: string | null;
  created_at: string;
  invoice_items?: InvoiceItem[];
}

interface Props {
  invoice: InvoiceData;
  onClose: () => void;
}

function fmt(n: number) {
  return "₹" + (n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

// jsPDF's built-in fonts have no ₹ glyph — use Rs. in the PDF only.
function rs(n: number) {
  return "Rs. " + (n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function fmtPhoneDisplay(phone?: string | null): string {
  if (!phone) return "";
  const digits = phone.replace(/\D/g, "");
  if (digits.length === 10) return `+91${digits}`;
  return phone;
}

function fmtRate(r: number): string {
  return Number.isInteger(r) ? String(r) : String(Math.round(r * 100) / 100);
}

function amountInWords(num: number): string {
  const ones = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"];
  const tens = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];
  const two = (n: number) => (n < 20 ? ones[n] : tens[Math.floor(n / 10)] + (n % 10 ? " " + ones[n % 10] : ""));
  const three = (n: number) => {
    const h = Math.floor(n / 100);
    const r = n % 100;
    return (h ? ones[h] + " Hundred" + (r ? " " : "") : "") + (r ? two(r) : "");
  };
  let n = Math.round(Math.abs(num));
  if (n === 0) return "Zero";
  let out = "";
  const crore = Math.floor(n / 10000000); n %= 10000000;
  const lakh = Math.floor(n / 100000); n %= 100000;
  const thousand = Math.floor(n / 1000); n %= 1000;
  if (crore) out += two(crore) + " Crore ";
  if (lakh) out += two(lakh) + " Lakh ";
  if (thousand) out += two(thousand) + " Thousand ";
  if (n) out += three(n);
  return out.trim();
}

export default function InvoicePrintModal({ invoice, onClose }: Props) {
  const [settings, setSettings] = useState<InvoiceSettingsData>(DEFAULT_INVOICE_SETTINGS);
  const [loadingSettings, setLoadingSettings] = useState(true);
  const [downloading, setDownloading] = useState(false);
  const [bizProfile, setBizProfile] = useState<any>(null);
  const [fetchedItems, setFetchedItems] = useState<InvoiceItem[] | null>(null);
  const [planByItemId, setPlanByItemId] = useState<Record<string, PlanLite>>({});
  useLockBody(true);

  useEffect(() => {
    async function loadSettings() {
      try {
        const res = await fetch("/api/admin/settings/invoice");
        const data = await res.json();
        if (data && data.settings) {
          setSettings(data.settings);
        }
      } catch (err) {
        console.error("Failed to load invoice settings for print:", err);
      } finally {
        setLoadingSettings(false);
      }
    }
    loadSettings();
  }, []);

  // Enrichment: business profile (From block/logo) + invoice items with plan
  // periods. The invoices list passes invoices without items embedded, which
  // previously produced blank item tables in both preview and PDF.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [bizRes, supabase] = await Promise.all([
          fetch("/api/admin/settings/business-profile").then((r) => (r.ok ? r.json() : null)).catch(() => null),
          Promise.resolve(createClient()),
        ]);
        if (!cancelled && bizRes?.profile) setBizProfile(bizRes.profile);

        const { data: items } = await supabase
          .from("invoice_items")
          .select("id,name,category,quantity,unit_price,total_price,sessions,validity_days,billing_plan_item_id")
          .eq("invoice_id", invoice.id);
        if (cancelled || !items?.length) return;
        setFetchedItems(items as InvoiceItem[]);

        const itemIds = items.map((i: any) => i.id).filter(Boolean);
        if (itemIds.length) {
          const { data: plans } = await supabase
            .from("member_purchased_plans")
            .select("invoice_item_id,valid_from,valid_until,sessions_total")
            .in("invoice_item_id", itemIds);
          if (!cancelled && plans) {
            const map: Record<string, PlanLite> = {};
            plans.forEach((p: any) => {
              map[p.invoice_item_id] = p;
            });
            setPlanByItemId(map);
          }
        }
      } catch (err) {
        console.error("Failed to load invoice enrichment:", err);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [invoice.id]);

  const items: InvoiceItem[] = fetchedItems && fetchedItems.length ? fetchedItems : invoice.invoice_items || [];

  const gstRate = settings.issue_tax_invoices ? (settings.gst_rate ?? 18) : 0;
  const inclusive = settings.tax_pricing_mode === "inclusive";
  const discount = invoice.discount_amount || 0;

  // Tax math (mirrors the reference invoice: prices tax-inclusive by default)
  let taxableTotal = Math.max(0, invoice.subtotal - discount);
  let cgstAmt = 0;
  let sgstAmt = 0;
  let grandDisplay = invoice.grand_total;
  if (settings.issue_tax_invoices) {
    if (inclusive) {
      taxableTotal = invoice.grand_total / (1 + gstRate / 100);
      const tax = invoice.grand_total - taxableTotal;
      cgstAmt = Math.round((tax / 2) * 100) / 100;
      sgstAmt = Math.round((tax - cgstAmt) * 100) / 100;
    } else {
      const tax = (taxableTotal * gstRate) / 100;
      cgstAmt = Math.round((tax / 2) * 100) / 100;
      sgstAmt = Math.round((tax - cgstAmt) * 100) / 100;
      grandDisplay = taxableTotal + cgstAmt + sgstAmt;
    }
  }
  const totalTax = cgstAmt + sgstAmt;
  const cgstRate = gstRate / 2;

  function lineTaxable(totalPrice: number): number {
    if (!settings.issue_tax_invoices) return totalPrice;
    return inclusive ? totalPrice / (1 + gstRate / 100) : totalPrice;
  }
  function lineTotal(item: InvoiceItem): number {
    if (!settings.issue_tax_invoices || inclusive) return item.total_price;
    return item.total_price * (1 + gstRate / 100);
  }
  function hsnFor(item: InvoiceItem): string {
    if (item.category === "Products") return "—";
    return "999723";
  }
  function descriptionFor(item: InvoiceItem): string {
    const plan = item.id ? planByItemId[item.id] : undefined;
    const sessions = item.sessions ?? plan?.sessions_total ?? null;
    let validity: number | null = item.validity_days ?? null;
    if (!validity && plan?.valid_from && plan?.valid_until) {
      validity = Math.round(
        (new Date(plan.valid_until + "T00:00:00").getTime() - new Date(plan.valid_from + "T00:00:00").getTime()) / 86400000
      );
    }
    let period = "";
    if (plan?.valid_from && plan?.valid_until) {
      period = `${formatDate(plan.valid_from)} - ${formatDate(plan.valid_until)}`;
    } else if (validity) {
      const from = formatYmdLocal(new Date(invoice.created_at));
      period = `${formatDate(from)} - ${formatDate(addDaysYmd(from, validity))}`;
    }
    let desc = item.name;
    if (sessions) desc += ` - ${sessions} sessions`;
    if (validity) desc += ` • ${validity} days`;
    if (period) desc += ` (${period})`;
    return desc;
  }

  const fromName = bizProfile?.legal_trade_name || bizProfile?.business_name || settings.legal_business_name || "CORHAUS GYM & FITNESS";
  const fromGstin = bizProfile?.gstin || settings.gstin;
  const fromPan = bizProfile?.pan || settings.pan;
  const logoUrl: string | undefined = bizProfile?.logo_url || undefined;
  const fromAddrParts = [
    bizProfile?.address_line_1,
    bizProfile?.address_line_2,
    [bizProfile?.city, bizProfile?.state, bizProfile?.pin_code].filter(Boolean).join(", "),
  ].filter(Boolean) as string[];
  const statusLower = (invoice.payment_status || "").toLowerCase();
  const isPaid = statusLower === "paid" || statusLower === "completed";
  const isPartial = statusLower === "partial";
  const balanceDue = Math.max(0, grandDisplay - (invoice.amount_paid || 0));

  async function loadLogoDataUrl(): Promise<string | null> {
    if (!logoUrl) return null;
    try {
      const blob = await (await fetch(logoUrl)).blob();
      return await new Promise<string | null>((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : null);
        reader.onerror = () => resolve(null);
        reader.readAsDataURL(blob);
      });
    } catch {
      return null;
    }
  }

  async function handleDownload() {
    setDownloading(true);
    try {
      const doc = new jsPDF();
      const pageW = doc.internal.pageSize.getWidth();
      const pageH = doc.internal.pageSize.getHeight();
      const margin = 14;
      const contentW = pageW - margin * 2;

      // Logo (top-left, like the reference)
      const logoData = await loadLogoDataUrl();
      if (logoData) {
        try {
          doc.addImage(logoData, "PNG", margin, 10, 26, 26);
        } catch {}
      }

      // Title block (centered)
      doc.setFont("helvetica", "bold");
      doc.setFontSize(17);
      doc.setTextColor(20, 20, 20);
      doc.text("TAX INVOICE", pageW / 2, logoData ? 18 : 16, { align: "center" });
      doc.setFont("helvetica", "normal");
      doc.setFontSize(10);
      doc.setTextColor(90, 90, 90);
      doc.text(`Invoice No: ${invoice.invoice_number}`, pageW / 2, logoData ? 24 : 22, { align: "center" });
      doc.text(`Date: ${formatDate(invoice.created_at)}`, pageW / 2, logoData ? 29 : 27, { align: "center" });
      doc.setTextColor(0);

      let y = Math.max(logoData ? 40 : 34, 38);

      // From / Bill To columns with rules
      const colW = contentW / 2 - 4;
      const drawSide = (x: number, heading: string, lines: Array<{ text: string; bold?: boolean }>) => {
        doc.setFont("helvetica", "bold");
        doc.setFontSize(10);
        doc.setTextColor(20, 20, 20);
        doc.text(heading, x, y);
        doc.setDrawColor(180, 180, 180);
        doc.line(x, y + 1.5, x + colW, y + 1.5);
        let ly = y + 7;
        doc.setTextColor(40, 40, 40);
        for (const ln of lines) {
          doc.setFont("helvetica", ln.bold ? "bold" : "normal");
          doc.setFontSize(9);
          const wrapped = doc.splitTextToSize(ln.text, colW);
          doc.text(wrapped, x, ly);
          ly += wrapped.length * 4.2;
        }
        return ly;
      };

      const fromLines: Array<{ text: string; bold?: boolean }> = [
        { text: fromName, bold: true },
        ...fromAddrParts.map((a) => ({ text: a })),
        ...(bizProfile?.phone ? [{ text: `Phone: ${fmtPhoneDisplay(bizProfile.phone)}` }] : []),
        ...(bizProfile?.email ? [{ text: `Email: ${bizProfile.email}` }] : []),
        ...(settings.issue_tax_invoices && fromGstin ? [{ text: `GSTIN: ${fromGstin}`, bold: true }] : []),
        ...(settings.issue_tax_invoices && fromPan ? [{ text: `PAN: ${fromPan}` }] : []),
      ];
      const billLines: Array<{ text: string; bold?: boolean }> = [
        { text: invoice.customer_name, bold: true },
        ...(invoice.customer_phone ? [{ text: `Phone: ${fmtPhoneDisplay(invoice.customer_phone)}` }] : []),
        ...(invoice.customer_email ? [{ text: `Email: ${invoice.customer_email}` }] : []),
      ];

      const yAfterFrom = drawSide(margin, "From", fromLines);
      const savedY = y;
      y = yAfterFrom;
      y = savedY;
      const yAfterBill = drawSide(margin + colW + 8, "Bill To", billLines);
      y = Math.max(yAfterFrom, yAfterBill) + 6;

      // Line items
      autoTable(doc, {
        startY: y,
        head: [["#", "Description", "HSN/SAC", "Rate", "Taxable", "GST", "Total"]],
        body: items.map((item, idx) => [
          String(idx + 1),
          descriptionFor(item),
          hsnFor(item),
          rs(item.unit_price),
          rs(lineTaxable(item.total_price)),
          settings.issue_tax_invoices ? `${fmtRate(gstRate)}%` : "—",
          rs(lineTotal(item)),
        ]),
        styles: { fontSize: 8.5 },
        headStyles: { fillColor: [243, 243, 243], textColor: [60, 60, 60], fontStyle: "bold" },
        columnStyles: {
          0: { halign: "center", cellWidth: 10 },
          2: { halign: "center" },
          3: { halign: "right" },
          4: { halign: "right" },
          5: { halign: "center" },
          6: { halign: "right", fontStyle: "bold" },
        },
      });

      let fy = (doc as any).lastAutoTable.finalY + 6;
      if (fy > pageH - 70) {
        doc.addPage();
        fy = 16;
      }

      // Tax breakdown box (left) + totals box (right), like the reference
      const taxBoxW = contentW * 0.46;
      const totBoxX = margin + contentW * 0.54;
      const totBoxW = contentW * 0.46;

      const taxLines: Array<[string, string]> = settings.issue_tax_invoices
        ? [
            [`CGST @ ${fmtRate(cgstRate)}%`, rs(cgstAmt)],
            [`SGST @ ${fmtRate(cgstRate)}%`, rs(sgstAmt)],
          ]
        : [["GST", "Not applicable"]];
      const taxBoxH = 12 + taxLines.length * 5 + 7;
      doc.setFillColor(255, 248, 224);
      doc.rect(margin, fy, taxBoxW, taxBoxH, "F");
      doc.setFont("helvetica", "bold");
      doc.setFontSize(10);
      doc.setTextColor(217, 119, 6);
      doc.text("Tax Breakdown", margin + 4, fy + 6);
      doc.setTextColor(40, 40, 40);
      doc.setFontSize(9);
      let ty = fy + 12;
      for (const [label, val] of taxLines) {
        doc.setFont("helvetica", "normal");
        doc.text(label, margin + 4, ty);
        doc.text(val, margin + taxBoxW - 4, ty, { align: "right" });
        ty += 5;
      }
      doc.setDrawColor(217, 119, 6);
      doc.line(margin + 4, ty - 3.5, margin + taxBoxW - 4, ty - 3.5);
      doc.setFont("helvetica", "bold");
      doc.text("Total Tax", margin + 4, ty + 1);
      doc.text(rs(totalTax), margin + taxBoxW - 4, ty + 1, { align: "right" });
      doc.setTextColor(0);

      const totLines: Array<[string, string, boolean]> = [];
      totLines.push(["Subtotal:", rs(invoice.subtotal), false]);
      if (discount > 0) totLines.push(["Discount:", `- ${rs(discount)}`, false]);
      if (settings.issue_tax_invoices) {
        totLines.push(["Taxable Amount:", rs(taxableTotal), false]);
        totLines.push(["Total Tax:", rs(totalTax), false]);
      }
      totLines.push(["Grand Total:", rs(grandDisplay), true]);
      if ((invoice.amount_paid || 0) > 0) totLines.push(["Amount Paid:", rs(invoice.amount_paid), false]);

      const totBoxH = 6 + totLines.length * 5 + 4;
      doc.setDrawColor(200, 200, 200);
      doc.setFillColor(255, 255, 255);
      doc.rect(totBoxX, fy, totBoxW, totBoxH, "FD");
      let uy = fy + 6;
      for (const [label, val, bold] of totLines) {
        doc.setFont("helvetica", bold ? "bold" : "normal");
        doc.setFontSize(bold ? 11 : 9);
        if (label === "Amount Paid:") doc.setTextColor(22, 163, 74);
        else doc.setTextColor(40, 40, 40);
        doc.text(label, totBoxX + 4, uy);
        doc.text(val, totBoxX + totBoxW - 4, uy, { align: "right" });
        uy += 5;
      }
      doc.setTextColor(0);
      fy += Math.max(taxBoxH, totBoxH) + 4;

      // Amount in words
      doc.setFont("helvetica", "italic");
      doc.setFontSize(9);
      doc.setTextColor(90, 90, 90);
      const words = `Amount in words: Rupees ${amountInWords(grandDisplay)} Only`;
      doc.text(doc.splitTextToSize(words, contentW), margin, fy);
      doc.setTextColor(0);
      fy += 10;

      // Payment status banner
      const bannerH = 13;
      if (fy > pageH - 60) {
        doc.addPage();
        fy = 16;
      }
      if (isPaid) {
        doc.setFillColor(232, 245, 233);
        doc.rect(margin, fy, contentW, bannerH, "F");
        doc.setFont("helvetica", "bold");
        doc.setFontSize(10);
        doc.setTextColor(22, 101, 52);
        doc.text("PAID", margin + 4, fy + 5.5);
        doc.setFont("helvetica", "normal");
        doc.setFontSize(9);
        doc.setTextColor(40, 40, 40);
        if (invoice.payment_method) doc.text(`Method: ${invoice.payment_method}`, margin + 4, fy + 10.5);
        doc.text(`Date: ${formatDate(invoice.created_at)}`, pageW - margin - 4, fy + 10.5, { align: "right" });
      } else if (isPartial) {
        doc.setFillColor(255, 243, 224);
        doc.rect(margin, fy, contentW, bannerH, "F");
        doc.setFont("helvetica", "bold");
        doc.setFontSize(10);
        doc.setTextColor(146, 64, 14);
        doc.text("PARTIALLY PAID", margin + 4, fy + 5.5);
        doc.setFont("helvetica", "normal");
        doc.setFontSize(9);
        doc.setTextColor(40, 40, 40);
        doc.text(`Amount Paid: ${rs(invoice.amount_paid)}`, margin + 4, fy + 10.5);
        doc.text(`Balance Due: ${rs(balanceDue)}`, pageW - margin - 4, fy + 10.5, { align: "right" });
      } else {
        doc.setFillColor(253, 232, 232);
        doc.rect(margin, fy, contentW, bannerH, "F");
        doc.setFont("helvetica", "bold");
        doc.setFontSize(10);
        doc.setTextColor(153, 27, 27);
        doc.text("PAYMENT DUE", margin + 4, fy + 5.5);
        doc.setFont("helvetica", "normal");
        doc.setFontSize(9);
        doc.setTextColor(40, 40, 40);
        doc.text(`Amount Due: ${rs(grandDisplay)}`, margin + 4, fy + 10.5);
        doc.text(`Date: ${formatDate(invoice.created_at)}`, pageW - margin - 4, fy + 10.5, { align: "right" });
      }
      doc.setTextColor(0);
      fy += bannerH + 5;

      // Rules & regulations box
      const rulesText = settings.terms_and_conditions || "Terms apply.";
      const rulesLines = doc.splitTextToSize(rulesText, contentW - 8);
      const rulesH = 10 + rulesLines.length * 4.2 + 4;
      if (fy + rulesH > pageH - 16) {
        doc.addPage();
        fy = 16;
      }
      doc.setDrawColor(200, 200, 200);
      doc.rect(margin, fy, contentW, rulesH, "S");
      doc.setFont("helvetica", "bold");
      doc.setFontSize(9.5);
      doc.text("Rules & Regulations", margin + 4, fy + 6);
      doc.setFont("helvetica", "normal");
      doc.setFontSize(9);
      doc.setTextColor(60, 60, 60);
      doc.text(rulesLines, margin + 4, fy + 11);
      doc.setTextColor(120, 120, 120);
      doc.setFont("helvetica", "italic");
      doc.setFontSize(8);
      doc.text("This is a computer generated tax invoice and does not require a physical signature.", pageW / 2, pageH - 12, { align: "center" });
      doc.setTextColor(0);

      const safeName = invoice.invoice_number.replace(/[^A-Za-z0-9-_]+/g, "_");
      doc.save(`Invoice-${safeName}.pdf`);
    } finally {
      setDownloading(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex overflow-y-auto p-3 sm:p-4 bg-black/70 backdrop-blur-sm">
      <style jsx global>{`
        @media print {
          body * {
            visibility: hidden;
          }
          #printable-invoice-area, #printable-invoice-area * {
            visibility: visible;
          }
          #printable-invoice-area {
            position: absolute;
            left: 0;
            top: 0;
            width: 100%;
            padding: 20px;
            background: white !important;
            color: black !important;
          }
          .no-print {
            display: none !important;
          }
        }
      `}</style>

      <div className="m-auto bg-surface border border-line rounded-2xl w-full max-w-3xl overflow-hidden shadow-2xl max-h-[92dvh] flex flex-col">
        {/* Modal Toolbar (hidden in print) */}
        <div className="no-print flex flex-shrink-0 items-center justify-between gap-2 px-4 sm:px-6 py-3 sm:py-4 border-b border-line bg-surface-2/40">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <span className="w-2.5 h-2.5 rounded-full bg-green-500 shrink-0" />
            <h3 className="text-[13px] sm:text-sm font-bold text-fg truncate">Tax Invoice Preview &amp; Download</h3>
          </div>
          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            <button
              onClick={handleDownload}
              disabled={downloading}
              className="px-3 sm:px-4 py-2 rounded-xl bg-accent text-white text-[11px] sm:text-xs font-bold shadow-md hover:opacity-90 transition-all flex items-center gap-1.5 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
              </svg>
              {downloading ? "Preparing…" : "Download PDF"}
            </button>
            <button
              onClick={onClose}
              className="p-2 rounded-xl border border-line text-fg-4 hover:bg-surface-2 transition-all shrink-0"
            >
              ✕
            </button>
          </div>
        </div>

        {/* Printable Area — mirrors the reference tax-invoice layout */}
        <div id="printable-invoice-area" className="p-8 bg-white text-gray-900 space-y-5 overflow-y-auto min-h-0">
          {/* Header: logo left, title centered */}
          <div className="flex items-start justify-between gap-4">
            <div className="w-24 shrink-0">
              {logoUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={logoUrl} alt="" className="w-24 h-24 object-contain" />
              ) : null}
            </div>
            <div className="flex-1 text-center">
              <h1 className="text-2xl font-black tracking-tight text-gray-900">TAX INVOICE</h1>
              <p className="text-sm text-gray-500 mt-0.5">Invoice No: <span className="font-semibold text-gray-800">{invoice.invoice_number}</span></p>
              <p className="text-sm text-gray-500">Date: <span className="font-semibold text-gray-800">{formatDate(invoice.created_at)}</span></p>
            </div>
            <div className="w-24 shrink-0" />
          </div>

          {/* From / Bill To */}
          <div className="grid grid-cols-2 gap-8 text-xs">
            <div>
              <p className="font-bold text-gray-900 border-b border-gray-300 pb-1 mb-2">From</p>
              <p className="font-bold text-gray-900">{fromName}</p>
              {fromAddrParts.map((line, i) => (
                <p key={i} className="text-gray-600 mt-0.5">{line}</p>
              ))}
              {bizProfile?.phone ? <p className="text-gray-600 mt-0.5">Phone: {fmtPhoneDisplay(bizProfile.phone)}</p> : null}
              {bizProfile?.email ? <p className="text-gray-600 mt-0.5">Email: {bizProfile.email}</p> : null}
              {settings.issue_tax_invoices && fromGstin ? <p className="text-gray-700 mt-0.5">GSTIN: <span className="font-bold text-gray-900">{fromGstin}</span></p> : null}
              {settings.issue_tax_invoices && fromPan ? <p className="text-gray-600 mt-0.5">PAN: {fromPan}</p> : null}
            </div>
            <div>
              <p className="font-bold text-gray-900 border-b border-gray-300 pb-1 mb-2">Bill To</p>
              <p className="font-bold text-gray-900">{invoice.customer_name}</p>
              {invoice.customer_phone ? <p className="text-gray-600 mt-0.5">Phone: {fmtPhoneDisplay(invoice.customer_phone)}</p> : null}
              {invoice.customer_email ? <p className="text-gray-600 mt-0.5">Email: {invoice.customer_email}</p> : null}
            </div>
          </div>

          {/* Line items */}
          <div className="border border-gray-200 rounded-lg overflow-hidden">
            <table className="w-full text-left text-xs">
              <thead className="bg-gray-100 border-b border-gray-200 font-bold text-gray-700 uppercase tracking-wider text-[10px]">
                <tr>
                  <th className="px-3 py-2.5 w-8">#</th>
                  <th className="px-3 py-2.5">Description</th>
                  <th className="px-3 py-2.5 text-center">HSN/SAC</th>
                  <th className="px-3 py-2.5 text-right">Rate</th>
                  <th className="px-3 py-2.5 text-right">Taxable</th>
                  <th className="px-3 py-2.5 text-center">GST</th>
                  <th className="px-3 py-2.5 text-right">Total</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-200 text-gray-800">
                {items.map((item, idx) => (
                  <tr key={item.id || idx}>
                    <td className="px-3 py-2.5 text-center text-gray-500">{idx + 1}</td>
                    <td className="px-3 py-2.5 font-semibold text-gray-900">{descriptionFor(item)}</td>
                    <td className="px-3 py-2.5 text-center font-mono">{hsnFor(item)}</td>
                    <td className="px-3 py-2.5 text-right font-mono">{fmt(item.unit_price)}</td>
                    <td className="px-3 py-2.5 text-right font-mono">{fmt(lineTaxable(item.total_price))}</td>
                    <td className="px-3 py-2.5 text-center font-mono">{settings.issue_tax_invoices ? `${fmtRate(gstRate)}%` : "—"}</td>
                    <td className="px-3 py-2.5 text-right font-mono font-bold">{fmt(lineTotal(item))}</td>
                  </tr>
                ))}
                {items.length === 0 && (
                  <tr>
                    <td colSpan={7} className="px-3 py-4 text-center text-gray-400">No items on this invoice</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {/* Tax breakdown + totals */}
          <div className="grid grid-cols-2 gap-4 text-xs">
            <div className="rounded-lg bg-amber-50 border border-amber-100 p-3">
              <p className="font-bold text-amber-600 mb-2">Tax Breakdown</p>
              {settings.issue_tax_invoices ? (
                <>
                  <div className="flex justify-between text-gray-700 py-0.5">
                    <span>CGST @ {fmtRate(cgstRate)}%</span>
                    <span className="font-mono">{fmt(cgstAmt)}</span>
                  </div>
                  <div className="flex justify-between text-gray-700 py-0.5">
                    <span>SGST @ {fmtRate(cgstRate)}%</span>
                    <span className="font-mono">{fmt(sgstAmt)}</span>
                  </div>
                  <div className="flex justify-between font-bold text-gray-900 border-t border-amber-200 mt-1.5 pt-1.5">
                    <span>Total Tax</span>
                    <span className="font-mono">{fmt(totalTax)}</span>
                  </div>
                </>
              ) : (
                <p className="text-gray-600">GST not applicable</p>
              )}
            </div>

            <div className="rounded-lg border border-gray-200 p-3 space-y-1.5">
              <div className="flex justify-between text-gray-600">
                <span>Subtotal:</span>
                <span className="font-mono font-semibold text-gray-900">{fmt(invoice.subtotal)}</span>
              </div>
              {discount > 0 && (
                <div className="flex justify-between text-green-700">
                  <span>Discount:</span>
                  <span className="font-mono">− {fmt(discount)}</span>
                </div>
              )}
              {settings.issue_tax_invoices && (
                <>
                  <div className="flex justify-between text-gray-600">
                    <span>Taxable Amount:</span>
                    <span className="font-mono font-semibold text-gray-900">{fmt(taxableTotal)}</span>
                  </div>
                  <div className="flex justify-between text-gray-600">
                    <span>Total Tax:</span>
                    <span className="font-mono font-semibold text-gray-900">{fmt(totalTax)}</span>
                  </div>
                </>
              )}
              <div className="flex justify-between font-bold text-sm text-gray-900 border-t border-gray-200 pt-1.5">
                <span>Grand Total:</span>
                <span className="font-mono">{fmt(grandDisplay)}</span>
              </div>
              {(invoice.amount_paid || 0) > 0 && (
                <div className="flex justify-between text-green-700 font-semibold">
                  <span>Amount Paid:</span>
                  <span className="font-mono">{fmt(invoice.amount_paid)}</span>
                </div>
              )}
            </div>
          </div>

          {/* Amount in words */}
          <p className="text-xs italic text-gray-500 bg-gray-50 rounded-lg px-3 py-2">
            Amount in words: Rupees {amountInWords(grandDisplay)} Only
          </p>

          {/* Payment status banner */}
          {isPaid ? (
            <div className="rounded-lg bg-green-50 border border-green-100 px-4 py-3">
              <p className="font-bold text-green-800 text-sm">PAID</p>
              <div className="flex items-center justify-between text-xs text-gray-700 mt-1">
                <span>{invoice.payment_method ? `Method: ${invoice.payment_method}` : ""}</span>
                <span>Date: {formatDate(invoice.created_at)}</span>
              </div>
            </div>
          ) : isPartial ? (
            <div className="rounded-lg bg-amber-50 border border-amber-100 px-4 py-3">
              <p className="font-bold text-amber-800 text-sm">PARTIALLY PAID</p>
              <div className="flex items-center justify-between text-xs text-gray-700 mt-1">
                <span>Amount Paid: <span className="font-mono font-semibold">{fmt(invoice.amount_paid)}</span></span>
                <span>Balance Due: <span className="font-mono font-semibold">{fmt(balanceDue)}</span></span>
              </div>
            </div>
          ) : (
            <div className="rounded-lg bg-red-50 border border-red-100 px-4 py-3">
              <p className="font-bold text-red-800 text-sm">PAYMENT DUE</p>
              <div className="flex items-center justify-between text-xs text-gray-700 mt-1">
                <span>Amount Due: <span className="font-mono font-semibold">{fmt(grandDisplay)}</span></span>
                <span>Date: {formatDate(invoice.created_at)}</span>
              </div>
            </div>
          )}

          {/* Rules & regulations */}
          <div className="rounded-lg border border-gray-200 px-4 py-3">
            <p className="font-bold text-gray-800 text-xs mb-1.5">Rules &amp; Regulations</p>
            <pre className="whitespace-pre-wrap font-sans text-gray-600 text-[11px] leading-relaxed">
              {settings.terms_and_conditions || "Terms apply."}
            </pre>
          </div>

          {settings.footer_note && (
            <p className="text-gray-500 italic text-[11px]">{settings.footer_note}</p>
          )}
          <p className="text-center text-[10px] text-gray-400 border-t border-gray-200 pt-3">
            This is a computer generated tax invoice and does not require a physical signature.
          </p>
        </div>
      </div>
    </div>
  );
}
