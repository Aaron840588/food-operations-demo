"use client";

import React, { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import useSWR from "swr";
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  BadgeDollarSign,
  CalendarDays,
  CheckCircle2,
  ChevronDown,
  CircleAlert,
  Clock3,
  CookingPot,
  PackageSearch,
  RefreshCw,
  TrendingUp,
  WalletCards,
} from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
  Legend,
  Line,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

import {
  api,
  type DashboardMetric,
  type DashboardSummaryOut,
  type OwnerDashboardProduct,
  type OwnerWeeklyDashboard,
} from "@/lib/api";
import { formatCurrency, formatDate, getProductBusinessCategory } from "@/lib/utils";
import { Button } from "@/components/ui/Button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/Card";

const DASHBOARD_CACHE_KEY = "hh_cache_dashboard_summary";
const DAY_MS = 86_400_000;
const COST_COLORS = ["#0284c7", "#f97316", "#10b981", "#f59e0b"];

type ProductView =
  | "srp_margin"
  | "price_food"
  | "price_labor"
  | "price_utility"
  | "all_costs";
type ProductCategory = "all" | "Spreads & Sauces" | "Sandwiches & Salads" | "Pasta";

const PRODUCT_VIEW_OPTIONS: Array<{ value: ProductView; label: string }> = [
  { value: "srp_margin", label: "SRP vs profit margin" },
  { value: "price_food", label: "Price vs food cost" },
  { value: "price_labor", label: "Price vs labor cost" },
  { value: "price_utility", label: "Price vs utility cost" },
  { value: "all_costs", label: "All costs per product" },
];

function getManilaTodayIso() {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Manila",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const value = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${value.year}-${value.month}-${value.day}`;
}

function addIsoDays(isoDate: string, days: number) {
  const value = new Date(`${isoDate}T00:00:00Z`);
  return new Date(value.getTime() + days * DAY_MS).toISOString().slice(0, 10);
}

function startOfWeekIso(isoDate: string) {
  const value = new Date(`${isoDate}T00:00:00Z`);
  const mondayOffset = (value.getUTCDay() + 6) % 7;
  return addIsoDays(isoDate, -mondayOffset);
}

function shortProductName(name: string) {
  return name.length > 17 ? `${name.slice(0, 15)}…` : name;
}

function percentage(value: number) {
  return `${value.toFixed(1)}%`;
}

function comparisonText(metric: DashboardMetric, comparisonLabel: string) {
  if (metric.change_pct === null) return "No comparable activity";
  const direction = metric.direction === "up" ? "up" : metric.direction === "down" ? "down" : "flat";
  return `${Math.abs(metric.change_pct).toFixed(1)}% ${direction} vs ${comparisonLabel}`;
}

function DeltaIcon({ direction }: { direction: DashboardMetric["direction"] }) {
  if (direction === "up") return <ArrowUpRight className="h-3.5 w-3.5 text-emerald-700 stroke-[2.5]" />;
  if (direction === "down") return <ArrowDownRight className="h-3.5 w-3.5 text-rose-700 stroke-[2.5]" />;
  return <span className="h-px w-3 bg-current" aria-hidden="true" />;
}

function DashboardSkeleton() {
  return (
    <div className="mx-auto max-w-[1540px] animate-pulse space-y-5 pb-8">
      <div className="h-24 rounded-2xl border border-[#dfd5c6] bg-white/60" />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {Array.from({ length: 4 }).map((_, index) => (
          <div key={index} className="h-36 rounded-2xl border border-[#dfd5c6] bg-white/70" />
        ))}
      </div>
      <div className="h-80 rounded-2xl border border-[#dfd5c6] bg-white/70" />
      <div className="grid gap-4 xl:grid-cols-2">
        <div className="h-80 rounded-2xl border border-[#dfd5c6] bg-white/70" />
        <div className="h-80 rounded-2xl border border-[#dfd5c6] bg-white/70" />
      </div>
    </div>
  );
}

function KpiCard({
  title,
  metric,
  icon,
  comparisonLabel,
  caption,
  accent = "sky",
}: {
  title: string;
  metric: DashboardMetric;
  icon: React.ReactNode;
  comparisonLabel: string;
  caption: React.ReactNode;
  accent?: "sky" | "blue" | "emerald" | "amber" | "rose" | "brown";
}) {
  const accentIconStyles = {
    sky: "bg-sky-500 text-white shadow-sm",
    blue: "bg-blue-600 text-white shadow-sm",
    emerald: "bg-emerald-500 text-white shadow-sm",
    amber: "bg-amber-500 text-white shadow-sm",
    rose: "bg-rose-600 text-white shadow-sm",
    brown: "bg-[#885625] text-white shadow-sm",
  };

  return (
    <Card className="min-h-36 border border-slate-200/80 bg-white shadow-xs transition-all hover:shadow-md">
      <CardContent className="flex h-full flex-col justify-between gap-5 p-5">
        <div>
          <div className="flex items-start justify-between gap-3">
            <p className="min-w-0 text-[11px] font-black uppercase tracking-[0.14em] text-slate-600">
              {title}
            </p>
            <div className={`shrink-0 rounded-xl p-2.5 ${accentIconStyles[accent]}`}>{icon}</div>
          </div>
          <p className="mt-2 break-words font-heading text-[1.75rem] font-black leading-none tracking-tight text-slate-900 2xl:text-[2rem]">
            {formatCurrency(metric.value)}
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-semibold">
          <span className="inline-flex items-center gap-1 text-slate-600">
            <DeltaIcon direction={metric.direction} />
            {comparisonText(metric, comparisonLabel)}
          </span>
          <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-bold text-slate-700 border border-slate-200/60">
            {caption}
          </span>
        </div>
      </CardContent>
    </Card>
  );
}

