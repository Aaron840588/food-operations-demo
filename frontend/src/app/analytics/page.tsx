"use client";

import React, { useState, useEffect, useMemo, Suspense } from "react";
import { useSearchParams, useRouter } from "next/navigation";
import {
  BarChart,
  Bar,
  ComposedChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ResponsiveContainer,
  PieChart,
  Pie,
  Cell,
  LabelList
} from "recharts";
import {
  Search,
  ArrowLeft,
  RefreshCw,
  TrendingUp,
  Maximize2,
  Tags,
  ChevronDown,
  ChevronUp,
  Package,
  CircleCheck,
  BarChart3,
  CalendarDays,
} from "lucide-react";
import { api, type DashboardSummaryOut, type OwnerDashboardProduct } from "@/lib/api";
import { formatCurrency } from "@/lib/utils";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { useToast } from "@/components/ui/Toast";
import { getErrorMessage } from "@/lib/errors";

function CustomLabel(props: { x?: number; y?: number; width?: number; height?: number; value?: number | string; percentage?: string }) {
  const { x = 0, y = 0, width = 0, height = 0, value, percentage } = props;
  if (!percentage) return null;
  return (
    <text x={x + width + 5} y={y + height / 2 + 4} fill="#574c43" fontSize="11" fontWeight="bold">
      {formatCurrency(Number(value))} ({percentage}%)
    </text>
  );
}

type ChartType = "srp_margin" | "price_food" | "price_labor" | "price_utility" | "all_costs";

const CHART_TITLES: Record<ChartType, string> = {
  srp_margin: "1. SRP vs Profit Margin",
  price_food: "2. Price vs Food Cost",
  price_labor: "3. Price vs Labour Cost",
  price_utility: "4. Price vs Utility Cost",
  all_costs: "5. Cost Breakdown (All Costs)",
};

function getProductInitials(name: string, sku: string): string {
  if (!name) return sku || "";
  // Initials of the major words
  const words = name
    .replace(/[^a-zA-Z0-9\s]/g, "")
    .split(/\s+/)
    .filter(w => !["with", "and", "the", "of", "&"].includes(w.toLowerCase()));

  if (words.length >= 2) {
    return words.map(w => w[0]).join("").toUpperCase().slice(0, 4);
  }

  return name.slice(0, 4).toUpperCase();
}

