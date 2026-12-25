"use client";
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unused-vars */


import React, { useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  api,
  type ConsignmentAnalytics,
  type ConsignmentDeliveryOut,
  type ConsignmentPartnerOut,
  type ProductSKUOut,
} from "@/lib/api";
import {
  calculateConsignmentUnitPrice,
  CONSIGNMENT_DISCOUNT_OPTIONS,
  getConsignmentDiscountOptionValue,
} from "@/lib/consignmentPricing";
import { getErrorMessage } from "@/lib/errors";
import {
  formatCurrency,
  formatDate,
  formatProductQuantity,
  getManilaToday,
  getProductBusinessCategory,
  isCurrentLineupProduct,
} from "@/lib/utils";
import { useToast } from "@/components/ui/Toast";
import { useManilaDayRollover } from "@/lib/useManilaDayRollover";
import { InventoryChecklist } from "@/components/inventory/InventoryChecklist";
import { ProductDisplay } from "@/components/ui/ProductDisplay";
import { StatusBadge } from "@/components/ui/StatusBadge";
import {
  DataTableScroll,
  TableCell,
  TableHeaderCell,
  TableHeaderRow,
  TableRow,
} from "@/components/ui/DataTable";

import {
  Truck,
  RefreshCw,
  Calendar,
  FileText,
  Plus,
  Save,
  Trash2,
  Sparkles,
  Edit3,
  Check,
  X,
  Clock,
  BarChart3,
  TrendingUp,
  DollarSign,
  Package,
  Info,
  ArrowRight,
  ShieldCheck,
  Percent,
} from "lucide-react";
import {
  PieChart,
  Pie,
  Cell,
  ResponsiveContainer,
  Tooltip as RechartsTooltip,
  Legend,
} from "recharts";
import { Button } from "@/components/ui/Button";
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from "@/components/ui/Card";
import { Modal, PromptModal, ConfirmationModal } from "@/components/ui/Modal";

const DONUT_COLORS = ["#0284c7", "#f97316", "#10b981", "#885625", "#8b5cf6"];

