"use client";

import { useEffect, useState, useMemo, useCallback } from "react";
import { createClient } from "@/lib/supabase/client";
import Link from "next/link";
import { useRouter } from "next/navigation";

// ─── Export Utilities ────────────────────────────────────────────────────────
function exportToCSV(data: any[], filename: string) {
  if (!data || data.length === 0) return;
  const headers = Object.keys(data[0]);
  const csvRows = [
    headers.join(","),
    ...data.map((row) =>
      headers
        .map((header) => {
          const val = row[header] === null || row[header] === undefined ? "" : String(row[header]);
          const escaped = val.replace(/"/g, '""');
          return `"${escaped}"`;
        })
        .join(",")
    ),
  ];
  const blob = new Blob([csvRows.join("\n")], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.setAttribute("href", url);
  link.setAttribute("download", `${filename}.csv`);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

function exportToExcel(data: any[], filename: string) {
  if (!data || data.length === 0) return;
  const headers = Object.keys(data[0]);
  const tsvRows = [
    headers.join("\t"),
    ...data.map((row) =>
      headers
        .map((header) => {
          const val = row[header] === null || row[header] === undefined ? "" : String(row[header]);
          return val.replace(/\t/g, " ");
        })
        .join("\t")
    ),
  ];
  const blob = new Blob([tsvRows.join("\n")], { type: "application/vnd.ms-excel;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.setAttribute("href", url);
  link.setAttribute("download", `${filename}.xls`);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

function fmt(n: number) {
  return "₹" + Number(n || 0).toLocaleString("en-IN");
}

import { formatDate, formatTime } from "@/lib/date-utils";
import { PERIOD_OPTIONS, type PeriodKey } from "@/lib/reportMetrics";


type TabType =
  | "overview"
  | "payments"
  | "memberships"
  | "classes"
  | "trainers"
  | "products"
  | "pnl"
  | "invoices"
  | "freeze"
  | "referrals"
  | "discounts"
  | "trials"
  | "support";

export default function ReportsPage() {
  const supabase = createClient();
  const router = useRouter();

  const [activeTab, setActiveTab] = useState<TabType>("overview");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Global Filter States
  const [searchQuery, setSearchQuery] = useState("");
  // Single period selector — the same named periods (and the same underlying
  // calculation) used by every summary card on this page and on the admin
  // dashboard. Mirrors MyGymDesk's Reports date picker so the two apps'
  // period options line up. Defaults to All Time (prior page behavior).
  const [periodKey, setPeriodKey] = useState<PeriodKey>("allTime");
  const [periodMenuOpen, setPeriodMenuOpen] = useState(false);
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [secondaryFilter, setSecondaryFilter] = useState("All");

  // Aggregated Report Data state from server API
  const [reportData, setReportData] = useState<any>(null);

  const fetchReportData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (startDate || endDate) {
        // A custom date range always wins over the named period.
        if (startDate) params.set("startDate", startDate);
        if (endDate) params.set("endDate", endDate);
      } else {
        params.set("period", periodKey);
      }

      const res = await fetch(`/api/admin/reports?${params.toString()}`);
      if (!res.ok) {
        const errJson = await res.json();
        throw new Error(errJson.error || "Failed to fetch report analytics");
      }
      const data = await res.json();
      setReportData(data);
    } catch (err: any) {
      console.error(err);
      setError(err.message || "Failed to load report data");
    } finally {
      setLoading(false);
    }
  }, [periodKey, startDate, endDate]);

  useEffect(() => {
    fetchReportData();
  }, [fetchReportData]);

  // Selecting a named period clears any custom range so the period takes effect.
  const handlePeriodSelect = (key: PeriodKey) => {
    setPeriodKey(key);
    setStartDate("");
    setEndDate("");
    setPeriodMenuOpen(false);
  };

  const periodLabel =
    startDate || endDate
      ? "Custom Range"
      : PERIOD_OPTIONS.flatMap((g) => g.items).find((o) => o.key === periodKey)?.label || "All Time";

  const overview = reportData?.overview || {};
  const payments = reportData?.payments || [];
  const memberships = reportData?.memberships || [];
  const classes = reportData?.classes || [];
  const trainers = reportData?.trainers || [];
  const products = reportData?.products || [];
  const pnl = reportData?.pnl || {};
  const invoices = reportData?.invoices || [];
  const freezes = reportData?.freezes || { activeFreezes: [], requests: [] };
  const referrals = reportData?.referrals || { codes: [], requests: [] };
  const discounts = reportData?.discounts || [];
  const trials = reportData?.trials || [];
  const support = reportData?.support || [];

  // Tab definitions
  const tabs: { id: TabType; label: string }[] = [
    { id: "overview", label: "Overview" },
    { id: "payments", label: "Payments" },
    { id: "memberships", label: "Memberships" },
    { id: "classes", label: "Classes & Attendance" },
    { id: "trainers", label: "Trainers & PT" },
    { id: "products", label: "Products & Stock" },
    { id: "pnl", label: "Profit & Loss" },
    { id: "invoices", label: "Invoices" },
    { id: "freeze", label: "Freeze Management" },
    { id: "referrals", label: "Referrals" },
    { id: "discounts", label: "Discounts" },
    { id: "trials", label: "Trial Members" },
    { id: "support", label: "Support Tickets" },
  ];

  // Common Search Filter Helper
  const filterBySearch = (items: any[], fields: string[]) => {
    if (!searchQuery.trim()) return items;
    const q = searchQuery.toLowerCase().trim();
    return items.filter((item) =>
      fields.some((field) => (item[field] ? String(item[field]).toLowerCase().includes(q) : false))
    );
  };

  return (
    <div className="space-y-6 min-w-0 max-w-full overflow-hidden">
      {/* Module Title Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-line-2 pb-5">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-xs font-semibold text-fg-3 mb-1">
            <span>Analytics Hub</span>
            <span>/</span>
            <span className="text-fg font-bold">Reports &amp; Intelligence</span>
          </div>
          <h1 className="text-2xl font-serif font-bold text-fg truncate">Central Reports Dashboard</h1>
          <p className="text-xs text-fg-3 mt-1 break-words">
            Real-time business performance analytics, financial metrics, and operational reports.
          </p>
        </div>

        {/* Global Export Buttons */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => {
              let exportDataset = [];
              if (activeTab === "payments") exportDataset = payments;
              else if (activeTab === "memberships") exportDataset = memberships;
              else if (activeTab === "classes") exportDataset = classes;
              else if (activeTab === "trainers") exportDataset = trainers;
              else if (activeTab === "products") exportDataset = products;
              else if (activeTab === "invoices") exportDataset = invoices;
              else if (activeTab === "trials") exportDataset = trials;
              else if (activeTab === "support") exportDataset = support;
              else exportDataset = payments;

              exportToCSV(exportDataset, `corhaus_${activeTab}_report`);
            }}
            className="px-3.5 py-2 rounded-xl bg-surface-2 border border-line-2 text-fg text-xs font-bold hover:bg-hover transition-colors shadow-xs flex items-center gap-2"
          >
            <svg className="w-4 h-4 text-accent" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
            </svg>
            Export CSV
          </button>

          <button
            onClick={() => {
              let exportDataset = [];
              if (activeTab === "payments") exportDataset = payments;
              else if (activeTab === "memberships") exportDataset = memberships;
              else if (activeTab === "classes") exportDataset = classes;
              else if (activeTab === "trainers") exportDataset = trainers;
              else if (activeTab === "products") exportDataset = products;
              else if (activeTab === "invoices") exportDataset = invoices;
              else if (activeTab === "trials") exportDataset = trials;
              else if (activeTab === "support") exportDataset = support;
              else exportDataset = payments;

              exportToExcel(exportDataset, `corhaus_${activeTab}_report`);
            }}
            className="px-3.5 py-2 rounded-xl bg-surface-2 border border-line-2 text-fg text-xs font-bold hover:bg-hover transition-colors shadow-xs flex items-center gap-2"
          >
            <svg className="w-4 h-4 text-accent" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 17v-2m3 2v-4m3 4v-6m2 10H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
            </svg>
            Export Excel
          </button>
        </div>
      </div>

      {error && (
        <div className="p-4 rounded-2xl bg-red-500/10 border border-red-500/20 text-red-500 text-xs font-semibold">
          {error}
        </div>
      )}

      {/* Global Filter Bar */}
      <div className="p-4 rounded-2xl bg-surface border border-line-2 shadow-xs space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          {/* Universal Search Bar */}
          <div className="relative flex-1 max-w-md">
            <input
              type="text"
              placeholder="Search reports, members, invoices, trainers..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full pl-9 pr-4 py-2 rounded-xl border border-line-2 bg-surface-2 text-xs text-fg placeholder:text-fg-4 focus:ring-1 focus:ring-accent outline-none"
            />
            <svg className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-fg-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-4.35-4.35M17 11A6 6 0 105 11a6 6 0 0012 0z" />
            </svg>
          </div>

          {/* Period Selector — one picker drives every summary card on this page */}
          <div className="flex items-center gap-2 flex-wrap text-xs">
            <span className="font-bold text-fg-3 uppercase text-[10px] tracking-wider">Period:</span>

            {(["last7days", "last30days", "thisMonth"] as PeriodKey[]).map((p) => (
              <button
                key={p}
                onClick={() => handlePeriodSelect(p)}
                className={`px-3 py-1.5 rounded-lg font-bold transition-all ${
                  !startDate && !endDate && periodKey === p
                    ? "bg-accent text-white shadow-xs"
                    : "bg-surface-2 text-fg-3 hover:text-fg hover:bg-hover"
                }`}
              >
                {p === "last7days" ? "7D" : p === "last30days" ? "30D" : "Month"}
              </button>
            ))}

            <div className="relative">
              <button
                onClick={() => setPeriodMenuOpen((v) => !v)}
                className="px-3 py-1.5 rounded-lg font-bold bg-surface-2 text-fg-3 hover:text-fg hover:bg-hover transition-all flex items-center gap-1.5 border border-line-2"
              >
                <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
                </svg>
                {periodLabel}
                <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                </svg>
              </button>

              {periodMenuOpen && (
                <>
                  <div className="fixed inset-0 z-10" onClick={() => setPeriodMenuOpen(false)} />
                  <div className="absolute z-20 top-full left-0 mt-1 w-56 bg-surface rounded-xl border border-line-2 shadow-xl overflow-hidden max-h-80 overflow-y-auto">
                    {PERIOD_OPTIONS.map((group) => (
                      <div key={group.group} className="py-1">
                        <div className="px-3 py-1 text-[10px] font-bold uppercase tracking-wider text-fg-4">{group.group}</div>
                        {group.items.map((item) => (
                          <button
                            key={item.key}
                            onClick={() => handlePeriodSelect(item.key)}
                            className={`w-full text-left px-3 py-1.5 text-xs font-medium hover:bg-hover transition-colors ${
                              !startDate && !endDate && periodKey === item.key ? "text-accent font-bold" : "text-fg"
                            }`}
                          >
                            {item.label}
                          </button>
                        ))}
                      </div>
                    ))}
                  </div>
                </>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-1.5 border-l border-line-2 pl-2">
              <input
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                className="px-2 py-1.5 rounded-lg border border-line-2 bg-surface-2 text-fg text-xs outline-none w-full sm:w-auto min-w-0"
              />
              <span className="text-fg-3">to</span>
              <input
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                className="px-2 py-1.5 rounded-lg border border-line-2 bg-surface-2 text-fg text-xs outline-none w-full sm:w-auto min-w-0"
              />
            </div>
          </div>
        </div>
      </div>

      {/* 13 Secondary Navigation Section Tabs */}
      <div className="border-b border-line-2 overflow-x-auto">
        <nav className="flex items-center gap-1 min-w-max pb-1">
          {tabs.map((t) => (
            <button
              key={t.id}
              onClick={() => {
                setActiveTab(t.id);
                setSecondaryFilter("All");
              }}
              className={`flex items-center gap-2 px-3.5 py-2.5 rounded-xl text-xs font-bold transition-all border ${
                activeTab === t.id
                  ? "bg-accent text-white border-accent shadow-sm"
                  : "bg-surface/50 text-fg-3 border-transparent hover:bg-hover hover:text-fg"
              }`}
            >
              <span>{t.label}</span>
            </button>
          ))}
        </nav>
      </div>

      {/* Loading Spinner */}
      {loading ? (
        <div className="p-16 flex flex-col items-center justify-center text-fg-3">
          <div className="w-8 h-8 border-2 border-accent/30 border-t-accent rounded-full animate-spin mb-3" />
          <p className="text-xs font-semibold">Generating report intelligence...</p>
        </div>
      ) : (
        <>
          {/* TAB 1: OVERVIEW EXECUTIVE DASHBOARD */}
          {activeTab === "overview" && (
            <div className="space-y-6">
              {/* Executive Summary Cards — same metrics, same period picker, same calculation engine as MyGymDesk's Reports Overview */}
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
                <div className="p-4 rounded-2xl bg-surface border border-line-2 shadow-xs">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-fg-3">Revenue &middot; {periodLabel}</p>
                  <p className="text-xl font-bold text-emerald-500 mt-1">{fmt(overview.revenue)}</p>
                </div>
                <div className="p-4 rounded-2xl bg-surface border border-line-2 shadow-xs">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-fg-3">Active Members</p>
                  <p className="text-xl font-bold text-indigo-400 mt-1">{overview.activeMembersCount || 0}</p>
                </div>
                <div className="p-4 rounded-2xl bg-surface border border-line-2 shadow-xs">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-fg-3">New Members &middot; {periodLabel}</p>
                  <p className="text-xl font-bold text-purple-400 mt-1">{overview.newMembersCount || 0}</p>
                </div>
                <div className="p-4 rounded-2xl bg-surface border border-line-2 shadow-xs">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-fg-3">Renewal Rate &middot; {periodLabel}</p>
                  <p className="text-xl font-bold text-fg mt-1">
                    {overview.renewalRate === null || overview.renewalRate === undefined ? "—" : `${overview.renewalRate}%`}
                  </p>
                </div>
                <div className="p-4 rounded-2xl bg-surface border border-line-2 shadow-xs">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-fg-3">Avg Revenue / Member</p>
                  <p className="text-xl font-bold text-gold-fg mt-1">{fmt(overview.avgRevenuePerMember)}</p>
                </div>
                <div className="p-4 rounded-2xl bg-surface border border-line-2 shadow-xs">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-fg-3">Expiring &le;7D</p>
                  <p className="text-xl font-bold text-orange-500 mt-1">{overview.expiringMembershipsCount || 0}</p>
                </div>
                <div className="p-4 rounded-2xl bg-surface border border-line-2 shadow-xs">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-fg-3">Pending Payments</p>
                  <p className="text-xl font-bold text-red-500 mt-1">{fmt(overview.pendingPaymentsTotal)}</p>
                  <p className="text-[10px] text-fg-4 mt-0.5">outstanding, all-time</p>
                </div>
                <div className="p-4 rounded-2xl bg-surface border border-line-2 shadow-xs">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-fg-3">Product Sales &middot; {periodLabel}</p>
                  <p className="text-xl font-bold text-teal-400 mt-1">{fmt(overview.productSalesTotal)}</p>
                </div>
                <div className="p-4 rounded-2xl bg-surface border border-line-2 shadow-xs">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-fg-3">Trial Members</p>
                  <p className="text-xl font-bold text-amber-500 mt-1">{overview.trialMembersCount || 0}</p>
                </div>
              </div>

              {/* Reference cards — same revenue engine as above, fixed windows so you can verify the admin dashboard's "This Month" card agrees with this one */}
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
                <div className="p-4 rounded-2xl bg-surface-2/60 border border-line-2">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-fg-3">Today&apos;s Revenue</p>
                  <p className="text-lg font-bold text-fg mt-1">{fmt(overview.todayRevenue)}</p>
                </div>
                <div className="p-4 rounded-2xl bg-surface-2/60 border border-line-2">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-fg-3">This Month Revenue</p>
                  <p className="text-lg font-bold text-fg mt-1">{fmt(overview.monthRevenue)}</p>
                  <p className="text-[10px] text-fg-4 mt-0.5">matches /admin&apos;s Monthly Revenue card</p>
                </div>
                <div className="p-4 rounded-2xl bg-surface-2/60 border border-line-2">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-fg-3">Total Revenue (All Time)</p>
                  <p className="text-lg font-bold text-fg mt-1">{fmt(overview.totalRevenueAllTime)}</p>
                </div>
              </div>

              {/* Interactive Visual Charts Grid */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                {/* Revenue Trend Chart */}
                <div className="p-5 rounded-2xl bg-surface border border-line-2 shadow-xs space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-fg min-w-0 truncate">Revenue Trend (Last 6 Months)</h3>
                    <span className="text-[11px] font-bold text-emerald-500 shrink-0">Live Supabase</span>
                  </div>
                  <div className="h-48 flex items-end justify-between gap-3 pt-6 px-2 border-b border-line-2">
                    {(overview.revenueTrend || []).map((item: any) => {
                      const maxRev = Math.max(...(overview.revenueTrend || []).map((r: any) => r.revenue), 1000);
                      const heightPct = Math.max(8, Math.round((item.revenue / maxRev) * 100));
                      return (
                        <div key={item.month} className="flex-1 flex flex-col items-center gap-1 group">
                          <div className="text-[10px] font-bold text-fg-3 opacity-0 group-hover:opacity-100 transition-opacity">
                            {fmt(item.revenue)}
                          </div>
                          <div
                            style={{ height: `${heightPct}%` }}
                            className="w-full bg-gradient-to-t from-accent/80 to-accent rounded-t-lg transition-all group-hover:brightness-125"
                          />
                          <span className="text-[10px] font-bold text-fg-3 mt-2">{item.month}</span>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Member Growth Chart */}
                <div className="p-5 rounded-2xl bg-surface border border-line-2 shadow-xs space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-fg min-w-0 truncate">Member Growth (Last 6 Months)</h3>
                    <span className="text-[11px] font-bold text-indigo-400 shrink-0">Live Supabase</span>
                  </div>
                  <div className="h-48 flex items-end justify-between gap-3 pt-6 px-2 border-b border-line-2">
                    {(overview.memberGrowth || []).map((item: any) => {
                      const maxM = Math.max(...(overview.memberGrowth || []).map((r: any) => r.members), 5);
                      const heightPct = Math.max(10, Math.round((item.members / maxM) * 100));
                      return (
                        <div key={item.month} className="flex-1 flex flex-col items-center gap-1 group">
                          <div className="text-[10px] font-bold text-indigo-400 opacity-0 group-hover:opacity-100 transition-opacity">
                            +{item.members}
                          </div>
                          <div
                            style={{ height: `${heightPct}%` }}
                            className="w-full bg-gradient-to-t from-indigo-500/80 to-indigo-400 rounded-t-lg transition-all group-hover:brightness-125"
                          />
                          <span className="text-[10px] font-bold text-fg-3 mt-2">{item.month}</span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* TAB 2: PAYMENTS REPORT */}
          {activeTab === "payments" && (
            <div className="space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 p-4 rounded-2xl bg-surface border border-line-2 shadow-xs">
                <div className="flex flex-wrap items-center gap-3 min-w-0">
                  <span className="text-xs font-bold uppercase text-fg-3">Payment Status:</span>
                  {["All", "paid", "due", "partial"].map((st) => (
                    <button
                      key={st}
                      onClick={() => setSecondaryFilter(st)}
                      className={`px-3 py-1 rounded-xl text-xs font-bold capitalize ${
                        secondaryFilter === st
                          ? "bg-accent text-white"
                          : "bg-surface-2 text-fg-3 hover:text-fg"
                      }`}
                    >
                      {st}
                    </button>
                  ))}
                </div>
                <Link
                  href="/admin/billing"
                  className="px-4 py-2 rounded-xl bg-emerald-600 text-white font-bold text-xs hover:bg-emerald-700 shadow-xs inline-flex items-center justify-center gap-1.5 w-full sm:w-auto"
                >
                  <span>➕</span> Record Pending Payment
                </Link>
              </div>

              <div className="bg-surface rounded-2xl border border-line-2 shadow-xs overflow-hidden">
                <div className="w-full overflow-x-auto">
                  <table className="w-full text-[11px] text-left">
                    <thead>
                      <tr className="bg-surface-2 border-b border-line-2 text-fg-3 uppercase font-bold text-[10px]">
                        <th className="py-3 px-3">Invoice #</th>
                        <th className="py-3 px-3">Customer</th>
                        <th className="py-3 px-3">Grand Total</th>
                        <th className="py-3 px-3">Amount Paid</th>
                        <th className="py-3 px-3">Outstanding</th>
                        <th className="py-3 px-3">Method</th>
                        <th className="py-3 px-3">Status</th>
                        <th className="py-3 px-3">Date</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line-2 text-fg">
                      {filterBySearch(payments, ["invoice_number", "customer_name", "customer_email", "payment_method"])
                        .filter((p: any) => secondaryFilter === "All" || p.payment_status.toLowerCase() === secondaryFilter.toLowerCase())
                        .map((p: any) => (
                          <tr key={p.id} className="hover:bg-hover/50 transition-colors">
                            <td className="py-3 px-3 font-bold text-fg">{p.invoice_number}</td>
                            <td className="py-3 px-3 font-medium">
                              <div>{p.customer_name}</div>
                              <div className="text-[10px] text-fg-4">{p.customer_phone}</div>
                            </td>
                            <td className="py-3 px-3 font-bold text-fg">{fmt(p.grand_total)}</td>
                            <td className="py-3 px-3 text-emerald-500 font-semibold">{fmt(p.amount_paid)}</td>
                            <td className="py-3 px-3 text-red-500 font-semibold">{fmt(p.outstanding)}</td>
                            <td className="py-3 px-3 text-fg-2">{p.payment_method}</td>
                            <td className="py-3 px-3">
                              <span
                                className={`inline-block px-2.5 py-0.5 rounded-full text-[10px] font-bold border ${
                                  p.payment_status === "paid" || p.payment_status === "Paid"
                                    ? "bg-emerald-500/10 text-emerald-500 border-emerald-500/20"
                                    : "bg-amber-500/10 text-amber-500 border-amber-500/20"
                                }`}
                              >
                                {p.payment_status}
                              </span>
                            </td>
                            <td className="py-3 px-3 text-fg-3">{formatDate(p.created_at)}</td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* TAB 3: MEMBERSHIPS REPORT */}
          {activeTab === "memberships" && (
            <div className="space-y-4">
              <div className="bg-surface rounded-2xl border border-line-2 shadow-xs overflow-hidden">
                <div className="w-full overflow-x-auto">
                  <table className="w-full text-[11px] text-left">
                    <thead>
                      <tr className="bg-surface-2 border-b border-line-2 text-fg-3 uppercase font-bold text-[10px]">
                        <th className="py-3 px-3">Member Name</th>
                        <th className="py-3 px-3">Category</th>
                        <th className="py-3 px-3">Sessions Remaining</th>
                        <th className="py-3 px-3">Valid From</th>
                        <th className="py-3 px-3">Valid Until</th>
                        <th className="py-3 px-3">Status</th>
                        <th className="py-3 px-3 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line-2 text-fg">
                      {filterBySearch(memberships, ["member_name", "plan_name", "category", "status"]).map((m: any) => (
                        <tr key={m.id} className="hover:bg-hover/50 transition-colors">
                          <td className="py-3 px-3 font-bold text-fg">
                            <div>{m.member_name || "Member"}</div>
                            <div className="text-[10px] text-fg-4 font-normal">{m.plan_name}</div>
                          </td>
                          <td className="py-3 px-3 text-fg-2">{m.category}</td>
                          <td className="py-3 px-3 font-semibold">
                            {m.sessions_total ? `${m.sessions_remaining ?? 0} / ${m.sessions_total}` : "Unlimited"}
                          </td>
                          <td className="py-3 px-3 text-fg-3">{formatDate(m.valid_from)}</td>
                          <td className="py-3 px-3 text-fg-3">{formatDate(m.valid_until)}</td>
                          <td className="py-3 px-3">
                            <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/10 text-emerald-500 border border-emerald-500/20 capitalize">
                              {m.status}
                            </span>
                          </td>
                          <td className="py-3 px-3 text-right">
                            <button
                              onClick={() => alert(`Reminder notification sent to ${m.member_name || "Member"} for plan ${m.plan_name}`)}
                              className="px-2.5 py-1 rounded-xl bg-accent text-white font-bold text-[10px]"
                            >
                              Send Reminder
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* TAB 4: CLASSES & ATTENDANCE REPORT */}
          {activeTab === "classes" && (
            <div className="space-y-4">
              <div className="bg-surface rounded-2xl border border-line-2 shadow-xs overflow-hidden">
                <div className="w-full overflow-x-auto">
                  <table className="w-full text-[11px] text-left">
                    <thead>
                      <tr className="bg-surface-2 border-b border-line-2 text-fg-3 uppercase font-bold text-[10px]">
                        <th className="py-3 px-3">Class Title</th>
                        <th className="py-3 px-3">Instructor</th>
                        <th className="py-3 px-3">Date &amp; Time</th>
                        <th className="py-3 px-3">Bookings</th>
                        <th className="py-3 px-3">Attended</th>
                        <th className="py-3 px-3">No Shows</th>
                        <th className="py-3 px-3">Occupancy %</th>
                        <th className="py-3 px-3">Attendance %</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line-2 text-fg">
                      {filterBySearch(classes, ["title", "instructor", "category"]).map((c: any) => (
                        <tr key={c.id} className="hover:bg-hover/50 transition-colors">
                          <td className="py-3 px-3 font-bold text-fg">{c.title}</td>
                          <td className="py-3 px-3 text-fg-2">{c.instructor}</td>
                          <td className="py-3 px-3 text-fg-3">{formatDate(c.class_date)} {formatTime(c.class_time)}</td>
                          <td className="py-3 px-3 font-semibold">{c.total_bookings} / {c.max_capacity}</td>
                          <td className="py-3 px-3 text-emerald-500 font-bold">{c.attended}</td>
                          <td className="py-3 px-3 text-red-500 font-bold">{c.no_shows}</td>
                          <td className="py-3 px-3 font-bold text-indigo-400">{c.occupancy_pct}%</td>
                          <td className="py-3 px-3 font-bold text-gold-fg">{c.attendance_pct}%</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* TAB 5: TRAINERS & PT REPORT */}
          {activeTab === "trainers" && (
            <div className="space-y-4">
              <div className="bg-surface rounded-2xl border border-line-2 shadow-xs overflow-hidden">
                <div className="w-full overflow-x-auto">
                  <table className="w-full text-[11px] text-left">
                    <thead>
                      <tr className="bg-surface-2 border-b border-line-2 text-fg-3 uppercase font-bold text-[10px]">
                        <th className="py-3 px-3">Trainer Name</th>
                        <th className="py-3 px-3">Role</th>
                        <th className="py-3 px-3">Classes Conducted</th>
                        <th className="py-3 px-3">PT Sessions</th>
                        <th className="py-3 px-3">Group Commission</th>
                        <th className="py-3 px-3">PT Commission</th>
                        <th className="py-3 px-3">Monthly Salary</th>
                        <th className="py-3 px-3">Total Payout</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line-2 text-fg">
                      {filterBySearch(trainers, ["full_name", "role"]).map((tr: any) => (
                        <tr key={tr.id} className="hover:bg-hover/50 transition-colors">
                          <td className="py-3 px-3 font-bold text-fg">{tr.full_name}</td>
                          <td className="py-3 px-3 text-fg-2">{tr.role}</td>
                          <td className="py-3 px-3 font-semibold">{tr.classes_conducted}</td>
                          <td className="py-3 px-3 font-semibold">{tr.pt_sessions_conducted}</td>
                          <td className="py-3 px-3 text-emerald-500">{fmt(tr.group_commission)}</td>
                          <td className="py-3 px-3 text-emerald-500">{fmt(tr.pt_commission)}</td>
                          <td className="py-3 px-3 font-semibold">{fmt(tr.monthly_salary)}</td>
                          <td className="py-3 px-3 font-bold text-gold-fg">{fmt(tr.total_payout)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* TAB 6: PRODUCTS & INVENTORY REPORT */}
          {activeTab === "products" && (
            <div className="space-y-4">
              <div className="bg-surface rounded-2xl border border-line-2 shadow-xs overflow-hidden">
                <div className="w-full overflow-x-auto">
                  <table className="w-full text-[11px] text-left">
                    <thead>
                      <tr className="bg-surface-2 border-b border-line-2 text-fg-3 uppercase font-bold text-[10px]">
                        <th className="py-3 px-3">Product Name</th>
                        <th className="py-3 px-3">Category</th>
                        <th className="py-3 px-3">Unit Price</th>
                        <th className="py-3 px-3">Stock Quantity</th>
                        <th className="py-3 px-3">Inventory Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line-2 text-fg">
                      {filterBySearch(products, ["name", "category"]).map((pr: any) => (
                        <tr key={pr.id} className="hover:bg-hover/50 transition-colors">
                          <td className="py-3 px-3 font-bold text-fg">{pr.name}</td>
                          <td className="py-3 px-3 text-fg-2">{pr.category}</td>
                          <td className="py-3 px-3 font-bold text-emerald-500">{fmt(pr.price)}</td>
                          <td className="py-3 px-3 font-semibold">{pr.stock_quantity} units</td>
                          <td className="py-3 px-3">
                            <span
                              className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold border ${
                                pr.stock_status === "In Stock"
                                  ? "bg-emerald-500/10 text-emerald-500 border-emerald-500/20"
                                  : pr.stock_status === "Low Stock"
                                  ? "bg-amber-500/10 text-amber-500 border-amber-500/20"
                                  : "bg-red-500/10 text-red-500 border-red-500/20"
                              }`}
                            >
                              {pr.stock_status}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* TAB 7: PROFIT & LOSS REPORT */}
          {activeTab === "pnl" && (
            <div className="space-y-6">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div className="p-5 rounded-2xl bg-surface border border-line-2 shadow-xs">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-emerald-500">Total Revenue</p>
                  <p className="text-2xl font-bold text-emerald-500 mt-1">{fmt(pnl.totalRevenue)}</p>
                </div>
                <div className="p-5 rounded-2xl bg-surface border border-line-2 shadow-xs">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-red-500">Total Expenses</p>
                  <p className="text-2xl font-bold text-red-500 mt-1">{fmt(pnl.totalExpenses)}</p>
                </div>
                <div className="p-5 rounded-2xl bg-surface border border-line-2 shadow-xs">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-gold-fg">Net Profit</p>
                  <p className="text-2xl font-bold text-gold-fg mt-1">{fmt(pnl.netProfit)}</p>
                </div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                {/* Revenue Breakdown */}
                <div className="p-5 rounded-2xl bg-surface border border-line-2 shadow-xs space-y-3 min-w-0">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-fg">Revenue Breakdown</h3>
                  <div className="space-y-2 text-xs">
                    <div className="flex justify-between gap-2 py-2 border-b border-line-2">
                      <span className="text-fg-3 min-w-0 truncate">Membership Revenue</span>
                      <span className="font-bold text-fg shrink-0">{fmt(pnl.membershipRevenue)}</span>
                    </div>
                    <div className="flex justify-between gap-2 py-2 border-b border-line-2">
                      <span className="text-fg-3 min-w-0 truncate">Personal Training (PT) Revenue</span>
                      <span className="font-bold text-fg shrink-0">{fmt(pnl.ptRevenue)}</span>
                    </div>
                    <div className="flex justify-between gap-2 py-2 border-b border-line-2">
                      <span className="text-fg-3 min-w-0 truncate">Group Classes Revenue</span>
                      <span className="font-bold text-fg shrink-0">{fmt(pnl.groupRevenue)}</span>
                    </div>
                    <div className="flex justify-between gap-2 py-2">
                      <span className="text-fg-3 min-w-0 truncate">Product Sales Revenue</span>
                      <span className="font-bold text-fg shrink-0">{fmt(pnl.productRevenue)}</span>
                    </div>
                  </div>
                </div>

                {/* Expense Breakdown */}
                <div className="p-5 rounded-2xl bg-surface border border-line-2 shadow-xs space-y-3 min-w-0">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-fg">Expense Breakdown</h3>
                  <div className="space-y-2 text-xs">
                    <div className="flex justify-between gap-2 py-2 border-b border-line-2">
                      <span className="text-fg-3 min-w-0 truncate">Staff Monthly Salaries</span>
                      <span className="font-bold text-red-400 shrink-0">{fmt(pnl.salaries)}</span>
                    </div>
                    <div className="flex justify-between gap-2 py-2 border-b border-line-2">
                      <span className="text-fg-3 min-w-0 truncate">Trainer Commissions Paid</span>
                      <span className="font-bold text-red-400 shrink-0">{fmt(pnl.commissions)}</span>
                    </div>
                    <div className="flex justify-between gap-2 py-2">
                      <span className="text-fg-3 min-w-0 truncate">Operational Expenses (Studio Utilities)</span>
                      <span className="font-bold text-red-400 shrink-0">{fmt(pnl.operationalExpenses)}</span>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* TAB 8: INVOICE REPORT */}
          {activeTab === "invoices" && (
            <div className="space-y-4">
              <div className="bg-surface rounded-2xl border border-line-2 shadow-xs overflow-hidden">
                <div className="w-full overflow-x-auto">
                  <table className="w-full text-[11px] text-left">
                    <thead>
                      <tr className="bg-surface-2 border-b border-line-2 text-fg-3 uppercase font-bold text-[10px]">
                        <th className="py-3 px-3">Invoice Number</th>
                        <th className="py-3 px-3">Customer</th>
                        <th className="py-3 px-3">Grand Total</th>
                        <th className="py-3 px-3">Amount Paid</th>
                        <th className="py-3 px-3">Status</th>
                        <th className="py-3 px-3">Date</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line-2 text-fg">
                      {filterBySearch(invoices, ["invoice_number", "customer_name", "customer_email"]).map((inv: any) => (
                        <tr key={inv.id} className="hover:bg-hover/50 transition-colors">
                          <td className="py-3 px-3 font-bold text-fg">{inv.invoice_number}</td>
                          <td className="py-3 px-3 font-medium">{inv.customer_name}</td>
                          <td className="py-3 px-3 font-bold text-fg">{fmt(inv.grand_total)}</td>
                          <td className="py-3 px-3 font-semibold text-emerald-500">{fmt(inv.amount_paid)}</td>
                          <td className="py-3 px-3">
                            <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/10 text-emerald-500 border border-emerald-500/20 capitalize">
                              {inv.payment_status}
                            </span>
                          </td>
                          <td className="py-3 px-3 text-fg-3">{formatDate(inv.created_at)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* TAB 9: FREEZE REPORT */}
          {activeTab === "freeze" && (
            <div className="space-y-4">
              <div className="bg-surface rounded-2xl border border-line-2 shadow-xs overflow-hidden">
                <div className="w-full overflow-x-auto">
                  <table className="w-full text-[11px] text-left">
                    <thead>
                      <tr className="bg-surface-2 border-b border-line-2 text-fg-3 uppercase font-bold text-[10px]">
                        <th className="py-3 px-3">Member ID / Email</th>
                        <th className="py-3 px-3">Reason</th>
                        <th className="py-3 px-3">Start Date</th>
                        <th className="py-3 px-3">End Date</th>
                        <th className="py-3 px-3">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line-2 text-fg">
                      {(freezes.activeFreezes || []).map((fz: any) => (
                        <tr key={fz.id} className="hover:bg-hover/50 transition-colors">
                          <td className="py-3 px-3 font-bold text-fg">{fz.member_id || fz.email || "Member"}</td>
                          <td className="py-3 px-3 text-fg-2">{fz.reason || "Freeze Request"}</td>
                          <td className="py-3 px-3 text-fg-3">{formatDate(fz.start_date)}</td>
                          <td className="py-3 px-3 text-fg-3">{formatDate(fz.end_date)}</td>
                          <td className="py-3 px-3">
                            <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-blue-500/10 text-blue-500 border border-blue-500/20">
                              Active Freeze
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* TAB 10: REFERRALS REPORT */}
          {activeTab === "referrals" && (
            <div className="space-y-4">
              <div className="bg-surface rounded-2xl border border-line-2 shadow-xs overflow-hidden">
                <div className="w-full overflow-x-auto">
                  <table className="w-full text-[11px] text-left">
                    <thead>
                      <tr className="bg-surface-2 border-b border-line-2 text-fg-3 uppercase font-bold text-[10px]">
                        <th className="py-3 px-3">Member Email</th>
                        <th className="py-3 px-3">Referral Code</th>
                        <th className="py-3 px-3">Successful Referrals</th>
                        <th className="py-3 px-3">Reward Eligible</th>
                        <th className="py-3 px-3">Reward Redeemed</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line-2 text-fg">
                      {(referrals.codes || []).map((rf: any) => (
                        <tr key={rf.id} className="hover:bg-hover/50 transition-colors">
                          <td className="py-3 px-3 font-bold text-fg break-all min-w-0">{rf.member_email}</td>
                          <td className="py-3 px-3 font-mono text-gold-fg">{rf.code}</td>
                          <td className="py-3 px-3 font-bold">{rf.successful_referrals || 0}</td>
                          <td className="py-3 px-3">
                            <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${rf.reward_eligible ? "text-emerald-500 bg-emerald-500/10" : "text-fg-4"}`}>
                              {rf.reward_eligible ? "Eligible" : "Pending"}
                            </span>
                          </td>
                          <td className="py-3 px-3">
                            <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${rf.reward_redeemed ? "text-purple-400 bg-purple-500/10" : "text-fg-4"}`}>
                              {rf.reward_redeemed ? "Redeemed" : "No"}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* TAB 11: DISCOUNTS REPORT */}
          {activeTab === "discounts" && (
            <div className="space-y-4">
              <div className="bg-surface rounded-2xl border border-line-2 shadow-xs overflow-hidden">
                <div className="w-full overflow-x-auto">
                  <table className="w-full text-[11px] text-left">
                    <thead>
                      <tr className="bg-surface-2 border-b border-line-2 text-fg-3 uppercase font-bold text-[10px]">
                        <th className="py-3 px-3">Member Email</th>
                        <th className="py-3 px-3">Discount %</th>
                        <th className="py-3 px-3">Discount Amount</th>
                        <th className="py-3 px-3">Reason</th>
                        <th className="py-3 px-3">Valid Until</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line-2 text-fg">
                      {discounts.map((dc: any) => (
                        <tr key={dc.id} className="hover:bg-hover/50 transition-colors">
                          <td className="py-3 px-3 font-bold text-fg break-all min-w-0">{dc.member_email}</td>
                          <td className="py-3 px-3 font-bold text-emerald-500">{dc.discount_percent}%</td>
                          <td className="py-3 px-3 font-bold text-gold-fg">{fmt(dc.discount_amount)}</td>
                          <td className="py-3 px-3 text-fg-2">{dc.reason || "Special Offer"}</td>
                          <td className="py-3 px-3 text-fg-3">{formatDate(dc.valid_until)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* TAB 12: TRIAL MEMBERS REPORT */}
          {activeTab === "trials" && (
            <div className="space-y-4">
              <div className="bg-surface rounded-2xl border border-line-2 shadow-xs overflow-hidden">
                <div className="w-full overflow-x-auto">
                  <table className="w-full text-[11px] text-left">
                    <thead>
                      <tr className="bg-surface-2 border-b border-line-2 text-fg-3 uppercase font-bold text-[10px]">
                        <th className="py-3 px-3">Full Name</th>
                        <th className="py-3 px-3">Phone</th>
                        <th className="py-3 px-3">Trial Date</th>
                        <th className="py-3 px-3">Assigned Class</th>
                        <th className="py-3 px-3">Instructor</th>
                        <th className="py-3 px-3">Trial Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line-2 text-fg">
                      {filterBySearch(trials, ["full_name", "phone_number", "class_name", "instructor_name"]).map((tr: any) => (
                        <tr key={tr.id} className="hover:bg-hover/50 transition-colors">
                          <td className="py-3 px-3 font-bold text-fg">{tr.full_name}</td>
                          <td className="py-3 px-3 text-fg-2">{tr.phone_number}</td>
                          <td className="py-3 px-3 text-fg-3">{formatDate(tr.trial_date)} {tr.trial_time}</td>
                          <td className="py-3 px-3 font-semibold">{tr.class_name}</td>
                          <td className="py-3 px-3 text-fg-2">{tr.instructor_name}</td>
                          <td className="py-3 px-3">
                            <span
                              className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold border ${
                                tr.status === "Scheduled"
                                  ? "bg-amber-500/10 text-amber-500 border-amber-500/20"
                                  : tr.status === "Attended"
                                  ? "bg-emerald-500/10 text-emerald-500 border-emerald-500/20"
                                  : tr.status === "No Show"
                                  ? "bg-red-500/10 text-red-500 border-red-500/20"
                                  : "bg-purple-500/10 text-purple-500 border-purple-500/20"
                              }`}
                            >
                              {tr.status}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* TAB 13: SUPPORT TICKETS REPORT */}
          {activeTab === "support" && (
            <div className="space-y-4">
              <div className="bg-surface rounded-2xl border border-line-2 shadow-xs overflow-hidden">
                <div className="w-full overflow-x-auto">
                  <table className="w-full text-[11px] text-left">
                    <thead>
                      <tr className="bg-surface-2 border-b border-line-2 text-fg-3 uppercase font-bold text-[10px]">
                        <th className="py-3 px-3">Ticket #</th>
                        <th className="py-3 px-3">Subject</th>
                        <th className="py-3 px-3">User</th>
                        <th className="py-3 px-3">Category</th>
                        <th className="py-3 px-3">Priority</th>
                        <th className="py-3 px-3">Status</th>
                        <th className="py-3 px-3">Created Date</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line-2 text-fg">
                      {filterBySearch(support, ["ticket_number", "subject", "user_name", "category"]).map((tk: any) => (
                        <tr key={tk.id} className="hover:bg-hover/50 transition-colors">
                          <td className="py-3 px-3 font-bold text-fg">{tk.ticket_number}</td>
                          <td className="py-3 px-3 font-semibold">{tk.subject}</td>
                          <td className="py-3 px-3 text-fg-2">{tk.user_name}</td>
                          <td className="py-3 px-3 text-fg-3">{tk.category}</td>
                          <td className="py-3 px-3 font-bold text-amber-500">{tk.priority}</td>
                          <td className="py-3 px-3">
                            <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-indigo-500/10 text-indigo-400 border border-indigo-500/20 capitalize">
                              {tk.status}
                            </span>
                          </td>
                          <td className="py-3 px-3 text-fg-3">{formatDate(tk.created_at)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
