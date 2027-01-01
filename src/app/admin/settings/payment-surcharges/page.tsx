"use client";

import { useEffect, useState } from "react";
import { SettingsSidebar } from "../invoice-settings/page";
import { InvoiceSettingsData, DEFAULT_SETTINGS } from "@/lib/invoiceSettings";

type SurchargeKey = "surcharge_upi" | "surcharge_card" | "surcharge_cash" | "surcharge_bank_transfer";

const ROWS: Array<{ key: SurchargeKey; label: string }> = [
  { key: "surcharge_upi", label: "UPI" },
  { key: "surcharge_card", label: "Card" },
  { key: "surcharge_cash", label: "Cash" },
  { key: "surcharge_bank_transfer", label: "Bank Transfer" },
];

export default function PaymentSurchargesPage() {
  const [form, setForm] = useState<InvoiceSettingsData>(DEFAULT_SETTINGS);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saveSuccess, setSaveSuccess] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    async function load() {
      try {
        const res = await fetch("/api/admin/settings/invoice");
        const data = await res.json();
        if (data?.settings) {
          setForm({ ...DEFAULT_SETTINGS, ...data.settings });
        }
      } catch (err) {
        console.error("Failed to load settings:", err);
      } finally {
        setLoading(false);
      }
    }
    load();
  }, []);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setSaveSuccess(null);
    setError(null);

    const invalid = ROWS.some((r) => {
      const v = form[r.key];
      return typeof v !== "number" || Number.isNaN(v) || v < 0 || v > 30;
    });
    if (invalid) {
      setError("Please enter a surcharge between 0% and 30% for every payment method.");
      setSaving(false);
      return;
    }

    try {
      const res = await fetch("/api/admin/settings/invoice", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(form),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || "Failed to save settings.");
      }
      setForm({ ...DEFAULT_SETTINGS, ...data.settings });
      setSaveSuccess("Payment surcharges saved.");
      setTimeout(() => setSaveSuccess(null), 4000);
    } catch (err: any) {
      setError(err.message || "Failed to save settings. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="animate-fade-in flex flex-col md:flex-row gap-6">
      <SettingsSidebar />

      <main className="flex-1 space-y-6 min-w-0">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-fg truncate">Payment Surcharges</h1>
          <p className="text-xs text-fg-4 mt-0.5 break-words">
            Extra percentage added to the bill based on how the member pays
          </p>
        </div>

        {saveSuccess && (
          <div className="p-4 rounded-2xl bg-green-500/10 border border-green-500/20 text-green-600 font-semibold text-sm flex items-center gap-2 animate-fade-in">
            <svg className="w-5 h-5 flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
            </svg>
            {saveSuccess}
          </div>
        )}

        {error && (
          <div className="p-4 rounded-2xl bg-rose-500/10 border border-rose-500/20 text-rose-600 font-semibold text-sm flex items-center gap-2 animate-fade-in">
            <svg className="w-5 h-5 flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
            {error}
          </div>
        )}

        {loading ? (
          <div className="flex items-center justify-center py-24 bg-surface rounded-2xl border border-line">
            <div className="flex flex-col items-center gap-3">
              <div className="w-8 h-8 border-2 border-accent/30 border-t-accent rounded-full animate-spin" />
              <p className="text-xs text-fg-5 font-medium">Loading settings…</p>
            </div>
          </div>
        ) : (
          <form onSubmit={handleSave} className="space-y-6">
            <div className="bg-surface rounded-2xl border border-line p-5 sm:p-6">
              <h3 className="text-base font-bold text-fg">Surcharge by Payment Method</h3>
              <p className="text-xs text-fg-4 mt-0.5">Set 0% for no extra charge on that method.</p>

              <div className="mt-4 divide-y divide-line">
                {ROWS.map((row) => (
                  <div key={row.key} className="flex items-center justify-between gap-4 py-3.5">
                    <span className="text-sm font-semibold text-fg">{row.label}</span>
                    <div className="relative w-28 shrink-0">
                      <input
                        type="number"
                        min="0"
                        max="30"
                        step="0.5"
                        value={form[row.key] ?? 0}
                        onChange={(e) =>
                          setForm((prev) => ({ ...prev, [row.key]: parseFloat(e.target.value) || 0 }))
                        }
                        className="w-full pl-3 pr-7 py-2 rounded-xl border border-line bg-surface-2/40 text-sm font-mono text-fg focus:outline-none focus:ring-1 focus:ring-accent text-right"
                      />
                      <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs font-bold text-fg-4 pointer-events-none">%</span>
                    </div>
                  </div>
                ))}
              </div>

              <div className="pt-5 flex justify-end">
                <button
                  type="submit"
                  disabled={saving}
                  className="px-5 py-2.5 rounded-xl bg-accent text-white text-xs font-bold hover:bg-accent-2 transition-colors disabled:opacity-50"
                >
                  {saving ? "Saving…" : "Save Changes"}
                </button>
              </div>
            </div>
          </form>
        )}
      </main>
    </div>
  );
}