function EmptyChart({ message }: { message: string }) {
  return (
    <div className="flex h-[260px] flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-[#d9cbbb] bg-[#fcfaf7] text-center">
      <PackageSearch className="h-7 w-7 text-[#a8927b]" />
      <p className="text-sm font-bold text-[#735f4b]">{message}</p>
    </div>
  );
}

function ProductVisualizer({
  products,
  onOpenCosting,
}: {
  products: OwnerDashboardProduct[];
  onOpenCosting: () => void;
}) {
  const router = useRouter();
  const [view, setView] = useState<ProductView>("srp_margin");
  const [category, setCategory] = useState<ProductCategory>("all");

  const chartRows = useMemo(() => {
    const filtered = products.filter((product) => (
      product.cost_status === "ok"
      // Business category, so pasta tubs filed under Sandwiches & Salads still
      // land under Pasta.
      && (category === "all" || getProductBusinessCategory(product) === category)
    ));
    return filtered
      .sort((left, right) => {
        if (right.weekly_net_sales !== left.weekly_net_sales) {
          return right.weekly_net_sales - left.weekly_net_sales;
        }
        return right.net_margin_pct - left.net_margin_pct;
      })
      .slice(0, 10)
      .map((product) => ({
        ...product,
        chart_name: shortProductName(`${product.product_name} ${product.size}`),
      }));
  }, [category, products]);

  const invalidCount = products.filter((product) => product.cost_status !== "ok").length;
  const comparisonKey =
    view === "price_food"
      ? "food_cost"
      : view === "price_labor"
        ? "labor_cost"
        : "utility_cost";
  const comparisonLabel =
    view === "price_food"
      ? "Food & packaging"
      : view === "price_labor"
        ? "Labor"
        : "Utilities";

  return (
    <Card>
      <CardHeader className="gap-4 xl:flex-row xl:items-end xl:justify-between">
        <div>
          <CardTitle>Product cost & margin visualizer</CardTitle>
          <CardDescription>
            Current per-unit economics for active Spreads & Sauces, Sandwiches & Salads, and Pasta.
          </CardDescription>
        </div>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <div className="flex rounded-xl border border-[#dfd5c6] bg-[#fcfaf7] p-1">
            {([
              ["all", "All"],
              ["Spreads & Sauces", "Spreads"],
              ["Sandwiches & Salads", "Ready-to-eat"],
              ["Pasta", "Pasta"],
            ] as const).map(([value, label]) => (
              <button
                key={value}
                type="button"
                onClick={() => setCategory(value)}
                aria-pressed={category === value}
                className={`min-h-11 rounded-lg px-3 py-2 text-xs font-bold transition-colors ${
                  category === value ? "bg-white text-[#885625] shadow-sm" : "text-[#806b56] hover:text-[#3b2b1b]"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          <label className="relative">
            <span className="sr-only">Select chart view</span>
            <select
              value={view}
              onChange={(event) => setView(event.target.value as ProductView)}
              className="h-11 min-w-56 appearance-none rounded-xl border border-[#d7c9b8] bg-white py-2 pl-4 pr-10 text-sm font-bold text-[#3b2b1b] outline-none focus:border-[#885625]"
            >
              {PRODUCT_VIEW_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
            </select>
            <ChevronDown className="pointer-events-none absolute right-3 top-3.5 h-4 w-4 text-muted-ink" />
          </label>
          <Button
            variant="outline"
            size="sm"
            className="h-11 font-bold border-[#885625] text-[#885625] hover:bg-[#885625] hover:text-white transition-all shadow-xs"
            rightIcon={<ArrowRight className="h-3.5 w-3.5" />}
            onClick={() => router.push(`/analytics?view=${view}&category=${category}`)}
          >
            View Full Analytics
          </Button>
        </div>
      </CardHeader>
      <CardContent>
        {chartRows.length > 0 ? (
          <div className="h-[350px]">
            <ResponsiveContainer width="100%" height="100%">
              {view === "srp_margin" ? (
                <ComposedChart data={chartRows} margin={{ top: 16, right: 18, left: 6, bottom: 44 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#eadfd1" vertical={false} />
                  <XAxis
                    dataKey="chart_name"
                    angle={-24}
                    textAnchor="end"
                    interval={0}
                    height={78}
                    tick={{ fill: "#735f4b", fontSize: 11, fontWeight: 700 }}
                    axisLine={{ stroke: "#dfd5c6" }}
                    tickLine={false}
                  />
                  <YAxis
                    yAxisId="money"
                    tickFormatter={(value) => `₱${Number(value)}`}
                    tick={{ fill: "#8a7560", fontSize: 11 }}
                    axisLine={false}
                    tickLine={false}
                  />
                  <YAxis
                    yAxisId="margin"
                    orientation="right"
                    domain={[0, 100]}
                    tickFormatter={(value) => `${value}%`}
                    tick={{ fill: "#8a7560", fontSize: 11 }}
                    axisLine={false}
                    tickLine={false}
                  />
                  <Tooltip
                    formatter={(value, name) =>
                      name === "Net margin" ? `${Number(value).toFixed(1)}%` : formatCurrency(Number(value))
                    }
                    contentStyle={{ borderRadius: 12, borderColor: "#dfd5c6" }}
                  />
                  <Legend iconType="circle" wrapperStyle={{ fontSize: 12, fontWeight: 700 }} />
                  <Bar yAxisId="money" dataKey="selling_price" name="SRP" fill="#0284c7" radius={[6, 6, 0, 0]} maxBarSize={42} />
                  <Line yAxisId="margin" type="monotone" dataKey="net_margin_pct" name="Net margin" stroke="#f59e0b" strokeWidth={3} dot={{ r: 4, fill: "#f59e0b" }} />
                </ComposedChart>
              ) : view === "all_costs" ? (
                <ComposedChart data={chartRows} margin={{ top: 16, right: 18, left: 6, bottom: 44 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#eadfd1" vertical={false} />
                  <XAxis
                    dataKey="chart_name"
                    angle={-24}
                    textAnchor="end"
                    interval={0}
                    height={78}
                    tick={{ fill: "#735f4b", fontSize: 11, fontWeight: 700 }}
                    axisLine={{ stroke: "#dfd5c6" }}
                    tickLine={false}
                  />
                  <YAxis
                    tickFormatter={(value) => `₱${Number(value)}`}
                    tick={{ fill: "#8a7560", fontSize: 11 }}
                    axisLine={false}
                    tickLine={false}
                  />
                  <Tooltip formatter={(value) => formatCurrency(Number(value))} contentStyle={{ borderRadius: 12, borderColor: "#dfd5c6" }} />
                  <Legend iconType="circle" wrapperStyle={{ fontSize: 12, fontWeight: 700 }} />
                  <Bar dataKey="food_cost" name="Food & packaging" stackId="cost" fill="#0284c7" maxBarSize={42} />
                  <Bar dataKey="labor_cost" name="Labor" stackId="cost" fill="#f97316" />
                  <Bar dataKey="utility_cost" name="Utilities" stackId="cost" fill="#10b981" radius={[6, 6, 0, 0]} />
                  <Line type="monotone" dataKey="selling_price" name="SRP" stroke="#0f172a" strokeWidth={2.5} dot={false} />
                </ComposedChart>
              ) : (
                <BarChart data={chartRows} margin={{ top: 16, right: 18, left: 6, bottom: 44 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#eadfd1" vertical={false} />
                  <XAxis
                    dataKey="chart_name"
                    angle={-24}
                    textAnchor="end"
                    interval={0}
                    height={78}
                    tick={{ fill: "#735f4b", fontSize: 11, fontWeight: 700 }}
                    axisLine={{ stroke: "#dfd5c6" }}
                    tickLine={false}
                  />
                  <YAxis
                    tickFormatter={(value) => `₱${Number(value)}`}
                    tick={{ fill: "#8a7560", fontSize: 11 }}
                    axisLine={false}
                    tickLine={false}
                  />
                  <Tooltip formatter={(value) => formatCurrency(Number(value))} contentStyle={{ borderRadius: 12, borderColor: "#dfd5c6" }} />
                  <Legend iconType="circle" wrapperStyle={{ fontSize: 12, fontWeight: 700 }} />
                  <Bar dataKey="selling_price" name="Price" fill="#0284c7" radius={[6, 6, 0, 0]} maxBarSize={32} />
                  <Bar dataKey={comparisonKey} name={comparisonLabel} fill="#f97316" radius={[6, 6, 0, 0]} maxBarSize={32} />
                </BarChart>
              )}
            </ResponsiveContainer>
          </div>
        ) : (
          <EmptyChart message="No active products match this filter." />
        )}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-[#eee5d9] pt-4">
          <p className="text-xs font-semibold text-[#806b56]">
            Products are ordered by this week&apos;s sales, then margin. {invalidCount > 0 ? `${invalidCount} costing record(s) need review.` : "All displayed costs pass validation."}
          </p>
          <Button
            variant="outline"
            size="sm"
            rightIcon={<ArrowRight className="h-3.5 w-3.5" />}
            onClick={onOpenCosting}
          >
            Open full costing
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

function OwnerDashboardView({
  dashboard,
  refreshing,
  onRefresh,
  onPreviousWeek,
  onNextWeek,
  onCurrentWeek,
  isCurrentWeek,
}: {
  dashboard: OwnerWeeklyDashboard;
  refreshing: boolean;
  onRefresh: () => void;
  onPreviousWeek: () => void;
  onNextWeek: () => void;
  onCurrentWeek: () => void;
  /** True when the loaded period is this Manila calendar week. */
  isCurrentWeek: boolean;
}) {
  const router = useRouter();
  const sales = dashboard.kpis.weekly_net_sales.value;
  const activeChannels = dashboard.sales_by_channel.filter((row) => row.net_sales > 0).length;
  const contributionMargin = sales > 0 ? (dashboard.kpis.contribution_profit.value / sales) * 100 : 0;
  const foodCostRatio = sales > 0 ? (dashboard.kpis.weekly_food_cost.value / sales) * 100 : 0;
  const confidenceLabel =
    dashboard.confidence.status === "complete"
      ? "Complete"
      : dashboard.confidence.status === "needs_review"
        ? "Needs review"
        : "Estimated";

  const totalDirectCost = dashboard.cost_breakdown.reduce((sum, item) => sum + item.value, 0);

  return (
    <div className="mx-auto max-w-[1540px] space-y-3.5 pb-4">
      {/* 1. TOP BLUE INFO BANNER */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl bg-blue-600 px-4 py-2 text-xs font-semibold text-white shadow-sm">
        <div className="flex items-center gap-2.5">
          <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-white/20 text-white">
            <CalendarDays className="h-3.5 w-3.5" />
          </div>
          <div>
            {isCurrentWeek ? (
              <>
                <span className="font-bold">Current Week ({dashboard.period.label}) is in progress with {formatCurrency(sales)} recorded sales so far.</span>{" "}
                <span className="opacity-90">Want to review completed sales or overdue collections from previous weeks?</span>
              </>
            ) : (
              <>
                <span className="font-bold">Selected Week ({dashboard.period.label}) recorded {formatCurrency(sales)} in net sales.</span>{" "}
                <span className="opacity-90">Viewing historical weekly results and pending collections.</span>
              </>
            )}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => router.push("/consignment?collections=unpaid")}
            className="inline-flex min-h-11 shrink-0 items-center gap-1 rounded-lg bg-blue-800 px-3 py-1 text-[11px] font-bold text-white hover:bg-blue-900 transition-all"
          >
            <WalletCards className="h-3 w-3" />
            View collections
          </button>
          {isCurrentWeek ? (
            <button
              type="button"
              onClick={onPreviousWeek}
              className="inline-flex min-h-11 shrink-0 items-center gap-1 rounded-lg bg-blue-800 px-3 py-1 text-[11px] font-bold text-white hover:bg-blue-900 transition-all"
            >
              <ArrowLeft className="h-3 w-3" />
              View Last Week
            </button>
          ) : (
            <button
              type="button"
              onClick={onCurrentWeek}
              className="inline-flex min-h-11 shrink-0 items-center gap-1 rounded-lg bg-blue-800 px-3 py-1 text-[11px] font-bold text-white hover:bg-blue-900 transition-all"
            >
              Return to This Week
              <ArrowRight className="h-3 w-3" />
            </button>
          )}
        </div>
      </div>

      {/* 2. PAGE HEADER */}
      <header className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white px-5 py-3.5 shadow-xs xl:flex-row xl:items-center xl:justify-between">
        <div>
          <p className="text-[11px] font-black uppercase tracking-[0.16em] text-slate-500">Owner Overview</p>
          <h2 className="mt-0.5 font-sans text-xl font-bold tracking-tight text-slate-900">Weekly business dashboard</h2>
          <p className="text-[11px] font-medium text-slate-500">
            Outcomes first, then the actions and cost drivers behind them.
          </p>
        </div>
        <div className="flex flex-col gap-2.5 sm:flex-row sm:flex-wrap sm:items-center">
          <div className="flex items-center rounded-xl border border-slate-200 bg-slate-50 p-1 shadow-xs">
            <button
              type="button"
              onClick={onPreviousWeek}
              className="flex min-h-11 items-center gap-1 rounded-lg px-3 py-1 text-xs font-bold text-slate-600 transition-all hover:bg-white hover:text-slate-900"
              aria-label="Last Week"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span className="hidden whitespace-nowrap sm:inline">Last Week</span>
            </button>
            <div className="min-w-32 px-2 text-center border-x border-slate-200">
              <p className="whitespace-nowrap text-[11px] font-black uppercase tracking-wider text-slate-500">
                {isCurrentWeek ? "This week" : "Selected week"}
              </p>
              <p className="text-xs font-bold text-slate-900">{dashboard.period.label}</p>
            </div>
            <button
              type="button"
              onClick={onNextWeek}
              disabled={isCurrentWeek}
              className="flex min-h-11 items-center gap-1 rounded-lg px-3 py-1 text-xs font-bold text-slate-600 transition-all hover:bg-white hover:text-slate-900 disabled:opacity-30"
              aria-label="Next Week"
            >
              <span className="hidden whitespace-nowrap sm:inline">Next Week</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>
          {!isCurrentWeek && (
            <Button variant="ghost" size="sm" onClick={onCurrentWeek} className="font-bold text-blue-600 h-8 text-xs">
              Return to This Week
            </Button>
          )}
          <details className="group relative">
            <summary className={`flex h-8 cursor-pointer list-none whitespace-nowrap items-center gap-1.5 rounded-xl border px-2.5 text-xs font-bold ${
              dashboard.confidence.status === "needs_review"
                ? "border-rose-200 bg-rose-50 text-rose-700"
                : dashboard.confidence.status === "estimated"
                  ? "border-amber-200 bg-amber-50 text-amber-800"
                  : "border-emerald-200 bg-emerald-50 text-emerald-700"
            }`}>
              {dashboard.confidence.status === "complete" ? <CheckCircle2 className="h-3.5 w-3.5" /> : <AlertTriangle className="h-3.5 w-3.5" />}
              {confidenceLabel} · {dashboard.confidence.gap_count} gap{dashboard.confidence.gap_count === 1 ? "" : "s"}
              <ChevronDown className="h-3 w-3 transition-transform group-open:rotate-180" />
            </summary>
            <div className="absolute right-0 z-30 mt-2 w-[min(90vw,350px)] rounded-2xl border border-slate-200 bg-white p-4 shadow-xl">
              <p className="font-sans text-sm font-bold text-slate-900">Data confidence</p>
              <p className="mt-1 text-xs font-medium text-slate-500">
                Estimates used instead of immutable source data.
              </p>
              <ul className="mt-2 space-y-1.5">
                {dashboard.confidence.gaps.map((gap) => (
                  <li key={gap} className="flex gap-2 text-xs font-semibold text-slate-600">
                    <CircleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-800" />
                    {gap}
                  </li>
                ))}
              </ul>
            </div>
          </details>
          <Button
            variant="outline"
            size="sm"
            isLoading={refreshing}
            leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
            onClick={onRefresh}
            className="h-8 text-xs"
          >
            Refresh
          </Button>
        </div>
      </header>

      {/* 3. ROW 1: 4 KPI CARDS MATCHING MOCKUP 1 */}
      <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard
          title="Weekly net sales"
          metric={dashboard.kpis.weekly_net_sales}
          comparisonLabel={dashboard.period.previous_label}
          icon={<BadgeDollarSign className="h-4.5 w-4.5" />}
          caption={activeChannels === 1 ? "1 active channel" : `${activeChannels} active channels`}
          accent="sky"
        />
        <KpiCard
          title="Weekly food cost"
          metric={dashboard.kpis.weekly_food_cost}
          comparisonLabel={dashboard.period.previous_label}
          icon={<CookingPot className="h-4.5 w-4.5" />}
          caption={`${percentage(foodCostRatio)} of sales`}
          accent="amber"
        />
        <KpiCard
          title="Contribution profit"
          metric={dashboard.kpis.contribution_profit}
          comparisonLabel={dashboard.period.previous_label}
          icon={<TrendingUp className="h-4.5 w-4.5" />}
          caption={`${percentage(contributionMargin)} margin`}
          accent="emerald"
        />
        <button
          type="button"
          onClick={() => router.push("/consignment?collections=unpaid")}
          className="block w-full text-left transition-transform hover:scale-[1.01] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500 focus-visible:ring-offset-2 rounded-2xl"
          title="Click to view pending collections & overdue items"
        >
          <KpiCard
            title="Pending collectibles"
            metric={dashboard.kpis.pending_collectibles}
            comparisonLabel={dashboard.period.previous_label}
            icon={<WalletCards className="h-4.5 w-4.5" />}
            caption={
              dashboard.kpis.pending_collectibles.overdue_count > 0
                ? `${formatCurrency(dashboard.kpis.pending_collectibles.overdue_total)} overdue`
                : "Nothing overdue"
            }
            accent="rose"
          />
        </button>
      </section>

      {/* 4. ROW 2: 3-COLUMN SIDE-BY-SIDE WIDGETS MATCHING MOCKUP 1 */}
      <section className="grid gap-3 xl:grid-cols-12">
        {/* WIDGET 1: WEEKLY COST BREAKDOWN (Donut Pie) */}
        <Card className="xl:col-span-4 border-slate-200 bg-white flex flex-col justify-between">
          <CardHeader className="pb-1.5 pt-3 px-4 flex flex-row items-center justify-between border-b border-slate-100">
            <div>
              <CardTitle className="text-xs font-bold text-slate-900 flex items-center gap-1">
                WEEKLY COST BREAKDOWN <span aria-hidden="true" className="text-[11px] text-slate-500 font-normal">ⓘ</span>
              </CardTitle>
            </div>
            <span className="text-[11px] font-bold text-slate-500 bg-slate-100 px-1.5 py-0.5 rounded-md">
              {dashboard.period.label}
            </span>
          </CardHeader>
          <CardContent className="pt-2 px-4 pb-3 flex-1 flex flex-col justify-between">
            {dashboard.cost_breakdown.length > 0 ? (
              <>
                <div className="relative h-[155px] w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <PieChart>
                      <Pie
                        data={dashboard.cost_breakdown}
                        dataKey="value"
                        nameKey="name"
                        innerRadius={44}
                        outerRadius={66}
                        paddingAngle={3}
                        stroke="#fff"
                        strokeWidth={2}
                      >
                        {dashboard.cost_breakdown.map((entry, index) => (
                          <Cell key={entry.name} fill={COST_COLORS[index % COST_COLORS.length]} />
                        ))}
                      </Pie>
                      <Tooltip formatter={(value) => formatCurrency(Number(value))} />
                    </PieChart>
                  </ResponsiveContainer>
                  <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Total Cost</span>
                    <span className="text-xs font-bold text-slate-900">{formatCurrency(totalDirectCost)}</span>
                  </div>
                </div>
                <div className="mt-2 grid grid-cols-2 gap-1.5 text-xs font-medium border-t border-slate-100 pt-2">
                  {dashboard.cost_breakdown.map((item, index) => (
                    <div key={item.name} className="flex items-center justify-between gap-1 text-[11px]">
                      <span className="flex items-center gap-1 text-slate-600 font-semibold truncate">
                        <span className="h-1.5 w-1.5 rounded-full shrink-0" style={{ backgroundColor: COST_COLORS[index % COST_COLORS.length] }} />
                        {item.name}
                      </span>
                      <span className="font-bold text-slate-900">
                        {totalDirectCost > 0 ? percentage((item.value / totalDirectCost) * 100) : "0.0%"}
                      </span>
                    </div>
                  ))}
                </div>
              </>
            ) : (
              <EmptyChart message="No direct costs recorded in period." />
            )}
          </CardContent>
        </Card>

        {/* WIDGET 2: COST COMPONENT CONTRIBUTIONS (Stacked Bar + Dropdown for Analytics) */}
        <Card className="xl:col-span-4 border-slate-200 bg-white flex flex-col justify-between">
          <CardHeader className="pb-1.5 pt-3 px-4 flex flex-row flex-wrap items-center justify-between gap-2 border-b border-slate-100">
            <div>
              <CardTitle className="text-[11px] sm:text-xs font-bold text-slate-900 flex items-center gap-1 leading-tight">
                COST CONTRIBUTIONS
                <span aria-hidden="true" className="text-[11px] text-slate-500 font-normal">ⓘ</span>
              </CardTitle>
            </div>
            <div className="relative shrink-0">
              <select
                aria-label="Open an analytics view"
                onChange={(e) => {
                  if (e.target.value) {
                    router.push(`/analytics?view=${e.target.value}`);
                  }
                }}
                className="h-9 w-36 border border-slate-200 rounded-lg bg-slate-50 pl-2.5 pr-7 text-[11px] font-bold text-slate-700 outline-none appearance-none cursor-pointer hover:bg-slate-100 transition-colors shadow-2xs"
                defaultValue=""
              >
                <option value="" disabled>Analytics View</option>
                <option value="srp_margin">SRP vs profit margin</option>
                <option value="price_food">Price vs food cost</option>
                <option value="price_labor">Price vs labour cost</option>
                <option value="price_utility">Price vs utility cost</option>
                <option value="all_costs">Cost graph (all costs) per product</option>
              </select>
              <ChevronDown className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-500" />
            </div>
          </CardHeader>
          <CardContent className="pt-2 px-4 pb-3 flex-1 flex flex-col justify-between">
            {dashboard.cost_by_category.length > 0 ? (
              <div className="h-[195px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={dashboard.cost_by_category} margin={{ top: 8, right: 10, left: -22, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" vertical={false} />
                    <XAxis
                      dataKey="category"
                      tick={{ fill: "#64748b", fontSize: 11, fontWeight: 700 }}
                      axisLine={{ stroke: "#e2e8f0" }}
                      tickLine={false}
                    />
                    <YAxis
                      tickFormatter={(value) => Number(value) >= 1000 ? `₱${Number((Number(value) / 1000).toFixed(1))}k` : `₱${Number(value)}`}
                      tick={{ fill: "#64748b", fontSize: 11 }}
                      axisLine={false}
                      tickLine={false}
                    />
                    <Tooltip formatter={(value) => formatCurrency(Number(value))} />
                    <Legend iconType="circle" wrapperStyle={{ fontSize: 11, fontWeight: 700 }} />
                    <Bar dataKey="food_cost" name="Ingredients" stackId="cost" fill="#0284c7" />
                    <Bar dataKey="labor_cost" name="Labor" stackId="cost" fill="#f97316" />
                    <Bar dataKey="utility_cost" name="Utilities" stackId="cost" fill="#10b981" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            ) : (
              <EmptyChart message="No category costs recorded." />
            )}
          </CardContent>
        </Card>

        {/* WIDGET 3: ACTION CENTER (Priority Table + View All) */}
        <Card className="xl:col-span-4 border-slate-200 bg-white flex flex-col justify-between">
          <CardHeader className="pb-1.5 pt-3 px-4 flex flex-row items-center justify-between border-b border-slate-100">
            <div className="flex items-center gap-1.5">
              <CardTitle className="text-xs font-bold text-slate-900">ACTION CENTER</CardTitle>
              <span className="rounded-full bg-amber-100 px-1.5 py-0.5 text-[11px] font-black text-amber-800">
                {dashboard.alerts.length} ACTIVE
              </span>
            </div>
            <button
              type="button"
              onClick={() => router.push("/consignment")}
              className="inline-flex min-h-11 items-center px-2 text-[11px] font-bold text-blue-600 hover:underline"
            >
              View All
            </button>
          </CardHeader>
          <CardContent className="p-0 flex-1 flex flex-col justify-between">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-100 bg-slate-50/80 text-[11px] font-black uppercase tracking-wider text-slate-500">
                    <th className="px-3 py-1.5 w-16">PRIORITY</th>
                    <th className="px-2 py-1.5">WHAT HAPPENED</th>
                    <th className="px-3 py-1.5 text-right w-14">DUE</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-[11px]">
                  {dashboard.alerts.slice(0, 3).map((alert) => (
                    <tr
                      key={alert.id}
                      onClick={() => router.push(alert.action_href)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault();
                          router.push(alert.action_href);
                        }
                      }}
                      tabIndex={0}
                      className="hover:bg-slate-50 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-500"
                    >
                      <td className="px-3 py-2">
                        {alert.priority === "critical" ? (
                          <span className="inline-block rounded-md bg-rose-600 px-1.5 py-0.5 text-[11px] font-bold text-white">
                            Critical
                          </span>
                        ) : alert.priority === "warning" ? (
                          <span className="inline-block rounded-md bg-amber-700 px-1.5 py-0.5 text-[11px] font-bold text-white">
                            Watch
                          </span>
                        ) : (
                          <span className="inline-block rounded-md bg-blue-600 px-1.5 py-0.5 text-[11px] font-bold text-white">
                            Events
                          </span>
                        )}
                      </td>
                      <td className="px-2 py-2">
                        <p className="text-[11px] font-bold text-slate-900 leading-tight">{alert.type}</p>
                        <p className="text-[11px] font-medium text-slate-500 line-clamp-1 mt-0.5">{alert.message}</p>
                      </td>
                      <td className="px-3 py-2 text-right text-[11px] font-bold text-slate-500 whitespace-nowrap">
                        {alert.due.match(/^\d{4}-\d{2}-\d{2}$/) ? formatDate(alert.due) : alert.due || "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="border-t border-slate-100 px-3 py-2 text-right">
              <button
                type="button"
                className="inline-flex min-h-11 items-center gap-1 text-[11px] font-bold text-blue-600 hover:underline"
                onClick={() => router.push("/consignment")}
              >
                View all action items →
              </button>
            </div>
          </CardContent>
        </Card>
      </section>

      {/* 5. PRODUCT COST & MARGIN VISUALIZER */}
      <ProductVisualizer products={dashboard.product_analysis} onOpenCosting={() => router.push("/recipes")} />
    </div>
  );
}

function StaffDashboard({ summary, onRefresh, refreshing }: { summary: DashboardSummaryOut; onRefresh: () => void; refreshing: boolean }) {
  const router = useRouter();
  const cleaning = summary.cleaning_summary;
  const planDate = summary.today_plan ? String(summary.today_plan["plan_date"] || "") : "";
  return (
    <div className="mx-auto max-w-[1200px] space-y-5 pb-8">
      <header className="flex flex-col gap-4 rounded-2xl border border-[#dfd5c6] bg-white p-6 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p className="text-[11px] font-black uppercase tracking-[0.16em] text-accent-ink">Operations overview</p>
          <h2 className="mt-1 font-heading text-3xl font-bold text-[#2d1f0e]">Today&apos;s work</h2>
          <p className="mt-1 text-sm font-medium text-[#806b56]">Only operational tasks are shown in the staff view.</p>
        </div>
        <Button variant="outline" isLoading={refreshing} leftIcon={<RefreshCw className="h-4 w-4" />} onClick={onRefresh}>
          Refresh
        </Button>
      </header>
      <section className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {[
          { label: "Low-stock items", value: summary.low_stock.length, icon: <PackageSearch className="h-5 w-5" />, path: "/inventory" },
          { label: "Expiring batches", value: summary.expiring_batches.length, icon: <Clock3 className="h-5 w-5" />, path: "/inventory" },
          { label: "Cleaning complete", value: `${cleaning.completed_tasks}/${cleaning.total_tasks}`, icon: <CheckCircle2 className="h-5 w-5" />, path: "/tasks" },
          { label: "Production plan", value: planDate ? formatDate(planDate) : "Not set", icon: <CalendarDays className="h-5 w-5" />, path: "/planner" },
        ].map((item) => (
          <button key={item.label} type="button" onClick={() => router.push(item.path)} className="text-left">
            <Card className="h-full hover:border-[#c8b89e]">
              <CardContent>
                <span className="inline-flex rounded-xl bg-[#f5ede4] p-2.5 text-[#885625]">{item.icon}</span>
                <p className="mt-5 text-[11px] font-black uppercase tracking-wider text-muted-ink">{item.label}</p>
                <p className="mt-1 font-heading text-2xl font-bold text-[#2d1f0e]">{item.value}</p>
              </CardContent>
            </Card>
          </button>
        ))}
      </section>
    </div>
  );
}

export default function DashboardPage() {
  const currentWeekStart = useMemo(() => startOfWeekIso(getManilaTodayIso()), []);
  const [weekStart, setWeekStart] = useState(currentWeekStart);
  const [cacheState, setCacheState] = useState<{
    weekStart: string;
    summary?: DashboardSummaryOut;
  } | null>(null);

  useEffect(() => {
    let cachedSummary: DashboardSummaryOut | undefined;
    try {
      const cached = localStorage.getItem(DASHBOARD_CACHE_KEY);
      if (cached) {
        const parsed = JSON.parse(cached) as {
          weekStart?: string;
          summary?: DashboardSummaryOut;
        };
        if (parsed.weekStart === weekStart && parsed.summary) {
          cachedSummary = parsed.summary;
        }
      }
    } catch {
      // Ignore stale or malformed browser cache.
    }
    const cacheHydration = window.setTimeout(() => {
      setCacheState({ weekStart, summary: cachedSummary });
    }, 0);
    return () => window.clearTimeout(cacheHydration);
  }, [weekStart]);

  const cacheReady = cacheState?.weekStart === weekStart;
  const swrKey = cacheReady ? `dashboard-summary:${weekStart}` : null;
  const {
    data: summary,
    error: requestError,
    isLoading,
    isValidating,
    mutate,
  } = useSWR<DashboardSummaryOut>(
    swrKey,
    () => api.getDashboardSummary({
      period: "custom",
      date_from: weekStart,
      date_to: addIsoDays(weekStart, 6),
    }),
    {
      fallbackData: cacheReady ? cacheState?.summary : undefined,
      keepPreviousData: false,
      revalidateOnFocus: false,
    },
  );

  useEffect(() => {
    if (!cacheReady || !summary) return;
    try {
      localStorage.setItem(DASHBOARD_CACHE_KEY, JSON.stringify({ weekStart, summary }));
    } catch {
      // The SWR response remains available even when storage is blocked.
    }
  }, [cacheReady, summary, weekStart]);

  if (!cacheReady || (isLoading && !summary)) return <DashboardSkeleton />;

  const error = requestError
    ? "We could not refresh the dashboard. Check the connection and try again."
    : null;

  if (!summary) {
    return (
      <div className="mx-auto flex min-h-[55vh] max-w-lg flex-col items-center justify-center text-center">
        <AlertTriangle className="h-10 w-10 text-rose-700" />
        <h2 className="mt-4 font-heading text-2xl font-bold text-[#2d1f0e]">Dashboard unavailable</h2>
        <p className="mt-2 text-sm font-medium text-[#806b56]">{error || "No dashboard data is available."}</p>
        <Button className="mt-5" onClick={() => void mutate()}>Try again</Button>
      </div>
    );
  }

  if (summary.viewer_role === "staff" || !summary.owner_weekly) {
    return <StaffDashboard summary={summary} refreshing={isValidating} onRefresh={() => void mutate()} />;
  }

  return (
    <>
      {error && (
        <div className="mx-auto mb-4 flex max-w-[1540px] items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm font-semibold text-amber-900">
          <span>{error} Showing the most recent available data.</span>
          <button type="button" className="font-black underline underline-offset-2" onClick={() => void mutate()}>Retry</button>
        </div>
      )}
      <OwnerDashboardView
        dashboard={summary.owner_weekly}
        refreshing={isValidating}
        onRefresh={() => void mutate()}
        onPreviousWeek={() => setWeekStart((value) => addIsoDays(value, -7))}
        onNextWeek={() => setWeekStart((value) => addIsoDays(value, 7))}
        onCurrentWeek={() => setWeekStart(currentWeekStart)}
        isCurrentWeek={summary.owner_weekly.period.start === currentWeekStart}
      />
    </>
  );
}
