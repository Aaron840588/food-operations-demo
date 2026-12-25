"use client";

import Link from "next/link";
import useSWR from "swr";
import { useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { ArrowUpRight, Download } from "lucide-react";
import { demoRequest, PUBLIC_DEMO, demoRole } from "@/lib/demoWorkspace";

type Sale = {
  channel: "Wholesale" | "Market";
  number: number;
  day: string;
  cents: number;
  paid: boolean;
};
const tabs = {
  "/reports": "Sales overview",
  "/reports/daily": "Daily tally",
  "/reports/register": "Sales register",
};
const currency = new Intl.NumberFormat("en-PH", {
  style: "currency",
  currency: "PHP",
});
const money = (cents: number) => currency.format(cents / 100);
const total = (rows: Sale[]) => rows.reduce((sum, row) => sum + row.cents, 0);
const reference = (row: Sale) =>
  (row.channel === "Wholesale" ? "INV-" : "POS-") +
  String(row.number).padStart(6, "0");
const example: Sale[] = [
  {
    channel: "Wholesale",
    number: 4,
    day: "2026-12-03",
    cents: 146500,
    paid: false,
  },
  { channel: "Market", number: 3, day: "2026-12-03", cents: 96000, paid: true },
  {
    channel: "Market",
    number: 2,
    day: "2026-12-02",
    cents: 191500,
    paid: true,
  },
  {
    channel: "Wholesale",
    number: 1,
    day: "2026-12-01",
    cents: 275000,
    paid: true,
  },
];

function exportRows(rows: Sale[], sample: boolean) {
  const csv = [
    "Business date,Reference,Channel,Status,Amount PHP",
    ...rows.map((r) =>
      [
        /^\d{4}-\d{2}-\d{2}$/.test(r.day) ? r.day : "Unknown",
        reference(r),
        r.channel,
        r.paid ? "Paid" : "Open",
        (r.cents / 100).toFixed(2),
      ].join(","),
    ),
  ].join("\r\n");
  const link = document.createElement("a");
  link.href = URL.createObjectURL(
    new Blob([csv], { type: "text/csv;charset=utf-8" }),
  );
  link.download = sample ? "example-sales.csv" : "sandbox-sales.csv";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

async function getSales(path: string) {
  return (await demoRequest(path)) as Sale[];
}

const panel = "rounded-2xl border border-[#dfd5c6] bg-white p-4 sm:p-6";
const control =
  "min-w-0 min-h-11 rounded-xl border border-[#dfd5c6] bg-white px-3 text-sm font-semibold";
export default function SalesReports({ view }: { view: keyof typeof tabs }) {
  return (
    <Suspense fallback={<p>Loading sales…</p>}>
      <Report view={view} />
    </Suspense>
  );
}

type Filters = { day: string; channel: string; status: string };
// A filter picked while the next report tab is still loading would otherwise be
// lost, because that tab starts from the values in the link that opened it.
let latestFilters: Filters | null = null;

function Report({ view }: { view: keyof typeof tabs }) {
  const query = useSearchParams();
  const enabled = PUBLIC_DEMO && demoRole() === "owner";
  const { data, error, mutate, isValidating } = useSWR(
    enabled ? "/dashboard/sales-register" : null,
    getSales,
    { revalidateOnFocus: false, dedupingInterval: 0 },
  );
  const [filters, setFilters] = useState<Filters>(() => {
    const linked = {
      day: query.get("day") || "",
      channel: query.get("channel") || "All channels",
      status: query.get("status") || "All payments",
    };
    // Only the report tabs carry filters; other links start fresh.
    return query.has("channel") ? (latestFilters ?? linked) : linked;
  });
  const { day: date, channel, status } = filters;
  const updateFilters = (change: Partial<Filters>) => {
    const next = { ...filters, ...change };
    latestFilters = next;
    setFilters(next);
  };
  const [showExample, setExample] = useState<boolean | undefined>(
    query.has("example") ? query.get("example") === "1" : undefined,
  );
  if (!enabled) return <p>Reports are available in the sample owner view.</p>;
  if (error)
    return (
      <div role="alert">
        Sales could not load.{" "}
        <button className={control} onClick={() => void mutate()}>
          Retry
        </button>
      </div>
    );
  if (!data || isValidating) return <p role="status">Loading sales…</p>;
  const sample = showExample ?? data.length === 0;
  const source = sample ? example : data;
  const days = [...new Set(source.map((r) => r.day))];
  const rows = source.filter(
    (r) =>
      (channel === "All channels" || r.channel === channel) &&
      (!date || date === r.day) &&
      (status === "All payments" || r.paid === (status === "Paid")),
  );
  const amount = total(rows);
  const paid = total(rows.filter((r) => r.paid));
  const groups = new Map<string, Sale[]>();
  for (const row of rows) {
    const key = view === "/reports" ? row.channel : row.day;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(row);
  }
  const reset = () => {
    updateFilters({ day: "", status: "All payments", channel: "All channels" });
  };
  return (
    <div className="mx-auto max-w-6xl space-y-3 sm:space-y-5 pb-12 text-[#342316]">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="mb-1 text-xs font-bold uppercase tracking-wider text-primary">
            Owner reports
          </p>
          <h2 className="font-heading text-xl sm:text-3xl font-black">
            {tabs[view]}
          </h2>
        </div>
        <Link
          className={control + " inline-flex items-center gap-2"}
          href="/resellers"
        >
          Wholesale POS <ArrowUpRight size={16} />
        </Link>
      </div>
      <nav aria-label="Sales reports" className="flex flex-wrap gap-1">
        {Object.entries(tabs).map(([href, title]) => (
          <Link
            key={href}
            href={{
              pathname: href,
              query: {
                day: date,
                channel,
                status,
                example: sample ? "1" : "0",
              },
            }}
            aria-current={href === view ? "page" : undefined}
            className={
              "rounded-xl px-3 py-3 text-sm font-bold " +
              (href === view ? "bg-[#50331e] text-white" : "hover:bg-white")
            }
          >
            {title}
          </Link>
        ))}
      </nav>
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-[#fae9c6] px-4 py-3 text-sm">
        <p>
          {sample ? (
            <>
              <strong>Example figures.</strong> This walkthrough is separate
              from your session.
            </>
          ) : (
            <>
              <strong>Session activity.</strong> Only sales recorded in this tab
              appear here.
            </>
          )}
        </p>
        <button
          className={control}
          onClick={() => {
            reset();
            setExample(!sample);
          }}
        >
          {sample ? "Use session sales" : "View example"}
        </button>
      </div>
      <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
        <select
          className={control}
          aria-label="Business date"
          value={date}
          onChange={(e) => updateFilters({ day: e.target.value })}
        >
          <option value="">All dates</option>
          {days.map((d) => (
            <option key={d}>{d}</option>
          ))}
        </select>
        <select
          className={control}
          aria-label="Sales channel"
          value={channel}
          onChange={(e) => updateFilters({ channel: e.target.value })}
        >
          <option>All channels</option>
          <option>Wholesale</option>
          <option>Market</option>
        </select>
        <select
          className={control}
          aria-label="Payment status"
          value={status}
          onChange={(e) => updateFilters({ status: e.target.value })}
        >
          <option>All payments</option>
          <option>Paid</option>
          <option>Open</option>
        </select>
        <button
          className={
            control +
            " inline-flex items-center justify-center gap-2 disabled:opacity-50 sm:ml-auto"
          }
          disabled={!rows.length}
          onClick={() => exportRows(rows, sample)}
        >
          <Download size={16} />
          Export CSV
        </button>
      </div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3" aria-live="polite">
        {(
          [
            ["Sales total", amount],
            ["Paid", paid],
            ["Outstanding", amount - paid],
          ] as const
        ).map(([name, value], i) => (
          <div
            key={name}
            className={
              i
                ? panel
                : "col-span-2 sm:col-span-1 rounded-2xl bg-[#452c1c] p-4 text-white sm:p-6"
            }
          >
            <p className="text-sm font-semibold">{name}</p>
            <p className="mt-1 break-all text-lg sm:text-2xl font-bold tabular-nums">
              {money(value)}
            </p>
          </div>
        ))}
      </div>
      <section className={panel}>
        <h2 className="mb-4 text-lg font-bold">
          {view === "/reports"
            ? "Sales by channel"
            : view === "/reports/register"
              ? "Transactions"
              : "Sales by business date"}
        </h2>
        {!rows.length ? (
          <p>
            {source.length ? (
              <button className={control} onClick={reset}>
                Clear filters
              </button>
            ) : (
              "Record a wholesale or market sale to see it here."
            )}
          </p>
        ) : view === "/reports/register" ? (
          rows.map((r) => (
            <div
              key={reference(r)}
              className="flex flex-wrap items-center justify-between gap-3 border-t border-[#eee5d8] py-3 text-sm"
            >
              <div>
                <strong>{reference(r)}</strong>
                <p>
                  {r.day} · {r.channel}
                </p>
              </div>
              <div className="text-right">
                <strong>{money(r.cents)}</strong>
                <p>{r.paid ? "Paid" : "Open"}</p>
              </div>
            </div>
          ))
        ) : (
          [...groups].map(([key, items]) => {
            const sum = total(items);
            const collected = total(items.filter((r) => r.paid));
            return (
              <div key={key} className="mt-5 space-y-2">
                <div className="flex flex-wrap justify-between gap-2 font-bold">
                  <span>{key}</span>
                  <span>{money(sum)}</span>
                </div>
                <div
                  className="flex h-3 overflow-hidden rounded-full bg-[#f4eee3]"
                  aria-hidden="true"
                >
                  <div
                    className="bg-[#35715a]"
                    style={{
                      width: amount ? (100 * collected) / amount + "%" : 0,
                    }}
                  />
                  <div
                    className="bg-[#d29a37]"
                    style={{
                      width: amount
                        ? (100 * (sum - collected)) / amount + "%"
                        : 0,
                    }}
                  />
                </div>
                <p className="text-sm text-[#674f3e]">
                  {items.length} {items.length === 1 ? "sale" : "sales"} · Paid{" "}
                  {money(collected)} · Open {money(sum - collected)}
                </p>
              </div>
            );
          })
        )}
      </section>
      <p className="max-w-3xl text-sm leading-relaxed text-[#674f3e]">
        Wholesale uses the invoice date and final total. Market sales use the
        event date and exclude tips and cancelled events. Paid reflects current
        payment status. This register excludes expenses, refunds, and
        consignment.
      </p>
    </div>
  );
}
