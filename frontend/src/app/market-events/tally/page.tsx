"use client";

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { AlertTriangle, ArrowLeft, CheckCircle2, ClipboardList, Loader2, RotateCw, Save, WifiOff } from "lucide-react";

import { api, ApiError, type MarketEventOut } from "@/lib/api";
import {
  buildTallyLines,
  buildTallyPayload,
  computeSold,
  createTallyReference,
  groupTallyLines,
  parsePaymentSplit,
  parseTallyDraft,
  paymentSplitTotal,
  summarizeTally,
  tallyDraftKey,
  validateRemaining,
  type PaymentSplitInput,
  type TallyCounts,
  type TallyDraft,
  type TallyLine,
} from "@/lib/dailyTally";
import { getErrorMessage } from "@/lib/errors";
import { formatCurrency, formatDateTime } from "@/lib/utils";
import { Button } from "@/components/ui/Button";
import { NumericQuantityInput } from "@/components/ui/NumericQuantityInput";
import { useToast } from "@/components/ui/Toast";

const EMPTY_SPLIT: PaymentSplitInput = { cash: "", gcash: "", bank: "" };

type LoadState = "loading" | "ready" | "error";
type SaveState =
  | { kind: "idle" }
  | { kind: "saving" }
  | { kind: "failed"; message: string; retrySafe: boolean }
  | { kind: "saved"; countedAt: string };

function readDraft(eventId: number): TallyDraft | null {
  try {
    return parseTallyDraft(localStorage.getItem(tallyDraftKey(eventId)));
  } catch {
    return null;
  }
}

function writeDraft(eventId: number, draft: TallyDraft) {
  try {
    localStorage.setItem(tallyDraftKey(eventId), JSON.stringify(draft));
  } catch {
    // Storage can be blocked; the counts stay in memory for this visit.
  }
}

function clearDraft(eventId: number) {
  try {
    localStorage.removeItem(tallyDraftKey(eventId));
  } catch {
    // Nothing to clear.
  }
}

function newRandomId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
}

