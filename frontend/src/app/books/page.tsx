/* eslint-disable @typescript-eslint/no-explicit-any */
"use client";

import React, { useState, useEffect, useCallback } from "react";
import { api } from "@/lib/api";
import { formatCurrency, formatDate, getManilaToday, getManilaCurrentMonth } from "@/lib/utils";
import { useManilaDayRollover } from "@/lib/useManilaDayRollover";
import { getErrorMessage } from "@/lib/errors";
import {
  BookOpen,
  PlusCircle,
  CheckCircle,
  Lock,
  Unlock,
  ChevronLeft,
  ChevronRight,
  UploadCloud,
  Download,
  RefreshCw,
  Edit3,
  FileText,
  FileSpreadsheet,
} from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from "@/components/ui/Card";
import { Modal } from "@/components/ui/Modal";
import { Badge } from "@/components/ui/Badge";
import { useToast } from "@/components/ui/Toast";

const EXPENSE_CATEGORIES = [
  "Raw Materials & Ingredients",
  "Packaging & Labels",
  "Kitchen Utilities (Power/Water)",
  "Transportation & Delivery",
  "Staff Labor & Wages",
  "Kitchen Equipment & Repairs",
  "Marketing & Events",
  "Office & Cleaning Supplies",
  "Rent & Facility",
  "Other Expense",
];

const SALES_SOURCES = [
  "Direct Retail Customer",
  "Pre-Orders",
  "Wholesale Reseller",
  "Consignment Partner",
  "Market Event POS",
  "Catering / Special Order",
  "Other Sales Source",
];

const PAYMENT_METHODS = ["Cash", "GCash", "BPI", "Bank Transfer", "Other"];

