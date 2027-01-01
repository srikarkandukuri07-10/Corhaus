"use client";

import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import QRCode from "qrcode";
import { createClient } from "@/lib/supabase/client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { usePermissions } from "@/lib/usePermissions";
import { formatYmdLocal, addDaysYmd } from "@/lib/businessDates";
import { useActiveLocation } from "@/lib/useActiveLocation";

// ─── Types ────────────────────────────────────────────────────────────────────

interface ApprovedMember {
  id: string;
  full_name: string;
  email: string;
  phone_number: string;
  membership_status: string;
}

interface BillingPlanItem {
  id: string;
  category: string;
  name: string;
  description: string | null;
  price: number;
  original_price: number | null;
  sessions: number | null;
  validity_days: number | null;
  grants_member_dashboard_access: boolean;
  stock_quantity: number | null;
  subcategory: string | null;
  is_active: boolean;
  sort_order: number;
}

interface CartItem {
  cartId: string;
  id: string;
  name: string;
  category: string;
  unit_price: number;
  quantity: number;
  grants_member_dashboard_access: boolean;
  validity_days: number | null;
  sessions: number | null;
  stock_quantity: number | null;
}

type PaymentStatus = "paid" | "due";
type PaymentMethod = "UPI" | "Cash" | "Card" | "Bank Transfer";
type DiscountType = "percentage" | "flat";

const PAYMENT_METHODS: PaymentMethod[] = ["UPI", "Cash", "Card", "Bank Transfer"];

// ─── Category config ──────────────────────────────────────────────────────────

const CATEGORIES = [
  { id: "Membership Plans", label: "Membership Plans" },
  { id: "PT Packages",      label: "PT Packages" },
  { id: "Class Packages",   label: "Classes" },
  { id: "Services",         label: "Services" },
  { id: "Combo Packages",   label: "Combos" },
  { id: "Products",         label: "Products" },
  { id: "Other Charges",    label: "Other Charges" },
];

// ─── Billing Sub-Nav ──────────────────────────────────────────────────────────