export default function ConsignmentPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const showUnpaidFocus = searchParams.get("collections") === "unpaid";
  const [activeConsignmentTab, setActiveConsignmentTab] = useState<"operations" | "analytics">("operations");
  const [partners, setPartners] = useState<ConsignmentPartnerOut[]>([]);
  const [analytics, setAnalytics] = useState<ConsignmentAnalytics | null>(null);
  const [unpaidDeliveries, setUnpaidDeliveries] = useState<ConsignmentDeliveryOut[]>([]);
  const [selectedPartnerId, setSelectedPartnerId] = useState<number | null>(null);
  const [deliveries, setDeliveries] = useState<ConsignmentDeliveryOut[]>([]);
  const [products, setProducts] = useState<ProductSKUOut[]>([]);
  const [offset, setOffset] = useState(0);
  const [hasMore, setHasMore] = useState(true);
  const [userRole, setUserRole] = useState("staff");
  const LIMIT = 10;

  // Loading states
  const [loading, setLoading] = useState(true);
  const [deliveriesLoading, setDeliveriesLoading] = useState(false);
  const [updatingItemId, setUpdatingItemId] = useState<number | null>(null);
  const [actionLoading, setActionLoading] = useState(false);
  const [analyticsLoading, setAnalyticsLoading] = useState(true);

  // Forms and Modals state
  const [showNewDelivery, setShowNewDelivery] = useState(false);
  const [isSettleOpen, setIsSettleOpen] = useState(false);
  const [settlingDeliveryId, setSettlingDeliveryId] = useState<number | null>(null);
  const [settleLoading, setSettleLoading] = useState(false);
  const [isConfirmDeactivateOpen, setIsConfirmDeactivateOpen] = useState(false);

  // New Delivery Form state
  const [drNumber, setDrNumber] = useState("");
  const [deliveryDate, setDeliveryDate] = useState(getManilaToday);
  useManilaDayRollover([[deliveryDate, setDeliveryDate]]);
  const [deliveryItems, setDeliveryItems] = useState<{ sku: string; target_qty: number; outlet: string }[]>([]);
  const [newSku, setNewSku] = useState("");
  const [newQty, setNewQty] = useState(12); // prefilled with 12 as a smart default box size
  const [isSubmittingDelivery, setIsSubmittingDelivery] = useState(false);

  // Inline edits
  const [editSold, setEditSold] = useState<{ [key: number]: string }>({});
  const [editPulled, setEditPulled] = useState<{ [key: number]: string }>({});
  const [editingDrId, setEditingDrId] = useState<number | null>(null);
  const [editingDrVal, setEditingDrVal] = useState("");

  const handleSaveDR = async (deliveryId: number) => {
    try {
      await api.updateDeliveryDR(deliveryId, editingDrVal);
      setDeliveries(prev =>
        prev.map(d => d.id === deliveryId ? { ...d, dr_number: editingDrVal } : d)
      );
      setEditingDrId(null);
    } catch (err: unknown) {
      alert(`Error saving DR number: ${getErrorMessage(err)}`);
    }
  };

  const { showToast } = useToast();

  const fetchAnalytics = async () => {
    setAnalyticsLoading(true);
    try {
      setAnalytics(await api.getConsignmentAnalytics());
    } catch (err) {
      showToast(`Could not load consignment analytics: ${getErrorMessage(err)}`, "error", {
        action: { label: "Retry", onClick: () => void fetchAnalytics() },
      });
    } finally {
      setAnalyticsLoading(false);
    }
  };

  const fetchPartners = async (isBackground = false) => {
    if (!isBackground) {
      setLoading(true);
    }
    try {
      const res = await api.getPartners();
      setPartners(res);
      if (res.length > 0 && selectedPartnerId === null) {
        setSelectedPartnerId(res[0].id);
      }
      localStorage.setItem("hh_cache_consignment_partners", JSON.stringify(res));
    } catch (err) {
      showToast(`Could not load consignment partners: ${getErrorMessage(err)}`, "error", {
        action: { label: "Retry", onClick: () => void fetchPartners() },
      });
    } finally {
      setLoading(false);
    }
  };

  const fetchDeliveries = async (partnerId: number, currentOffset: number, replace = false) => {
    setDeliveriesLoading(true);
    try {
      const res = await api.getPartnerDeliveries(partnerId, LIMIT, currentOffset);
      if (replace) {
        setDeliveries(res);
      } else {
        setDeliveries(prev => [...prev, ...res]);
      }
      if (res.length < LIMIT) {
        setHasMore(false);
      } else {
        setHasMore(true);
      }
    } catch (err) {
      showToast(`Could not load deliveries: ${getErrorMessage(err)}`, "error", {
        action: { label: "Retry", onClick: () => void fetchDeliveries(partnerId, currentOffset, replace) },
      });
    } finally {
      setDeliveriesLoading(false);
    }
  };

  const refreshDeliveries = async (partnerId: number) => {
    setOffset(0);
    await fetchDeliveries(partnerId, 0, true);
  };

  const handleLoadMore = () => {
    if (selectedPartnerId !== null && !deliveriesLoading && hasMore) {
      const nextOffset = offset + LIMIT;
      setOffset(nextOffset);
      fetchDeliveries(selectedPartnerId, nextOffset, false);
    }
  };

  const fetchProducts = () => {
    api.getProducts().then(res => {
      const filtered = (res || []).filter((p) => p.sku !== "SKU" && p.is_active !== false && isCurrentLineupProduct(p));
      setProducts(filtered);
      if (filtered.length > 0) {
        setNewSku(filtered[0].sku);
      }
    }).catch(console.error);
  };

  useEffect(() => {

    try {
      const cached = localStorage.getItem("hh_cache_consignment_partners");
      if (cached) {
        const parsed = JSON.parse(cached);
        // eslint-disable-next-line react-hooks/set-state-in-effect
        setPartners(parsed);
        if (parsed.length > 0 && selectedPartnerId === null) {
          setSelectedPartnerId(parsed[0].id);
        }
        setLoading(false);
        fetchPartners(true);
      } else {
        fetchPartners(false);
      }
    } catch {
      fetchPartners(false);
    }

    fetchProducts();
    fetchAnalytics();

    const timer = window.setTimeout(() => {
      setUserRole(localStorage.getItem("hh_user_role") || "staff");
    }, 0);

    return () => {
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!showUnpaidFocus) return;
    api.getUnpaidDeliveries().then(setUnpaidDeliveries).catch(console.error);
  }, [showUnpaidFocus]);

  useEffect(() => {
    if (selectedPartnerId !== null) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      refreshDeliveries(selectedPartnerId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedPartnerId]);

  const handleUpdateItem = async (itemId: number) => {
    setUpdatingItemId(itemId);
    try {
      const sold = parseInt(editSold[itemId]);
      const pulled = parseInt(editPulled[itemId]);

      const payload: { units_sold?: number; qty_pulled_out?: number } = {};
      if (!isNaN(sold)) payload.units_sold = sold;
      if (!isNaN(pulled)) payload.qty_pulled_out = pulled;

      await api.updateDeliveryItem(itemId, payload);

      if (selectedPartnerId !== null) {
        await refreshDeliveries(selectedPartnerId);
      }
      await Promise.all([fetchPartners(true), fetchAnalytics()]);

      // Clear inputs
      setEditSold(prev => {
        const copy = { ...prev }; delete copy[itemId]; return copy;
      });
      setEditPulled(prev => {
        const copy = { ...prev }; delete copy[itemId]; return copy;
      });
    } catch (err: unknown) {
      alert(`Error updating logs: ${getErrorMessage(err)}`);
    } finally {
      setUpdatingItemId(null);
    }
  };

  const handleOpenSettle = (deliveryId: number) => {
    setSettlingDeliveryId(deliveryId);
    setIsSettleOpen(true);
  };

  const handleSettleConfirm = async (paymentDate: string) => {
    if (!settlingDeliveryId) return;
    setSettleLoading(true);
    try {
      await api.payDelivery(settlingDeliveryId, paymentDate);
      setIsSettleOpen(false);
      setSettlingDeliveryId(null);
      if (selectedPartnerId !== null) {
        refreshDeliveries(selectedPartnerId);
      }
      await Promise.all([fetchPartners(true), fetchAnalytics()]);
    } catch (err: unknown) {
      alert(`Error settling payment: ${getErrorMessage(err)}`);
    } finally {
      setSettleLoading(false);
    }
  };

  const handleDeleteDelivery = async (deliveryId: number) => {
    if (!window.confirm("Are you sure you want to permanently delete this delivery log? This will restore the dispatched quantities back to warehouse stock.")) {
      return;
    }
    try {
      await api.deleteConsignmentDelivery(deliveryId);
      if (selectedPartnerId !== null) {
        await refreshDeliveries(selectedPartnerId);
      }
      await Promise.all([fetchPartners(), fetchAnalytics()]);
      await fetchProducts();
      alert("Delivery log successfully deleted and stock restored.");
    } catch (err: unknown) {
      alert(`Error deleting delivery: ${getErrorMessage(err)}`);
    }
  };

  const handleAddDeliveryItem = () => {
    if (!newSku) return;
    const existing = deliveryItems.findIndex(i => i.sku === newSku);
    if (existing !== -1) {
      const updated = [...deliveryItems];
      updated[existing].target_qty += newQty;
      setDeliveryItems(updated);
    } else {
      setDeliveryItems([...deliveryItems, { sku: newSku, target_qty: newQty, outlet: "Consignment" }]);
    }
  };

  const handleRemoveDeliveryItem = (idx: number) => {
    const updated = [...deliveryItems];
    updated.splice(idx, 1);
    setDeliveryItems(updated);
  };

  const handleSubmitDelivery = async () => {
    if (!selectedPartnerId || deliveryItems.length === 0 || isSubmittingDelivery) return;
    setIsSubmittingDelivery(true);
    try {
      await api.recordConsignmentDelivery({
        partner_id: selectedPartnerId,
        delivery_date: deliveryDate,
        dr_number: drNumber || null,
        items: deliveryItems
      });
      setShowNewDelivery(false);
      setDrNumber("");
      setDeliveryItems([]);
      fetchDeliveries(selectedPartnerId, 0, true);
      setOffset(0);
      await Promise.all([fetchPartners(), fetchAnalytics()]);
      fetchProducts();

    } catch (err: unknown) {
      alert(`Error logging delivery receipt: ${getErrorMessage(err)}`);
    } finally {
      setIsSubmittingDelivery(false);
    }
  };

  const handleDeactivatePartner = async () => {
    if (!activePartner) return;
    setActionLoading(true);
    try {
      await api.updatePartner(activePartner.id, {
        name: activePartner.name,
        discount_rate: activePartner.discount_rate ?? 0.10,
        collection_frequency: activePartner.collection_frequency || "Weekly",
        minimum_order_amount: activePartner.minimum_order_amount !== undefined && activePartner.minimum_order_amount !== null ? activePartner.minimum_order_amount : 1500.00,
        is_active: false
      });
      alert("Store successfully deactivated.");
      await Promise.all([fetchPartners(), fetchAnalytics()]);
      setIsConfirmDeactivateOpen(false);
    } catch (err) {
      alert(`Error deactivating store: ${getErrorMessage(err)}`);
    } finally {
      setActionLoading(false);
    }
  };

  // Edit Partner Terms & Price Editor State
  const [isEditTermsOpen, setIsEditTermsOpen] = useState(false);
  const [editPartnerName, setEditPartnerName] = useState("");
  const [editDiscountRate, setEditDiscountRate] = useState(
    getConsignmentDiscountOptionValue(0.1),
  );
  const [editMinOrder, setEditMinOrder] = useState("1000");
  const [editFrequency, setEditFrequency] = useState("Monthly");
  const [updatingTerms, setUpdatingTerms] = useState(false);

  const handleOpenEditTerms = () => {
    if (!activePartner) return;
    setEditPartnerName(activePartner.name);
    setEditDiscountRate(
      getConsignmentDiscountOptionValue(activePartner.discount_rate ?? 0.1),
    );
    setEditMinOrder(String(activePartner.minimum_order_amount ?? 1000));
    setEditFrequency(activePartner.collection_frequency || "Monthly");
    setIsEditTermsOpen(true);
  };

  const handleSavePartnerTerms = async () => {
    if (!activePartner) return;
    const parsedDiscount = Number.parseFloat(editDiscountRate);
    const parsedMinimum = Number.parseFloat(editMinOrder);
    if (!Number.isFinite(parsedDiscount) || parsedDiscount < 0 || parsedDiscount > 1) {
      alert("Discount must be between 0% and 100%.");
      return;
    }
    if (!Number.isFinite(parsedMinimum) || parsedMinimum < 0) {
      alert("Minimum order amount must be zero or higher.");
      return;
    }
    setUpdatingTerms(true);
    try {
      await api.updatePartner(activePartner.id, {
        name: editPartnerName.trim() || activePartner.name,
        discount_rate: parsedDiscount,
        minimum_order_amount: parsedMinimum,
        collection_frequency: editFrequency,
        is_active: activePartner.is_active,
      });
      alert("Partner store terms & distributor prices updated!");
      setIsEditTermsOpen(false);
      await Promise.all([fetchPartners(), fetchAnalytics()]);
    } catch (err: unknown) {
      alert(`Error updating partner terms: ${getErrorMessage(err)}`);
    } finally {
      setUpdatingTerms(false);
    }
  };

  // Smart Suggestion Logic
  const activePartner = partners.find((partner) => partner.id === selectedPartnerId);
  const productsBySku = useMemo(
    () => new Map(products.map((product) => [product.sku, product])),
    [products],
  );
  const draftDispatchValue = deliveryItems.reduce((total, item) => {
    const product = productsBySku.get(item.sku);
    if (!product) return total;

    const unitPrice = calculateConsignmentUnitPrice(
      Number(product.retail_price),
      Number(activePartner?.discount_rate ?? 0),
    );
    return total + item.target_qty * unitPrice;
  }, 0);

  const recommendedDispatchItems = useMemo(() => {
    if (!activePartner || products.length === 0) return [];
    const isHighEfficiency = (activePartner.average_efficiency_rate ?? 0) > 70;
    return [...products]
      .filter(p => (p.warehouse_stock ?? 0) > 10)
      .sort((a, b) => (b.warehouse_stock ?? 0) - (a.warehouse_stock ?? 0))
      .slice(0, 3)
      .map(p => ({
        sku: p.sku,
        target_qty: Math.min(p.warehouse_stock ?? 0, isHighEfficiency ? 24 : 12),
        outlet: "Consignment",
      }));
  }, [activePartner, products]);

  const recommendedDispatchValue = recommendedDispatchItems.reduce((total, item) => {
    const product = productsBySku.get(item.sku);
    if (!product) return total;
    return total + item.target_qty * calculateConsignmentUnitPrice(
      Number(product.retail_price),
      Number(activePartner?.discount_rate ?? 0),
    );
  }, 0);

  const handleApplySmartSuggestions = () => {
    if (!activePartner) return;

    setDeliveryItems(recommendedDispatchItems);
  };

  if (loading) {
    return (
      <div className="min-h-[70vh] w-full flex flex-col items-center justify-center text-slate-500 gap-4">
        <RefreshCw className="animate-spin text-primary" size={48} />
        <span className="text-sm font-heading font-extrabold tracking-wider uppercase">Loading Retail Partners...</span>
      </div>
    );
  }

  const totalUnsettledValue = analytics?.total_unsettled_value ?? 0;
  const unsettledCount = analytics?.pending_collections ?? 0;
  const totalInventoryValue = analytics?.total_inventory_value ?? 0;
  const avgSellThruRate = analytics?.average_sell_thru_rate ?? 0;

  const partnerInventoryData = (analytics?.partners ?? []).map(p => ({
    name: p.name,
    value: p.inventory_value,
  })).filter(d => d.value > 0);
  const topInventoryPartner = [...(analytics?.partners ?? [])].sort((a, b) => b.inventory_value - a.inventory_value)[0];
  const topSellThruPartner = [...(analytics?.partners ?? [])].sort((a, b) => b.sell_thru_rate - a.sell_thru_rate)[0];

  return (
    <div className="flex flex-col gap-5 pb-16">

      {/* Friendly Guide Header Banner */}
      <div className="bg-[#fcf8f2] border border-[#ece5da] rounded-2xl p-4 sm:p-5 flex flex-col xl:flex-row xl:items-center justify-between gap-4">
        <div className="flex items-center gap-4">
          <div className="p-3 bg-primary/10 text-primary rounded-2xl shrink-0">
            <Truck size={24} />
          </div>
          <div>
            <h2 className="text-xl font-heading font-bold text-slate-900 leading-tight">Consignment Hub</h2>
            <p className="text-xs text-slate-500 mt-0.5 leading-relaxed">
              Manage retail store partner agreements, dispatches, stock restocks, and sales analytics.
            </p>
          </div>
        </div>

        {/* Sub-Tab Selector Buttons */}
        <div className="flex flex-wrap items-center gap-2 bg-slate-200/70 p-1.5 rounded-2xl shrink-0 border border-slate-300/80 shadow-2xs">
          <button
            type="button"
            onClick={() => setActiveConsignmentTab("operations")}
            className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-black transition-all cursor-pointer ${
              activeConsignmentTab === "operations"
                ? "bg-blue-600 text-white shadow-md ring-2 ring-blue-400/30"
                : "bg-white/90 text-slate-700 hover:bg-white hover:text-blue-700 border border-slate-200 shadow-2xs"
            }`}
          >
            <Truck size={15} className={activeConsignmentTab === "operations" ? "text-white" : "text-blue-600"} />
            <span>Partner Operations</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveConsignmentTab("analytics")}
            className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-black transition-all cursor-pointer ${
              activeConsignmentTab === "analytics"
                ? "bg-indigo-600 text-white shadow-md ring-2 ring-indigo-400/30"
                : "bg-gradient-to-r from-purple-50 to-indigo-50 text-indigo-950 hover:from-purple-100 hover:to-indigo-100 border border-indigo-300 shadow-2xs font-black"
            }`}
          >
            <BarChart3 size={15} className={activeConsignmentTab === "analytics" ? "text-white" : "text-indigo-600"} />
            <span>Consignment Analytics & Restock Planner</span>
            <span className={`text-[11px] px-2 py-0.5 rounded-full font-extrabold uppercase tracking-wide ${
              activeConsignmentTab === "analytics"
                ? "bg-blue-900 text-white"
                : "bg-indigo-600 text-white shadow-2xs"
            }`}>
              Live data
            </span>
          </button>
        </div>
      </div>

      {/* RENDER TAB 2: CONSIGNMENT ANALYTICS & RESTOCK PLANNER MATCHING MOCKUP 3 */}
      {activeConsignmentTab === "analytics" && (
        <div className="space-y-5">
          {/* 1. TOP 5 COMPACT KPI SUMMARY CARDS WITH INFO EXPLANATIONS */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            <div className="rounded-2xl border border-slate-200 bg-white p-3.5 shadow-2xs flex flex-col justify-between">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-extrabold uppercase tracking-wider text-slate-500">TOTAL UNSETTLED VALUE</span>
                <span className="text-slate-500 cursor-pointer" title="Total value of sold products not yet collected/paid by partner stores">ⓘ</span>
              </div>
              <p className="mt-2 font-mono text-xl font-black text-slate-900">{formatCurrency(totalUnsettledValue)}</p>
              <span className="mt-1 text-[11px] font-bold text-slate-500">Recorded unpaid sold units</span>
            </div>

            <div className="rounded-2xl border border-slate-200 bg-white p-3.5 shadow-2xs flex flex-col justify-between">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-extrabold uppercase tracking-wider text-slate-500">TOTAL INVENTORY VALUE</span>
                <span className="text-slate-500 cursor-pointer" title="Value of all products currently held by partner stores">ⓘ</span>
              </div>
              <p className="mt-2 font-mono text-xl font-black text-slate-900">{formatCurrency(totalInventoryValue)}</p>
              <span className="mt-1 text-[11px] font-bold text-slate-500">Recorded units remaining on shelves</span>
            </div>

            <div className="rounded-2xl border border-slate-200 bg-white p-3.5 shadow-2xs flex flex-col justify-between">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-extrabold uppercase tracking-wider text-slate-500">AVG. SELL-THRU RATE</span>
                <span className="text-slate-500 cursor-pointer" title="Percentage of dispatched units that have been sold by the partner store">ⓘ</span>
              </div>
              <p className="mt-2 font-mono text-xl font-black text-slate-900">{avgSellThruRate}%</p>
              <span className="mt-1 text-[11px] font-bold text-slate-500">All recorded dispatches</span>
            </div>

            <div className="rounded-2xl border border-slate-200 bg-white p-3.5 shadow-2xs flex flex-col justify-between">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-extrabold uppercase tracking-wider text-slate-500">PENDING COLLECTIONS</span>
                <span className="text-slate-500 cursor-pointer" title="Number of partner deliveries with outstanding payments">ⓘ</span>
              </div>
              <p className="mt-2 font-mono text-xl font-black text-slate-900">{unsettledCount}</p>
              <span className="mt-1 text-[11px] font-bold text-slate-500">Unpaid delivery records</span>
            </div>

            <div className="rounded-2xl border border-slate-200 bg-white p-3.5 shadow-2xs flex flex-col justify-between">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-extrabold uppercase tracking-wider text-slate-500">PULL-OUT / WASTE RATE</span>
                <span className="text-slate-500 cursor-pointer" title="Percentage of dispatched units pulled out or wasted">ⓘ</span>
              </div>
              <p className="mt-2 font-mono text-xl font-black text-emerald-700">{analytics?.waste_rate ?? 0}%</p>
              <span className="mt-1 text-[11px] font-bold text-slate-500">All recorded dispatches</span>
            </div>
          </div>

          {/* 2. MIDDLE ROW: PARTNER PERFORMANCE, INVENTORY DONUT, & RESTOCK PLANNER */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
            {/* PARTNER PERFORMANCE TABLE */}
            <Card className="xl:col-span-4 border-slate-200 bg-white flex flex-col justify-between">
              <CardHeader className="pb-2 pt-3 px-4 flex flex-row items-center justify-between border-b border-slate-100">
                <CardTitle className="text-xs font-bold text-slate-900">Partner Performance</CardTitle>
                <span className="text-[11px] font-bold text-slate-500">Sell-Thru %</span>
              </CardHeader>
              <CardContent className="p-0 flex-1 flex flex-col justify-between">
                <div className="divide-y divide-slate-100 text-xs">
                  {(analytics?.partners ?? []).slice(0, 4).map((partner) => (
                    <div key={partner.id} className="p-3 flex items-center justify-between hover:bg-slate-50">
                      <div className="flex items-center gap-2.5">
                        <div className="w-7 h-7 rounded-lg bg-amber-100 border border-amber-200 flex items-center justify-center font-bold text-amber-800 text-[11px]">
                          {partner.name.slice(0, 2).toUpperCase()}
                        </div>
                        <div>
                          <p className="font-bold text-slate-900 text-xs">{partner.name}</p>
                          <span className="text-[11px] text-slate-500">Inv: {formatCurrency(partner.inventory_value)}</span>
                        </div>
                      </div>
                      <div className="text-right">
                        <span className="font-mono font-bold text-emerald-700">{partner.sell_thru_rate}%</span>
                        <div className="w-16 h-1.5 bg-slate-100 rounded-full mt-1 overflow-hidden">
                          <div className="h-full bg-emerald-500 rounded-full" style={{ width: `${Math.min(100, partner.sell_thru_rate)}%` }} />
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
                <div className="p-3 border-t border-slate-100 text-right">
                  <button type="button" onClick={() => setActiveConsignmentTab("operations")} className="text-xs font-bold text-blue-600 hover:underline">
                    View all partner stores →
                  </button>
                </div>
              </CardContent>
            </Card>

            {/* INVENTORY VALUE DONUT */}
            <Card className="xl:col-span-4 border-slate-200 bg-white flex flex-col justify-between">
              <CardHeader className="pb-2 pt-3 px-4 border-b border-slate-100">
                <CardTitle className="text-xs font-bold text-slate-900">Inventory Value by Partner</CardTitle>
              </CardHeader>
              <CardContent className="pt-2 px-4 pb-3 flex-1 flex flex-col justify-between">
                {partnerInventoryData.length > 0 ? (
                  <>
                    <div className="relative h-[160px] w-full">
                      <ResponsiveContainer width="100%" height="100%">
                        <PieChart>
                          <Pie
                            data={partnerInventoryData}
                            dataKey="value"
                            nameKey="name"
                            innerRadius={45}
                            outerRadius={68}
                            paddingAngle={3}
                            stroke="#fff"
                            strokeWidth={2}
                          >
                            {partnerInventoryData.map((entry, index) => (
                              <Cell key={entry.name} fill={DONUT_COLORS[index % DONUT_COLORS.length]} />
                            ))}
                          </Pie>
                          <RechartsTooltip formatter={(val) => formatCurrency(Number(val))} />
                        </PieChart>
                      </ResponsiveContainer>
                      <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
                        <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Total Value</span>
                        <span className="text-xs font-bold text-slate-900">{formatCurrency(totalInventoryValue)}</span>
                      </div>
                    </div>
                    <div className="mt-2 grid gap-1.5 border-t border-slate-100 pt-2 text-[11px]">
                      {partnerInventoryData.map((item, index) => (
                        <div key={item.name} className="flex items-center justify-between text-slate-600 font-semibold truncate">
                          <span className="flex items-center gap-1 truncate">
                            <span className="h-1.5 w-1.5 rounded-full shrink-0" style={{ backgroundColor: DONUT_COLORS[index % DONUT_COLORS.length] }} />
                            {item.name}
                          </span>
                          <span className="font-bold text-slate-900">{formatCurrency(item.value)}</span>
                        </div>
                      ))}
                    </div>
                  </>
                ) : (
                  <div className="flex h-40 items-center justify-center text-xs text-slate-500">No partner inventory recorded.</div>
                )}
              </CardContent>
            </Card>

            {/* STOCK CALCULATOR & RESTOCK PLANNER */}
            <Card className="xl:col-span-4 border-slate-200 bg-white flex flex-col justify-between">
              <CardHeader className="pb-2 pt-3 px-4 border-b border-slate-100 flex flex-row items-center justify-between">
                <CardTitle className="text-xs font-bold text-slate-900">Stock Calculator & Restock Planner</CardTitle>
                <span className="text-[11px] font-bold text-amber-800 bg-amber-50 border border-amber-200 px-1.5 py-0.5 rounded-md">Smart Assistant</span>
              </CardHeader>
              <CardContent className="p-4 space-y-3 flex-1 flex flex-col justify-between text-xs">
                <div>
                  <label htmlFor="consignment-select-partner-store" className="text-[11px] font-bold uppercase tracking-wider text-slate-500 block mb-1">Select Partner Store</label>
                  <select id="consignment-select-partner-store"
                    value={selectedPartnerId || ""}
                    onChange={(e) => setSelectedPartnerId(Number(e.target.value))}
                    className="w-full h-8 border border-slate-200 rounded-lg px-2 text-xs font-bold text-slate-800 bg-slate-50"
                  >
                    {partners.map(p => (
                      <option key={p.id} value={p.id}>{p.name} ({p.average_efficiency_rate}% Sell-Thru)</option>
                    ))}
                  </select>
                </div>

                <div className="border border-slate-200 rounded-xl p-2.5 bg-slate-50/50 space-y-2">
                  <div className="flex items-center justify-between text-[11px] font-bold text-slate-700">
                    <span>Est. Dispatch Items</span>
                    <span className="font-mono text-emerald-700">
                      {recommendedDispatchItems.reduce((sum, item) => sum + item.target_qty, 0)} units
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-[11px] font-bold text-slate-700">
                    <span>Est. Wholesale Value</span>
                    <span className="font-mono text-slate-900">{formatCurrency(recommendedDispatchValue)}</span>
                  </div>
                  {recommendedDispatchItems.length === 0 && (
                    <p className="text-[11px] leading-relaxed text-slate-500">No in-stock products currently meet the recommendation threshold.</p>
                  )}
                </div>

                <Button
                  onClick={() => {
                    handleApplySmartSuggestions();
                    setShowNewDelivery(true);
                  }}
                  disabled={recommendedDispatchItems.length === 0}
                  className="w-full bg-[#885625] hover:bg-[#6e441d] text-white font-bold text-xs h-9"
                  leftIcon={<Sparkles size={14} />}
                >
                  Generate Recommended Dispatch Plan
                </Button>
              </CardContent>
            </Card>
          </div>
          {/* 3. ROW 3: TOP PERFORMING PRODUCTS, SLOW MOVERS, & CASH LOCKED IN INVENTORY */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
            {/* TOP PERFORMING PRODUCTS */}
            <Card className="xl:col-span-4 border-slate-200 bg-white flex flex-col justify-between">
              <CardHeader className="pb-2 pt-3 px-4 flex flex-row items-center justify-between border-b border-slate-100">
                <CardTitle className="text-xs font-bold text-slate-900">Top Performing Products</CardTitle>
                <span className="text-[11px] font-bold text-slate-500">Partner Revenue</span>
              </CardHeader>
              <CardContent className="p-0 flex-1 flex flex-col justify-between">
                <div className="divide-y divide-slate-100 text-xs">
                  {(analytics?.top_products ?? []).map((product) => (
                    <div key={product.sku} className="p-2.5 flex items-center justify-between hover:bg-slate-50">
                      <div className="flex items-center gap-2 truncate pr-2">
                        <div className="w-6 h-6 rounded bg-emerald-50 border border-emerald-200 flex items-center justify-center font-bold text-emerald-700 text-[11px] shrink-0">
                          <Package size={12} aria-hidden="true" />
                        </div>
                        <div className="truncate">
                          <p className="font-bold text-slate-900 text-[11px] truncate">{product.product_name}</p>
                          <span className="text-[11px] text-slate-500 font-mono">Units Sold: {product.units_sold} · {product.sell_thru_rate}% Sell-Thru</span>
                        </div>
                      </div>
                      <span className="font-mono font-bold text-slate-900 text-xs shrink-0">{formatCurrency(product.partner_revenue)}</span>
                    </div>
                  ))}
                  {!analyticsLoading && (analytics?.top_products.length ?? 0) === 0 && (
                    <div className="p-6 text-center text-[11px] text-slate-500">No recorded consignment sales yet.</div>
                  )}
                </div>
                <div className="p-2.5 border-t border-slate-100 text-right">
                  <button type="button" onClick={() => setActiveConsignmentTab("operations")} className="text-[11px] font-bold text-blue-600 hover:underline">
                    View all products →
                  </button>
                </div>
              </CardContent>
            </Card>

            {/* SLOW MOVERS */}
            <Card className="xl:col-span-4 border-slate-200 bg-white flex flex-col justify-between">
              <CardHeader className="pb-2 pt-3 px-4 flex flex-row items-center justify-between border-b border-slate-100">
                <CardTitle className="text-xs font-bold text-slate-900">Slow Movers (By Days on Hand)</CardTitle>
                <span className="text-[11px] font-bold text-slate-500">Inventory Value</span>
              </CardHeader>
              <CardContent className="p-0 flex-1 flex flex-col justify-between">
                <div className="divide-y divide-slate-100 text-xs">
                  {(analytics?.slow_movers ?? []).map((product) => (
                    <div key={product.sku} className="p-2.5 flex items-center justify-between hover:bg-slate-50">
                      <div className="flex items-center gap-2 truncate pr-2">
                        <span className="px-1.5 py-0.5 rounded bg-rose-50 border border-rose-200 text-rose-700 font-bold text-[11px] shrink-0">
                          {product.days_on_hand} days
                        </span>
                        <div className="truncate">
                          <p className="font-bold text-slate-900 text-[11px] truncate">{product.product_name}</p>
                          <span className="text-[11px] text-slate-500 font-mono">{product.units_remaining} remaining · {product.sell_thru_rate}% Sell-Thru</span>
                        </div>
                      </div>
                      <span className="font-mono font-bold text-slate-900 text-xs shrink-0">{formatCurrency(product.inventory_value)}</span>
                    </div>
                  ))}
                  {!analyticsLoading && (analytics?.slow_movers.length ?? 0) === 0 && (
                    <div className="p-6 text-center text-[11px] text-slate-500">No open partner inventory recorded.</div>
                  )}
                </div>
                <div className="p-2.5 border-t border-slate-100 text-right">
                  <button type="button" onClick={() => setActiveConsignmentTab("operations")} className="text-[11px] font-bold text-blue-600 hover:underline">
                    View all slow movers →
                  </button>
                </div>
              </CardContent>
            </Card>

            {/* CASH LOCKED IN INVENTORY */}
            <Card className="xl:col-span-4 border-slate-200 bg-white flex flex-col justify-between">
              <CardHeader className="pb-2 pt-3 px-4 border-b border-slate-100">
                <CardTitle className="text-xs font-bold text-slate-900">Cash Locked in Inventory</CardTitle>
                <CardDescription className="text-[11px] text-slate-500">Recorded wholesale value of units remaining on partner shelves.</CardDescription>
              </CardHeader>
              <CardContent className="p-3 space-y-2.5 flex-1 flex flex-col justify-between text-xs">
                <div className="space-y-2">
                  {(analytics?.partners ?? []).map((partner) => (
                    <div key={partner.id} className="space-y-1">
                      <div className="flex items-center justify-between text-[11px] font-bold text-slate-700">
                        <span>{partner.name}</span>
                        <span className="font-mono text-slate-900">{formatCurrency(partner.inventory_value)}</span>
                      </div>
                      <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
                        <div
                          className="h-full bg-purple-600 rounded-full"
                          style={{ width: `${totalInventoryValue > 0 ? Math.min(100, (partner.inventory_value / totalInventoryValue) * 100) : 0}%` }}
                        />
                      </div>
                    </div>
                  ))}
                </div>

                {topInventoryPartner ? (
                  <div className="rounded-xl border border-amber-200 bg-amber-50/80 p-2.5 text-[11px] font-semibold text-amber-900 flex items-center gap-2">
                    <Info size={14} className="shrink-0" aria-hidden="true" />
                    <span><strong>{topInventoryPartner.name}</strong> currently holds the highest recorded partner inventory value.</span>
                  </div>
                ) : (
                  <div className="rounded-xl border border-slate-200 bg-slate-50 p-2.5 text-[11px] text-slate-500">No partner inventory is currently recorded.</div>
                )}
              </CardContent>
            </Card>
          </div>

          {/* 4. ROW 4: CONSIGNMENT PLANS OVERVIEW & KEY INSIGHTS */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
            <Card className="xl:col-span-8 border-slate-200 bg-white">
              <CardHeader className="pb-2 pt-3 px-4 border-b border-slate-100 flex flex-row items-center justify-between">
                <div>
                  <CardTitle className="text-xs font-bold text-slate-900">Consignment Plans Overview</CardTitle>
                  <CardDescription className="text-[11px] text-slate-500">Payment terms, discount tiers, and collection dates per store.</CardDescription>
                </div>
                {activePartner && (
                  <Button size="sm" variant="outline" onClick={handleOpenEditTerms} leftIcon={<Edit3 size={13} />} className="text-xs font-bold">
                    Edit Store Terms & Bulk Prices
                  </Button>
                )}
              </CardHeader>
              <CardContent className="p-0">
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead className="bg-slate-50 text-[11px] font-black uppercase text-slate-500 border-b border-slate-100">
                      <tr>
                        <th className="px-4 py-2">Partner Store</th>
                        <th className="px-3 py-2">Consignment Plan</th>
                        <th className="px-3 py-2">Discount / Rate</th>
                        <th className="px-3 py-2">Payment Schedule</th>
                        <th className="px-3 py-2">Last Collection</th>
                        <th className="px-3 py-2">Next Collection</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {(analytics?.partners ?? []).map(p => {
                        const terms = partners.find(partner => partner.id === p.id);
                        const discountRate = terms?.discount_rate ?? 0;
                        return (
                        <tr key={p.id} className="hover:bg-slate-50">
                          <td className="px-4 py-2.5 font-bold text-slate-900">{p.name}</td>
                          <td className="px-3 py-2.5">
                            <span className="rounded-md bg-blue-50 border border-blue-200 px-2 py-0.5 text-[11px] font-bold text-blue-800">
                              {discountRate >= 0.12 ? "Premium Plan" : "Standard Plan"}
                            </span>
                          </td>
                          <td className="px-3 py-2.5 font-mono font-bold text-emerald-700">
                            {Math.round(discountRate * 100)}% off SRP
                          </td>
                          <td className="px-3 py-2.5 text-slate-600 font-semibold">{terms?.collection_frequency || "Not set"}</td>
                          <td className="px-3 py-2.5 text-slate-500 font-mono">{p.last_collection_date ? formatDate(p.last_collection_date) : "—"}</td>
                          <td className="px-3 py-2.5 font-mono font-bold text-amber-800">{p.next_collection_date ? formatDate(p.next_collection_date) : "—"}</td>
                        </tr>
                      )})}
                    </tbody>
                  </table>
                </div>
              </CardContent>
            </Card>

            {/* KEY INSIGHTS */}
            <Card className="xl:col-span-4 border-slate-200 bg-white flex flex-col justify-between">
              <CardHeader className="pb-2 pt-3 px-4 border-b border-slate-100">
                <CardTitle className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
                  <Sparkles size={14} className="text-amber-800" /> Key Insights
                </CardTitle>
              </CardHeader>
              <CardContent className="p-4 space-y-3 flex-1 flex flex-col justify-between text-xs">
                <div className="space-y-2.5 text-[11px] text-slate-700 font-medium">
                  {topSellThruPartner && (
                    <div className="flex items-start gap-2">
                      <TrendingUp size={14} className="text-emerald-700 shrink-0" aria-hidden="true" />
                      <span><strong>{topSellThruPartner.name}</strong> has the highest recorded sell-thru rate at {topSellThruPartner.sell_thru_rate}%.</span>
                    </div>
                  )}
                  {topInventoryPartner && (
                    <div className="flex items-start gap-2">
                      <DollarSign size={14} className="text-purple-600 shrink-0" aria-hidden="true" />
                      <span><strong>{topInventoryPartner.name}</strong> has the largest recorded partner inventory value at {formatCurrency(topInventoryPartner.inventory_value)}.</span>
                    </div>
                  )}
                  {analytics?.slow_movers[0] && (
                    <div className="flex items-start gap-2">
                      <Clock size={14} className="text-amber-800 shrink-0" aria-hidden="true" />
                      <span><strong>{analytics.slow_movers[0].product_name}</strong> is the oldest open inventory at {analytics.slow_movers[0].days_on_hand} days.</span>
                    </div>
                  )}
                  {analytics && (
                    <div className="flex items-start gap-2">
                      <Package size={14} className="text-blue-600 shrink-0" aria-hidden="true" />
                      <span>The recorded pull-out rate is <strong>{analytics.waste_rate}%</strong>.</span>
                    </div>
                  )}
                  {!analyticsLoading && !analytics && (
                    <p className="text-slate-500">Analytics could not be loaded. Refresh to try again.</p>
                  )}
                </div>
                <div className="pt-2 border-t border-slate-100 text-right">
                  <button type="button" onClick={() => setActiveConsignmentTab("operations")} className="text-[11px] font-bold text-blue-600 hover:underline">
                    Manage partner agreements →
                  </button>
                </div>
              </CardContent>
            </Card>
          </div>
        </div>
      )}

      {/* RENDER TAB 1: PARTNER OPERATIONS (EXISTING DISPATCH & STORE MANAGEMENT) */}
      {activeConsignmentTab === "operations" && (
        <div className="space-y-4">
          {showUnpaidFocus && (
            <Card className="border-amber-200 bg-amber-50/60 rounded-2xl">
              <CardHeader className="p-4 flex flex-row items-start justify-between gap-3">
                <div>
                  <CardTitle className="text-sm font-black text-amber-950">Pending collections</CardTitle>
                  <CardDescription className="mt-1 text-xs text-amber-800">Unpaid delivery records across all partner stores.</CardDescription>
                </div>
                <Button type="button" size="sm" variant="outline" onClick={() => router.replace("/consignment")}>
                  Clear filter
                </Button>
              </CardHeader>
              <CardContent className="px-4 pb-4 pt-0">
                {unpaidDeliveries.length > 0 ? (
                  <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
                    {unpaidDeliveries.map(delivery => {
                      const unpaidSoldValue = delivery.items.reduce(
                        (sum, item) => sum + (item.units_sold ?? 0) * item.reseller_price_snapshot,
                        0,
                      );
                      return (
                        <button
                          key={delivery.id}
                          type="button"
                          onClick={() => setSelectedPartnerId(delivery.partner_id)}
                          className="rounded-xl border border-amber-200 bg-white p-3 text-left transition-colors hover:border-amber-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
                        >
                          <span className="block text-xs font-black text-slate-900">{delivery.partner_name}</span>
                          <span className="mt-1 block text-[11px] text-slate-500">{delivery.dr_number || `Delivery #${delivery.id}`} · {formatDate(delivery.delivery_date)}</span>
                          <span className="mt-2 block font-mono text-sm font-black text-amber-800">{formatCurrency(unpaidSoldValue)} sold, unpaid</span>
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  <p className="rounded-xl border border-amber-200 bg-white p-3 text-xs text-slate-600">No pending collection records found.</p>
                )}
              </CardContent>
            </Card>
          )}
        <div className="flex flex-col lg:flex-row gap-5 items-start">
          {/* 1. PARTNERS LIST SIDEBAR (300px width on desktop) */}
        <div className="w-full lg:w-80 lg:shrink-0 bg-white border border-slate-200 rounded-3xl p-4 shadow-2xs flex flex-col max-h-[80vh] overflow-hidden">
          <h3 className="font-heading font-black text-xs uppercase tracking-wider text-slate-500 mb-3 flex items-center gap-2">
            Select Retail Partner Store
          </h3>
          <div className="space-y-3 overflow-y-auto pr-1">
            {/* Active Partners */}
            <div className="space-y-1.5">
              <span className="text-[11px] text-slate-500 font-extrabold uppercase tracking-wider block mb-1">Active Stores</span>
              {partners.filter(p => p.is_active !== false).map(p => {
                const isSelected = selectedPartnerId === p.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => setSelectedPartnerId(p.id)}
                    aria-pressed={isSelected}
                    className={`w-full text-left px-3 py-2.5 rounded-xl text-xs font-heading font-bold flex flex-col justify-between transition-all relative border-2 cursor-pointer ${
                      isSelected
                        ? "bg-[#885625]/5 border-[#885625] text-[#2d1f0e] shadow-3xs"
                        : "border-transparent text-slate-600 hover:bg-slate-50 hover:text-slate-900"
                    }`}
                  >
                    <span className="font-black text-xs text-slate-900">{p.name}</span>
                    <div className="grid grid-cols-2 gap-2 w-full mt-1 pt-1 border-t border-dashed border-slate-200/50 text-[11px] text-slate-500 uppercase tracking-wider font-bold">
                      <div>Sell-thru: <strong className="text-emerald-700 block text-[11px] mt-0.5">{p.average_efficiency_rate}%</strong></div>
                      <div>Waste: <strong className="text-rose-700 block text-[11px] mt-0.5">{p.average_waste_percentage}%</strong></div>
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Inactive Partners */}
            {partners.some(p => p.is_active === false) && (
              <div className="space-y-1.5 pt-2 border-t border-slate-100">
                <span className="text-[11px] text-slate-500 font-extrabold uppercase tracking-wider block mb-1">Inactive Stores</span>
                {partners.filter(p => p.is_active === false).map(p => {
                  const isSelected = selectedPartnerId === p.id;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => setSelectedPartnerId(p.id)}
                      aria-pressed={isSelected}
                      className={`w-full text-left px-3 py-2.5 rounded-xl text-xs font-heading font-bold flex flex-col justify-between transition-all relative border-2 cursor-pointer opacity-75 ${
                        isSelected
                          ? "bg-slate-100 border-slate-350 text-slate-800 shadow-3xs"
                          : "border-transparent text-slate-500 hover:bg-slate-50 hover:text-slate-800"
                      }`}
                    >
                      <span className="font-black text-xs text-slate-700 line-through">{p.name}</span>
                      <div className="grid grid-cols-2 gap-2 w-full mt-1 pt-1 border-t border-dashed border-slate-200/50 text-[11px] text-slate-500 uppercase tracking-wider font-bold">
                        <div>Sell-thru: <span className="block mt-0.5">{p.average_efficiency_rate}%</span></div>
                        <div>Waste: <span className="block mt-0.5">{p.average_waste_percentage}%</span></div>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* 2. DELIVERIES AND LOGS AREA */}
        <div className="w-full flex-1 min-w-0 space-y-4">
          {activePartner && (
            <div className="space-y-4">

              {/* Active partner highlights / KPI cards */}
              <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
                <Card className="border-l-8 border-l-primary bg-primary-light/5 shadow-xs rounded-2xl">
                  <CardContent className="p-3.5 flex justify-between items-center">
                    <div>
                      <span className="text-[11px] text-slate-500 font-extrabold uppercase tracking-wider block">Unsettled Consignment Value</span>
                      <p className="text-[11px] text-slate-500 font-semibold mt-0.5 leading-normal">Recorded value of sold units on unpaid deliveries.</p>
                    </div>
                    <span className="text-xl font-black font-mono text-primary ml-3 shrink-0">{formatCurrency(activePartner.unsettled_value ?? 0)}</span>
                  </CardContent>
                </Card>

                <Card className="border-l-8 border-l-accent bg-accent-light/5 shadow-xs rounded-2xl">
                  <CardContent className="p-3.5 flex justify-between items-center">
                    <div>
                      <span className="text-[11px] text-slate-500 font-extrabold uppercase tracking-wider block">Pending Collections</span>
                      <p className="text-[11px] text-slate-500 font-semibold mt-0.5 leading-normal">Number of completed dispatches awaiting payout settlements.</p>
                    </div>
                    <span className="text-xl font-black font-mono text-slate-800 ml-3 shrink-0">{activePartner.pending_collections ?? 0} runs</span>
                  </CardContent>
                </Card>
              </div>

              {/* Deliveries Ledger Card */}
              <Card className="rounded-3xl shadow-sm border-slate-200 overflow-hidden">
                <CardHeader className="p-4 md:p-5 bg-slate-50/50 border-b border-slate-100 flex flex-col md:flex-row md:justify-between md:items-center gap-3">
                  <div>
                    <CardTitle className="text-base font-heading font-black text-slate-800">Historical Shipments to {activePartner.name}</CardTitle>
                    <CardDescription className="text-xs mt-0.5 text-slate-500">
                      Consignment rate: <strong>{activePartner.discount_rate * 100}% Off SRP</strong> | Minimum Order: <strong>₱{activePartner.minimum_order_amount}</strong>
                    </CardDescription>
                  </div>
                  <div className="flex w-full flex-wrap items-center gap-2 md:w-auto md:justify-end">
                    {/* Owner toggle active controls */}
                    {userRole === "owner" && (
                      <>
                        <Button
                          onClick={handleOpenEditTerms}
                          variant="outline"
                          size="sm"
                          className="h-9 px-3 text-xs border-amber-300 text-amber-900 hover:bg-amber-50 font-bold whitespace-nowrap"
                          leftIcon={<Edit3 size={14} />}
                        >
                          Edit Store Terms & Price
                        </Button>
                        {activePartner.is_active !== false ? (
                          <Button
                            onClick={() => setIsConfirmDeactivateOpen(true)}
                            variant="outline"
                            size="sm"
                            className="h-9 px-3 text-xs border-rose-300 text-rose-700 hover:bg-rose-50 font-bold whitespace-nowrap"
                          >
                            Deactivate Partner
                          </Button>
                        ) : (
                          <Button
                            onClick={async () => {
                              try {
                                await api.updatePartner(activePartner.id, {
                                  name: activePartner.name,
                                  discount_rate: activePartner.discount_rate ?? 0.10,
                                  collection_frequency: activePartner.collection_frequency || "Weekly",
                                  minimum_order_amount: activePartner.minimum_order_amount !== undefined && activePartner.minimum_order_amount !== null ? activePartner.minimum_order_amount : 1500.00,
                                  is_active: true
                                });
                                alert("Store successfully reactivated!");
                                await Promise.all([fetchPartners(), fetchAnalytics()]);
                              } catch (err) {
                                alert("Failed to reactivate partner: " + getErrorMessage(err));
                              }
                            }}
                            variant="outline"
                            size="sm"
                            className="h-9 px-3 text-xs border-emerald-300 text-emerald-700 hover:bg-emerald-50 font-bold whitespace-nowrap"
                          >
                            Reactivate Partner
                          </Button>
                        )}
                      </>
                    )}

                    {activePartner.is_active !== false ? (
                      <Button
                        onClick={() => {
                          setDrNumber("");
                          setDeliveryItems([]);
                          setShowNewDelivery(true);
                        }}
                        variant="primary"
                        size="lg"
                        className="h-12 font-bold"
                        leftIcon={<Plus size={16} />}
                      >
                        Log New Shipment
                      </Button>
                    ) : (
                      userRole !== "owner" && (
                        <span className="text-xs font-black text-rose-700 bg-rose-50 border border-rose-250 py-2.5 px-4 rounded-xl">
                          ⚠️ Inactive Store — Shipments disabled
                        </span>
                      )
                    )}
                  </div>
                </CardHeader>
                <CardContent className="p-0">
                  {deliveriesLoading ? (
                    <div className="py-16 text-center text-slate-500 flex flex-col items-center justify-center gap-2">
                      <RefreshCw className="animate-spin text-primary" size={32} />
                      <span className="text-sm font-semibold">Loading deliveries... Please wait.</span>
                    </div>
                  ) : deliveries.length === 0 ? (
                    <div className="py-16 text-center text-sm text-slate-500 font-semibold italic">
                      No dispatches logged for this store yet.
                    </div>
                  ) : (
                    <div className="divide-y divide-slate-200">
                      {deliveries.map((delivery) => {
                        // Intelligent settlement calculations (Asia/Manila calendar dates):
                        const deliveryDateKey = String(delivery.delivery_date || "").slice(0, 10);
                        const deliveryDateMs = Date.parse(`${deliveryDateKey}T00:00:00Z`);
                        const todayManilaMs = Date.parse(`${getManilaToday()}T00:00:00Z`);
                        // Standard settlement cycle of 15 days
                        const predictedSettlementDate = Number.isFinite(deliveryDateMs)
                          ? new Date(deliveryDateMs + 15 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10)
                          : delivery.delivery_date;

                        // Overdue check (if unpaid and past 15 days from delivery date)
                        const diffDays = Number.isFinite(deliveryDateMs)
                          ? Math.floor((todayManilaMs - deliveryDateMs) / (1000 * 3600 * 24))
                          : 0;
                        const isOverdue = !delivery.is_paid && diffDays > 15;
                        const dispatchValue = delivery.items.reduce(
                          (total, item) => total + item.qty_delivered * item.reseller_price_snapshot,
                          0,
                        );

                        return (
                          <div key={delivery.id} className="p-6 md:p-8 space-y-6">

                            {/* Delivery Run Header Row */}
                            <div className="flex flex-col sm:flex-row sm:flex-wrap sm:justify-between sm:items-center gap-4 bg-slate-50 p-5 border border-slate-200 rounded-2xl shadow-3xs">
                              <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm font-bold text-slate-650">
                                <span className="flex items-center gap-2">
                                  <Calendar size={18} className="text-[#885625] shrink-0" />
                                  <span>Delivery Date:</span>
                                  <strong className="whitespace-nowrap text-slate-850 text-base font-mono">{formatDate(delivery.delivery_date)}</strong>
                                </span>
                                <span className="flex items-center gap-2">
                                  <FileText size={18} className="text-[#885625] shrink-0" />
                                  <span>DR Number:</span>
                                  {editingDrId === delivery.id ? (
                                    <div className="flex items-center gap-2">
                                      <input
                                        type="text"
                                        value={editingDrVal}
                                        onChange={(e) => setEditingDrVal(e.target.value)}
                                        placeholder="Enter DR#"
                                        className="px-3 py-1 border border-primary/30 rounded-xl text-sm font-mono font-bold bg-white text-slate-800 w-32 h-10"
                                        autoFocus
                                        onKeyDown={(e) => {
                                          if (e.key === "Enter") handleSaveDR(delivery.id);
                                          if (e.key === "Escape") setEditingDrId(null);
                                        }}
                                      />
                                      <button
                                        type="button"
                                        onClick={() => handleSaveDR(delivery.id)}
                                        aria-label="Save DR number"
                                        className="inline-flex h-10 w-10 items-center justify-center bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300"
                                      >
                                        <Check size={14} className="stroke-[3]" />
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => setEditingDrId(null)}
                                        aria-label="Cancel editing DR number"
                                        className="inline-flex h-10 w-10 items-center justify-center bg-slate-200 hover:bg-slate-300 text-slate-600 rounded-xl cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-300"
                                      >
                                        <X size={14} className="stroke-[3]" />
                                      </button>
                                    </div>
                                  ) : (
                                    <div className="flex items-center gap-2 group">
                                      <strong className="text-slate-850 text-base font-mono break-words">
                                        {delivery.dr_number || "N/A"}
                                      </strong>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setEditingDrId(delivery.id);
                                          setEditingDrVal(delivery.dr_number || "");
                                        }}
                                        aria-label="Edit DR number"
                                        className="inline-flex h-10 w-10 items-center justify-center text-[#885625] hover:text-[#cfaf45] hover:bg-slate-100 rounded-lg transition-all cursor-pointer opacity-80 md:opacity-0 group-hover:opacity-100 focus:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
                                        title="Edit DR Number"
                                      >
                                        <Edit3 size={14} />
                                      </button>
                                    </div>
                                  )}
                                </span>

                                {/* Predicted Settlement Date display */}
                                {!delivery.is_paid && (
                                  <span className="flex items-center gap-2 text-slate-500 font-semibold bg-slate-100 border border-slate-200 px-3 py-1 rounded-xl">
                                    <Clock size={14} className="text-primary shrink-0" />
                                    <span>Predicted Settlement: </span>
                                    <strong className="whitespace-nowrap text-slate-800 font-mono">{formatDate(predictedSettlementDate)}</strong>
                                  </span>
                                )}
                              </div>

                              <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-2 text-right shadow-3xs">
                                <span className="block text-[11px] font-black uppercase tracking-wider text-amber-800">Total sent</span>
                                <strong className="block font-mono text-lg font-black text-slate-900" title="Quantity dispatched multiplied by the delivery's snapshotted wholesale price">
                                  {formatCurrency(dispatchValue)}
                                </strong>
                                <span className="block text-[11px] font-semibold text-amber-800">Dispatch value</span>
                              </div>

                              <div className="flex flex-wrap items-center gap-3">
                                {isOverdue && (
                                  <StatusBadge
                                    status="overdue"
                                    label={`Overdue (${diffDays} days outstanding)`}
                                    className="rounded-full px-3 py-1.5 text-xs font-black uppercase motion-safe:animate-pulse"
                                  />
                                )}

                                {delivery.is_paid ? (
                                  <div className="flex items-center gap-3">
                                    <StatusBadge
                                      status="paid"
                                      label={`Paid on ${formatDate(delivery.payment_date)}`}
                                      className="whitespace-nowrap rounded-full px-3 py-1.5 text-sm"
                                    />
                                    {userRole === "owner" && (
                                      <Button
                                        onClick={() => handleDeleteDelivery(delivery.id)}
                                        variant="outline"
                                        size="sm"
                                        title="Delete Delivery Log"
                                        className="h-10 w-10 p-0 border-rose-300 text-rose-700 hover:bg-rose-50 rounded-xl flex items-center justify-center cursor-pointer"
                                      >
                                        <Trash2 size={16} />
                                      </Button>
                                    )}
                                  </div>
                                ) : (
                                  <div className="flex flex-wrap items-center gap-3">
                                    <StatusBadge status="unpaid" label="Unsettled" className="rounded-full px-3 py-1.5 text-sm" />
                                    <Button
                                      size="sm"
                                      variant="outline"
                                      className="h-10 py-1 px-4 border border-[#885625] text-primary hover:bg-[#885625]/5 text-xs font-bold"
                                      onClick={() => handleOpenSettle(delivery.id)}
                                    >
                                      Settle Run
                                    </Button>
                                    {userRole === "owner" && (
                                      <Button
                                        onClick={() => handleDeleteDelivery(delivery.id)}
                                        variant="outline"
                                        size="sm"
                                        title="Delete Delivery Log"
                                        className="h-10 w-10 p-0 border-rose-300 text-rose-700 hover:bg-rose-50 rounded-xl flex items-center justify-center cursor-pointer"
                                      >
                                        <Trash2 size={16} />
                                      </Button>
                                    )}
                                  </div>
                                )}
                              </div>
                            </div>

                            {/* Desktop View Table (Larger and wider columns) */}
                            <DataTableScroll label={`Shipment items for ${delivery.dr_number || "draft DR"}`} className="hidden md:block overflow-x-auto border border-slate-200 rounded-2xl">
                              <table className="w-full min-w-[1120px] text-left border-collapse text-sm text-slate-700">
                                <thead>
                                  <TableHeaderRow>
                                    <TableHeaderCell className="sticky left-0 bg-slate-100/90 backdrop-blur-xs z-10 shadow-3xs border-r border-slate-200/80">Finished SKU</TableHeaderCell>
                                    <TableHeaderCell align="right">Store SRP</TableHeaderCell>
                                    <TableHeaderCell align="right">Wholesale Price</TableHeaderCell>
                                    <TableHeaderCell align="center">Qty Dispatched</TableHeaderCell>
                                    <TableHeaderCell align="center">Units Sold</TableHeaderCell>
                                    <TableHeaderCell align="center">Returns</TableHeaderCell>
                                    <TableHeaderCell align="right">Sell-through</TableHeaderCell>
                                    <TableHeaderCell align="right">Net Sales</TableHeaderCell>
                                    <TableHeaderCell align="right">Save</TableHeaderCell>
                                  </TableHeaderRow>
                                </thead>
                                <tbody className="divide-y divide-slate-100 font-semibold text-slate-700">
                                  {delivery.items.map((item) => {
                                    const isEditing = editSold[item.id] !== undefined || editPulled[item.id] !== undefined;
                                    const soldVal = editSold[item.id] !== undefined ? editSold[item.id] : item.units_sold;
                                    const pulledVal = editPulled[item.id] !== undefined ? editPulled[item.id] : item.qty_pulled_out;
                                    const matchedProduct = productsBySku.get(item.sku);
                                    const identity = {
                                      sku: item.sku,
                                      product_name: item.product_name,
                                      category: matchedProduct?.category || getProductBusinessCategory(item),
                                      size: item.size,
                                    };

                                    return (
                                      <TableRow key={item.id}>
                                        <TableCell className="sticky left-0 bg-white z-10 shadow-3xs border-r border-slate-200/80">
                                          <ProductDisplay
                                            sku={identity.sku}
                                            productName={identity.product_name}
                                            category={identity.category}
                                            size={identity.size}
                                          />
                                        </TableCell>
                                        <TableCell align="right" className="font-mono text-slate-500">{formatCurrency(item.store_price_snapshot)}</TableCell>
                                        <TableCell align="right" className="font-mono font-bold text-slate-850">{formatCurrency(item.reseller_price_snapshot)}</TableCell>
                                        <TableCell align="center" className="font-black text-slate-900">{formatProductQuantity(identity, item.qty_delivered)}</TableCell>

                                        {/* SOLD INPUT */}
                                        <TableCell align="center">
                                          {delivery.is_paid ? (
                                            <span className="font-bold text-slate-800">{formatProductQuantity(identity, item.units_sold ?? 0)}</span>
                                          ) : (
                                            <input
                                              type="number"
                                              inputMode="numeric"
                                              aria-label={`Units sold for ${item.product_name}`}
                                              min={0}
                                              max={item.qty_delivered}
                                              value={soldVal}
                                              onChange={(e) => setEditSold({ ...editSold, [item.id]: e.target.value })}
                                              className="quantity-input w-24 h-10 text-center font-mono font-black text-base border-2 border-slate-200 rounded-xl bg-white focus:border-primary focus:ring-1 focus:ring-primary/20"
                                            />
                                          )}
                                        </TableCell>

                                        {/* RETURNS INPUT */}
                                        <TableCell align="center">
                                          {delivery.is_paid ? (
                                            <span className="font-bold text-slate-500">{formatProductQuantity(identity, item.qty_pulled_out ?? 0)}</span>
                                          ) : (
                                            <input
                                              type="number"
                                              inputMode="numeric"
                                              aria-label={`Returns for ${item.product_name}`}
                                              min={0}
                                              max={item.qty_delivered}
                                              value={pulledVal}
                                              onChange={(e) => setEditPulled({ ...editPulled, [item.id]: e.target.value })}
                                              className="quantity-input w-24 h-10 text-center font-mono font-black text-base border-2 border-slate-200 rounded-xl bg-white focus:border-primary focus:ring-1 focus:ring-primary/20"
                                            />
                                          )}
                                        </TableCell>

                                        <TableCell align="right" className="font-bold">
                                          <span className={item.efficiency_rate >= 70 ? "text-emerald-700" : "text-amber-800"}>
                                            {item.efficiency_rate}%
                                          </span>
                                        </TableCell>
                                        <TableCell align="right" className="font-mono font-black text-slate-900">{formatCurrency(item.sales_revenue)}</TableCell>

                                        <TableCell align="right">
                                          {isEditing && !delivery.is_paid && (
                                            <Button
                                              onClick={() => handleUpdateItem(item.id)}
                                              disabled={updatingItemId === item.id}
                                              size="sm"
                                              variant="primary"
                                              className="h-10 px-3 shrink-0 flex items-center justify-center rounded-xl"
                                            >
                                              {updatingItemId === item.id ? (
                                                <RefreshCw className="animate-spin h-4 w-4" />
                                              ) : (
                                                <span className="text-xs font-bold flex items-center gap-1.5"><Save size={14} /> Save</span>
                                              )}
                                            </Button>
                                          )}
                                        </TableCell>
                                      </TableRow>
                                    );
                                  })}
                                </tbody>
                              </table>
                            </DataTableScroll>

                            {/* Mobile View Card items */}
                            <div className="md:hidden space-y-4">
                              {delivery.items.map((item) => {
                                const isEditing = editSold[item.id] !== undefined || editPulled[item.id] !== undefined;
                                const soldVal = editSold[item.id] !== undefined ? editSold[item.id] : item.units_sold;
                                const pulledVal = editPulled[item.id] !== undefined ? editPulled[item.id] : item.qty_pulled_out;
                                const matchedProduct = productsBySku.get(item.sku);
                                const identity = {
                                  sku: item.sku,
                                  product_name: item.product_name,
                                  category: matchedProduct?.category || getProductBusinessCategory(item),
                                  size: item.size,
                                };

                                return (
                                  <div key={item.id} className="bg-slate-50 border border-slate-200 rounded-2xl p-5 space-y-4">
                                    <div className="flex justify-between items-start gap-4">
                                      <div className="min-w-0 flex-1">
                                        <ProductDisplay
                                          sku={identity.sku}
                                          productName={identity.product_name}
                                          category={identity.category}
                                          size={identity.size}
                                          variant="compact"
                                        />
                                      </div>
                                      <div className="shrink-0 text-right">
                                        <span className="text-base font-black text-slate-900 font-mono">{formatCurrency(item.sales_revenue)}</span>
                                        <span className="text-xs text-slate-500 block mt-0.5 font-bold">Revenue</span>
                                      </div>
                                    </div>
                                    <div className="grid grid-cols-3 gap-3 border-y border-slate-200 py-3 text-xs text-slate-555 font-bold">
                                      <div>
                                        <span className="text-slate-500 block text-[11px] uppercase tracking-wider mb-1">Wholesale Price</span>
                                        <span className="font-mono text-slate-700 text-sm">{formatCurrency(item.reseller_price_snapshot)}</span>
                                      </div>
                                      <div className="text-center">
                                        <span className="text-slate-500 block text-[11px] uppercase tracking-wider mb-1">Dispatched</span>
                                        <span className="text-slate-850 font-black text-sm">{formatProductQuantity(identity, item.qty_delivered)}</span>
                                      </div>
                                      <div className="text-right">
                                        <span className="text-slate-500 block text-[11px] uppercase tracking-wider mb-1">Sell-Thru</span>
                                        <span className="text-primary font-black text-sm">{item.efficiency_rate}%</span>
                                      </div>
                                    </div>

                                    <div className="flex items-center justify-between gap-4">
                                      {delivery.is_paid ? (
                                        <div className="flex justify-between w-full text-xs text-slate-500 font-bold">
                                          <span>Sold: <strong className="text-slate-850 text-sm">{formatProductQuantity(identity, item.units_sold ?? 0)}</strong></span>
                                          <span>Returns: <strong className="text-slate-850 text-sm">{formatProductQuantity(identity, item.qty_pulled_out ?? 0)}</strong></span>
                                        </div>
                                      ) : (
                                        <>
                                          <div className="flex items-center gap-4 flex-1 min-w-0">

                                            <div className="flex-1">
                                              <label htmlFor={`mobile-sold-${item.id}`} className="text-[11px] text-slate-500 font-bold uppercase tracking-wider block mb-1.5">Sold</label>
                                              <input
                                                id={`mobile-sold-${item.id}`}
                                                type="number"
                                                inputMode="numeric"
                                                min={0}
                                                max={item.qty_delivered}
                                                value={soldVal}
                                                onChange={(e) => setEditSold({ ...editSold, [item.id]: e.target.value })}
                                                className="quantity-input w-full min-w-20 h-10 text-center font-mono font-black text-base bg-white border border-slate-200 rounded-xl"
                                              />
                                            </div>
                                            <div className="flex-1">
                                              <label htmlFor={`mobile-returns-${item.id}`} className="text-[11px] text-slate-500 font-bold uppercase tracking-wider block mb-1.5">Returns</label>
                                              <input
                                                id={`mobile-returns-${item.id}`}
                                                type="number"
                                                inputMode="numeric"
                                                min={0}
                                                max={item.qty_delivered}
                                                value={pulledVal}
                                                onChange={(e) => setEditPulled({ ...editPulled, [item.id]: e.target.value })}
                                                className="quantity-input w-full min-w-20 h-10 text-center font-mono font-black text-base bg-white border border-slate-200 rounded-xl"
                                              />
                                            </div>
                                          </div>

                                          {isEditing && (
                                            <Button
                                              onClick={() => handleUpdateItem(item.id)}
                                              disabled={updatingItemId === item.id}
                                              size="sm"
                                              variant="primary"
                                              aria-label={`Save sold and return quantities for ${item.product_name}`}
                                              className="h-10 w-12 shrink-0 flex items-center justify-center p-0 rounded-xl"
                                            >
                                              {updatingItemId === item.id ? (
                                                <RefreshCw className="animate-spin h-4 w-4" />
                                              ) : (
                                                <Save size={16} />
                                              )}
                                            </Button>
                                          )}
                                        </>
                                      )}
                                    </div>
                                  </div>
                                );
                              })}
                            </div>

                          </div>
                        );
                      })}
                    </div>
                  )}
                  {hasMore && deliveries.length > 0 && (
                    <div className="p-6 text-center border-t border-slate-200 bg-slate-50/50">
                      <Button
                        onClick={handleLoadMore}
                        disabled={deliveriesLoading}
                        variant="outline"
                        size="md"
                        className="bg-white hover:bg-slate-50 text-[#885625] font-black border border-slate-350"
                        leftIcon={deliveriesLoading ? <RefreshCw className="animate-spin" size={16} /> : <Clock size={16} />}
                      >
                        {deliveriesLoading ? "Loading..." : "Load More Deliveries"}
                      </Button>
                    </div>
                  )}
                </CardContent>
              </Card>
            </div>
          )}
        </div>

      </div>
      </div>
      )}

      {/* 3. NEW DELIVERY DISPATCH MODAL */}
      {showNewDelivery && (
        <Modal
          isOpen={showNewDelivery}
          onClose={() => {
            setShowNewDelivery(false);
            setDrNumber("");
            setDeliveryItems([]);
          }}
          title="Log New Dispatch Shipment"
          size="3xl"
        >
          <div className="space-y-4 text-sm font-semibold text-slate-600 max-h-[70vh] overflow-y-auto pr-1">

            {/* Smart automation section */}
            <div className="p-4 bg-gradient-to-r from-amber-50 to-orange-50 border border-[#ece5da] rounded-2xl flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
              <div className="space-y-1">
                <span className="text-xs font-extrabold text-[#7b3e19] uppercase tracking-wider flex items-center gap-1.5">
                  <Sparkles size={16} className="animate-pulse" /> Smart Recommendations
                </span>
                <p className="text-xs text-slate-600 font-medium">
                  Click the helper button to automatically prefill recommended stock dispatches based on store sell-thru rate!
                </p>
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="bg-white hover:bg-slate-50 border-[#885625] text-primary shrink-0 h-10 px-4 font-bold text-xs shadow-3xs"
                onClick={handleApplySmartSuggestions}
              >
                Apply Smart Recommendations
              </Button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="consignment-dr-number-optional" className="text-xs text-slate-500 font-bold uppercase tracking-wider block mb-1.5">DR Number (optional)</label>
                <input id="consignment-dr-number-optional"
                  type="text"
                  placeholder="Generated automatically if blank"
                  value={drNumber}
                  onChange={(e) => setDrNumber(e.target.value)}
                  className="w-full text-base font-bold text-slate-800"
                />
                <p className="mt-1.5 text-xs font-medium text-slate-500">You can replace the generated number later with the official paper DR.</p>
              </div>
              <div>
                <label htmlFor="consignment-delivery-date" className="text-xs text-slate-500 font-bold uppercase tracking-wider block mb-1.5">Delivery Date</label>
                <input id="consignment-delivery-date"
                  type="date"
                  value={deliveryDate}
                  onChange={(e) => setDeliveryDate(e.target.value)}
                  className="w-full text-base font-bold font-mono text-slate-800"
                />
              </div>
            </div>

            {/* Dispatch checklist using shared InventoryChecklist */}
            <div className="space-y-3">
              <span className="text-xs text-slate-500 font-black uppercase tracking-wider block">Reserve Inventory Allocation</span>
              <InventoryChecklist
                products={products as any[]}
                allocations={deliveryItems.map(item => ({
                  sku: item.sku,
                  quantity: item.target_qty
                }))}
                setAllocations={(newAllocs) => {
                  setDeliveryItems(newAllocs.map(alloc => ({
                    sku: alloc.sku,
                    target_qty: alloc.quantity,
                    outlet: "Consignment"
                  })));
                }}
              />
            </div>

            <div className="flex items-center justify-between gap-4 rounded-2xl border border-amber-200 bg-amber-50 px-5 py-4">
              <div>
                <p className="text-xs font-black uppercase tracking-wider text-amber-800">Estimated dispatch value</p>
                <p className="mt-1 text-xs font-semibold text-slate-600">Based on selected quantities and {activePartner?.name ?? "the partner"}&apos;s current discount from SRP.</p>
              </div>
              <strong className="shrink-0 font-mono text-xl font-black text-slate-900">{formatCurrency(draftDispatchValue)}</strong>
            </div>

            <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2.5 border-t border-slate-100 pt-4 mt-4">
              <Button
                variant="outline"
                size="lg"
                className="h-12 w-full sm:w-auto px-6"
                onClick={() => {
                  setShowNewDelivery(false);
                  setDeliveryItems([]);
                }}
              >
                Cancel
              </Button>
              <Button
                variant="primary"
                size="lg"
                className="h-12 w-full sm:w-auto px-6 font-bold"
                onClick={handleSubmitDelivery}
                disabled={deliveryItems.length === 0 || isSubmittingDelivery}
                isLoading={isSubmittingDelivery}
              >
                Confirm &amp; Deduct Warehouse Stock
              </Button>
            </div>
          </div>
        </Modal>
      )}


      {/* 4. SETTLE CONSIGNMENT PAYMENT MODAL */}
      <PromptModal
        isOpen={isSettleOpen}
        onClose={() => {
          setIsSettleOpen(false);
          setSettlingDeliveryId(null);
        }}
        onConfirm={handleSettleConfirm}
        title="Settle Shipment Payment"
        message="Select the date retail partner completed the collections settlement transfer."
        defaultValue={getManilaToday()}
        inputType="date"
        confirmLabel="Record Settled"
        isLoading={settleLoading}
      />

      {/* 5. DEACTIVATE PARTNER CONFIRMATION MODAL */}
      {isConfirmDeactivateOpen && activePartner && (
        <ConfirmationModal
          isOpen={isConfirmDeactivateOpen}
          onClose={() => setIsConfirmDeactivateOpen(false)}
          onConfirm={handleDeactivatePartner}
          title="Deactivate Consignment Partner"
          confirmLabel="Deactivate Store"
          cancelLabel="Cancel"
          type="warning"
          isLoading={actionLoading}
          message={`Are you sure you want to deactivate ${activePartner.name}? Past history will remain visible, but new dispatches will be disabled.`}
        />
      )}

      {/* 6. EDIT STORE TERMS & DISTRIBUTOR PRICE BULK EDITOR MODAL */}
      {isEditTermsOpen && activePartner && (
        <Modal
          isOpen={isEditTermsOpen}
          onClose={() => setIsEditTermsOpen(false)}
          title={`Edit Store Terms & Partner Prices: ${activePartner.name}`}
          size="2xl"
        >
          <div className="space-y-4 max-h-[75vh] overflow-y-auto pr-1">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="consignment-partner-store-name" className="block text-[11px] font-extrabold uppercase text-slate-600 mb-1">Partner Store Name</label>
                <input id="consignment-partner-store-name"
                  type="text"
                  value={editPartnerName}
                  onChange={(e) => setEditPartnerName(e.target.value)}
                  className="w-full h-10 px-3 border border-slate-300 rounded-xl text-sm font-bold text-slate-800"
                />
              </div>
              <div>
                <label htmlFor="consignment-distributor-discount-rate-off-srp" className="block text-[11px] font-extrabold uppercase text-slate-600 mb-1">Distributor Discount Rate (% Off SRP)</label>
                <select id="consignment-distributor-discount-rate-off-srp"
                  value={editDiscountRate}
                  onChange={(e) => setEditDiscountRate(e.target.value)}
                  className="w-full h-10 px-3 border border-slate-300 rounded-xl text-sm font-bold bg-white text-slate-800"
                >
                  {CONSIGNMENT_DISCOUNT_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="consignment-minimum-order-amount" className="block text-[11px] font-extrabold uppercase text-slate-600 mb-1">Minimum Order Amount (₱)</label>
                <input id="consignment-minimum-order-amount"
                  type="number"
                  step="100"
                  min="0"
                  value={editMinOrder}
                  onChange={(e) => setEditMinOrder(e.target.value)}
                  className="w-full h-10 px-3 border border-slate-300 rounded-xl text-sm font-mono font-bold text-slate-800"
                />
              </div>
              <div>
                <label htmlFor="consignment-collection-settlement-frequency" className="block text-[11px] font-extrabold uppercase text-slate-600 mb-1">Collection / Settlement Frequency</label>
                <select id="consignment-collection-settlement-frequency"
                  value={editFrequency}
                  onChange={(e) => setEditFrequency(e.target.value)}
                  className="w-full h-10 px-3 border border-slate-300 rounded-xl text-sm font-bold bg-white text-slate-800"
                >
                  <option value="Weekly">Weekly (Every 7 Days)</option>
                  <option value="Bi-weekly">Bi-weekly (Every 15 Days)</option>
                  <option value="Monthly">Monthly (Every 30 Days)</option>
                </select>
              </div>
            </div>

            {/* PARTNER PRICE BULK EDITOR TABLE PREVIEW */}
            <div className="border border-slate-200 rounded-2xl overflow-hidden bg-slate-50/50">
              <div className="bg-slate-100 px-3 py-2 border-b border-slate-200 flex items-center justify-between">
                <span className="text-xs font-black uppercase tracking-wider text-slate-700">
                  Bulk Partner Price Preview ({Math.round((Number.parseFloat(editDiscountRate) || 0) * 100)}% Off SRP)
                </span>
                <span className="text-[11px] font-bold text-slate-500">
                  {products.length} Products Calculated
                </span>
              </div>
              <div className="max-h-48 overflow-y-auto" tabIndex={0} role="region" aria-label="Store price list">
                <table className="w-full text-left text-xs border-collapse">
                  <thead className="bg-slate-100/70 text-[11px] font-black uppercase text-slate-500 sticky top-0 z-10">
                    <tr>
                      <th className="px-3 py-1.5">Product SKU</th>
                      <th className="px-2 py-1.5">Retail SRP</th>
                      <th className="px-3 py-1.5 text-right">Partner Price</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200/60 bg-white">
                    {products.slice(0, 8).map((prod) => {
                      const rate = Number.parseFloat(editDiscountRate) || 0;
                      const partnerPrice = (prod.retail_price || 0) * (1 - rate);
                      return (
                        <tr key={prod.sku} className="hover:bg-slate-50">
                          <td className="px-3 py-1.5 font-bold text-slate-800 truncate max-w-[180px]">
                            {prod.product_name}
                          </td>
                          <td className="px-2 py-1.5 font-mono text-slate-500">
                            {formatCurrency(prod.retail_price || 0)}
                          </td>
                          <td className="px-3 py-1.5 text-right font-mono font-bold text-emerald-700">
                            {formatCurrency(partnerPrice)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            <p className="text-[11px] font-medium text-slate-500 italic">
              ℹ Price and terms changes are saved with timestamp and changed-by user credentials.
            </p>

            <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2.5 pt-2 border-t border-slate-200">
              <Button variant="secondary" size="sm" onClick={() => setIsEditTermsOpen(false)} className="w-full sm:w-auto">
                Cancel
              </Button>
              <Button onClick={handleSavePartnerTerms} isLoading={updatingTerms} size="sm" className="w-full sm:w-auto bg-[#885625] hover:bg-[#6e441d] text-white font-bold">
                Save Partner Terms &amp; Prices
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