export default function BooksOfAccountsPage() {
  const { showToast } = useToast();
  const [activeTab, setActiveTab] = useState<"entry" | "review" | "write" | "closing" | "reports" | "import">("entry");
  const [loading, setLoading] = useState(false);
  const [stats, setStats] = useState<any>(null);
  const [transactions, setTransactions] = useState<any[]>([]);
  const [readyQueue, setReadyQueue] = useState<any[]>([]);
  const [selectedMonth, setSelectedMonth] = useState(getManilaCurrentMonth);
  const [statusFilter, setStatusFilter] = useState<string>("all");

  // Form State for Record Sale / Expense
  const [txType, setTxType] = useState<"Sale" | "Expense">("Sale");
  const [txDate, setTxDate] = useState(getManilaToday);
  const [payee, setPayee] = useState("");
  const [description, setDescription] = useState("");
  const [category, setCategory] = useState("Other");
  const [amount, setAmount] = useState("");
  const [paymentMethod, setPaymentMethod] = useState("Cash");
  const [referenceNumber, setReferenceNumber] = useState("");
  const [receiptUrl, setReceiptUrl] = useState("");
  const [notes, setNotes] = useState("");
  const [submitting, setSubmitting] = useState(false);

  // Ready to Write Index
  const [writeIdx, setWriteIdx] = useState(0);
  const [bookTypeInput, setBookTypeInput] = useState("Cash Receipts Book");
  const [pageNoInput, setPageNoInput] = useState("1");
  const [lineNoInput, setLineNoInput] = useState("");
  const [dateWrittenInput, setDateWrittenInput] = useState(getManilaToday);
  useManilaDayRollover([[txDate, setTxDate], [dateWrittenInput, setDateWrittenInput]]);
  const [writingSubmitting, setWritingSubmitting] = useState(false);
  const [downloadingRegister, setDownloadingRegister] = useState(false);

  // Reopen Modal State
  const [reopenModalOpen, setReopenModalOpen] = useState(false);
  const [reopenReason, setReopenReason] = useState("");

  // Import State
  const [selectedImportFile, setSelectedImportFile] = useState<File | null>(null);
  const [importing, setImporting] = useState(false);

  const loadDashboardData = useCallback(async () => {
    setLoading(true);
    try {
      const [statsData, txData, readyData] = await Promise.all([
        api.getBookDashboardStats(selectedMonth),
        api.getBookTransactions({ year_month: selectedMonth }),
        api.getReadyToWriteQueue(),
      ]);
      setStats(statsData);
      setTransactions(txData || []);
      setReadyQueue(readyData || []);
    } catch (err: any) {
      showToast(err.message || "Failed to load Books of Accounts data", "error");
    } finally {
      setLoading(false);
    }
  }, [selectedMonth, showToast]);

  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(() => {
      if (!cancelled) void loadDashboardData();
    }, 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [loadDashboardData]);

  const handleCreateTransaction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!payee.trim()) {
      showToast("Please enter a customer, payee, or sales source.", "error");
      return;
    }
    const numAmount = parseFloat(amount);
    if (isNaN(numAmount) || numAmount <= 0) {
      showToast("Please enter a valid positive amount.", "error");
      return;
    }

    setSubmitting(true);
    try {
      await api.createBookTransaction({
        transaction_type: txType,
        transaction_date: txDate,
        customer_or_payee: payee.trim(),
        description: description.trim(),
        category,
        classification: txType === "Sale" ? "Owner Contribution" : "Business Expense",
        amount: numAmount,
        payment_method: paymentMethod,
        reference_number: referenceNumber.trim(),
        receipt_photo_url: receiptUrl.trim() || null,
        notes: notes.trim(),
        submit_for_review: true,
      });
      showToast(`Recorded ${txType} of ${formatCurrency(numAmount)} successfully!`, "success");
      setPayee("");
      setDescription("");
      setAmount("");
      setReferenceNumber("");
      setReceiptUrl("");
      setNotes("");
      void loadDashboardData();
    } catch (err: any) {
      showToast(err.message || "Failed to record transaction", "error");
    } finally {
      setSubmitting(false);
    }
  };

  const handleReviewAction = async (id: number, action: string, extra?: any) => {
    try {
      await api.reviewBookTransaction(id, action, extra);
      showToast(`Transaction #${id} updated (${action})`, "success");
      void loadDashboardData();
    } catch (err: any) {
      showToast(err.message || "Failed to perform review action", "error");
    }
  };

  const handleMarkWritten = async () => {
    const currentTx = readyQueue[writeIdx];
    if (!currentTx) return;

    const pageNo = parseInt(pageNoInput, 10);
    if (isNaN(pageNo) || pageNo <= 0) {
      showToast("Please enter a valid page number.", "error");
      return;
    }

    setWritingSubmitting(true);
    try {
      await api.markBookTransactionWritten(currentTx.id, {
        written_book_type: bookTypeInput,
        written_page_number: pageNo,
        written_line_number: lineNoInput ? parseInt(lineNoInput, 10) : undefined,
        date_written: dateWrittenInput,
      });
      showToast(`Marked #${currentTx.id} as written on Page ${pageNo}!`, "success");
      void loadDashboardData();
    } catch (err: any) {
      showToast(err.message || "Failed to mark as written", "error");
    } finally {
      setWritingSubmitting(false);
    }
  };

  const handleLockMonth = async () => {
    try {
      await api.lockMonthlyBookClose(selectedMonth);
      showToast(`Month ${selectedMonth} locked successfully!`, "success");
      void loadDashboardData();
    } catch (err: any) {
      showToast(err.message || "Failed to lock month", "error");
    }
  };

  const handleReopenMonth = async () => {
    if (!reopenReason.trim() || reopenReason.trim().length < 5) {
      showToast("Please enter a clear reason for reopening this period.", "error");
      return;
    }
    try {
      await api.reopenMonthlyBookClose(selectedMonth, reopenReason.trim());
      showToast(`Month ${selectedMonth} reopened cleanly.`, "success");
      setReopenModalOpen(false);
      setReopenReason("");
      void loadDashboardData();
    } catch (err: any) {
      showToast(err.message || "Failed to reopen month", "error");
    }
  };

  const handleImportFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      setSelectedImportFile(e.target.files[0]);
    }
  };

  const handleUploadImport = async () => {
    if (!selectedImportFile) {
      showToast("Please select an Excel (.xlsx) file to import.", "error");
      return;
    }
    setImporting(true);
    try {
      const data = await api.importBookExcel(selectedImportFile);
      showToast(`Imported ${data.rows_imported} rows from ${data.filename}! Batch #${data.batch_id}`, "success");
      setSelectedImportFile(null);
      void loadDashboardData();
    } catch (err: any) {
      showToast(getErrorMessage(err, "Failed to import spreadsheet"), "error");
    } finally {
      setImporting(false);
    }
  };

  const handleDownloadRegister = async () => {
    setDownloadingRegister(true);
    try {
      const blob = await api.downloadBookRegisterExcel(selectedMonth);
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `Transaction_Register_${selectedMonth}.xlsx`;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(a);
      showToast("Transaction register exported successfully!", "success");
    } catch (err: any) {
      showToast(getErrorMessage(err, "Failed to export register"), "error");
    } finally {
      setDownloadingRegister(false);
    }
  };

  const currentWriteTx = readyQueue[writeIdx];

  return (
    <div className="p-4 sm:p-6 lg:p-8 space-y-6 max-w-7xl mx-auto">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-2xl sm:text-3xl font-bold text-amber-950 flex items-center gap-3">
            <BookOpen className="w-8 h-8 text-amber-800" />
            Sales, Expenses & Books of Accounts Assistant
          </h2>
          <p className="text-sm text-stone-600 mt-1">
            Record daily sales and expenses, review entries, prepare manual blue book handwriting, and lock monthly accounting periods.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <input
            aria-label="Month to show"
            type="month"
            value={selectedMonth}
            onChange={(e) => setSelectedMonth(e.target.value)}
            className="h-11 px-3 border border-stone-300 rounded-xl bg-white text-sm font-mono font-bold text-stone-800 focus:outline-none focus:ring-2 focus:ring-primary/20"
          />
          <Button variant="secondary" onClick={loadDashboardData} disabled={loading}>
            <RefreshCw className={`w-4 h-4 mr-2 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </Button>
        </div>
      </div>

      {/* KPI Stats Cards */}
      {stats && (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
          <div className="bg-white border border-stone-200 rounded-2xl p-3.5 shadow-2xs">
            <span className="text-[11px] font-black uppercase text-amber-800 tracking-wider block">For Review</span>
            <strong className="text-2xl font-black text-amber-950 block mt-1">{stats.for_review_count}</strong>
          </div>
          <div className="bg-white border border-stone-200 rounded-2xl p-3.5 shadow-2xs">
            <span className="text-[11px] font-black uppercase text-rose-700 tracking-wider block">Needs Correction</span>
            <strong className="text-2xl font-black text-rose-950 block mt-1">{stats.needs_correction_count}</strong>
          </div>
          <div className="bg-white border border-stone-200 rounded-2xl p-3.5 shadow-2xs">
            <span className="text-[11px] font-black uppercase text-sky-700 tracking-wider block">Ready to Write</span>
            <strong className="text-2xl font-black text-sky-950 block mt-1">{stats.ready_to_write_count}</strong>
          </div>
          <div className="bg-white border border-stone-200 rounded-2xl p-3.5 shadow-2xs">
            <span className="text-[11px] font-black uppercase text-emerald-700 tracking-wider block">Written in Book</span>
            <strong className="text-2xl font-black text-emerald-950 block mt-1">{stats.written_count}</strong>
          </div>
          <div className="bg-white border border-stone-200 rounded-2xl p-3.5 shadow-2xs">
            <span className="text-[11px] font-black uppercase text-stone-500 tracking-wider block">Monthly Digital Sales</span>
            <strong className="text-xl font-mono font-black text-emerald-700 block mt-1">{formatCurrency(stats.monthly_digital_sales)}</strong>
          </div>
          <div className="bg-white border border-stone-200 rounded-2xl p-3.5 shadow-2xs">
            <span className="text-[11px] font-black uppercase text-stone-500 tracking-wider block">Monthly Expenses</span>
            <strong className="text-xl font-mono font-black text-rose-700 block mt-1">{formatCurrency(stats.monthly_digital_expenses)}</strong>
          </div>
        </div>
      )}

      {/* Tabs Bar */}
      <div className="flex flex-wrap items-center gap-2 border-b border-stone-200 pb-2">
        <button
          type="button"
          onClick={() => setActiveTab("entry")}
          className={`min-h-11 flex-1 justify-center sm:flex-none px-4 py-2.5 rounded-xl font-bold text-sm transition-all flex items-center gap-2 cursor-pointer ${
            activeTab === "entry" ? "bg-amber-800 text-white shadow-xs" : "bg-white text-stone-600 hover:bg-stone-100"
          }`}
        >
          <PlusCircle className="w-4 h-4" />
          Daily Entry
        </button>
        <button
          type="button"
          onClick={() => setActiveTab("review")}
          className={`min-h-11 flex-1 justify-center sm:flex-none px-4 py-2.5 rounded-xl font-bold text-sm transition-all flex items-center gap-2 cursor-pointer ${
            activeTab === "review" ? "bg-amber-800 text-white shadow-xs" : "bg-white text-stone-600 hover:bg-stone-100"
          }`}
        >
          <CheckCircle className="w-4 h-4" />
          Review & Approve
          {stats?.for_review_count > 0 && (
            <span className="ml-1 px-2 py-0.5 rounded-full bg-rose-500 text-white text-xs font-mono font-bold">
              {stats.for_review_count}
            </span>
          )}
        </button>
        <button
          type="button"
          onClick={() => setActiveTab("write")}
          className={`min-h-11 flex-1 justify-center sm:flex-none px-4 py-2.5 rounded-xl font-bold text-sm transition-all flex items-center gap-2 cursor-pointer ${
            activeTab === "write" ? "bg-amber-800 text-white shadow-xs" : "bg-white text-stone-600 hover:bg-stone-100"
          }`}
        >
          <Edit3 className="w-4 h-4" />
          Ready to Write
          {readyQueue.length > 0 && (
            <span className="ml-1 px-2 py-0.5 rounded-full bg-sky-500 text-white text-xs font-mono font-bold">
              {readyQueue.length}
            </span>
          )}
        </button>
        <button
          type="button"
          onClick={() => setActiveTab("closing")}
          className={`min-h-11 flex-1 justify-center sm:flex-none px-4 py-2.5 rounded-xl font-bold text-sm transition-all flex items-center gap-2 cursor-pointer ${
            activeTab === "closing" ? "bg-amber-800 text-white shadow-xs" : "bg-white text-stone-600 hover:bg-stone-100"
          }`}
        >
          <Lock className="w-4 h-4" />
          Reconciliation & Closing
        </button>
        <button
          type="button"
          onClick={() => setActiveTab("reports")}
          className={`min-h-11 flex-1 justify-center sm:flex-none px-4 py-2.5 rounded-xl font-bold text-sm transition-all flex items-center gap-2 cursor-pointer ${
            activeTab === "reports" ? "bg-amber-800 text-white shadow-xs" : "bg-white text-stone-600 hover:bg-stone-100"
          }`}
        >
          <FileText className="w-4 h-4" />
          Reports & Export
        </button>
        <button
          type="button"
          onClick={() => setActiveTab("import")}
          className={`min-h-11 flex-1 justify-center sm:flex-none px-4 py-2.5 rounded-xl font-bold text-sm transition-all flex items-center gap-2 cursor-pointer ${
            activeTab === "import" ? "bg-amber-800 text-white shadow-xs" : "bg-white text-stone-600 hover:bg-stone-100"
          }`}
        >
          <FileSpreadsheet className="w-4 h-4" />
          Spreadsheet Import
        </button>
      </div>

      {/* TAB 1: DAILY ENTRY */}
      {activeTab === "entry" && (
        <Card className="max-w-2xl mx-auto shadow-sm">
          <CardHeader>
            <div className="flex items-center justify-between">
              <CardTitle className="text-xl font-bold text-stone-900">Record Daily Sale or Expense</CardTitle>
              <div className="flex rounded-xl border border-stone-200 p-1 bg-stone-50">
                <button
                  type="button"
                  onClick={() => { setTxType("Sale"); setCategory(SALES_SOURCES[0]); }}
                  className={`px-4 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                    txType === "Sale" ? "bg-emerald-700 text-white shadow-xs" : "text-stone-600"
                  }`}
                >
                  Record Sale
                </button>
                <button
                  type="button"
                  onClick={() => { setTxType("Expense"); setCategory(EXPENSE_CATEGORIES[0]); }}
                  className={`px-4 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                    txType === "Expense" ? "bg-rose-700 text-white shadow-xs" : "text-stone-600"
                  }`}
                >
                  Record Expense
                </button>
              </div>
            </div>
            <CardDescription>
              Simple mobile form for kitchen staff to record daily transactions without accounting jargon.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleCreateTransaction} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="books-transaction-date" className="block text-xs font-bold uppercase text-stone-600 mb-1">Transaction Date</label>
                  <input id="books-transaction-date"
                    type="date"
                    required
                    value={txDate}
                    onChange={(e) => setTxDate(e.target.value)}
                    className="w-full h-11 px-3 border border-stone-300 rounded-xl text-sm font-mono font-bold"
                  />
                </div>
                <div>
                  <label htmlFor="books-customer-or-payee" className="block text-xs font-bold uppercase text-stone-600 mb-1">
                    {txType === "Sale" ? "Customer or Sales Source" : "Supplier or Payee"}
                  </label>
                  <input id="books-customer-or-payee"
                    type="text"
                    required
                    value={payee}
                    onChange={(e) => setPayee(e.target.value)}
                    placeholder={txType === "Sale" ? "e.g. Walk-in Retail, Market POS" : "e.g. Produce supplier, power company"}
                    className="w-full h-11 px-3 border border-stone-300 rounded-xl text-sm font-bold"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="books-description-items" className="block text-xs font-bold uppercase text-stone-600 mb-1">Description / Items</label>
                <input id="books-description-items"
                  type="text"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="e.g. 2x Chili Garlic Oil, 500g Glass Jars"
                  className="w-full h-11 px-3 border border-stone-300 rounded-xl text-sm"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="books-category" className="block text-xs font-bold uppercase text-stone-600 mb-1">Category</label>
                  <select id="books-category"
                    value={category}
                    onChange={(e) => setCategory(e.target.value)}
                    className="w-full h-11 px-3 border border-stone-300 rounded-xl text-sm font-bold bg-white"
                  >
                    {(txType === "Sale" ? SALES_SOURCES : EXPENSE_CATEGORIES).map((c) => (
                      <option key={c} value={c}>{c}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="books-amount" className="block text-xs font-bold uppercase text-stone-600 mb-1">Amount (₱)</label>
                  <input id="books-amount"
                    type="number"
                    step="0.01"
                    required
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                    placeholder="0.00"
                    className="w-full h-11 px-3 border border-stone-300 rounded-xl text-sm font-mono font-bold text-amber-950"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="books-payment-method" className="block text-xs font-bold uppercase text-stone-600 mb-1">Payment Method</label>
                  <select id="books-payment-method"
                    value={paymentMethod}
                    onChange={(e) => setPaymentMethod(e.target.value)}
                    className="w-full h-11 px-3 border border-stone-300 rounded-xl text-sm font-bold bg-white"
                  >
                    {PAYMENT_METHODS.map((m) => (
                      <option key={m} value={m}>{m}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="books-receipt-invoice-ref-no" className="block text-xs font-bold uppercase text-stone-600 mb-1">Receipt / Invoice Ref No.</label>
                  <input id="books-receipt-invoice-ref-no"
                    type="text"
                    value={referenceNumber}
                    onChange={(e) => setReferenceNumber(e.target.value)}
                    placeholder="e.g. OR-98124, GCash Ref #10294"
                    className="w-full h-11 px-3 border border-stone-300 rounded-xl text-sm font-mono"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="books-take-receipt-photo-attach-link-optional" className="block text-xs font-bold uppercase text-stone-600 mb-1">Take Receipt Photo / Attach Link (Optional)</label>
                <input id="books-take-receipt-photo-attach-link-optional"
                  type="text"
                  value={receiptUrl}
                  onChange={(e) => setReceiptUrl(e.target.value)}
                  placeholder="https://... photo URL or receipt image reference"
                  className="w-full h-11 px-3 border border-stone-300 rounded-xl text-sm font-mono"
                />
              </div>

              <div>
                <label htmlFor="books-notes-optional" className="block text-xs font-bold uppercase text-stone-600 mb-1">Notes (Optional)</label>
                <textarea id="books-notes-optional"
                  rows={2}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Additional notes for the reviewer..."
                  className="w-full px-3 py-2 border border-stone-300 rounded-xl text-sm"
                />
              </div>

              <Button type="submit" isLoading={submitting} className="w-full h-12 text-base font-bold bg-amber-800 hover:bg-amber-900 text-white">
                Submit {txType} for Review
              </Button>
            </form>
          </CardContent>
        </Card>
      )}

      {/* TAB 2: REVIEW & APPROVE */}
      {activeTab === "review" && (
        <Card className="shadow-sm">
          <CardHeader className="gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <CardTitle>Transactions Review Dashboard</CardTitle>
              <CardDescription>
                Owner review screen: approve, classify, correct, or return entries to staff.
              </CardDescription>
            </div>
            <div className="flex flex-wrap gap-1.5 bg-stone-100 p-1 rounded-xl border border-stone-200 text-xs font-bold">
              {[
                { label: "All", value: "all" },
                { label: "For Review", value: "For Review" },
                { label: "Approved", value: "Approved" },
                { label: "Needs Correction", value: "Needs Correction" },
                { label: "Ready to Write", value: "Ready to Write" },
                { label: "Written", value: "Written in Book" },
              ].map((f) => (
                <button
                  key={f.value}
                  type="button"
                  onClick={() => setStatusFilter(f.value)}
                  className={`px-3 py-1.5 rounded-lg transition-all cursor-pointer ${
                    statusFilter === f.value ? "bg-amber-800 text-white shadow-2xs" : "text-stone-600 hover:text-stone-900"
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </CardHeader>
          <CardContent>
            {transactions.filter(t => statusFilter === "all" || t.status === statusFilter).length === 0 ? (
              <div className="p-12 text-center text-stone-500 space-y-3">
                <CheckCircle className="w-12 h-12 mx-auto text-emerald-700 mb-2" />
                <h3 className="font-bold text-stone-800 text-lg">No Transactions in this Filter Queue</h3>
                <p className="text-sm text-stone-500 max-w-md mx-auto">
                  {statusFilter === "all"
                    ? `No sales or expenses have been recorded yet for ${selectedMonth}.`
                    : `No transactions currently marked as "${statusFilter}" for ${selectedMonth}.`}
                </p>
                <div className="pt-2">
                  <Button onClick={() => setActiveTab("entry")} className="bg-amber-800 hover:bg-amber-900 text-white font-bold">
                    <PlusCircle className="w-4 h-4 mr-2" /> Record Daily Sale or Expense
                  </Button>
                </div>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm text-stone-700">
                  <thead className="bg-stone-100 text-xs font-semibold uppercase text-stone-800 border-b border-stone-200">
                    <tr>
                      <th className="py-3 px-4">Date</th>
                      <th className="py-3 px-4">Type</th>
                      <th className="py-3 px-4">Particulars / Payee</th>
                      <th className="py-3 px-4">Category</th>
                      <th className="py-3 px-4">Classification</th>
                      <th className="py-3 px-4 text-right">Amount</th>
                      <th className="py-3 px-4">Status</th>
                      <th className="py-3 px-4 text-center">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-stone-200">
                    {transactions
                      .filter(t => statusFilter === "all" || t.status === statusFilter)
                      .map((tx) => (
                        <tr key={tx.id} className="hover:bg-amber-50/30 transition-colors">
                          <td className="py-3.5 px-4 font-mono text-xs">{tx.transaction_date}</td>
                          <td className="py-3.5 px-4">
                            <span className={`px-2 py-0.5 rounded text-xs font-bold ${tx.transaction_type === "Sale" ? "bg-emerald-100 text-emerald-900" : "bg-rose-100 text-rose-900"}`}>
                              {tx.transaction_type}
                            </span>
                          </td>
                          <td className="py-3.5 px-4 font-semibold text-stone-900">{tx.customer_or_payee}</td>
                          <td className="py-3.5 px-4 text-xs">{tx.category}</td>
                          <td className="py-3.5 px-4 text-xs font-semibold text-amber-900">{tx.classification}</td>
                          <td className="py-3.5 px-4 text-right font-mono font-bold text-amber-950">{formatCurrency(Number(tx.amount))}</td>
                          <td className="py-3.5 px-4">
                            <Badge variant={tx.status === "Approved" || tx.status === "Ready to Write" ? "success" : tx.status === "Needs Correction" ? "danger" : "warning"}>
                              {tx.status}
                            </Badge>
                          </td>
                          <td className="py-3.5 px-4 text-center">
                            {tx.status !== "Locked" && (
                              <div className="flex items-center justify-center gap-1.5">
                                {tx.status !== "Approved" && tx.status !== "Ready to Write" && tx.status !== "Written in Book" && (
                                  <button
                                    type="button"
                                    onClick={() => handleReviewAction(tx.id, "approve")}
                                    className="px-2.5 py-1 bg-emerald-700 hover:bg-emerald-800 text-white rounded-lg text-xs font-bold cursor-pointer"
                                  >
                                    Approve
                                  </button>
                                )}
                                {(tx.status === "Approved" || tx.status === "For Review") && (
                                  <button
                                    type="button"
                                    onClick={() => handleReviewAction(tx.id, "mark_ready")}
                                    className="px-2.5 py-1 bg-sky-700 hover:bg-sky-800 text-white rounded-lg text-xs font-bold cursor-pointer"
                                  >
                                    Mark Ready
                                  </button>
                                )}
                                {tx.status !== "Needs Correction" && tx.status !== "Written in Book" && (
                                  <button
                                    type="button"
                                    onClick={() => handleReviewAction(tx.id, "needs_correction", { correction_message: "Returned to staff for correction" })}
                                    className="px-2 py-1 bg-stone-200 hover:bg-stone-300 text-stone-700 rounded-lg text-xs font-semibold cursor-pointer"
                                    title="Return to Staff"
                                  >
                                    Return
                                  </button>
                                )}
                              </div>
                            )}
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* TAB 3: READY TO WRITE HANDWRITING MODE */}
      {activeTab === "write" && (
        <Card className="max-w-3xl mx-auto shadow-md border-2 border-sky-300 bg-sky-50/20">
          <CardHeader className="border-b border-sky-200 bg-sky-50/60 rounded-t-2xl">
            <div className="flex items-center justify-between">
              <div>
                <CardTitle className="text-xl font-bold text-sky-950 flex items-center gap-2">
                  <Edit3 className="w-6 h-6 text-sky-700" />
                  Distraction-Free Blue Book Handwriting Mode
                </CardTitle>
                <CardDescription className="text-sky-900/80">
                  Large, clear text optimized for copying entries into the physical manual blue book.
                </CardDescription>
              </div>
              <div className="text-right">
                <span className="text-xs font-black uppercase text-sky-800 block">Entry Count</span>
                <strong className="text-lg font-mono font-black text-sky-950">
                  {readyQueue.length > 0 ? `${writeIdx + 1} of ${readyQueue.length}` : "0"}
                </strong>
              </div>
            </div>
          </CardHeader>
          <CardContent className="p-6 space-y-6">
            {!currentWriteTx ? (
              <div className="p-12 text-center text-stone-500 space-y-3">
                <CheckCircle className="w-12 h-12 text-sky-700 mx-auto mb-2" />
                <h3 className="font-bold text-stone-800 text-lg">Handwriting Queue Complete!</h3>
                <p className="text-sm max-w-md mx-auto">
                  No approved entries currently waiting to be copied into physical manual blue books for {selectedMonth}.
                </p>
                <div className="pt-2">
                  <Button onClick={() => setActiveTab("review")} className="bg-sky-800 hover:bg-sky-900 text-white font-bold">
                    <CheckCircle className="w-4 h-4 mr-2" /> Review Pending Entries
                  </Button>
                </div>
              </div>
            ) : (
              <>
                {/* Entry Card */}
                <div className="bg-white border-2 border-sky-300 rounded-2xl p-6 shadow-sm space-y-4">
                  <div className="flex items-center justify-between border-b border-stone-200 pb-3">
                    <div>
                      <span className="text-xs font-black uppercase tracking-wider text-stone-600">Transaction Date</span>
                      <p className="text-2xl font-mono font-black text-stone-900">{formatDate(currentWriteTx.transaction_date)}</p>
                    </div>
                    <div className="text-right">
                      <span className="text-xs font-black uppercase tracking-wider text-stone-600">Amount</span>
                      <p className="text-3xl font-mono font-black text-sky-900">{formatCurrency(Number(currentWriteTx.amount))}</p>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <span className="text-xs font-black uppercase tracking-wider text-stone-600">Particulars / Payee</span>
                      <p className="text-lg font-bold text-stone-900 mt-0.5">{currentWriteTx.customer_or_payee}</p>
                    </div>
                    <div>
                      <span className="text-xs font-black uppercase tracking-wider text-stone-600">Ref / Invoice No.</span>
                      <p className="text-lg font-mono font-bold text-amber-950 mt-0.5">{currentWriteTx.reference_number || "N/A"}</p>
                    </div>
                  </div>

                  <div>
                    <span className="text-xs font-black uppercase tracking-wider text-stone-600">Description</span>
                    <p className="text-base text-stone-800 mt-0.5">{currentWriteTx.description || "No description"}</p>
                  </div>

                  <div className="flex items-center gap-4 text-xs font-bold text-stone-600 bg-stone-50 p-3 rounded-xl border border-stone-200">
                    <span>Category: <strong>{currentWriteTx.category}</strong></span>
                    <span>Payment: <strong>{currentWriteTx.payment_method}</strong></span>
                    <span>Classification: <strong>{currentWriteTx.classification}</strong></span>
                  </div>
                </div>

                {/* Handwriting Completion Logger Form */}
                <div className="bg-sky-100/60 border border-sky-300 rounded-2xl p-4 space-y-4">
                  <h4 className="font-bold text-sky-950 text-sm flex items-center gap-2">
                    <CheckCircle className="w-4 h-4 text-sky-700" />
                    Record Physical Blue Book Location
                  </h4>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                    <div>
                      <label htmlFor="books-book-type" className="block text-xs font-bold text-sky-900 mb-1">Book Type</label>
                      <select id="books-book-type"
                        value={bookTypeInput}
                        onChange={(e) => setBookTypeInput(e.target.value)}
                        className="w-full h-10 px-3 border border-sky-300 rounded-xl text-xs font-bold bg-white"
                      >
                        <option value="Cash Receipts Book">Cash Receipts Book</option>
                        <option value="Cash Disbursements Book">Cash Disbursements Book</option>
                        <option value="General Journal">General Journal</option>
                        <option value="General Ledger">General Ledger</option>
                      </select>
                    </div>
                    <div>
                      <label htmlFor="books-page-number" className="block text-xs font-bold text-sky-900 mb-1">Page Number *</label>
                      <input id="books-page-number"
                        type="number"
                        min="1"
                        required
                        value={pageNoInput}
                        onChange={(e) => setPageNoInput(e.target.value)}
                        className="w-full h-10 px-3 border border-sky-300 rounded-xl text-xs font-mono font-bold bg-white"
                      />
                    </div>
                    <div>
                      <label htmlFor="books-line-number-optional" className="block text-xs font-bold text-sky-900 mb-1">Line Number (Optional)</label>
                      <input id="books-line-number-optional"
                        type="number"
                        min="1"
                        value={lineNoInput}
                        onChange={(e) => setLineNoInput(e.target.value)}
                        className="w-full h-10 px-3 border border-sky-300 rounded-xl text-xs font-mono font-bold bg-white"
                      />
                    </div>
                    <div>
                      <label htmlFor="books-date-written" className="block text-xs font-bold text-sky-900 mb-1">Date Written *</label>
                      <input id="books-date-written"
                        type="date"
                        required
                        value={dateWrittenInput}
                        onChange={(e) => setDateWrittenInput(e.target.value)}
                        className="w-full h-10 px-3 border border-sky-300 rounded-xl text-xs font-mono font-bold bg-white"
                      />
                    </div>
                  </div>

                  <div className="flex items-center justify-between pt-2">
                    <div className="flex items-center gap-2">
                      <Button
                        variant="secondary"
                        disabled={writeIdx === 0}
                        onClick={() => setWriteIdx(writeIdx - 1)}
                      >
                        <ChevronLeft className="w-4 h-4 mr-1" /> Previous
                      </Button>
                      <Button
                        variant="secondary"
                        disabled={writeIdx >= readyQueue.length - 1}
                        onClick={() => setWriteIdx(writeIdx + 1)}
                      >
                        Next <ChevronRight className="w-4 h-4 ml-1" />
                      </Button>
                    </div>

                    <Button
                      onClick={handleMarkWritten}
                      isLoading={writingSubmitting}
                      className="bg-sky-800 hover:bg-sky-900 text-white font-bold"
                    >
                      Mark as Written in Book
                    </Button>
                  </div>
                </div>
              </>
            )}
          </CardContent>
        </Card>
      )}

      {/* TAB 4: RECONCILIATION & MONTHLY CLOSING */}
      {activeTab === "closing" && (
        <Card className="shadow-sm max-w-4xl mx-auto">
          <CardHeader>
            <div className="flex items-center justify-between">
              <div>
                <CardTitle className="flex items-center gap-2">
                  <Lock className="w-6 h-6 text-amber-800" />
                  Monthly Reconciliation & Period Lock ({selectedMonth})
                </CardTitle>
                <CardDescription>
                  Validate digital vs handwritten totals before locking the accounting period.
                </CardDescription>
              </div>
              <span className={`px-3 py-1 rounded-full text-xs font-bold font-mono ${stats?.is_locked ? "bg-rose-100 text-rose-800 border border-rose-300" : "bg-emerald-100 text-emerald-800 border border-emerald-300"}`}>
                Period: {stats?.is_locked ? "LOCKED" : "UNLOCKED"}
              </span>
            </div>
          </CardHeader>
          <CardContent className="space-y-6">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="border border-stone-200 rounded-2xl p-4 bg-stone-50 space-y-2">
                <span className="text-xs font-black uppercase text-stone-500">Digital System Totals</span>
                <div className="flex justify-between text-sm font-semibold">
                  <span>Digital Sales:</span>
                  <strong className="font-mono text-emerald-700">{formatCurrency(stats?.monthly_digital_sales ?? 0)}</strong>
                </div>
                <div className="flex justify-between text-sm font-semibold">
                  <span>Digital Expenses:</span>
                  <strong className="font-mono text-rose-700">{formatCurrency(stats?.monthly_digital_expenses ?? 0)}</strong>
                </div>
              </div>

              <div className="border border-stone-200 rounded-2xl p-4 bg-stone-50 space-y-2">
                <span className="text-xs font-black uppercase text-stone-500">Physical Handwritten Totals</span>
                <div className="flex justify-between text-sm font-semibold">
                  <span>Handwritten Sales:</span>
                  <strong className="font-mono text-emerald-700">{formatCurrency(stats?.monthly_handwritten_sales ?? 0)}</strong>
                </div>
                <div className="flex justify-between text-sm font-semibold">
                  <span>Handwritten Expenses:</span>
                  <strong className="font-mono text-rose-700">{formatCurrency(stats?.monthly_handwritten_expenses ?? 0)}</strong>
                </div>
              </div>
            </div>

            <div className="flex items-center justify-between border-t border-b border-stone-200 py-4">
              <div>
                <span className="text-xs font-black uppercase text-stone-500">Reconciliation Difference</span>
                <p className="text-xs text-stone-500">Variance between digital records and handwritten blue book entries.</p>
              </div>
              <strong className={`text-2xl font-mono font-black ${(stats?.reconciliation_difference ?? 0) === 0 ? "text-emerald-700" : "text-amber-800"}`}>
                {formatCurrency(stats?.reconciliation_difference ?? 0)}
              </strong>
            </div>

            <div className="flex justify-end gap-3 pt-2">
              <Button variant="secondary" onClick={() => setReopenModalOpen(true)}>
                <Unlock className="w-4 h-4 mr-2 text-amber-800" /> Reopen Month
              </Button>
              <Button onClick={handleLockMonth} className="bg-amber-800 hover:bg-amber-900 text-white font-bold">
                <Lock className="w-4 h-4 mr-2" /> Validate & Lock Period ({selectedMonth})
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {/* TAB 5: REPORTS & EXPORT */}
      {activeTab === "reports" && (
        <Card className="shadow-sm max-w-3xl mx-auto">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <FileText className="w-6 h-6 text-amber-800" />
              Reports & Export
            </CardTitle>
            <CardDescription>
              Export monthly transaction registers, daily sales, expense reports, or printable PDF summaries.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex flex-col sm:flex-row items-center justify-between gap-4 p-4 border border-stone-200 rounded-2xl bg-stone-50">
              <div>
                <h4 className="font-bold text-stone-900 text-base">Monthly Transaction Register ({selectedMonth})</h4>
                <p className="text-xs text-stone-500">Complete transaction ledger including date, payee, category, and book page numbers.</p>
              </div>
              <Button
                variant="primary"
                isLoading={downloadingRegister}
                onClick={handleDownloadRegister}
                className="bg-emerald-700 hover:bg-emerald-800 text-white font-bold shrink-0"
              >
                <Download className="w-4 h-4 mr-2" /> Export to Excel (.xlsx)
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {/* TAB 6: SPREADSHEET IMPORT */}
      {activeTab === "import" && (
        <Card className="shadow-sm max-w-3xl mx-auto">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <FileSpreadsheet className="w-6 h-6 text-amber-800" />
              Excel Spreadsheet Import Engine
            </CardTitle>
            <CardDescription>
              Upload Excel files (e.g. Sales and Expenses 2026.xlsx) with automatic header normalization, duplicate detection, and rollback support.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-6">
            <div className="border-2 border-dashed border-stone-300 rounded-2xl p-8 text-center bg-stone-50 space-y-4">
              <UploadCloud className="w-12 h-12 mx-auto text-amber-800" />
              <div>
                <p className="font-bold text-stone-800 text-base">Select Excel File (.xlsx)</p>
                <p className="text-xs text-stone-500">Supported columns: Date, Payee/Customer, Category, Sales Amount, Expense Amount, Payment Method, Ref No</p>
              </div>
              <input
                aria-label="Excel file to import"
                type="file"
                accept=".xlsx, .xls"
                onChange={handleImportFileSelect}
                className="mx-auto text-xs font-mono text-stone-600 block"
              />
              {selectedImportFile && (
                <div className="text-xs font-bold text-emerald-800 bg-emerald-50 border border-emerald-200 p-2 rounded-xl">
                  Selected: {selectedImportFile.name} ({(selectedImportFile.size / 1024).toFixed(1)} KB)
                </div>
              )}
              <Button
                onClick={handleUploadImport}
                disabled={!selectedImportFile || importing}
                isLoading={importing}
                className="bg-amber-800 hover:bg-amber-900 text-white font-bold h-11 px-6"
              >
                Upload & Commit Spreadsheet
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {/* REOPEN MONTH MODAL */}
      {reopenModalOpen && (
        <Modal
          isOpen={reopenModalOpen}
          onClose={() => setReopenModalOpen(false)}
          title={`Reopen Period ${selectedMonth}`}
        >
          <div className="space-y-4">
            <p className="text-sm text-stone-700">
              Reopening a locked accounting period requires an authorized owner role and a clear audit reason.
            </p>
            <div>
              <label htmlFor="books-reason-for-reopening" className="block text-xs font-bold uppercase text-stone-600 mb-1">Reason for Reopening *</label>
              <textarea id="books-reason-for-reopening"
                rows={3}
                required
                value={reopenReason}
                onChange={(e) => setReopenReason(e.target.value)}
                placeholder="e.g. Owner correction for late supplier invoice received after monthly close."
                className="w-full px-3 py-2 border border-stone-300 rounded-xl text-sm"
              />
            </div>
            <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2.5 pt-2">
              <Button variant="secondary" onClick={() => setReopenModalOpen(false)} className="w-full sm:w-auto">
                Cancel
              </Button>
              <Button onClick={handleReopenMonth} className="w-full sm:w-auto bg-amber-800 hover:bg-amber-900 text-white font-bold">
                Confirm Reopen
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