function BillingSubNav() {
  const pathname = usePathname();
  const subNav = [
    { href: "/admin/billing",             label: "Create Bill",   exact: true  },
    { href: "/admin/billing/invoices",    label: "Invoices",      exact: true  },
    { href: "/admin/billing/plan-items",  label: "Plan Catalogue",exact: false },
  ];
  return (
    <div className="flex items-center gap-1.5 mb-6 flex-wrap">
      {subNav.map((item) => {
        const active = item.exact ? pathname === item.href : pathname.startsWith(item.href);
        return (
          <Link key={item.href} href={item.href}
            className={`px-4 py-2 rounded-xl text-xs font-bold transition-all ${
              active
                ? "bg-accent text-white shadow-md shadow-accent/20"
                : "text-fg-3 hover:text-fg hover:bg-surface"
            }`}
          >{item.label}</Link>
        );
      })}
    </div>
  );
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function fmt(n: number) {
  return "₹" + n.toLocaleString("en-IN");
}

// ─── Main Component ───────────────────────────────────────────────────────────

export default function CreateBillPage() {
  const supabase = createClient();
  const { hasPerm } = usePermissions();
  // Active branch (server-verified): catalogue/searches filter to it and every
  // record created here (customers, invoices, items, plans, members) is tagged.
  const { activeLocationId } = useActiveLocation();

  // Customer
  const [customerSearch, setCustomerSearch]   = useState("");
  const [searchResults,  setSearchResults]    = useState<ApprovedMember[]>([]);
  const [searchLoading,  setSearchLoading]    = useState(false);
  const [showDropdown,   setShowDropdown]     = useState(false);
  const [selectedMember, setSelectedMember]   = useState<ApprovedMember | null>(null);
  const [isWalkin,       setIsWalkin]         = useState(false);
  const [walkinName,     setWalkinName]       = useState("");
  const [walkinEmail,    setWalkinEmail]      = useState("");
  const [walkinPhone,    setWalkinPhone]      = useState("");
  const searchRef = useRef<HTMLDivElement>(null);

  // Catalogue
  const [activeCategory, setActiveCategory]   = useState("Membership Plans");
  const [allItems,        setAllItems]        = useState<BillingPlanItem[]>([]);
  const [itemsLoading,    setItemsLoading]    = useState(true);
  const [itemsError,      setItemsError]      = useState<string | null>(null);
  const [itemSearch,      setItemSearch]      = useState("");
  const [activeSubcat,    setActiveSubcat]    = useState("All");

  // Cart
  const [cartItems, setCartItems] = useState<CartItem[]>([]);
  // Track which item ids just got added (for button flash)
  const [justAdded, setJustAdded] = useState<Set<string>>(new Set());

  // Discount
  const [showDiscount,  setShowDiscount]  = useState(false);
  const [discountType,  setDiscountType]  = useState<DiscountType>("percentage");
  const [discountValue, setDiscountValue] = useState("");

  // Payment
  const [paymentStatus,  setPaymentStatus]  = useState<PaymentStatus>("paid");
  const [paymentMethod,  setPaymentMethod]  = useState<PaymentMethod>("UPI");
  const [amountPaid,     setAmountPaid]     = useState("");
  const [transactionRef, setTransactionRef] = useState("");
  const [notes,          setNotes]          = useState("");

  // Completion
  const [completing,       setCompleting]       = useState(false);
  const [completedInvoice, setCompletedInvoice] = useState<string | null>(null);
  // Kept alongside the number so the online-collection flow can act on this
  // exact invoice without staff re-finding it in the list.
  const [completedInvoiceId, setCompletedInvoiceId] = useState<string | null>(null);
  const [completedOutstanding, setCompletedOutstanding] = useState<number>(0);
  // What staff declared as "Paying now" — this is the figure the Razorpay QR
  // must collect, not the remaining balance.
  const [completedCollected, setCompletedCollected] = useState<number>(0);
  const [onlinePay, setOnlinePay] = useState<{
    loading: boolean;
    url: string | null;
    qrDataUrl: string | null;
    amount: number | null;
    error: string | null;
  }>({ loading: false, url: null, qrDataUrl: null, amount: null, error: null });
  const [error,            setError]            = useState<string | null>(null);

  // ── Load plan items (active branch catalogue) ─────────────────────
  useEffect(() => {
    async function fetchItems() {
      setItemsLoading(true);
      setItemsError(null);
      let query = supabase
        .from("billing_plan_items")
        .select("*")
        .eq("is_active", true)
        .order("sort_order", { ascending: true });
      if (activeLocationId) query = query.eq("location_id", activeLocationId);
      const { data, error: fetchError } = await query;
      if (fetchError) {
        console.error("Billing catalogue load error:", fetchError);
        setItemsError("Couldn't load the plan catalogue. Check your connection and reload. If this persists, sign out and sign in again.");
        setAllItems([]);
      } else {
        setAllItems((data as BillingPlanItem[]) || []);
      }
      setItemsLoading(false);
    }
    fetchItems();
  }, [supabase, activeLocationId]);

  // ── Customer search (debounced, active branch only) ─────────────────
  useEffect(() => {
    if (!customerSearch.trim() || customerSearch.length < 2) {
      setSearchResults([]); setShowDropdown(false); return;
    }
    const t = setTimeout(async () => {
      setSearchLoading(true);
      const q = customerSearch.trim();
      let searchQuery = supabase
        .from("approved_members")
        .select("id, full_name, email, phone_number, membership_status, location_id")
        .or(`full_name.ilike.%${q}%,email.ilike.%${q}%,phone_number.ilike.%${q}%`)
        .limit(8);
      if (activeLocationId) searchQuery = searchQuery.eq("location_id", activeLocationId);
      const { data } = await searchQuery;
      setSearchResults((data as ApprovedMember[]) || []);
      setShowDropdown(true);
      setSearchLoading(false);
    }, 300);
    return () => clearTimeout(t);
  }, [customerSearch, supabase, activeLocationId]);

  // Close dropdown on outside click
  useEffect(() => {
    const h = (e: MouseEvent) => {
      if (searchRef.current && !searchRef.current.contains(e.target as Node))
        setShowDropdown(false);
    };
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, []);

  // ── Derived catalogue data ──────────────────────────────
  const categoryItems = useMemo(
    () => allItems.filter((i) => i.category === activeCategory),
    [allItems, activeCategory]
  );

  const subcategories = useMemo(() => {
    const cats = [...new Set(categoryItems.map((i) => i.subcategory).filter(Boolean))] as string[];
    return cats.length ? ["All", ...cats] : [];
  }, [categoryItems]);

  const filteredItems = useMemo(() => {
    let items = categoryItems;
    if (activeSubcat !== "All" && subcategories.length)
      items = items.filter((i) => i.subcategory === activeSubcat);
    if (itemSearch.trim()) {
      const q = itemSearch.toLowerCase();
      items = items.filter(
        (i) => i.name.toLowerCase().includes(q) || (i.description || "").toLowerCase().includes(q)
      );
    }
    return items;
  }, [categoryItems, activeSubcat, itemSearch, subcategories]);

  // ── Cart map for quick lookup ────────────────────────────
  const cartMap = useMemo(() => {
    const m = new Map<string, CartItem>();
    cartItems.forEach((c) => m.set(c.id, c));
    return m;
  }, [cartItems]);

  // ── Totals ───────────────────────────────────────────────
  const subtotal = useMemo(
    () => cartItems.reduce((s, i) => s + i.unit_price * i.quantity, 0),
    [cartItems]
  );

  // Payment-method surcharge % (Settings → Payment Surcharges; defaults match legacy hardcoded values)
  const [surchargeRates, setSurchargeRates] = useState<Record<string, number>>({
    UPI: 4, Card: 2, Cash: 0, "Bank Transfer": 0,
  });
  useEffect(() => {
    fetch("/api/admin/settings/invoice")
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        const s = j?.settings;
        if (!s) return;
        setSurchargeRates({
          UPI: s.surcharge_upi ?? 4,
          Card: s.surcharge_card ?? 2,
          Cash: s.surcharge_cash ?? 0,
          "Bank Transfer": s.surcharge_bank_transfer ?? 0,
        });
      })
      .catch(() => {});
  }, []);

  const discountAmount = useMemo(() => {
    const val = parseFloat(discountValue);
    if (!showDiscount || !discountValue || isNaN(val) || val <= 0) return 0;
    return discountType === "percentage"
      ? Math.round((subtotal * Math.min(val, 100)) / 100 * 100) / 100
      : Math.min(val, subtotal);
  }, [subtotal, discountType, discountValue, showDiscount]);

  const baseTotal = Math.max(0, subtotal - discountAmount);

  // Payment method surcharge % from Settings → Payment Surcharges
  const surchargePercentage = surchargeRates[paymentMethod] ?? 0;
  const surchargeAmount = Math.round((baseTotal * (surchargePercentage / 100)) * 100) / 100;
  const grandTotal = baseTotal + surchargeAmount;

  // ── Collection maths ──────────────────────────────────────────────────────
  // "Fully paying" -> the exact grand total is collected.
  // "Due"          -> staff types what is being paid NOW; the balance is derived.
  //
  // The invoice status follows the money, not the toggle, so a part payment is
  // recorded as 'partial' instead of being mislabelled 'due'.
  const enteredAmount = parseFloat(amountPaid);
  const collectedNow =
    paymentStatus === "paid"
      ? grandTotal
      : Number.isFinite(enteredAmount)
        ? Math.min(grandTotal, Math.max(0, enteredAmount))
        : 0;
  const dueAfter = Math.max(0, grandTotal - collectedNow);
  const collectedStatus: "paid" | "partial" | "due" =
    grandTotal <= 0
      ? "due"
      : collectedNow >= grandTotal
        ? "paid"
        : collectedNow > 0
          ? "partial"
          : "due";

  // ── Category change ─────────────────────────────────────
  function handleCategoryChange(cat: string) {
    setActiveCategory(cat); setActiveSubcat("All"); setItemSearch("");
  }

  const [autoDiscountAlert, setAutoDiscountAlert] = useState<string | null>(null);
  const [appliedDiscountId, setAppliedDiscountId] = useState<string | null>(null);

  // ── Customer helpers ────────────────────────────────────
  async function handleSelectMember(m: ApprovedMember) {
    setSelectedMember(m); setIsWalkin(false);
    setCustomerSearch(""); setShowDropdown(false);
    setWalkinName(""); setWalkinEmail(""); setWalkinPhone("");
    setAutoDiscountAlert(null); setAppliedDiscountId(null);

    // Automatically detect active discount for member via API (service role bypasses RLS)
    try {
      const res = await fetch(`/api/admin/discounts?member_id=${m.id}`);
      const data = await res.json();
      const disc = data.activeDiscount;

      if (disc) {
        setShowDiscount(true);
        setDiscountType(disc.discount_type === "percentage" ? "percentage" : "flat");
        setDiscountValue(disc.discount_value.toString());
        setAppliedDiscountId(disc.id);
        const label = disc.discount_type === "percentage" ? `${disc.discount_value}%` : `₹${disc.discount_value.toLocaleString("en-IN")}`;
        setAutoDiscountAlert(`Active Discount Auto-Applied: ${label} (${disc.source} - ${disc.reason})`);
      } else {
        setShowDiscount(false);
        setDiscountValue("");
        setAppliedDiscountId(null);
      }
    } catch (err) {
      console.error("Error auto-checking member discount:", err);
    }
  }

  function handleWalkin() {
    setIsWalkin(true); setSelectedMember(null);
    setCustomerSearch(""); setShowDropdown(false);
    setAutoDiscountAlert(null); setAppliedDiscountId(null);
  }

  function clearCustomer() {
    setSelectedMember(null); setIsWalkin(false);
    setWalkinName(""); setWalkinEmail(""); setWalkinPhone(""); setCustomerSearch("");
    setAutoDiscountAlert(null); setAppliedDiscountId(null);
  }

  // ── Cart helpers ─────────────────────────────────────────
  function addToCart(item: BillingPlanItem) {
    if (item.stock_quantity !== null && item.stock_quantity !== undefined && item.stock_quantity <= 0) return;
    setCartItems((prev) => {
      const existing = prev.find((c) => c.id === item.id);
      if (existing) {
        if (item.stock_quantity !== null && item.stock_quantity !== undefined && existing.quantity >= item.stock_quantity) {
          return prev;
        }
        return prev.map((c) => c.id === item.id ? { ...c, quantity: c.quantity + 1 } : c);
      }
      return [...prev, {
        cartId: `${item.id}-${Date.now()}`,
        id: item.id, name: item.name, category: item.category,
        unit_price: item.price, quantity: 1,
        grants_member_dashboard_access: item.grants_member_dashboard_access,
        validity_days: item.validity_days, sessions: item.sessions,
        stock_quantity: item.stock_quantity,
      }];
    });
    // Flash the button green briefly
    setJustAdded((prev) => new Set(prev).add(item.id));
    setTimeout(() => setJustAdded((prev) => { const s = new Set(prev); s.delete(item.id); return s; }), 1200);
  }

  function updateQty(cartId: string, delta: number) {
    setCartItems((prev) => prev.map((c) => {
      if (c.cartId === cartId) {
        const targetQty = c.quantity + delta;
        if (delta > 0 && c.stock_quantity !== null && c.stock_quantity !== undefined && targetQty > c.stock_quantity) {
          return c;
        }
        return { ...c, quantity: Math.max(1, targetQty) };
      }
      return c;
    }));
  }

  function removeFromCart(cartId: string) {
    setCartItems((prev) => prev.filter((c) => c.cartId !== cartId));
  }

  // ── Reset ───────────────────────────────────────────────
  const resetBill = useCallback(() => {
    setSelectedMember(null); setIsWalkin(false);
    setWalkinName(""); setWalkinEmail(""); setWalkinPhone(""); setCustomerSearch("");
    setCartItems([]); setDiscountValue(""); setShowDiscount(false);
    setDiscountType("percentage"); setPaymentStatus("paid");
    setPaymentMethod("Cash"); setAmountPaid(""); setTransactionRef(""); setNotes("");
    setError(null); setCompletedInvoice(null);
    setCompletedInvoiceId(null);
    setCompletedOutstanding(0);
    setCompletedCollected(0);
    closeOnlinePay();
  }, []);

  // ── Complete Bill ────────────────────────────────────────
  async function handleCompleteBill() {
    setError(null);
    if (!selectedMember && !isWalkin)        { setError("Please select a customer or choose Walk-in."); return; }
    if (isWalkin && !walkinName.trim())       { setError("Please enter the walk-in customer's name."); return; }
    if (cartItems.length === 0)              { setError("Please add at least one item to the bill."); return; }
    if (paymentStatus === "due" && amountPaid.trim() !== "" && !Number.isFinite(parseFloat(amountPaid))) { setError("Enter a valid amount."); return; }
    if (paymentStatus === "due" && amountPaid.trim() !== "" && parseFloat(amountPaid) < 0) { setError("Amount cannot be negative."); return; }
    if (parseFloat(amountPaid) > grandTotal) { setError(`Amount cannot be more than the Grand Total of ${fmt(grandTotal)}.`); return; }
    // Branch gate: every record below is tagged with the active branch.
    if (!activeLocationId) { setError("Branch not resolved yet. Please wait a moment and try again."); return; }
    // Cross-branch guard: the selected member must belong to the active branch.
    if (selectedMember && (selectedMember as any).location_id && (selectedMember as any).location_id !== activeLocationId) {
      setError("The selected member belongs to another branch. Switch branch first.");
      return;
    }

    setCompleting(true);
    try {
      const { data: { user } } = await supabase.auth.getUser();

      // 1. Get or create customer
      let customerId: string;
      let approvedMemberId: string | null = selectedMember?.id || null;

      if (selectedMember) {
        const { data: ex } = await supabase.from("customers").select("id")
          .eq("approved_member_id", selectedMember.id).maybeSingle();
        if (ex) { customerId = ex.id; }
        else {
          const { data: nc, error: ce } = await supabase.from("customers").insert({
            full_name: selectedMember.full_name, email: selectedMember.email,
            phone_number: selectedMember.phone_number, is_walkin: false,
            approved_member_id: selectedMember.id,
            location_id: activeLocationId,
          }).select("id").single();
          if (ce) throw new Error("Failed to create customer: " + ce.message);
          customerId = nc!.id;
        }
      } else {
        const { data: nc, error: ce } = await supabase.from("customers").insert({
          full_name: walkinName.trim(), email: walkinEmail.trim() || null,
          phone_number: walkinPhone.trim() || null, is_walkin: true, approved_member_id: null,
          location_id: activeLocationId,
        }).select("id").single();
        if (ce) throw new Error("Failed to create customer: " + ce.message);
        customerId = nc!.id;
      }

      // 2. Invoice number generation via saved Invoice Settings
      let invNum = "";
      try {
        const res = await fetch("/api/admin/billing/invoice-number", { method: "POST" });
        if (res.ok) invNum = (await res.json()).invoiceNumber || "";
      } catch (err) {
        console.error("Failed to generate invoice number from settings:", err);
      }

      if (!invNum) {
        const { data: rpcNum } = await supabase.rpc("generate_invoice_number");
        invNum = rpcNum || `INV-${Date.now()}`;
      }

      // 3. Create invoice (tagged to the active branch)
      const { data: invoice, error: invErr } = await supabase.from("invoices").insert({
        invoice_number: invNum,
        customer_id: customerId,
        customer_name: selectedMember?.full_name || walkinName.trim(),
        customer_email: selectedMember?.email || walkinEmail.trim() || null,
        customer_phone: selectedMember?.phone_number || walkinPhone.trim() || null,
        location_id: activeLocationId,
        subtotal,
        discount_type:   showDiscount && discountValue ? discountType : null,
        discount_value:  showDiscount && discountValue ? parseFloat(discountValue) : 0,
        discount_amount: discountAmount,
        grand_total:     grandTotal,
        // Status follows the money. A part payment is 'partial', so the invoice
        // reflects the amount actually received instead of claiming 'due'.
        payment_status:  collectedStatus,
        payment_method:  collectedNow > 0 ? paymentMethod : null,
        amount_paid:     collectedNow,
        transaction_reference: transactionRef.trim() || null,
        notes: (() => {
          let n = notes.trim() || null;
          if (surchargeAmount > 0) {
            const sn = `[${paymentMethod} Surcharge (${surchargePercentage}%): ₹${surchargeAmount}]`;
            n = n ? `${n} ${sn}` : sn;
          }
          return n;
        })(),
        created_by: user?.id || null,
      }).select("id").single();
      const invoiceId = invoice!.id;

      // Mark applied member discount as used (active-branch row only)
      if (appliedDiscountId && showDiscount && discountAmount > 0) {
        let discQ = supabase
          .from("member_discounts")
          .update({
            status: "used",
            used_at: new Date().toISOString(),
            invoice_id: invoiceId,
          })
          .eq("id", appliedDiscountId);
        if (activeLocationId) discQ = discQ.eq("location_id", activeLocationId);
        await discQ;
      }

      // 4. Invoice items (tagged to the active branch)
      const { error: ie } = await supabase.from("invoice_items").insert(
        cartItems.map((item) => ({
          invoice_id: invoiceId, billing_plan_item_id: item.id,
          name: item.name, category: item.category, quantity: item.quantity,
          unit_price: item.unit_price, total_price: item.unit_price * item.quantity,
          grants_member_dashboard_access: item.grants_member_dashboard_access,
          validity_days: item.validity_days || null, sessions: item.sessions || null,
          location_id: activeLocationId,
        }))
      );
      if (ie) throw new Error("Items save failed: " + ie.message);

      // 5. Decrement product stock via server service role API & update local catalogue
      try {
        const stockItemsToDec = cartItems
          .filter((i) => i.id)
          .map((i) => ({ id: i.id, quantity: i.quantity }));
        if (stockItemsToDec.length > 0) {
          await fetch("/api/admin/billing/decrement-stock", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ items: stockItemsToDec }),
          });
          setAllItems((prev) =>
            prev.map((p) => {
              const bought = cartItems.find((c) => c.id === p.id);
              if (bought && p.stock_quantity !== null && p.stock_quantity !== undefined) {
                return { ...p, stock_quantity: Math.max(0, p.stock_quantity - bought.quantity) };
              }
              return p;
            })
          );
        }
      } catch (stockErr) {
        console.error("Stock decrement error:", stockErr);
      }

      // 6. Grant dashboard access for package items (regardless of partial/due payment)
      const eligibleItems = cartItems.filter((i) => i.grants_member_dashboard_access);
      if (eligibleItems.length > 0) {
          let targetMemberId = approvedMemberId;

          // Walk-in upgrade
          if (!targetMemberId) {
            const email = walkinEmail.trim().toLowerCase();
            if (email) {
              const { data: ex } = await supabase.from("approved_members").select("id, location_id").eq("email", email).maybeSingle();
              if (ex) {
                if ((ex as any).location_id && (ex as any).location_id !== activeLocationId) {
                  throw new Error("This email belongs to a member of another branch. Switch branch first.");
                }
                targetMemberId = ex.id;
                await supabase.from("customers").update({ approved_member_id: ex.id, is_walkin: false }).eq("id", customerId);
              } else {
                const { data: nm } = await supabase.from("approved_members").insert({
                  full_name: walkinName.trim(), email,
                  phone_number: walkinPhone.trim() || "",
                  membership_status: "active", membership_level: "Beginner",
                  location_id: activeLocationId,
                }).select("id").single();
                if (nm) {
                  targetMemberId = nm.id;
                  await supabase.from("customers").update({ approved_member_id: nm.id, is_walkin: false }).eq("id", customerId);
                }
              }
            }
          }

          if (targetMemberId) {
            const { data: savedItems } = await supabase.from("invoice_items")
              .select("id, name, category, validity_days, sessions, billing_plan_item_id")
              .eq("invoice_id", invoiceId).eq("grants_member_dashboard_access", true);

            if (savedItems?.length) {
              const today = formatYmdLocal(new Date());
              await supabase.from("member_purchased_plans").insert(
                savedItems.map((si) => {
                  const ci = cartItems.find((c) => c.id === si.billing_plan_item_id);
                  const total = si.sessions && ci ? si.sessions * ci.quantity : null;
                  const validUntil = si.validity_days
                    ? addDaysYmd(today, si.validity_days)
                    : null;
                  return {
                    approved_member_id: targetMemberId,
                    invoice_id: invoiceId, invoice_item_id: si.id,
                    plan_name: si.name, category: si.category,
                    sessions_total: total, sessions_remaining: total,
                    valid_from: today, valid_until: validUntil, status: "active",
                    location_id: activeLocationId,
                  };
                })
              );
              await supabase.from("approved_members")
                .update({ membership_status: "active" })
                .eq("id", targetMemberId);
            }
          }
        }

      // Update local stock state
      setAllItems((prev) => prev.map((item) => {
        const ci = cartItems.find((c) => c.id === item.id);
        if (ci && item.stock_quantity !== null)
          return { ...item, stock_quantity: Math.max(0, item.stock_quantity - ci.quantity) };
        return item;
      }));

      setCompletedInvoice(invNum);
      setCompletedInvoiceId(invoiceId);
      setCompletedOutstanding(dueAfter);
      setCompletedCollected(collectedNow);

      // Trigger Web Push notification to Admin & Member if payment was collected
      if (collectedNow > 0) {
        fetch("/api/push/notify-payment", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            amount: collectedNow,
            memberName: selectedMember?.full_name || walkinName.trim() || "Customer",
            memberId: selectedMember?.id || null,
            invoiceNumber: invNum,
            paymentMethod: paymentMethod,
          }),
        }).catch((err) => console.error("Push payment alert error:", err));
      }
    } catch (err: unknown) {
      setError((err as Error).message || "Failed to complete bill.");
    } finally {
      setCompleting(false);
    }
  }

  const cartCount = cartItems.reduce((s, i) => s + i.quantity, 0);

  // ── Online collection for the invoice just created ────────────────────
  // Creates a Razorpay Payment Link for the outstanding balance and renders it
  // as a QR for the member to scan. The webhook settles the invoice when
  // Razorpay confirms the payment.
  async function collectOnline() {
    if (!completedInvoiceId) return;
    setOnlinePay((p) => ({ ...p, loading: true, error: null, qrDataUrl: null }));
    try {
      const res = await fetch("/api/admin/billing/payment-link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          invoiceId: completedInvoiceId,
          // The QR must collect exactly what staff declared as "Paying now".
          ...(completedCollected > 0 ? { amountRupees: completedCollected } : {}),
        }),
      });
      const body = await res.json();
      if (!res.ok) {
        setOnlinePay((p) => ({ ...p, loading: false, error: body.error || "Could not create the payment link." }));
        return;
      }
      if (body.alreadyPaid || !body.url) {
        setOnlinePay({ loading: false, url: null, qrDataUrl: null, amount: 0, error: null });
        return;
      }
      const qr = await QRCode.toDataURL(body.url, {
        width: 300,
        margin: 1,
        color: { dark: "#000000", light: "#FFFFFF" },
      });
      setOnlinePay({ loading: false, url: body.url, qrDataUrl: qr, amount: body.amount, error: null });
    } catch {
      setOnlinePay({ loading: false, url: null, qrDataUrl: null, amount: null, error: "Network error while creating the payment link." });
    }
  }

  function closeOnlinePay() {
    setOnlinePay({ loading: false, url: null, qrDataUrl: null, amount: null, error: null });
  }
  const customerLabel = selectedMember?.full_name || (isWalkin && walkinName ? walkinName : null);

  // ─────────────────────────────────────────────────────────────────────────────
  return (
    <div className="animate-fade-in min-w-0 max-w-full overflow-hidden">
      {/* Page title */}
      <div className="mb-1">
        <h1 className="text-2xl font-light text-fg">
          Billing <span className="font-medium">Point of Sale</span>
        </h1>
        <p className="text-sm text-fg-4 mt-0.5">
          Create bills for members, walk-ins, and new registrations
        </p>
      </div>

      <BillingSubNav />

      {/* Success banner */}
      {completedInvoice && (
        <div className="mb-4 p-4 rounded-2xl bg-green-500/10 border border-green-500/20 flex flex-col sm:flex-row sm:items-center justify-between gap-3 animate-fade-in">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-full bg-green-500 flex items-center justify-center flex-shrink-0">
              <svg className="w-5 h-5 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M5 13l4 4L19 7" />
              </svg>
            </div>
            <div>
              <p className="font-semibold text-green-600 text-sm">Bill completed!</p>
              <p className="text-xs text-green-600/70 break-all">
                Invoice <span className="font-mono font-bold break-all">{completedInvoice}</span> generated
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            {completedInvoiceId && !onlinePay.qrDataUrl && (
              <button
                onClick={collectOnline}
                disabled={onlinePay.loading}
                className="px-4 py-2 rounded-xl bg-rail text-white text-xs font-bold hover:bg-rail/90 transition-colors disabled:opacity-50 flex-shrink-0"
              >
                {onlinePay.loading ? "Creating link…" : "Collect payment online"}
              </button>
            )}
            <Link href="/admin/billing/invoices" className="text-xs text-green-600 underline">View Invoice</Link>
            <button onClick={resetBill} className="px-4 py-2 rounded-xl bg-green-500 text-white text-sm font-semibold hover:bg-green-500/80 transition-colors flex-shrink-0">
              New Bill
            </button>
          </div>
        </div>
      )}

      {/* Online collection panel — appears after Complete Bill when a balance is due */}
      {(onlinePay.error || onlinePay.qrDataUrl) && (
        <div className="mb-4 rounded-2xl border border-line bg-surface p-4 sm:p-5 animate-fade-in">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-sm font-bold text-fg">Collect payment online</p>
              <p className="text-[11px] text-fg-3 mt-0.5">
                Invoice <span className="font-mono font-bold">{completedInvoice}</span>
                {completedCollected > 0 && (
                  <> · collecting <span className="font-mono font-bold">{fmt(completedCollected)}</span></>
                )}
                {completedOutstanding > 0 && (
                  <> · balance due <span className="font-mono font-bold text-amber-600">{fmt(completedOutstanding)}</span></>
                )}
              </p>
            </div>
            <button onClick={closeOnlinePay} className="text-xs font-bold text-fg-4 hover:text-fg shrink-0">✕</button>
          </div>

          {onlinePay.error && (
            <p className="mt-3 rounded-xl bg-red-500/10 border border-red-500/25 px-3 py-2 text-[11px] font-semibold text-red-600">
              {onlinePay.error}
            </p>
          )}

          {onlinePay.qrDataUrl && (
            <div className="mt-4 flex flex-col sm:flex-row gap-5 items-start">
              <div className="mx-auto sm:mx-0 shrink-0 rounded-xl border border-line bg-white p-2">
                <img src={onlinePay.qrDataUrl} alt="Payment QR code" className="w-[240px] h-[240px]" />
              </div>
              <div className="min-w-0 text-[11px] text-fg-3 space-y-2">
                <p className="font-semibold text-fg">Ask the member to scan this code</p>
                <ol className="space-y-1 list-decimal pl-4 marker:text-fg-4">
                  <li>Open their UPI app (GPay, PhonePe, Paytm) or the camera</li>
                  <li>Scan the QR code above</li>
                  <li>Choose UPI and pay the exact amount shown</li>
                </ol>
                <p className="text-[11px] text-fg-4">
                {onlinePay.amount && onlinePay.amount > 0 && (
                  <>The QR collects exactly{" "}
                    <span className="font-mono font-bold text-fg-3">{fmt(onlinePay.amount)}</span>. </>
                )}
                The invoice is marked paid automatically once Razorpay confirms the payment.
                {completedOutstanding > 0 && onlinePay.amount === completedOutstanding && (
                  <> A balance of <span className="font-mono font-bold text-amber-600">{fmt(completedOutstanding)}</span> stays due.</>
                )}
              </p>
                {onlinePay.url && (
                  <p className="pt-1">
                    <span className="text-fg-4">Link: </span>
                    <a
                      href={onlinePay.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="font-mono text-accent underline underline-offset-2 break-all"
                    >
                      {onlinePay.url}
                    </a>
                  </p>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Error banner */}
      {error && (
        <div className="mb-4 p-3 rounded-xl bg-red-500/10 border border-red-400/20 text-red-500 text-sm flex items-start sm:items-center gap-2 flex-wrap break-words">
          <svg className="w-4 h-4 flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
          </svg>
          {error}
          <button onClick={() => setError(null)} className="ml-auto text-red-500/60 hover:text-red-500">✕</button>
        </div>
      )}

      {/* 3-panel layout */}
      <div className="flex flex-col lg:flex-row gap-3 min-h-0 lg:h-[calc(100vh-12rem)] pb-2">

        {/* ── LEFT PANEL ─────────────────────────────────── */}
        <div className="w-full lg:w-[260px] flex-shrink-0 bg-surface rounded-2xl border border-line flex flex-col overflow-y-auto shadow-sm">

          {/* Customer section */}
          <div className="p-4 border-b border-line flex-shrink-0">
            <p className="text-[10px] font-bold text-fg-5 uppercase tracking-widest mb-3">
              Customer
            </p>

            {/* No customer yet */}
            {!selectedMember && !isWalkin && (
              <div ref={searchRef} className="space-y-2">
                <div className="relative">
                  <svg className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-fg-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-4.35-4.35M17 11A6 6 0 105 11a6 6 0 0012 0z" />
                  </svg>
                  <input
                    type="text" value={customerSearch}
                    onChange={(e) => setCustomerSearch(e.target.value)}
                    onFocus={() => searchResults.length > 0 && setShowDropdown(true)}
                    placeholder="Search member…"
                    className="w-full pl-9 pr-3 py-2.5 rounded-xl border border-line bg-surface-2/50 text-sm text-fg placeholder:text-fg-5 focus:outline-none focus:ring-1 focus:ring-accent transition-all"
                  />
                  {searchLoading && (
                    <div className="absolute right-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 border-2 border-accent/30 border-t-text-gold rounded-full animate-spin" />
                  )}

                  {/* Dropdown */}
                  {showDropdown && (
                    <div className="absolute z-50 top-full left-0 right-0 mt-1 bg-surface rounded-xl border border-line/60 shadow-xl overflow-hidden max-h-56 overflow-y-auto">
                      {searchResults.length === 0 ? (
                        <p className="text-xs text-fg-5 text-center py-3">No members found</p>
                      ) : (
                        searchResults.map((m) => (
                          <button key={m.id} onClick={() => handleSelectMember(m)}
                            className="w-full text-left px-3 py-2.5 hover:bg-surface-2/70 transition-colors border-b border-line last:border-0"
                          >
                            <p className="text-sm font-semibold text-fg leading-tight">{m.full_name}</p>
                            <p className="text-xs text-fg-5 mt-0.5">{m.phone_number}</p>
                          </button>
                        ))
                      )}
                    </div>
                  )}
                </div>

                <button onClick={handleWalkin}
                  className="w-full py-2.5 rounded-xl border border-dashed border-line text-fg-4 text-sm font-medium hover:border-accent/40 hover:text-fg hover:bg-surface-2/50 transition-all flex items-center justify-center gap-1.5"
                >
                  <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M12 4v16m8-8H4" />
                  </svg>
                  Walk-in / Non-member
                </button>
              </div>
            )}

            {/* Member selected chip */}
            {selectedMember && (
              <div className="flex items-center gap-2 p-3 rounded-xl bg-rail text-white">
                <div className="w-8 h-8 rounded-full bg-surface/20 flex items-center justify-center text-xs font-bold flex-shrink-0">
                  {selectedMember.full_name.charAt(0).toUpperCase()}
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-semibold leading-tight truncate">{selectedMember.full_name}</p>
                  <p className="text-[10px] text-white/50 truncate">{selectedMember.phone_number}</p>
                </div>
                <button onClick={clearCustomer} className="text-white/40 hover:text-white transition-colors flex-shrink-0" title="Change">
                  <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              </div>
            )}

            {/* Walk-in fields */}
            {isWalkin && (
              <div className="space-y-2">
                <div className="flex items-center justify-between mb-2">
                  <span className="text-xs font-semibold text-accent">Walk-in Customer</span>
                  <button onClick={clearCustomer} className="text-xs text-red-500 hover:underline">Cancel</button>
                </div>
                <input type="text" value={walkinName} onChange={(e) => setWalkinName(e.target.value)}
                  placeholder="Name *"
                  className="w-full px-3 py-2.5 rounded-xl border border-line bg-surface-2/50 text-sm text-fg placeholder:text-fg-5 focus:outline-none focus:ring-1 focus:ring-accent"
                />
                <input type="email" value={walkinEmail} onChange={(e) => setWalkinEmail(e.target.value)}
                  placeholder="Email (for plan access)"
                  className="w-full px-3 py-2.5 rounded-xl border border-line bg-surface-2/50 text-sm text-fg placeholder:text-fg-5 focus:outline-none focus:ring-1 focus:ring-accent"
                />
                <input type="tel" value={walkinPhone} onChange={(e) => setWalkinPhone(e.target.value)}
                  placeholder="Phone (optional)"
                  className="w-full px-3 py-2.5 rounded-xl border border-line bg-surface-2/50 text-sm text-fg placeholder:text-fg-5 focus:outline-none focus:ring-1 focus:ring-accent"
                />
              </div>
            )}
          </div>

          {/* Categories list */}
          <div className="flex-1 overflow-y-auto p-3">
            <p className="text-[10px] font-bold text-fg-5 uppercase tracking-widest px-2 mb-2">
              Categories
            </p>
            {CATEGORIES.map((cat) => {
              const count = allItems.filter((i) => i.category === cat.id).length;
              return (
                <button key={cat.id} onClick={() => handleCategoryChange(cat.id)}
                  className={`w-full flex items-center justify-between px-3.5 py-2.5 rounded-xl text-sm font-medium transition-all mb-0.5 ${
                    activeCategory === cat.id
                      ? "bg-rail text-white font-semibold"
                      : "text-fg-3 hover:text-fg hover:bg-hover"
                  }`}
                >
                  <span className="text-left">{cat.label}</span>
                  {count > 0 && (
                    <span className={`text-[10px] px-1.5 py-0.5 rounded-full font-bold ${
                      activeCategory === cat.id ? "bg-surface/20 text-white" : "bg-line/60 text-fg-5"
                    }`}>{count}</span>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {/* ── MIDDLE PANEL ─────────────────────────────────── */}
        <div className="flex-1 bg-surface rounded-2xl border border-line flex flex-col overflow-hidden min-w-0 shadow-sm">
          {/* Header */}
          <div className="p-3 sm:p-4 border-b border-line flex-shrink-0">
            <div className="flex flex-col xs:flex-row xs:items-center justify-between gap-1 mb-3">
              <h2 className="font-semibold text-fg truncate min-w-0">{CATEGORIES.find((c) => c.id === activeCategory)?.label}</h2>
              <span className="text-xs text-fg-5 flex-shrink-0">{filteredItems.length} item{filteredItems.length !== 1 ? "s" : ""}</span>
            </div>
            <div className="relative">
              <svg className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-fg-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-4.35-4.35M17 11A6 6 0 105 11a6 6 0 0012 0z" />
              </svg>
              <input type="text" value={itemSearch} onChange={(e) => setItemSearch(e.target.value)}
                placeholder={`Search ${CATEGORIES.find((c) => c.id === activeCategory)?.label.toLowerCase()}…`}
                className="w-full pl-9 pr-3 py-2.5 rounded-xl border border-line bg-surface-2/50 text-sm text-fg placeholder:text-fg-5 focus:outline-none focus:ring-1 focus:ring-accent transition-all"
              />
            </div>
            {subcategories.length > 0 && (
              <div className="flex items-center gap-1.5 mt-2.5 flex-wrap">
                {subcategories.map((sc) => (
                  <button key={sc} onClick={() => setActiveSubcat(sc)}
                    className={`px-3 py-1 rounded-full text-xs font-medium transition-all ${
                      activeSubcat === sc
                        ? "bg-rail text-white"
                        : "bg-line/40 text-fg-3 hover:bg-brand-sand"
                    }`}
                  >{sc}</button>
                ))}
              </div>
            )}
          </div>

          {/* Items grid */}
          <div className="flex-1 overflow-y-auto p-3 sm:p-4">
            {itemsError && (
              <div className="mb-3 bg-red-500/10 border border-red-500/25 text-red-500 text-xs rounded-xl px-3 py-2">{itemsError}</div>
            )}
            {itemsLoading ? (
              <div className="flex items-center justify-center h-full">
                <div className="flex flex-col items-center gap-2">
                  <div className="w-6 h-6 border-2 border-accent/30 border-t-text-gold rounded-full animate-spin" />
                  <p className="text-xs text-fg-5">Loading…</p>
                </div>
              </div>
            ) : filteredItems.length === 0 ? (
              <div className="flex flex-col items-center justify-center h-full text-center">
                <div className="w-12 h-12 rounded-full bg-line/40 flex items-center justify-center mb-3 text-fg-5">
                  <svg className="w-6 h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M21 21l-4.35-4.35M17 11A6 6 0 105 11a6 6 0 0012 0z" />
                  </svg>
                </div>
                <p className="text-sm text-fg-5">
                  {itemSearch ? "No items match your search" : "No items in this category yet"}
                </p>
                <Link href="/admin/billing/plan-items" className="text-xs text-accent hover:underline mt-1">
                  + Add items in Plan Catalogue
                </Link>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {filteredItems.map((item) => (
                  <PlanItemCard
                    key={item.id}
                    item={item}
                    cartItem={cartMap.get(item.id)}
                    justAdded={justAdded.has(item.id)}
                    onAdd={() => addToCart(item)}
                    onIncrement={() => {
                      const ci = cartMap.get(item.id);
                      if (ci) updateQty(ci.cartId, 1); else addToCart(item);
                    }}
                    onDecrement={() => {
                      const ci = cartMap.get(item.id);
                      if (!ci) return;
                      if (ci.quantity === 1) removeFromCart(ci.cartId);
                      else updateQty(ci.cartId, -1);
                    }}
                  />
                ))}
              </div>
            )}
          </div>
        </div>

        {/* ── RIGHT PANEL ──────────────────────────────────── */}
        <div className="w-full lg:w-[360px] flex-shrink-0 bg-surface rounded-2xl border border-line flex flex-col overflow-hidden shadow-sm h-auto lg:h-full min-h-0">

          {/* Header — shows who the bill is for */}
          <div className="p-3 sm:p-4 border-b border-line flex-shrink-0 bg-surface">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2">
                <svg className="w-4 h-4 text-fg-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5H7a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2" />
                </svg>
                <span className="font-semibold text-fg text-sm">Current Bill</span>
              </div>
              {cartCount > 0 && (
                <span className="bg-accent text-white text-xs font-bold px-2 py-0.5 rounded-full">
                  {cartCount} item{cartCount !== 1 ? "s" : ""}
                </span>
              )}
            </div>
            {/* Customer indicator & Discount Status text */}
            {customerLabel && (
              <div className="mt-2 space-y-1.5 min-w-0">
                <div className="flex items-center gap-1.5 text-xs text-fg-4 min-w-0">
                  <svg className="w-3.5 h-3.5 flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" />
                  </svg>
                  <span className="truncate min-w-0">Bill for <span className="font-semibold text-fg">{customerLabel}</span></span>
                </div>

                {/* Member Discount Status Text */}
                {selectedMember && (
                  appliedDiscountId ? (
                    <div className="p-2 bg-emerald-500/10 border border-emerald-500/20 rounded-xl text-xs text-emerald-600 font-bold flex items-center justify-between gap-2 flex-wrap min-w-0">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <svg className="w-3.5 h-3.5 text-emerald-500 flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M7 7h.01M17 17h.01M7 7l10 10M7 7a4 4 0 115.657 5.657M17 17a4 4 0 11-5.657-5.657" />
                        </svg>
                        <span className="truncate">Discount: {discountType === "percentage" ? `${discountValue}% OFF` : `₹${parseFloat(discountValue || "0").toLocaleString("en-IN")} OFF`}</span>
                      </div>
                      {discountAmount > 0 && <span className="font-black text-emerald-600 flex-shrink-0">−{fmt(discountAmount)}</span>}
                    </div>
                  ) : (
                    <div className="text-[11px] font-medium text-fg-4 px-1">
                      Discount: <span className="text-fg-5">No active discount</span>
                    </div>
                  )
                )}
              </div>
            )}
          </div>

          {/* Scrollable Body: Cart Items + Discount + Totals + Payment Options */}
          <div className="flex-1 overflow-y-auto min-h-0 p-3 space-y-3">
            {/* Cart items */}
            <div>
              {cartItems.length === 0 ? (
                <div className="flex flex-col items-center justify-center text-center py-8">
                  <div className="w-14 h-14 rounded-2xl bg-brand-sand/30 flex items-center justify-center mb-3">
                    <svg className="w-7 h-7 text-fg/15" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M3 3h2l.4 2M7 13h10l4-8H5.4M7 13l-1.4 7h12.8M7 13l-.4-2M17 21a2 2 0 100-4 2 2 0 000 4zm-10 0a2 2 0 100-4 2 2 0 000 4z" />
                    </svg>
                  </div>
                  <p className="text-sm font-medium text-fg-5">No items added</p>
                  <p className="text-xs text-fg/20 mt-0.5">Select items from the catalogue</p>
                </div>
              ) : (
                <div className="space-y-2">
                  {cartItems.map((item) => (
                    <div key={item.cartId} className="flex items-start gap-2 p-2.5 rounded-xl bg-surface-2/50 border border-line hover:border-line transition-colors">
                      <div className="flex-1 min-w-0">
                        <p className="text-xs font-semibold text-fg leading-tight">{item.name}</p>
                        <p className="text-[10px] text-fg-5 mt-0.5">{fmt(item.unit_price)} each</p>
                      </div>
                      <div className="flex items-center gap-1 flex-shrink-0">
                        <button onClick={() => updateQty(item.cartId, -1)}
                          className="w-6 h-6 rounded-lg bg-line/60 text-fg text-sm flex items-center justify-center hover:bg-brand-sand transition-colors font-bold">−</button>
                        <span className="text-sm font-bold text-fg w-5 text-center">{item.quantity}</span>
                        <button onClick={() => updateQty(item.cartId, 1)}
                          className="w-6 h-6 rounded-lg bg-line/60 text-fg text-sm flex items-center justify-center hover:bg-brand-sand transition-colors font-bold">+</button>
                      </div>
                      <div className="flex-shrink-0 flex flex-col items-end gap-1">
                        <span className="text-xs font-bold text-fg break-all">{fmt(item.unit_price * item.quantity)}</span>
                        <button onClick={() => removeFromCart(item.cartId)} className="text-red-500/40 hover:text-red-500 transition-colors">
                          <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                          </svg>
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Totals Breakdown & Payment */}
            <div className="border-t border-line pt-3 space-y-3">
              {/* Apply Discount Box */}
              <div className="p-2.5 rounded-xl bg-surface-2/60 border border-line space-y-2">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <button
                    type="button"
                    onClick={() => {
                      if (showDiscount) {
                        setShowDiscount(false);
                        setDiscountValue("");
                      } else {
                        setShowDiscount(true);
                      }
                    }}
                    className="text-xs font-bold text-accent hover:underline flex items-center gap-1.5"
                  >
                    <span>🏷️</span>
                    <span>{showDiscount ? "Remove Discount" : "+ Apply Manual Discount"}</span>
                  </button>
                  {showDiscount && discountValue && (
                    <span className="text-[10px] text-emerald-500 font-bold break-all">
                      {discountType === "percentage" ? `${discountValue}% OFF` : `₹${discountValue} OFF`}
                    </span>
                  )}
                </div>

                {showDiscount && (
                  <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 pt-1">
                    <select
                      value={discountType}
                      onChange={(e) => setDiscountType(e.target.value as any)}
                      className="px-2 py-1.5 rounded-lg border border-line bg-surface text-xs font-semibold text-fg outline-none"
                    >
                      <option value="percentage">% OFF</option>
                      <option value="flat">₹ OFF</option>
                    </select>
                    <input
                      type="number"
                      min="0"
                      placeholder={discountType === "percentage" ? "e.g. 10" : "e.g. 500"}
                      value={discountValue}
                      onChange={(e) => setDiscountValue(e.target.value)}
                      className="flex-1 px-3 py-1.5 rounded-lg border border-line bg-surface text-xs font-bold text-fg outline-none"
                    />
                  </div>
                )}
              </div>

              {/* Totals */}
              <div className="space-y-1.5 px-1">
                <div className="flex items-center justify-between gap-2 text-xs text-fg-4">
                  <span>Subtotal</span><span className="break-all">{fmt(subtotal)}</span>
                </div>

                {discountAmount > 0 && (
                  <div className="flex items-center justify-between gap-2 flex-wrap text-xs text-emerald-600 font-bold">
                    <span className="min-w-0 break-words">Member Discount ({discountType === "percentage" ? discountValue + "% OFF" : fmt(parseFloat(discountValue))})</span>
                    <span className="flex-shrink-0">− {fmt(discountAmount)}</span>
                  </div>
                )}

                {surchargeAmount > 0 && (
                  <div className="flex items-center justify-between gap-2 flex-wrap text-xs text-amber-600 font-bold">
                    <span className="min-w-0 break-words">{paymentMethod} Surcharge ({surchargePercentage}%)</span>
                    <span className="flex-shrink-0">+ {fmt(surchargeAmount)}</span>
                  </div>
                )}
              </div>

              {/* Payment */}
              <div className="space-y-2.5">

                {/* Grand Total */}
                <div className="flex items-center justify-between gap-2 rounded-2xl border border-line bg-surface px-3.5 py-3">
                  <span className="text-xs font-extrabold uppercase tracking-wider text-fg-4">
                    Grand Total
                  </span>
                  <span className="text-xl font-black text-accent">{fmt(grandTotal)}</span>
                </div>

                {/* Two options: Fully paying (default) / Due */}
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    onClick={() => { setPaymentStatus("paid"); setAmountPaid(""); }}
                    className={`py-3 rounded-2xl text-xs font-extrabold transition-colors ${
                      paymentStatus === "paid"
                        ? "bg-rail text-white"
                        : "bg-surface border border-line text-fg-3 hover:bg-hover"
                    }`}
                  >
                    Fully paying
                  </button>
                  <button
                    type="button"
                    onClick={() => setPaymentStatus("due")}
                    className={`py-3 rounded-2xl text-xs font-extrabold transition-colors ${
                      paymentStatus === "due"
                        ? "bg-amber-500 text-white"
                        : "bg-surface border border-line text-fg-3 hover:bg-hover"
                    }`}
                  >
                    Due
                  </button>
                </div>

                {/* Fully paying: the exact Grand Total is due, nothing to type */}
                {paymentStatus === "paid" ? (
                  <div className="rounded-2xl border border-emerald-500/30 bg-emerald-500/5 p-3.5 space-y-1">
                    <p className="text-[10px] font-bold uppercase tracking-wider text-emerald-700/80">
                      Amount to be paid in full
                    </p>
                    <p className="text-2xl font-black text-emerald-600">
                      {fmt(grandTotal)}
                    </p>
                    <p className="text-[11px] text-fg-4">
                      Nothing will be left due on this invoice.
                    </p>
                  </div>
                ) : (
                  /* Due: type what is being paid now, the balance is derived beside it */
                  <div className="rounded-2xl border border-amber-500/30 bg-amber-500/5 p-3.5 space-y-2.5">
                    <div className="grid grid-cols-2 gap-2.5">
                      <div>
                        <label className="block text-[10px] font-bold uppercase tracking-wider text-amber-700/80 mb-1.5">
                          Paying now
                        </label>
                        <div className="relative">
                          <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm font-bold text-fg-4 pointer-events-none">
                            ₹
                          </span>
                          <input
                            type="number"
                            inputMode="decimal"
                            min={0}
                            max={grandTotal}
                            value={amountPaid}
                            onChange={(e) => setAmountPaid(e.target.value)}
                            placeholder="0"
                            className="w-full pl-7 pr-2 py-3 rounded-xl border border-line bg-surface text-lg font-black text-fg placeholder:text-fg-5/60 focus:outline-none focus:ring-2 focus:ring-amber-500/30 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                          />
                        </div>
                      </div>
                      <div>
                        <label className="block text-[10px] font-bold uppercase tracking-wider text-amber-700/80 mb-1.5">
                          Due after
                        </label>
                        <div className="px-3 py-3 rounded-xl border border-amber-500/30 bg-amber-500/10">
                          <p className="text-lg font-black text-amber-600 break-all">
                            {fmt(dueAfter)}
                          </p>
                        </div>
                      </div>
                    </div>

                    {parseFloat(amountPaid) > grandTotal && (
                      <p className="text-[11px] font-bold text-red-600">
                        That is more than the Grand Total. It will be capped at{" "}
                        {fmt(grandTotal)}.
                      </p>
                    )}

                    <div className="flex gap-1.5 flex-wrap">
                      {[grandTotal, Math.round(grandTotal / 2), 0].map((v, i) => {
                        const active = collectedNow === v;
                        const label = i === 0 ? "Full" : i === 1 ? "Half" : "Nothing";
                        return (
                          <button
                            key={label}
                            type="button"
                            onClick={() => setAmountPaid(v === 0 ? "" : String(v))}
                            disabled={v === 0 && collectedNow === 0}
                            className={`flex-1 py-1.5 rounded-lg text-[11px] font-bold transition-colors disabled:opacity-40 ${
                              active ? "bg-amber-500 text-white" : "bg-surface border border-line text-fg-3 hover:bg-hover"
                            }`}
                          >
                            {label}
                            {v > 0 && <span className="ml-1 opacity-70">{fmt(v)}</span>}
                          </button>
                        );
                      })}
                    </div>

                    <p className="text-[11px] leading-relaxed text-fg-4">
                      <span className="font-bold text-amber-600">{fmt(collectedNow)}</span>{" "}
                      is being collected now and{" "}
                      <span className="font-bold text-amber-600">{fmt(dueAfter)}</span>{" "}
                      stays due on the invoice.
                    </p>
                  </div>
                )}

                {/* Method - UPI first and selected by default */}
                <div>
                  <label className="block text-[10px] font-bold uppercase tracking-wider text-fg-4 mb-1.5">
                    Paid by
                  </label>
                  <div className="grid grid-cols-4 gap-1.5">
                    {PAYMENT_METHODS.map((m) => {
                      const rate = surchargeRates[m] ?? 0;
                      const badge = rate > 0 ? `+${rate}%` : null;
                      return (
                        <button
                          key={m}
                          type="button"
                          onClick={() => setPaymentMethod(m)}
                          className={`py-2.5 rounded-xl text-[11px] font-bold transition-colors flex items-center justify-center gap-1 ${
                            paymentMethod === m
                              ? "bg-rail text-white shadow-xs"
                              : "bg-surface border border-line text-fg-3 hover:bg-hover"
                          }`}
                        >
                          <span>{m}</span>
                          {badge && (
                            <span
                              className={`text-[9px] px-1 py-0.2 rounded-md font-extrabold ${
                                paymentMethod === m ? "bg-white/20 text-white" : "bg-accent/10 text-accent"
                              }`}
                            >
                              {badge}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {collectedNow > 0 && paymentMethod !== "Cash" && (
                  <input
                    type="text"
                    value={transactionRef}
                    onChange={(e) => setTransactionRef(e.target.value)}
                    placeholder="Transaction ref / UTR (optional)"
                    className="w-full px-3 py-2.5 rounded-xl border border-line bg-surface-2/50 text-xs text-fg placeholder:text-fg-5 focus:outline-none focus:ring-1 focus:ring-accent"
                  />
                )}

                <textarea value={notes} onChange={(e) => setNotes(e.target.value)}
                  placeholder="Notes (optional)" rows={1}
                  className="w-full px-3 py-2 rounded-xl border border-line bg-surface-2/50 text-xs text-fg placeholder:text-fg-5 focus:outline-none focus:ring-1 focus:ring-accent resize-none"
                />
              </div>
            </div>
          </div>

          {/* Sticky Bottom Action Bar (Complete Bill Button - ALWAYS VISIBLE!) */}
          <div className="p-3 sm:p-3 border-t border-line bg-surface flex-shrink-0 shadow-lg">
            <button
              onClick={handleCompleteBill}
              disabled={completing || !!completedInvoice || !hasPerm("billing.create")}
              className={`w-full py-3 sm:py-3.5 rounded-xl font-bold text-sm transition-colors flex items-center justify-center gap-2 flex-wrap shadow-md ${
                hasPerm("billing.create")
                  ? "bg-accent text-white hover:bg-accent-2 shadow-accent/20"
                  : "bg-accent/40 text-white/60 cursor-not-allowed opacity-50"
              }`}
              title={hasPerm("billing.create") ? "" : "Requires billing.create permission"}
            >
              {completing ? (
                <><div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />Processing…</>
              ) : !hasPerm("billing.create") ? (
                <span className="flex items-center justify-center gap-1.5"><svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" /></svg>Complete Bill (Permission Required)</span>
              ) : (
                <><svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M5 13l4 4L19 7" />
                </svg>Complete Bill — {fmt(grandTotal)}</>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── Plan Item Card ───────────────────────────────────────────────────────────
// Shows current cart quantity inline — no separate "already added" confusion

function PlanItemCard({
  item, cartItem, justAdded, onAdd, onIncrement, onDecrement,
}: {
  item: BillingPlanItem;
  cartItem?: CartItem;
  justAdded: boolean;
  onAdd: () => void;
  onIncrement: () => void;
  onDecrement: () => void;
}) {
  const perSession = item.sessions && item.sessions > 0
    ? Math.round(item.price / item.sessions) : null;

  const outOfStock = item.stock_quantity !== null &&
    item.stock_quantity !== undefined && item.stock_quantity <= 0;

  return (
    <div className={`rounded-xl p-3.5 border flex flex-col gap-2 transition-all ${
      cartItem
        ? "bg-rail/3 border-fg/20 shadow-sm"
        : "bg-surface-2/40 border-line hover:border-line"
    }`}>
      {/* Top badges row */}
      <div className="flex items-center gap-1 flex-wrap">
        {item.subcategory && (
          <span className="text-[10px] bg-accent/10 text-accent px-2 py-0.5 rounded-full font-semibold">
            {item.subcategory}
          </span>
        )}
        {cartItem && (
          <span className="text-[10px] bg-rail text-white px-2 py-0.5 rounded-full font-bold">
            In cart
          </span>
        )}
      </div>

      {/* Name + Price */}
      <div className="min-w-0">
        <h3 className="text-sm font-bold text-fg leading-tight break-words">{item.name}</h3>
        <div className="flex items-baseline gap-1.5 mt-0.5 flex-wrap">
          <span className="text-base font-bold text-accent break-all">{fmt(item.price)}</span>
          {item.original_price && (
            <span className="text-xs text-fg/25 line-through break-all">{fmt(item.original_price)}</span>
          )}
        </div>
        {item.stock_quantity !== null && item.stock_quantity !== undefined && (
          <span className={`inline-block mt-1 text-[10px] px-2 py-0.5 rounded-full font-semibold ${
            item.stock_quantity > 0
              ? "bg-green-500/10 text-green-600"
              : "bg-red-500/10 text-red-500"
          }`}>
            {item.stock_quantity > 0 ? `${item.stock_quantity} in stock` : "Out of stock"}
          </span>
        )}
        {perSession && (
          <p className="text-[10px] text-fg-5 mt-0.5">
            {item.sessions} sessions • {fmt(perSession)}/session
          </p>
        )}
        {item.validity_days && (
          <p className="text-[10px] text-fg-5">
            Valid {item.validity_days} day{item.validity_days !== 1 ? "s" : ""}
          </p>
        )}
      </div>

      {/* Add / Qty control */}
      {cartItem ? (
        // Already in cart → show inline qty controls
        <div className="mt-auto flex items-center justify-between gap-2 p-1.5 rounded-xl bg-rail/8 border border-fg/10">
          <button onClick={onDecrement}
            className="w-8 h-8 rounded-lg bg-surface border border-line/60 text-fg font-bold flex items-center justify-center hover:bg-hover transition-colors shadow-sm">
            −
          </button>
          <span className="text-sm font-bold text-fg">{cartItem.quantity}</span>
          <button onClick={onIncrement}
            className="w-8 h-8 rounded-lg bg-rail text-white font-bold flex items-center justify-center hover:bg-rail/90 transition-colors shadow-sm">
            +
          </button>
        </div>
      ) : (
        <button onClick={onAdd} disabled={outOfStock}
          className={`mt-auto w-full py-2.5 rounded-xl text-xs font-bold transition-all flex items-center justify-center gap-1 ${
            justAdded
              ? "bg-green-500 text-white"
              : outOfStock
                ? "bg-brand-sand/50 text-fg-5 cursor-not-allowed"
                : "bg-rail text-white hover:bg-rail/90 active:scale-95"
          }`}
        >
          {justAdded ? (
            <><svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M5 13l4 4L19 7" />
            </svg>Added!</>
          ) : (
            <><svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M12 4v16m8-8H4" />
            </svg>{outOfStock ? "Out of Stock" : "Add to Bill"}</>
          )}
        </button>
      )}
    </div>
  );
}
