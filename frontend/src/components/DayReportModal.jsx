import React from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  X,
  Printer,
  TrendingUp,
  Receipt,
  Wallet,
  CreditCard,
  QrCode,
  Tag,
  Clock,
  Sparkles,
  Award,
  CheckCircle2,
  Calendar,
} from 'lucide-react';

const getLocalTodayStr = () => {
  const now = new Date();
  return [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0'),
  ].join('-');
};

export const DayReportModal = ({
  isOpen,
  onClose,
  restaurantName = 'Restaurant',
  summary = {},
  topSellingItems = [],
  dayEndStatus = {},
}) => {
  if (!isOpen) return null;

  const todayStr = getLocalTodayStr();
  const dateStr = summary?.date || todayStr;
  const activeSummary = summary || {};
  const activeTopItems = topSellingItems || [];
  const activeDayEnd = dayEndStatus || {};

  const totalBills = activeSummary.total_bills || 0;
  const totalRevenue = Number(activeSummary.total_revenue || 0);
  const totalDiscount = Number(activeSummary.total_discount || 0);
  const totalTax = Number(activeSummary.total_tax || 0);

  const avgTicket = totalBills > 0 ? (totalRevenue / totalBills).toFixed(0) : 0;
  const maxQty = (activeTopItems || []).reduce((max, it) => Math.max(max, it.total_qty || it.qty || 0), 1);

  // Group Payment modes
  const paymentModes = activeSummary.payment_modes || [];
  const cashAmount = paymentModes
    .filter((m) => String(m.payment_mode).toLowerCase().includes('cash'))
    .reduce((sum, m) => sum + Number(m.amount || 0), 0);
  const digitalAmount = paymentModes
    .filter((m) => !String(m.payment_mode).toLowerCase().includes('cash'))
    .reduce((sum, m) => sum + Number(m.amount || 0), 0);

  const handlePrint = () => {
    window.print();
  };

  return (
    <AnimatePresence>
      <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 bg-slate-900/60 backdrop-blur-sm print:p-0 print:bg-white">
        <div className="absolute inset-0 print:hidden" onClick={onClose} />

        <motion.div
          initial={{ scale: 0.95, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          exit={{ scale: 0.95, opacity: 0 }}
          className="relative w-full max-w-2xl bg-white rounded-3xl shadow-2xl border border-slate-200 overflow-hidden z-10 max-h-[92vh] flex flex-col print:border-none print:shadow-none print:max-h-full print:rounded-none"
        >
          {/* Header */}
          <div className="p-4 sm:p-5 border-b border-slate-100 bg-slate-50/80 space-y-3 print:border-b-2 print:border-slate-800">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 animate-pulse" />
                <h3 className="text-base sm:text-lg font-black text-slate-900 tracking-tight">
                  Today&apos;s Live Business & Sales Audit
                </h3>
              </div>

              <div className="flex items-center gap-2 print:hidden">
                <button
                  onClick={handlePrint}
                  className="px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer"
                >
                  <Printer className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Print</span>
                </button>
                <button
                  onClick={onClose}
                  className="w-8 h-8 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-600 flex items-center justify-center transition-colors cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Today Live Date Badge */}
            <div className="flex flex-wrap items-center justify-between gap-2.5 pt-1">
              <div className="flex items-center gap-2 text-xs text-slate-500">
                <span className="font-bold text-slate-800">{restaurantName}</span>
                <span>•</span>
                <span className="text-[10px] font-bold px-2 py-0.5 rounded-full border bg-white text-slate-700">
                  Day End: {activeDayEnd.status || 'In Progress'}
                </span>
              </div>

              <div className="flex items-center gap-1.5 bg-white border border-slate-200 rounded-xl px-2.5 py-1 shadow-sm">
                <Calendar className="w-3.5 h-3.5 text-emerald-600" />
                <span className="text-xs font-bold text-slate-800">{dateStr}</span>
                <span className="text-[10px] font-extrabold text-emerald-700 bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 rounded-md uppercase">
                  Today Live
                </span>
              </div>
            </div>
          </div>

          {/* Report Body */}
          <div className="p-4 sm:p-5 overflow-y-auto space-y-4 sm:space-y-5 flex-1 relative">

            {/* 1. Core KPIs Bento Ribbon */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200">
                <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">
                  Net Revenue
                </span>
                <span className="text-xl font-black text-slate-900 font-mono mt-1 block">
                  ₹{totalRevenue.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                </span>
                <span className="text-[10px] text-emerald-600 font-bold mt-0.5 block">
                  {totalBills} Bills Paid
                </span>
              </div>

              <div className="p-3.5 rounded-2xl bg-emerald-50/60 border border-emerald-200">
                <span className="text-[10px] font-bold text-emerald-800 uppercase tracking-wider block">
                  Cash in Drawer
                </span>
                <span className="text-xl font-black text-emerald-800 font-mono mt-1 block">
                  ₹{cashAmount.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                </span>
                <span className="text-[10px] text-emerald-700 font-medium mt-0.5 block">
                  Physical Cash
                </span>
              </div>

              <div className="p-3.5 rounded-2xl bg-blue-50/60 border border-blue-200">
                <span className="text-[10px] font-bold text-blue-800 uppercase tracking-wider block">
                  Digital / Card
                </span>
                <span className="text-xl font-black text-blue-800 font-mono mt-1 block">
                  ₹{digitalAmount.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                </span>
                <span className="text-[10px] text-blue-700 font-medium mt-0.5 block">
                  Bank / POS Machine
                </span>
              </div>

              <div className="p-3.5 rounded-2xl bg-purple-50/60 border border-purple-200">
                <span className="text-[10px] font-bold text-purple-800 uppercase tracking-wider block">
                  Avg Bill Size
                </span>
                <span className="text-xl font-black text-purple-900 font-mono mt-1 block">
                  ₹{avgTicket}
                </span>
                <span className="text-[10px] text-purple-700 font-medium mt-0.5 block">
                  Per Customer Table
                </span>
              </div>
            </div>

            {/* 2. Financial Breakdown (Taxes, Discounts, Margins) */}
            <div className="p-4 rounded-2xl bg-white border border-slate-200 space-y-2.5">
              <span className="text-xs font-bold text-slate-800 uppercase tracking-wider flex items-center gap-1.5">
                <Receipt className="w-3.5 h-3.5 text-slate-500" />
                <span>Financial & Taxation Breakdown</span>
              </span>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1 text-xs">
                <div className="flex items-center justify-between p-2.5 rounded-xl bg-slate-50 border border-slate-100">
                  <span className="text-slate-500 font-medium">GST Collected (Tax):</span>
                  <span className="font-bold text-slate-800 font-mono">₹{totalTax.toFixed(2)}</span>
                </div>
                <div className="flex items-center justify-between p-2.5 rounded-xl bg-slate-50 border border-slate-100">
                  <span className="text-slate-500 font-medium">Total Discount Given:</span>
                  <span className="font-bold text-rose-600 font-mono">₹{totalDiscount.toFixed(2)}</span>
                </div>
                <div className="flex items-center justify-between p-2.5 rounded-xl bg-slate-50 border border-slate-100">
                  <span className="text-slate-500 font-medium">Total Invoices:</span>
                  <span className="font-bold text-slate-800 font-mono">{totalBills} settled</span>
                </div>
              </div>
            </div>

            {/* 3. Top Selling Items Menu Leaderboard */}
            <div className="p-4 rounded-2xl bg-white border border-slate-200 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-slate-800 uppercase tracking-wider flex items-center gap-1.5">
                  <Award className="w-4 h-4 text-amber-500" />
                  <span>Top Selling Items ({isViewingToday ? 'Today' : dateStr})</span>
                </span>
                <span className="text-[10px] font-mono text-slate-400">By units sold</span>
              </div>

              {activeTopItems.length === 0 ? (
                <p className="text-xs text-slate-400 italic py-2 text-center">
                  No settled item orders logged for {dateStr}.
                </p>
              ) : (
                <div className="space-y-2.5">
                  {activeTopItems.slice(0, 7).map((item, idx) => {
                    const rawQty = item.total_qty || item.qty || 0;
                    const pct = Math.min(100, Math.round((rawQty / maxQty) * 100));
                    const itemRev = item.total_sales || item.revenue || (rawQty * (item.price || 0));
                    return (
                      <div key={idx} className="space-y-1">
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-bold text-slate-800 flex items-center gap-1.5">
                            <span className="w-4 h-4 rounded-full bg-slate-100 text-[10px] font-mono text-slate-500 flex items-center justify-center font-bold">
                              {idx + 1}
                            </span>
                            <span>{item.item_name}</span>
                          </span>
                          <span className="font-mono text-slate-600 font-semibold">
                            {rawQty} units • ₹{Number(itemRev).toFixed(0)}
                          </span>
                        </div>
                        <div className="h-2 w-full bg-slate-100 rounded-full overflow-hidden">
                          <div
                            className="h-full bg-blue-500 rounded-full transition-all duration-500"
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* 4. Payment Modes Distribution */}
            {paymentModes.length > 0 && (
              <div className="p-4 rounded-2xl bg-white border border-slate-200 space-y-2.5">
                <span className="text-xs font-bold text-slate-800 uppercase tracking-wider block">
                  Payment Channels
                </span>
                <div className="flex flex-wrap gap-2">
                  {paymentModes.map((pm, i) => (
                    <div
                      key={i}
                      className="flex items-center justify-between gap-3 px-3 py-1.5 rounded-xl bg-slate-50 border border-slate-200 text-xs font-medium"
                    >
                      <span className="text-slate-600">{pm.payment_mode}:</span>
                      <span className="font-bold text-slate-900 font-mono">
                        ₹{Number(pm.amount || 0).toFixed(2)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Footer */}
          <div className="p-4 border-t border-slate-100 bg-slate-50/50 flex items-center justify-between text-xs text-slate-500 print:hidden">
            <span>AaharIN Restaurant Companion • {isViewingToday ? 'Live Today' : `Historical Archive (${dateStr})`}</span>
            <button
              onClick={onClose}
              className="px-4 py-2 rounded-xl bg-slate-900 text-white font-bold hover:bg-slate-800 transition-colors cursor-pointer"
            >
              Close Report
            </button>
          </div>
        </motion.div>
      </div>
    </AnimatePresence>
  );
};