function AnalyticsContent() {
  const router = useRouter();
  const searchParams = useSearchParams();

  const initialCategory = searchParams.get("category") || "All";

  const [selectedCategory, setSelectedCategory] = useState<string>(initialCategory);
  const [searchQuery, setSearchQuery] = useState("");
  const [summaryData, setSummaryData] = useState<DashboardSummaryOut | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const { showToast } = useToast();
  const [expandedChart, setExpandedChart] = useState<{ type: ChartType; title: string } | null>(() => {
    const requested = searchParams.get("view") as ChartType | null;
    return requested && requested in CHART_TITLES
      ? { type: requested, title: CHART_TITLES[requested] }
      : null;
  });
  const [showInitialsGuide, setShowInitialsGuide] = useState(false);

  useEffect(() => {
    let active = true;
    async function loadData() {
      try {
        setLoading(true);
        const data = await api.getDashboardSummary();
        if (active) setSummaryData(data);
      } catch (err) {
        if (active) {
          showToast(`Could not load product analytics: ${getErrorMessage(err)}`, "error", {
            action: { label: "Retry", onClick: () => setLoadAttempt((attempt) => attempt + 1) },
          });
        }
      } finally {
        if (active) setLoading(false);
      }
    }
    void loadData();
    return () => {
      active = false;
    };
  }, [loadAttempt, showToast]);

  const allProducts: OwnerDashboardProduct[] = useMemo(
    () => summaryData?.owner_weekly?.product_analysis || [],
    [summaryData]
  );

  const categoryOptions = useMemo(
    () => ["All", ...Array.from(new Set(allProducts.map(product => product.category))).sort()],
    [allProducts],
  );

  const filteredProducts = useMemo(() => {
    return allProducts.filter((product: OwnerDashboardProduct) => {
      const matchesCategory =
        selectedCategory === "All" ||
        product.category === selectedCategory;
      const matchesSearch =
        product.product_name.toLowerCase().includes(searchQuery.toLowerCase()) ||
        product.sku.toLowerCase().includes(searchQuery.toLowerCase());
      return matchesCategory && matchesSearch;
    });
  }, [allProducts, selectedCategory, searchQuery]);

  const totalCosts = useMemo(() => {
    if (!filteredProducts.length) return { food: 0, labor: 0, utility: 0, margin: 0 };
    let food = 0;
    let labor = 0;
    let utility = 0;
    let margin = 0;

    filteredProducts.forEach(p => {
      food += p.food_cost;
      labor += p.labor_cost;
      utility += p.utility_cost;
      margin += p.selling_price - p.food_cost - p.labor_cost - p.utility_cost;
    });

    return { food, labor, utility, margin };
  }, [filteredProducts]);

  const chartRows = useMemo(() => {
    // The size lives in its own field, so add it to the name before abbreviating;
    // otherwise every size of a spread collapses to the same initials (PP, ST, WM).
    const baseCodes = filteredProducts.map((p: OwnerDashboardProduct) =>
      getProductInitials([p.product_name, p.size].filter(Boolean).join(" "), p.sku),
    );
    const totals = new Map<string, number>();
    baseCodes.forEach((code) => totals.set(code, (totals.get(code) ?? 0) + 1));
    const seen = new Map<string, number>();
    const uniqueCodes = baseCodes.map((code) => {
      if ((totals.get(code) ?? 0) < 2) return code;
      const next = (seen.get(code) ?? 0) + 1;
      seen.set(code, next);
      return `${code}${next}`;
    });
    return filteredProducts.map((p: OwnerDashboardProduct, index: number) => ({
      ...p,
      name: p.product_name,
      full_name: [p.product_name, p.size].filter(Boolean).join(" · "),
      chart_name: uniqueCodes[index],
      net_margin_pct: Number(p.net_margin_pct.toFixed(1)),
      food_cost_pct: (p.selling_price > 0 ? (p.food_cost / p.selling_price) * 100 : 0).toFixed(1),
      labor_cost_pct: (p.selling_price > 0 ? (p.labor_cost / p.selling_price) * 100 : 0).toFixed(1),
      utility_cost_pct: (p.selling_price > 0 ? (p.utility_cost / p.selling_price) * 100 : 0).toFixed(1),
    }));
  }, [filteredProducts]);

  const initialsKey = useMemo(() => {
    const byCode = new Map<string, string>();
    chartRows.forEach((row) => byCode.set(row.chart_name, row.full_name));
    return [...byCode.entries()]
      .map(([code, name]) => ({ code, name }))
      .sort((left, right) => left.code.localeCompare(right.code));
  }, [chartRows]);

  const top10Products = [...chartRows].sort((a, b) => b.selling_price - a.selling_price).slice(0, 10);
  const top6Food = [...chartRows].sort((a, b) => b.food_cost - a.food_cost).slice(0, 6);
  const top6Labor = [...chartRows].sort((a, b) => b.labor_cost - a.labor_cost).slice(0, 6);
  const top6Utility = [...chartRows].sort((a, b) => b.utility_cost - a.utility_cost).slice(0, 6);

  const pieData = [
    { name: "Ingredients", value: totalCosts.food, fill: "#d97706" },
    { name: "Labor", value: totalCosts.labor, fill: "#ea580c" },
    { name: "Utilities", value: totalCosts.utility, fill: "#10b981" },
    { name: "Unit Margin", value: totalCosts.margin, fill: "#0284c7" }
  ].filter(component => component.value > 0);

  const highestMarginProduct = [...chartRows].sort((a, b) => b.net_margin_pct - a.net_margin_pct)[0];
  const highestFoodPctProduct = [...chartRows].sort((a, b) => Number(b.food_cost_pct) - Number(a.food_cost_pct))[0];
  const highestLaborPctProduct = [...chartRows].sort((a, b) => Number(b.labor_cost_pct) - Number(a.labor_cost_pct))[0];
  const highestUtilityPctProduct = [...chartRows].sort((a, b) => Number(b.utility_cost_pct) - Number(a.utility_cost_pct))[0];
  const productsAboveFoodTarget = chartRows.filter(product => Number(product.food_cost_pct) >= 35).length;
  const positiveUnitEconomicsCount = chartRows.filter(product => product.net_margin_pct > 0).length;
  const largestCostComponent = [...pieData].sort((a, b) => b.value - a.value)[0];



  return (
    <div className="mx-auto max-w-[1540px] space-y-6 pb-12">
      {/* HEADER BAR */}
      <div className="flex flex-col gap-4 rounded-2xl border border-stone-200 bg-white p-6 shadow-xs sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-3">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => router.push("/")}
            leftIcon={<ArrowLeft className="h-4 w-4" />}
            className="text-stone-600 hover:text-stone-900"
          >
            Dashboard
          </Button>
          <div>
            <h2 className="font-heading text-2xl font-bold text-stone-900">Product Analytics</h2>
            <p className="text-xs text-stone-500 font-medium mt-0.5">
              Understand pricing, costs, and profitability by product.
            </p>
          </div>
        </div>

        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            setLoading(true);
            api.getDashboardSummary().then(setSummaryData).finally(() => setLoading(false));
          }}
          leftIcon={<RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />}
        >
          Refresh Data
        </Button>
      </div>

      <Card className="border-sky-200 bg-sky-50/70">
        <CardContent className="flex items-start gap-3 p-4 text-sm text-sky-950">
          <BarChart3 className="mt-0.5 h-5 w-5 shrink-0 text-sky-700" aria-hidden="true" />
          <div>
            <p className="font-bold">This page compares per-unit catalog pricing and cost snapshots.</p>
            <p className="mt-1 text-xs leading-relaxed text-sky-800">
              It does not present period revenue or gross profit. Use the weekly dashboard for sales totals; dedicated analytics KPIs will appear here only when period-based calculations are available.
            </p>
          </div>
        </CardContent>
      </Card>

      {/* FILTER BAR */}
      <Card className="border-stone-200 bg-white">
        <CardContent className="p-4 sm:p-5 flex flex-col gap-4">
          <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
            <div className="relative flex-1 min-w-[240px]">
              <Search className="absolute left-3.5 top-3 h-4 w-4 text-stone-600" />
              <input
                type="text"
                placeholder="Search product name or SKU..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full h-10 pl-10 pr-4 rounded-xl border border-stone-300 text-sm font-semibold text-stone-900 placeholder:text-stone-600 focus:outline-none focus:border-amber-800"
              />
            </div>

            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <label className="flex items-center gap-2 text-xs font-bold text-stone-600">
                <span>Category</span>
                <select
                  value={selectedCategory}
                  onChange={(event) => setSelectedCategory(event.target.value)}
                  className="h-10 min-w-52 rounded-xl border border-stone-300 bg-white px-3 text-xs font-bold text-stone-800 focus:outline-none focus:ring-2 focus:ring-amber-700"
                >
                  {categoryOptions.map(category => (
                    <option key={category} value={category}>{category}</option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                onClick={() => setShowInitialsGuide(!showInitialsGuide)}
                aria-expanded={showInitialsGuide}
                aria-controls="product-initials-guide"
                className={`px-3 py-2 rounded-xl text-xs font-extrabold whitespace-nowrap border transition-all ${
                  showInitialsGuide
                    ? "bg-amber-100 border-amber-300 text-amber-900"
                    : "bg-stone-50 border-stone-200 text-stone-700 hover:bg-stone-100"
                }`}
              >
                <Tags className="mr-1.5 inline h-3.5 w-3.5" aria-hidden="true" />
                Product Initials Key {showInitialsGuide
                  ? <ChevronUp className="ml-1 inline h-3.5 w-3.5" aria-hidden="true" />
                  : <ChevronDown className="ml-1 inline h-3.5 w-3.5" aria-hidden="true" />}
              </button>
            </div>
          </div>

          {/* INITIALS GUIDE REFERENCE BOX */}
          {showInitialsGuide && (
            <div id="product-initials-guide" className="mt-2 rounded-xl border border-amber-200 bg-amber-50/60 p-4 text-xs">
              <p className="font-bold text-amber-900 uppercase tracking-wider mb-2.5">
                <Tags className="mr-1.5 inline h-3.5 w-3.5" aria-hidden="true" /> Product Initials Reference Guide
              </p>
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-2">
                {initialsKey.map((item) => (
                  <div key={item.code} className="flex items-center gap-1.5 bg-white/90 px-2 py-1 rounded-lg border border-amber-200/80 shadow-2xs">
                    <span className="font-black text-amber-900 bg-amber-100 px-1.5 py-0.5 rounded text-[11px]">{item.code}</span>
                    <span className="text-stone-700 font-medium truncate text-[11px]" title={item.name}>{item.name}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* CHARTS GRID */}
      {loading ? (
        <div className="h-[400px] flex items-center justify-center text-stone-600 font-bold">Loading charts...</div>
      ) : chartRows.length === 0 ? (
        <Card className="border-stone-200 bg-white">
          <CardContent className="flex min-h-64 items-center justify-center p-8 text-center text-sm font-semibold text-stone-500">
            No products match the current category and search filters.
          </CardContent>
        </Card>
      ) : (
        <div className="flex flex-col gap-6">
          {/* TOP ROW: 3 CHARTS */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            {/* Chart 1 */}
            <Card className="border-stone-200 bg-white flex flex-col group">
              <CardHeader className="pb-2 flex flex-row items-start justify-between">
                <div>
                  <CardTitle className="text-sm font-bold text-stone-900">1. SRP vs Profit Margin</CardTitle>
                  <CardDescription className="text-xs">Top 10 products by SRP</CardDescription>
                </div>
                <button
                  type="button"
                  onClick={() => setExpandedChart({ type: "srp_margin", title: "1. SRP vs Profit Margin" })}
                  className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg border border-stone-200 text-stone-500 hover:text-stone-900 hover:bg-stone-100 transition-all cursor-pointer"
                  title="Full Screen View"
                  aria-label="Open chart full screen"
                >
                  <Maximize2 className="h-3.5 w-3.5" />
                </button>
              </CardHeader>
              <CardContent className="flex-1 flex flex-col">
                <div className="w-full shrink-0" style={{ height: 280, minHeight: 280 }}>
                  <ResponsiveContainer width="100%" height="100%">
                    <ComposedChart layout="vertical" data={top10Products} margin={{ top: 10, right: 15, left: 10, bottom: 0 }}>
                      <CartesianGrid strokeDasharray="3 3" horizontal={true} vertical={false} />
                      <XAxis type="number" xAxisId="money" tick={{fontSize: 11}} />
                      <XAxis type="number" xAxisId="margin" orientation="top" domain={[0, 100]} hide />
                      <YAxis dataKey="chart_name" type="category" width={48} tick={{fontSize: 11, fill: '#1e293b', fontWeight: 800}} />
                      <Tooltip
                        labelFormatter={(label, payload) => {
                          const item = payload?.[0]?.payload;
                          return item?.full_name ? `${item.full_name} (${label})` : label;
                        }}
                        formatter={(v, name) => name === "Margin %" ? `${v}%` : formatCurrency(Number(v))}
                      />
                      <Legend wrapperStyle={{fontSize: 11}} />
                      <Bar dataKey="selling_price" xAxisId="money" name="SRP" fill="#0284c7" barSize={12} radius={[0, 4, 4, 0]} />
                      <Line dataKey="net_margin_pct" xAxisId="margin" name="Margin %" type="monotone" stroke="#d97706" strokeWidth={2} dot={{r: 3}} />
                    </ComposedChart>
                  </ResponsiveContainer>
                </div>
                <div className="mt-4 rounded-lg bg-stone-50 p-3 text-xs text-stone-700 font-medium border border-stone-100">
                  <span className="font-bold text-stone-900">MEASURED:</span> {highestMarginProduct
                    ? `${highestMarginProduct.product_name} has the highest recorded unit margin at ${highestMarginProduct.net_margin_pct}%.`
                    : "No filtered product data is available."}
                </div>
                <div className="mt-2 text-[11px] text-stone-600 text-center font-medium">Tap or hover over a bar to see the full product name</div>
              </CardContent>
            </Card>

            {/* Chart 2 */}
            <Card className="border-stone-200 bg-white flex flex-col group">
              <CardHeader className="pb-2 flex flex-row items-start justify-between">
                <div>
                  <CardTitle className="text-sm font-bold text-stone-900">2. Price vs Food Cost</CardTitle>
                  <CardDescription className="text-xs">Top 6 by Food Cost</CardDescription>
                </div>
                <button
                  type="button"
                  onClick={() => setExpandedChart({ type: "price_food", title: "2. Price vs Food Cost" })}
                  className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg border border-stone-200 text-stone-500 hover:text-stone-900 hover:bg-stone-100 transition-all cursor-pointer"
                  title="Full Screen View"
                  aria-label="Open chart full screen"
                >
                  <Maximize2 className="h-3.5 w-3.5" />
                </button>
              </CardHeader>
              <CardContent className="flex-1 flex flex-col">
                <div className="w-full shrink-0" style={{ height: 280, minHeight: 280 }}>
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart layout="vertical" data={top6Food} margin={{ top: 10, right: 65, left: 10, bottom: 0 }}>
                      <CartesianGrid strokeDasharray="3 3" horizontal={true} vertical={false} />
                      <XAxis type="number" tick={{fontSize: 11}} />
                      <YAxis dataKey="chart_name" type="category" width={48} tick={{fontSize: 11, fill: '#1e293b', fontWeight: 800}} />
                      <Tooltip
                        labelFormatter={(label, payload) => {
                          const item = payload?.[0]?.payload;
                          return item?.full_name ? `${item.full_name} (${label})` : label;
                        }}
                        formatter={(v) => formatCurrency(Number(v))}
                      />
                      <Legend wrapperStyle={{fontSize: 11}} />
                      <Bar dataKey="food_cost" name="Food Cost" fill="#d97706" barSize={10} radius={[0, 4, 4, 0]}>
                         <LabelList dataKey="food_cost_pct" content={<CustomLabel />} />
                      </Bar>
                      <Bar dataKey="selling_price" name="Selling Price" fill="transparent" stroke="#3b82f6" strokeWidth={2} barSize={10} radius={[0, 4, 4, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
                <div className="mt-4 rounded-lg bg-blue-50 p-3 text-xs text-blue-900 font-medium border border-blue-100">
                  <span className="font-bold">MEASURED:</span> {highestFoodPctProduct
                    ? `${productsAboveFoodTarget} of ${chartRows.length} products are at or above 35% food cost; ${highestFoodPctProduct.product_name} is highest at ${highestFoodPctProduct.food_cost_pct}%.`
                    : "No filtered product data is available."}
                </div>
                <div className="mt-2 text-[11px] text-stone-600 text-center font-medium">Tap or hover over a bar to see the full product name</div>
              </CardContent>
            </Card>

            {/* Chart 3 */}
            <Card className="border-stone-200 bg-white flex flex-col group">
              <CardHeader className="pb-2 flex flex-row items-start justify-between">
                <div>
                  <CardTitle className="text-sm font-bold text-stone-900">3. Price vs Labour Cost</CardTitle>
                  <CardDescription className="text-xs">Top 6 by Labour Cost</CardDescription>
                </div>
                <button
                  type="button"
                  onClick={() => setExpandedChart({ type: "price_labor", title: "3. Price vs Labour Cost" })}
                  className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg border border-stone-200 text-stone-500 hover:text-stone-900 hover:bg-stone-100 transition-all cursor-pointer"
                  title="Full Screen View"
                  aria-label="Open chart full screen"
                >
                  <Maximize2 className="h-3.5 w-3.5" />
                </button>
              </CardHeader>
              <CardContent className="flex-1 flex flex-col">
                <div className="w-full shrink-0" style={{ height: 280, minHeight: 280 }}>
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart layout="vertical" data={top6Labor} margin={{ top: 10, right: 65, left: 10, bottom: 0 }}>
                      <CartesianGrid strokeDasharray="3 3" horizontal={true} vertical={false} />
                      <XAxis type="number" tick={{fontSize: 11}} />
                      <YAxis dataKey="chart_name" type="category" width={48} tick={{fontSize: 11, fill: '#1e293b', fontWeight: 800}} />
                      <Tooltip
                        labelFormatter={(label, payload) => {
                          const item = payload?.[0]?.payload;
                          return item?.full_name ? `${item.full_name} (${label})` : label;
                        }}
                        formatter={(v) => formatCurrency(Number(v))}
                      />
                      <Legend wrapperStyle={{fontSize: 11}} />
                      <Bar dataKey="labor_cost" name="Labour Cost" fill="#ea580c" barSize={10} radius={[0, 4, 4, 0]}>
                         <LabelList dataKey="labor_cost_pct" content={<CustomLabel />} />
                      </Bar>
                      <Bar dataKey="selling_price" name="Selling Price" fill="transparent" stroke="#f97316" strokeWidth={2} barSize={10} radius={[0, 4, 4, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
                <div className="mt-4 rounded-lg bg-orange-50 p-3 text-xs text-orange-900 font-medium border border-orange-100">
                  <span className="font-bold">MEASURED:</span> {highestLaborPctProduct
                    ? `${highestLaborPctProduct.product_name} has the highest recorded labor share at ${highestLaborPctProduct.labor_cost_pct}% of SRP.`
                    : "No filtered product data is available."}
                </div>
                <div className="mt-2 text-[11px] text-stone-600 text-center font-medium">Tap or hover over a bar to see the full product name</div>
              </CardContent>
            </Card>
          </div>

          {/* BOTTOM ROW: 2 CHARTS + INSIGHTS */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            {/* Chart 4 */}
            <Card className="border-stone-200 bg-white flex flex-col group">
              <CardHeader className="pb-2 flex flex-row items-start justify-between">
                <div>
                  <CardTitle className="text-sm font-bold text-stone-900">4. Price vs Utility Cost</CardTitle>
                  <CardDescription className="text-xs">Top 6 by Utility Cost</CardDescription>
                </div>
                <button
                  type="button"
                  onClick={() => setExpandedChart({ type: "price_utility", title: "4. Price vs Utility Cost" })}
                  className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg border border-stone-200 text-stone-500 hover:text-stone-900 hover:bg-stone-100 transition-all cursor-pointer"
                  title="Full Screen View"
                  aria-label="Open chart full screen"
                >
                  <Maximize2 className="h-3.5 w-3.5" />
                </button>
              </CardHeader>
              <CardContent className="flex-1 flex flex-col">
                <div className="w-full shrink-0" style={{ height: 280, minHeight: 280 }}>
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart layout="vertical" data={top6Utility} margin={{ top: 10, right: 65, left: 10, bottom: 0 }}>
                      <CartesianGrid strokeDasharray="3 3" horizontal={true} vertical={false} />
                      <XAxis type="number" tick={{fontSize: 11}} />
                      <YAxis dataKey="chart_name" type="category" width={48} tick={{fontSize: 11, fill: '#1e293b', fontWeight: 800}} />
                      <Tooltip
                        labelFormatter={(label, payload) => {
                          const item = payload?.[0]?.payload;
                          return item?.full_name ? `${item.full_name} (${label})` : label;
                        }}
                        formatter={(v) => formatCurrency(Number(v))}
                      />
                      <Legend wrapperStyle={{fontSize: 11}} />
                      <Bar dataKey="utility_cost" name="Utility Cost" fill="#10b981" barSize={10} radius={[0, 4, 4, 0]}>
                         <LabelList dataKey="utility_cost_pct" content={<CustomLabel />} />
                      </Bar>
                      <Bar dataKey="selling_price" name="Selling Price" fill="transparent" stroke="#34d399" strokeWidth={2} barSize={10} radius={[0, 4, 4, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
                <div className="mt-4 rounded-lg bg-emerald-50 p-3 text-xs text-emerald-900 font-medium border border-emerald-100">
                  <span className="font-bold">MEASURED:</span> {highestUtilityPctProduct
                    ? `${highestUtilityPctProduct.product_name} has the highest recorded utility share at ${highestUtilityPctProduct.utility_cost_pct}% of SRP.`
                    : "No filtered product data is available."}
                </div>
                <div className="mt-2 text-[11px] text-stone-600 text-center font-medium">Tap or hover over a bar to see the full product name</div>
              </CardContent>
            </Card>

            {/* Chart 5 */}
            <Card className="border-stone-200 bg-white flex flex-col group">
              <CardHeader className="pb-2 flex flex-row items-start justify-between">
                <div>
                  <CardTitle className="text-sm font-bold text-stone-900">5. Cost Breakdown All Costs</CardTitle>
                  <CardDescription className="text-xs">Aggregated across filtered products</CardDescription>
                </div>
                <button
                  type="button"
                  onClick={() => setExpandedChart({ type: "all_costs", title: "5. Cost Breakdown (All Costs)" })}
                  className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg border border-stone-200 text-stone-500 hover:text-stone-900 hover:bg-stone-100 transition-all cursor-pointer"
                  title="Full Screen View"
                  aria-label="Open chart full screen"
                >
                  <Maximize2 className="h-3.5 w-3.5" />
                </button>
              </CardHeader>
              <CardContent className="flex-1 flex flex-col">
                <div className="w-full shrink-0 flex justify-center" style={{ height: 280, minHeight: 280 }}>
                  <ResponsiveContainer width="100%" height="100%">
                    <PieChart>
                      <Pie
                        data={pieData}
                        cx="50%"
                        cy="50%"
                        innerRadius={50}
                        outerRadius={80}
                        paddingAngle={2}
                        dataKey="value"
                      >
                        {pieData.map((entry, index) => (
                          <Cell key={`cell-${index}`} fill={entry.fill} />
                        ))}
                      </Pie>
                      <Tooltip formatter={(v) => formatCurrency(Number(v))} />
                      <Legend verticalAlign="bottom" wrapperStyle={{fontSize: 11}} />
                    </PieChart>
                  </ResponsiveContainer>
                </div>
                <div className="mt-4 rounded-lg bg-sky-50 p-3 text-xs text-sky-900 font-medium border border-sky-100">
                  <span className="font-bold">MEASURED:</span> {largestCostComponent
                    ? `${largestCostComponent.name} is the largest aggregate per-unit component at ${formatCurrency(largestCostComponent.value)} across the filtered catalog.`
                    : "No filtered product data is available."}
                </div>
              </CardContent>
            </Card>

            {/* INSIGHTS PANEL */}
            <Card className="border-stone-200 bg-stone-50 flex flex-col">
              <CardHeader className="pb-4 border-b border-stone-200">
                <CardTitle className="text-base font-bold text-stone-900 flex items-center gap-2">
                  At a Glance
                </CardTitle>
              </CardHeader>
              <CardContent className="p-5 flex-1 flex flex-col gap-4">
                <div className="flex gap-3 items-start">
                  <TrendingUp className="mt-0.5 h-5 w-5 shrink-0 text-emerald-700" aria-hidden="true" />
                  <p className="text-sm text-stone-800 font-medium">
                    {highestMarginProduct
                      ? <><span className="font-bold">{highestMarginProduct.product_name}</span> has the highest recorded unit margin at <span className="text-emerald-700 font-bold">{highestMarginProduct.net_margin_pct}%</span>.</>
                      : "No filtered product data is available."}
                  </p>
                </div>
                <div className="flex gap-3 items-start">
                  <Package className="mt-0.5 h-5 w-5 shrink-0 text-amber-800" aria-hidden="true" />
                  <p className="text-sm text-stone-800 font-medium">
                    <span className="font-bold">{largestCostComponent?.name ?? "No component"}</span> is the largest aggregate per-unit component at <span className="font-bold text-stone-900">{formatCurrency(largestCostComponent?.value ?? 0)}</span>.
                  </p>
                </div>
                <div className="flex gap-3 items-start">
                  <CircleCheck className="mt-0.5 h-5 w-5 shrink-0 text-blue-700" aria-hidden="true" />
                  <p className="text-sm text-stone-800 font-medium">
                    <span className="font-bold">{positiveUnitEconomicsCount} of {chartRows.length} products</span> have a positive recorded unit margin.
                  </p>
                </div>
                <div className="flex gap-3 items-start">
                  <BarChart3 className="mt-0.5 h-5 w-5 shrink-0 text-sky-700" aria-hidden="true" />
                  <p className="text-sm text-stone-800 font-medium">
                    <span className="font-bold">{filteredProducts.filter(p => p.net_margin_pct >= 40).length} products</span> have a recorded unit margin of at least 40%.
                  </p>
                </div>
              </CardContent>
            </Card>
          </div>
        </div>
      )}

      {/* FOOTER */}
      <div className="flex flex-col sm:flex-row items-center justify-between border-t border-stone-200 pt-6 mt-8 gap-4">
        <div className="text-sm font-medium text-stone-500">
          <CalendarDays className="mr-1.5 inline h-4 w-4" aria-hidden="true" />
          {summaryData?.owner_weekly?.period?.label ?? "This Week"}
        </div>
        <div className="flex items-center gap-4 text-xs font-semibold text-stone-600">
          <span>Data through {summaryData?.owner_weekly?.period?.data_through ?? "—"} · Updated {summaryData?.owner_weekly?.refreshed_at ? new Date(summaryData.owner_weekly.refreshed_at).toLocaleTimeString("en-PH", { timeZone: "Asia/Manila", hour: "numeric", minute: "2-digit" }) : "—"} PHT</span>
          <Button variant="outline" size="sm" onClick={() => {
            setLoading(true);
            api.getDashboardSummary().then(setSummaryData).finally(() => setLoading(false));
          }} className="h-8">
            <RefreshCw className="h-3.5 w-3.5 mr-2" /> Refresh Data
          </Button>
        </div>
      </div>

      {/* FULL-SCREEN CHART MODAL */}
      {expandedChart && (
        <Modal
          isOpen={!!expandedChart}
          onClose={() => setExpandedChart(null)}
          title={`Full-Screen View: ${expandedChart.title}`}
          size="full"
        >
          <div className="space-y-4">
            <div className="h-[520px] w-full pt-2">
              <ResponsiveContainer width="100%" height="100%">
                {expandedChart.type === "srp_margin" ? (
                  <ComposedChart layout="vertical" data={chartRows} margin={{ top: 20, right: 30, left: 20, bottom: 20 }}>
                    <CartesianGrid strokeDasharray="3 3" horizontal={true} vertical={false} />
                    <XAxis type="number" xAxisId="money" tick={{ fontSize: 11 }} />
                    <XAxis type="number" xAxisId="margin" orientation="top" domain={[0, 100]} hide />
                    <YAxis dataKey="chart_name" type="category" width={60} tick={{ fontSize: 12, fill: '#1e293b', fontWeight: 800 }} />
                    <Tooltip
                      labelFormatter={(label, payload) => {
                        const item = payload?.[0]?.payload;
                        return item?.full_name ? `${item.full_name} (${label})` : label;
                      }}
                      formatter={(v, name) => name === "Margin %" ? `${v}%` : formatCurrency(Number(v))}
                    />
                    <Legend wrapperStyle={{ fontSize: 13, fontWeight: 700 }} />
                    <Bar dataKey="selling_price" xAxisId="money" name="SRP" fill="#0284c7" maxBarSize={24} radius={[0, 4, 4, 0]} />
                    <Line dataKey="net_margin_pct" xAxisId="margin" name="Margin %" type="monotone" stroke="#d97706" strokeWidth={3} dot={{ r: 4 }} />
                  </ComposedChart>
                ) : expandedChart.type === "all_costs" ? (
                  <PieChart>
                    <Pie
                      data={pieData}
                      cx="50%"
                      cy="50%"
                      innerRadius={80}
                      outerRadius={160}
                      paddingAngle={3}
                      dataKey="value"
                      label={(entry) => `${entry.name}: ${formatCurrency(entry.value)}`}
                    >
                      {pieData.map((entry, index) => (
                        <Cell key={`cell-exp-${index}`} fill={entry.fill} />
                      ))}
                    </Pie>
                    <Tooltip formatter={(v) => formatCurrency(Number(v))} />
                    <Legend verticalAlign="bottom" wrapperStyle={{ fontSize: 13, fontWeight: 700 }} />
                  </PieChart>
                ) : (
                  <BarChart layout="vertical" data={chartRows} margin={{ top: 20, right: 80, left: 20, bottom: 20 }}>
                    <CartesianGrid strokeDasharray="3 3" horizontal={true} vertical={false} />
                    <XAxis type="number" tick={{ fontSize: 11 }} />
                    <YAxis dataKey="chart_name" type="category" width={60} tick={{ fontSize: 12, fill: '#1e293b', fontWeight: 800 }} />
                    <Tooltip
                      labelFormatter={(label, payload) => {
                        const item = payload?.[0]?.payload;
                        return item?.full_name ? `${item.full_name} (${label})` : label;
                      }}
                      formatter={(v) => formatCurrency(Number(v))}
                    />
                    <Legend wrapperStyle={{ fontSize: 13, fontWeight: 700 }} />
                    <Bar
                      dataKey={expandedChart.type === "price_food" ? "food_cost" : expandedChart.type === "price_labor" ? "labor_cost" : "utility_cost"}
                      name={expandedChart.type === "price_food" ? "Food Cost" : expandedChart.type === "price_labor" ? "Labour Cost" : "Utility Cost"}
                      fill={expandedChart.type === "price_food" ? "#d97706" : expandedChart.type === "price_labor" ? "#ea580c" : "#10b981"}
                      maxBarSize={20}
                      radius={[0, 4, 4, 0]}
                    >
                      <LabelList
                        dataKey={expandedChart.type === "price_food" ? "food_cost_pct" : expandedChart.type === "price_labor" ? "labor_cost_pct" : "utility_cost_pct"}
                        content={<CustomLabel />}
                      />
                    </Bar>
                    <Bar dataKey="selling_price" name="Selling Price" fill="transparent" stroke="#3b82f6" strokeWidth={2} maxBarSize={20} radius={[0, 4, 4, 0]} />
                  </BarChart>
                )}
              </ResponsiveContainer>
            </div>
            <div className="flex justify-end">
              <Button onClick={() => setExpandedChart(null)} variant="secondary">
                Close Full-Screen View
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

export default function ProductAnalyticsPage() {
  return (
    <Suspense fallback={<div className="p-8 text-center text-stone-600 font-bold">Loading Analytics...</div>}>
      <AnalyticsContent />
    </Suspense>
  );
}