function TallyLineCard({
  line,
  remaining,
  onChange,
}: {
  line: TallyLine;
  remaining: number | undefined;
  onChange: (value: number | undefined) => void;
}) {
  const counted = remaining !== undefined;
  const sold = computeSold(line.start, remaining);
  const problem = validateRemaining(line, remaining);

  return (
    <li
      className={`rounded-2xl border-2 bg-white p-3.5 shadow-3xs ${
        problem ? "border-rose-300" : counted ? "border-emerald-200" : "border-dashed border-slate-300"
      }`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-black leading-snug text-slate-900">{line.productName}</p>
          <p className="mt-0.5 text-[11px] font-bold uppercase tracking-wide text-slate-500">
            {line.size || line.sku}
          </p>
        </div>
        <div className="shrink-0 text-right">
          <p className="text-[11px] font-black uppercase tracking-wider text-slate-500">Start</p>
          <p className="font-mono text-lg font-black text-slate-900">{line.start}</p>
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="mb-1 text-[11px] font-black uppercase tracking-wider text-slate-500">
            Remaining {counted ? "" : "· not counted"}
          </p>
          <NumericQuantityInput
            value={remaining ?? line.start}
            min={0}
            max={line.start}
            label={`${line.productName} ${line.size} remaining count`}
            onChange={value => onChange(value)}
            inputClassName={counted ? "" : "text-slate-500"}
          />
        </div>
        <div className="text-right">
          <p className="text-[11px] font-black uppercase tracking-wider text-slate-500">Sold</p>
          <p className={`font-mono text-2xl font-black ${sold === null ? "text-slate-500" : "text-emerald-700"}`}>
            {sold === null ? "—" : sold}
          </p>
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2.5">
        <span className="text-[11px] font-semibold text-slate-500">POS recorded {line.posSold} sold</span>
        <div className="flex gap-2">
          {counted ? (
            <button
              type="button"
              onClick={() => onChange(undefined)}
              className="min-h-11 rounded-xl px-3 text-xs font-bold text-slate-500 hover:bg-slate-100"
            >
              Clear count
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={() => onChange(0)}
                className="min-h-11 rounded-xl border border-slate-200 px-3 text-xs font-bold text-slate-700 hover:bg-slate-50"
              >
                None left
              </button>
              <button
                type="button"
                onClick={() => onChange(line.start)}
                className="min-h-11 rounded-xl border border-slate-200 px-3 text-xs font-bold text-slate-700 hover:bg-slate-50"
              >
                None sold
              </button>
            </>
          )}
        </div>
      </div>
      {problem && <p className="mt-2 text-xs font-bold text-rose-700">{problem}</p>}
    </li>
  );
}

function DailyTallyScreen() {
  const searchParams = useSearchParams();
  const eventId = Number(searchParams.get("event"));
  const validEventId = Number.isInteger(eventId) && eventId > 0;
  const { showToast } = useToast();

  const [event, setEvent] = useState<MarketEventOut | null>(null);
  const [lines, setLines] = useState<TallyLine[]>([]);
  const [loadState, setLoadState] = useState<LoadState>("loading");
  const [loadError, setLoadError] = useState("");
  const [counts, setCounts] = useState<TallyCounts>({});
  const [split, setSplit] = useState<PaymentSplitInput>(EMPTY_SPLIT);
  const [saveState, setSaveState] = useState<SaveState>({ kind: "idle" });
  const [isOnline, setIsOnline] = useState(true);
  const referenceRef = useRef<{ clientReference: string | null; countedAt: string | null }>({
    clientReference: null,
    countedAt: null,
  });
  const draftLoadedRef = useRef(false);

  const load = useCallback(async () => {
    if (!validEventId) return;
    setLoadState("loading");
    try {
      const [loadedEvent, products] = await Promise.all([api.getMarketEvent(eventId), api.getProducts()]);
      setEvent(loadedEvent);
      setLines(buildTallyLines(loadedEvent.allocations ?? [], products));
      setLoadState("ready");
    } catch (error) {
      setLoadError(getErrorMessage(error));
      setLoadState("error");
    }
  }, [eventId, validEventId]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void load();
      if (!validEventId || draftLoadedRef.current) return;
      draftLoadedRef.current = true;
      const draft = readDraft(eventId);
      if (draft) {
        setCounts(draft.counts);
        setSplit(draft.split);
        referenceRef.current = { clientReference: draft.clientReference, countedAt: draft.countedAt };
      }
      setIsOnline(navigator.onLine);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [eventId, load, validEventId]);

  useEffect(() => {
    const update = () => setIsOnline(navigator.onLine);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);

  // Keep typed counts on the phone so a reload or failed save never loses them.
  useEffect(() => {
    if (!validEventId || !draftLoadedRef.current || saveState.kind === "saved") return;
    writeDraft(eventId, { counts, split, ...referenceRef.current });
  }, [counts, eventId, saveState.kind, split, validEventId]);

  const groups = useMemo(() => groupTallyLines(lines), [lines]);
  const summary = useMemo(() => summarizeTally(lines, counts), [lines, counts]);
  const parsedSplit = useMemo(() => parsePaymentSplit(split), [split]);
  const splitTotal = paymentSplitTotal(parsedSplit.split);

  const updateCount = (sku: string, value: number | undefined) => {
    setCounts(previous => {
      const next = { ...previous };
      if (value === undefined) delete next[sku];
      else next[sku] = value;
      return next;
    });
    if (saveState.kind === "saved") setSaveState({ kind: "idle" });
  };

  const handleSave = async () => {
    if (!event) return;
    if (summary.countedLines === 0) {
      showToast("Count at least one product before saving the tally.", "warning");
      return;
    }
    if (summary.invalidSkus.length > 0) {
      showToast("Fix the highlighted counts before saving.", "warning");
      return;
    }
    if (parsedSplit.error) {
      showToast(parsedSplit.error, "warning");
      return;
    }
    if (!navigator.onLine) {
      setSaveState({ kind: "failed", message: "You are offline. Your counts are saved on this phone; reconnect, then tap Save Tally.", retrySafe: true });
      return;
    }
    const uncounted = summary.totalLines - summary.countedLines;
    if (uncounted > 0 && !window.confirm(`${uncounted} product${uncounted === 1 ? " is" : "s are"} not counted and will be left out of this tally. Save anyway?`)) {
      return;
    }

    // One reference per tally attempt, reused for every retry of the same counts.
    if (!referenceRef.current.clientReference || !referenceRef.current.countedAt) {
      referenceRef.current = {
        clientReference: createTallyReference(event.id, newRandomId()),
        countedAt: new Date().toISOString(),
      };
      writeDraft(event.id, { counts, split, ...referenceRef.current });
    }

    setSaveState({ kind: "saving" });
    try {
      await api.submitMarketEventTally(
        event.id,
        buildTallyPayload({
          clientReference: referenceRef.current.clientReference as string,
          countedAt: referenceRef.current.countedAt as string,
          lines,
          counts,
          paymentSplit: parsedSplit.split,
        }),
      );
      const countedAt = referenceRef.current.countedAt as string;
      clearDraft(event.id);
      referenceRef.current = { clientReference: null, countedAt: null };
      setSaveState({ kind: "saved", countedAt });
      showToast("Daily Tally saved.", "success");
    } catch (error) {
      // A definite rejection (4xx) means nothing was stored, so the next
      // attempt gets a fresh reference. Network or 5xx failures keep it so a
      // retry cannot create a duplicate tally.
      const rejected = error instanceof ApiError && error.status >= 400 && error.status < 500;
      if (rejected) referenceRef.current = { clientReference: null, countedAt: null };
      setSaveState({ kind: "failed", message: getErrorMessage(error), retrySafe: !rejected });
    }
  };

  const startNewCount = () => {
    if (!event) return;
    setCounts({});
    setSplit(EMPTY_SPLIT);
    referenceRef.current = { clientReference: null, countedAt: null };
    clearDraft(event.id);
    setSaveState({ kind: "idle" });
  };

  if (!validEventId) {
    return (
      <div className="mx-auto max-w-lg space-y-4 p-4 text-center">
        <AlertTriangle className="mx-auto text-amber-800" size={32} />
        <p className="font-bold text-slate-800">Choose a market event to tally.</p>
        <Link href="/market-events" className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-slate-200 px-4 font-bold text-slate-700">
          <ArrowLeft size={16} /> Back to Market Events
        </Link>
      </div>
    );
  }

  if (loadState === "loading" && !event) {
    return (
      <div className="flex min-h-[50vh] items-center justify-center gap-2 text-sm font-bold text-slate-500">
        <Loader2 className="animate-spin" size={18} /> Loading tally sheet…
      </div>
    );
  }

  if (loadState === "error" && !event) {
    return (
      <div className="mx-auto max-w-lg space-y-4 p-4 text-center">
        <AlertTriangle className="mx-auto text-rose-700" size={32} />
        <p className="font-bold text-slate-800">The tally sheet could not load.</p>
        <p className="text-sm text-slate-500">{loadError}</p>
        <div className="flex justify-center gap-2">
          <Button onClick={() => void load()} leftIcon={<RotateCw size={16} />}>Try again</Button>
          <Link href="/market-events" className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-slate-200 px-4 text-sm font-bold text-slate-700">
            Back
          </Link>
        </div>
      </div>
    );
  }

  if (!event) return null;
  const isActive = event.status === "Active";
  const saving = saveState.kind === "saving";

  return (
    <div className="mx-auto max-w-3xl space-y-4 pb-40">
      <header className="rounded-2xl bg-slate-900 p-4 text-white shadow-md">
        <Link
          href="/market-events"
          className="-ml-2 mb-2 inline-flex min-h-11 items-center gap-1.5 rounded-xl px-2 text-xs font-bold text-slate-300 hover:text-white"
        >
          <ArrowLeft size={14} /> Market Events
        </Link>
        <div className="flex items-start gap-3">
          <span className="rounded-xl bg-white/10 p-2.5"><ClipboardList size={22} /></span>
          <div className="min-w-0">
            <p className="text-[11px] font-black uppercase tracking-[0.16em] text-slate-300">Daily Tally</p>
            <h2 className="font-heading text-lg font-black leading-tight">{event.name}</h2>
            <p className="mt-0.5 text-xs font-semibold text-slate-300">{event.location} · {event.event_date}</p>
          </div>
        </div>
        <p className="mt-3 text-xs font-semibold text-slate-300">
          Count what is left on the table. Sold is worked out from what you brought.
        </p>
      </header>

      {!isActive && (
        <div className="flex items-start gap-2 rounded-2xl border border-amber-200 bg-amber-50 p-3 text-sm font-semibold text-amber-900">
          <AlertTriangle size={18} className="mt-0.5 shrink-0" />
          This event is {event.status}. A tally can only be saved while the event is Active.
        </div>
      )}

      {!isOnline && (
        <div className="flex items-start gap-2 rounded-2xl border border-amber-200 bg-amber-50 p-3 text-sm font-semibold text-amber-900">
          <WifiOff size={18} className="mt-0.5 shrink-0" />
          Offline. Keep counting — your counts stay on this phone. Saving needs a connection.
        </div>
      )}

      {saveState.kind === "saved" && (
        <div className="space-y-3 rounded-2xl border border-emerald-200 bg-emerald-50 p-4">
          <p className="flex items-center gap-2 font-black text-emerald-900">
            <CheckCircle2 size={20} /> Tally saved for {formatDateTime(saveState.countedAt)}
          </p>
          <div className="flex flex-wrap gap-2">
            <Link href="/market-events" className="inline-flex min-h-11 items-center rounded-xl bg-emerald-700 px-4 text-sm font-bold text-white">
              Back to Market Events
            </Link>
            <button type="button" onClick={startNewCount} className="min-h-11 rounded-xl border border-emerald-300 px-4 text-sm font-bold text-emerald-900">
              Start a new count
            </button>
          </div>
        </div>
      )}

      {lines.length === 0 ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-6 text-center text-sm font-semibold text-slate-500">
          No products are allocated to this event yet.
        </div>
      ) : (
        groups.map(group => (
          <section key={group.category} aria-labelledby={`tally-${group.category}`} className="space-y-2.5">
            <h2
              id={`tally-${group.category}`}
              className="sticky -top-3 z-10 -mx-1 rounded-xl bg-[#faf8f5] px-2 py-2.5 text-xs font-black uppercase tracking-wider text-[#885625] md:-top-5"
            >
              {group.category}
              <span className="ml-2 font-bold text-slate-500">
                {group.lines.filter(line => counts[line.sku] !== undefined).length}/{group.lines.length} counted
              </span>
            </h2>
            <ul className="space-y-2.5">
              {group.lines.map(line => (
                <TallyLineCard
                  key={line.sku}
                  line={line}
                  remaining={counts[line.sku]}
                  onChange={value => updateCount(line.sku, value)}
                />
              ))}
            </ul>
          </section>
        ))
      )}

      <section className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4" aria-labelledby="tally-payments">
        <div>
          <h2 id="tally-payments" className="text-sm font-black text-slate-900">Payments received (optional)</h2>
          <p className="text-xs text-slate-500">Split the money in the cashbox and phone wallets, if you have it.</p>
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          {([
            ["cash", "Cash"],
            ["gcash", "GCash"],
            ["bank", "Bank transfer"],
          ] as const).map(([key, label]) => (
            <label key={key} className="block text-xs font-bold text-slate-600">
              {label} (₱)
              <input
                type="number"
                inputMode="decimal"
                min={0}
                step="0.01"
                value={split[key]}
                onChange={inputEvent => setSplit(previous => ({ ...previous, [key]: inputEvent.target.value }))}
                placeholder="0"
                className="mt-1 h-12 w-full rounded-xl border border-slate-300 px-3 font-mono text-base font-bold"
              />
            </label>
          ))}
        </div>
        {parsedSplit.error ? (
          <p className="text-xs font-bold text-rose-700">{parsedSplit.error}</p>
        ) : parsedSplit.split ? (
          <p className="text-xs font-semibold text-slate-600">
            Payments {formatCurrency(splitTotal)} · counted sales at SRP {formatCurrency(summary.soldValue)}
            {Math.abs(splitTotal - summary.soldValue) >= 1 && (
              <span className="font-bold text-amber-800"> · difference {formatCurrency(splitTotal - summary.soldValue)}</span>
            )}
          </p>
        ) : null}
      </section>

      {/* Sticky save bar, clear of the Android navigation bar. */}
      <div className="fixed inset-x-0 bottom-0 z-40 border-t border-slate-200 bg-white/95 px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3 shadow-[0_-8px_24px_rgba(15,23,42,0.08)] backdrop-blur lg:left-auto lg:right-6 lg:bottom-6 lg:w-[28rem] lg:rounded-2xl lg:border">
        {saveState.kind === "failed" && (
          <div role="alert" className="mb-2 rounded-xl border border-rose-200 bg-rose-50 p-2.5 text-xs font-semibold text-rose-800">
            {saveState.message}
            {saveState.retrySafe && <span className="block font-bold">Your counts are kept. Tap Save Tally to retry.</span>}
          </div>
        )}
        <div className="flex items-center gap-3">
          <div className="min-w-0 flex-1 text-xs font-bold text-slate-600">
            <span className="block text-slate-900">
              {summary.countedLines}/{summary.totalLines} counted · {summary.soldUnits} sold
            </span>
            <span className="font-mono">{formatCurrency(summary.soldValue)} at SRP</span>
          </div>
          <Button
            type="button"
            size="lg"
            onClick={() => void handleSave()}
            disabled={saving || !isActive || lines.length === 0}
            isLoading={saving}
            leftIcon={saving ? undefined : saveState.kind === "failed" ? <RotateCw size={16} /> : <Save size={16} />}
            className="min-h-12 shrink-0 px-5 font-black"
          >
            {saving ? "Saving…" : saveState.kind === "failed" ? "Retry Save" : "Save Tally"}
          </Button>
        </div>
      </div>
    </div>
  );
}

export default function DailyTallyPage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-[50vh] items-center justify-center gap-2 text-sm font-bold text-slate-500">
          <Loader2 className="animate-spin" size={18} /> Loading tally sheet…
        </div>
      }
    >
      <DailyTallyScreen />
    </Suspense>
  );
}
