import React from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { ArrowUpRight, FileSpreadsheet, Plus } from 'lucide-react';
import type { DashboardMetrics } from '../shared/types.ts';
import { formatDate, formatINR, formatShortINR } from '../lib/format.ts';

interface DashboardViewProps {
  metrics: DashboardMetrics | null;
  loading: boolean;
  onAddLoan: () => void;
  onOpenImport: () => void;
  onOpenLoan: (loanId: number) => void;
}

export const DashboardView: React.FC<DashboardViewProps> = ({
  metrics,
  loading,
  onAddLoan,
  onOpenImport,
  onOpenLoan,
}) => {
  if (loading || !metrics) {
    return (
      <div className="space-y-6">
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          {Array.from({ length: 8 }).map((_, idx) => (
            <div key={idx} className="h-28 animate-pulse rounded-xl border border-slate-200 bg-white p-5" />
          ))}
        </div>
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <div className="h-80 animate-pulse rounded-xl border border-slate-200 bg-white" />
          <div className="h-80 animate-pulse rounded-xl border border-slate-200 bg-white" />
        </div>
      </div>
    );
  }

  if (metrics.totalLoans === 0) {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white px-6 py-14 text-center sm:px-12">
        <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-emerald-50 text-emerald-700 font-display text-2xl font-bold">
          ₹
        </div>
        <h2 className="mt-5 font-display text-2xl font-bold text-slate-900">
          Your loan ledger is ready
        </h2>
        <p className="mx-auto mt-2 max-w-lg text-sm text-slate-600 leading-relaxed">
          All dashboard figures, schedules, and charts calculate dynamically from verified database transactions. Create your first customer loan account or import your existing Book1f.xlsx workbook.
        </p>
        <div className="mt-7 flex flex-col items-center justify-center gap-3 sm:flex-row">
          <button
            type="button"
            onClick={onAddLoan}
            className="inline-flex min-h-[44px] w-full sm:w-auto items-center justify-center gap-2 rounded-xl bg-emerald-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700 transition-colors cursor-pointer"
          >
            <Plus className="h-4 w-4" />
            <span>Add First Customer Loan</span>
          </button>
          <button
            type="button"
            onClick={onOpenImport}
            className="inline-flex min-h-[44px] w-full sm:w-auto items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-5 py-2.5 text-sm font-semibold text-slate-800 hover:bg-slate-50 transition-colors cursor-pointer"
          >
            <FileSpreadsheet className="h-4 w-4 text-emerald-600" />
            <span>Import Book1f.xlsx</span>
          </button>
        </div>
      </div>
    );
  }

  const recoveryRate =
    metrics.totalOriginalLoanAmount > 0
      ? ((metrics.totalPrincipalRecovered / metrics.totalOriginalLoanAmount) * 100).toFixed(1)
      : '0.0';

  const statusDistribution = [
    { name: 'Paid', value: metrics.paidInstallmentsCount, color: '#059669' },
    { name: 'Not Paid', value: metrics.unpaidInstallmentsCount, color: '#d97706' },
    { name: 'Closed', value: metrics.closedInstallmentsCount, color: '#64748b' },
  ].filter((d) => d.value > 0);

  return (
    <div className="space-y-6">
      {/* Primary Focal Financial Banner */}
      <div className="rounded-2xl bg-slate-900 p-6 text-white sm:p-7">
        <div className="flex flex-col gap-6 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <p className="text-xs font-medium text-slate-400">Total Outstanding Principal</p>
            <p className="mt-1.5 font-mono text-3xl font-semibold tracking-tight text-white tabular-nums sm:text-4xl">
              {formatINR(metrics.totalOutstandingPrincipal)}
            </p>
            <p className="mt-2 text-xs text-slate-400">
              {metrics.totalBorrowers} borrower{metrics.totalBorrowers === 1 ? '' : 's'} · {metrics.totalLoans} loan account{metrics.totalLoans === 1 ? '' : 's'} · {recoveryRate}% principal recovered
            </p>
          </div>

          <div className="grid grid-cols-2 gap-6 border-t border-slate-800 pt-4 sm:grid-cols-3 lg:border-t-0 lg:pt-0">
            <div>
              <p className="text-xs text-slate-400">Total Amount Collected</p>
              <p className="mt-1 font-mono text-lg font-semibold text-emerald-400 tabular-nums">
                {formatINR(metrics.totalAmountCollected)}
              </p>
            </div>
            <div>
              <p className="text-xs text-slate-400">Received This Month</p>
              <p className="mt-1 font-mono text-lg font-semibold text-white tabular-nums">
                {formatINR(metrics.paymentsReceivedThisMonth)}
              </p>
            </div>
            <div className="col-span-2 sm:col-span-1">
              <p className="text-xs text-slate-400">Overdue Installments</p>
              <p
                className={`mt-1 font-mono text-lg font-semibold tabular-nums ${
                  metrics.overdueInstallments > 0 ? 'text-red-400' : 'text-slate-200'
                }`}
              >
                {metrics.overdueInstallments}
              </p>
            </div>
          </div>
        </div>
      </div>

      {/* KPI Grid covering all 9 required dashboard metrics */}
      <div className="grid grid-cols-2 gap-3.5 sm:gap-4 lg:grid-cols-4">
        <MetricCard
          label="Total Borrowers"
          value={String(metrics.totalBorrowers)}
          subtext={`${metrics.totalLoans} active/recorded loans`}
        />
        <MetricCard
          label="Original Loan Amount"
          value={formatINR(metrics.totalOriginalLoanAmount)}
          subtext="Disbursed principal base"
        />
        <MetricCard
          label="Principal Recovered"
          value={formatINR(metrics.totalPrincipalRecovered)}
          subtext={`${recoveryRate}% of original principal`}
          tone="emerald"
        />
        <MetricCard
          label="Outstanding Principal"
          value={formatINR(metrics.totalOutstandingPrincipal)}
          subtext="Verified remaining balance"
        />
        <MetricCard
          label="Interest Collected"
          value={formatINR(metrics.totalInterestCollected)}
          subtext="Confirmed paid interest"
          tone="emerald"
        />
        <MetricCard
          label="Total Collected"
          value={formatINR(metrics.totalAmountCollected)}
          subtext="Interest + principal received"
          tone="emerald"
        />
        <MetricCard
          label="Pending Payments"
          value={formatINR(metrics.totalPendingPayments)}
          subtext={`${metrics.unpaidInstallmentsCount} unpaid installments`}
          tone={metrics.totalPendingPayments > 0 ? 'amber' : 'neutral'}
        />
        <MetricCard
          label="Received This Month"
          value={formatINR(metrics.paymentsReceivedThisMonth)}
          subtext={`${metrics.overdueInstallments} overdue installments`}
          tone={metrics.overdueInstallments > 0 ? 'red' : 'neutral'}
        />
      </div>

      {/* Charts Row 1: Monthly Interest & Principal Recovery + Outstanding Loan Balance */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <section className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="mb-4">
            <h3 className="font-display text-base font-bold text-slate-900">
              Monthly Interest &amp; Principal Recovery
            </h3>
            <p className="mt-0.5 text-xs text-slate-500">
              Confirmed monthly collections split by interest income and principal reduction
            </p>
          </div>
          <div className="h-68 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={metrics.monthlySeries} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#64748b' }} axisLine={false} tickLine={false} />
                <YAxis
                  tickFormatter={(v) => formatShortINR(Number(v))}
                  tick={{ fontSize: 11, fill: '#64748b' }}
                  axisLine={false}
                  tickLine={false}
                  width={62}
                />
                <Tooltip
                  formatter={(val: unknown) => formatINR(Number(val))}
                  contentStyle={{
                    borderRadius: '10px',
                    borderColor: '#e2e8f0',
                    fontSize: '12px',
                  }}
                />
                <Legend wrapperStyle={{ fontSize: '12px' }} />
                <Bar dataKey="interestCollected" name="Interest Collected" fill="#059669" radius={[4, 4, 0, 0]} />
                <Bar dataKey="principalRecovered" name="Principal Recovered" fill="#0f172a" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="mb-4">
            <h3 className="font-display text-base font-bold text-slate-900">
              Outstanding Loan Balance Trend
            </h3>
            <p className="mt-0.5 text-xs text-slate-500">
              Portfolio principal remaining as installments are verified as paid
            </p>
          </div>
          <div className="h-68 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={metrics.monthlySeries} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                <defs>
                  <linearGradient id="outstandingFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#0f172a" stopOpacity={0.18} />
                    <stop offset="95%" stopColor="#0f172a" stopOpacity={0.01} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#64748b' }} axisLine={false} tickLine={false} />
                <YAxis
                  tickFormatter={(v) => formatShortINR(Number(v))}
                  tick={{ fontSize: 11, fill: '#64748b' }}
                  axisLine={false}
                  tickLine={false}
                  width={62}
                />
                <Tooltip
                  formatter={(val: unknown) => formatINR(Number(val))}
                  contentStyle={{
                    borderRadius: '10px',
                    borderColor: '#e2e8f0',
                    fontSize: '12px',
                  }}
                />
                <Area
                  type="monotone"
                  dataKey="outstandingSnapshot"
                  name="Outstanding Balance"
                  stroke="#0f172a"
                  strokeWidth={2}
                  fill="url(#outstandingFill)"
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </section>
      </div>

      {/* Charts Row 2: Paid vs Unpaid Donut + Recent Transactions */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <section className="rounded-xl border border-slate-200 bg-white p-5">
          <h3 className="font-display text-base font-bold text-slate-900">
            Paid vs. Unpaid Installments
          </h3>
          <p className="mt-0.5 text-xs text-slate-500">
            Status breakdown across all scheduled installments
          </p>
          <div className="mt-3 h-56 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie
                  data={statusDistribution}
                  dataKey="value"
                  nameKey="name"
                  cx="50%"
                  cy="50%"
                  innerRadius={52}
                  outerRadius={80}
                  paddingAngle={2}
                >
                  {statusDistribution.map((entry) => (
                    <Cell key={entry.name} fill={entry.color} />
                  ))}
                </Pie>
                <Tooltip formatter={(val: unknown) => `${val} installments`} />
                <Legend wrapperStyle={{ fontSize: '12px' }} />
              </PieChart>
            </ResponsiveContainer>
          </div>
          <div className="mt-2 grid grid-cols-3 divide-x divide-slate-100 border-t border-slate-100 pt-3 text-center">
            <div>
              <p className="font-mono text-base font-semibold text-emerald-700 tabular-nums">
                {metrics.paidInstallmentsCount}
              </p>
              <p className="text-[11px] text-slate-500">Paid</p>
            </div>
            <div>
              <p className="font-mono text-base font-semibold text-amber-700 tabular-nums">
                {metrics.unpaidInstallmentsCount}
              </p>
              <p className="text-[11px] text-slate-500">Not Paid</p>
            </div>
            <div>
              <p className="font-mono text-base font-semibold text-slate-600 tabular-nums">
                {metrics.closedInstallmentsCount}
              </p>
              <p className="text-[11px] text-slate-500">Closed</p>
            </div>
          </div>
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-5 lg:col-span-2">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="font-display text-base font-bold text-slate-900">Recent Payment Activity</h3>
              <p className="mt-0.5 text-xs text-slate-500">
                Latest verified payment postings, settlements, and reversals
              </p>
            </div>
          </div>

          {metrics.recentPayments.length === 0 ? (
            <div className="py-12 text-center text-sm text-slate-500">
              No payment status changes recorded yet. Open a customer account to mark installments as Paid.
            </div>
          ) : (
            <div className="mt-4 divide-y divide-slate-100">
              {metrics.recentPayments.slice(0, 6).map((item) => {
                const isReversal = item.actionType === 'REVERSAL' || item.totalDelta < 0;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onOpenLoan(item.loanId)}
                    className="flex w-full min-h-[56px] items-center justify-between gap-3 py-3 text-left transition-colors hover:bg-slate-50 px-2 -mx-2 rounded-lg cursor-pointer"
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-slate-900 truncate">{item.customerName}</p>
                      <p className="text-xs text-slate-500 truncate">
                        {item.accountNumber}
                        {item.serialNumber ? ` · Inst #${item.serialNumber}` : ''}
                        {' · '}
                        {item.actionType.replace(/_/g, ' ')}
                        {item.paymentDate ? ` · ${formatDate(item.paymentDate)}` : ''}
                      </p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span
                        className={`font-mono text-sm font-semibold tabular-nums ${
                          isReversal ? 'text-red-600' : 'text-emerald-700'
                        }`}
                      >
                        {item.totalDelta >= 0 ? '+' : ''}
                        {formatINR(item.totalDelta)}
                      </span>
                      <ArrowUpRight className="h-4 w-4 text-slate-400" />
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </div>
  );
};

const MetricCard: React.FC<{
  label: string;
  value: string;
  subtext: string;
  tone?: 'neutral' | 'emerald' | 'amber' | 'red';
}> = ({ label, value, subtext, tone = 'neutral' }) => {
  const valueClass =
    tone === 'emerald'
      ? 'text-emerald-700'
      : tone === 'amber'
        ? 'text-amber-700'
        : tone === 'red'
          ? 'text-red-600'
          : 'text-slate-900';

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4 sm:p-5">
      <p className="text-xs font-medium text-slate-500">{label}</p>
      <p className={`mt-1.5 font-mono text-lg sm:text-xl font-semibold tracking-tight tabular-nums ${valueClass}`}>
        {value}
      </p>
      <p className="mt-1 text-xs text-slate-500 truncate">{subtext}</p>
    </div>
  );
};
