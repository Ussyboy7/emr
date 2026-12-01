'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { usePharmacyPageAuth } from '@/hooks/use-pharmacy-page-auth';
import { DashboardLayout } from '@/components/shared/DashboardLayout';
import {
  AnalyticsReportLayout,
  type AnalyticsViewMode,
} from '@/components/analytics/AnalyticsReportLayout';
import { useReportDateRange } from "@/hooks/use-report-date-range";
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { apiFetch, getReadableApiError } from '@/lib/api-client';
import { useAnalyticsExportHandlers } from "@/lib/analytics-export";
import { pharmacyService, type PharmacyAnalyticsSummary } from '@/lib/services';
import { toast } from 'sonner';
import { endOfMonth, startOfMonth } from 'date-fns';
import { toApiDateString, peekServerTodayMonthPrefix, peekServerTodayYear } from '@/lib/dates';
import { buildReportPeriodQuery, canFetchReportPeriod } from '@/lib/report-period-query';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

import { BarChart3, CheckCircle2, Clock, Hourglass, Package, Pill, Search, Timer, Users, RefreshCw, Warehouse } from 'lucide-react';

const CHART_COLORS = {
  primary: "#3b82f6",
  secondary: "#a855f7",
  success: "#10b981",
  warning: "#f59e0b",
  error: "#ef4444",
  info: "#06b6d4",
  muted: "#64748b",
};

const DISPENSED_ITEMS_PAGE_SIZE = 20;

const REPORT_SECTIONS = [
  { id: 'overview', label: 'Overview' },
  { id: 'waiting-time', label: 'Waiting time' },
  { id: 'hod-store', label: 'HOD store' },
  { id: 'trends', label: 'Trends & patients' },
  { id: 'medications', label: 'Medications' },
] as const;

interface DispensedItemRow {
  sn: number;
  medication: string;
  unit: string;
  quantity_dispensed: number;
}

function formatWaitMinutes(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(Number(value))) return '—';
  const minutes = Number(value);
  if (minutes < 60) return `${minutes.toFixed(1)} min`;
  if (minutes >= 2880) {
    const days = Math.floor(minutes / 1440);
    const hours = Math.round((minutes % 1440) / 60);
    return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  }
  const hours = Math.floor(minutes / 60);
  const remainder = Math.round(minutes % 60);
  return remainder > 0 ? `${hours}h ${remainder}m` : `${hours}h`;
}

function formatWaitPercent(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(Number(value))) return '—';
  return `${Number(value).toFixed(1)}%`;
}

function triggerCsvDownload(filename: string, content: string) {
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function pharmacyAnalyticsToCsv(
  d: PharmacyAnalyticsSummary,
  viewMode: AnalyticsViewMode,
  year: string,
  start: string,
  end: string
) {
  const esc = (s: string) => `"${String(s).replace(/"/g, '""')}"`;
  const lines: string[] = [];
  const periodLabel = viewMode === 'year' ? year : `${start}_to_${end}`;
  lines.push(['Pharmacy analytics', periodLabel].map(esc).join(','));
  lines.push(['Period start', d.period.start].map(esc).join(','));
  lines.push(['Period end', d.period.end].map(esc).join(','));
  lines.push('');
  lines.push(['Dispensing metric', 'Value'].map(esc).join(','));
  Object.entries(d.dispensing).forEach(([k, v]) => {
    if (k !== 'note') lines.push([k, String(v)].map(esc).join(','));
  });
  lines.push([esc('note'), esc(d.dispensing.note)].join(','));
  lines.push('');
  lines.push(['Prescribing metric', 'Value'].map(esc).join(','));
  lines.push(['new_prescriptions', String(d.prescribing.new_prescriptions)].map(esc).join(','));
  Object.entries(d.prescribing.by_status || {}).forEach(([k, v]) =>
    lines.push([`status_${k}`, String(v)].map(esc).join(','))
  );
  lines.push('');
  lines.push(['Day', 'Dispense events', 'Total qty', 'Prescriptions'].map(esc).join(','));
  (d.by_day || []).forEach((row) =>
    lines.push(
      [row.date || '', String(row.dispense_events), String(row.total_quantity), String(row.prescriptions)].map(esc).join(',')
    )
  );
  lines.push('');
  lines.push(['Medication', 'Total quantity', 'Events'].map(esc).join(','));
  (d.top_medications_by_quantity || []).forEach((m) =>
    lines.push([m.name, String(m.total_quantity), String(m.dispense_events)].map(esc).join(','))
  );
  if (d.by_day?.length) {
    lines.push('');
    lines.push(['Day', 'Dispense events', 'Total qty', 'Prescriptions'].map(esc).join(','));
    d.by_day.forEach((row) =>
      lines.push(
        [row.date, String(row.dispense_events), String(row.total_quantity), String(row.prescriptions)].map(esc).join(',')
      )
    );
  }
  if (d.by_week?.length) {
    lines.push('');
    lines.push(['Week', 'Dispense events', 'Total qty', 'Prescriptions'].map(esc).join(','));
    d.by_week.forEach((row) =>
      lines.push(
        [row.week, String(row.dispense_events), String(row.total_quantity), String(row.prescriptions)].map(esc).join(',')
      )
    );
  }
  if (d.by_month?.length) {
    lines.push('');
    lines.push(['Month', 'Dispense events', 'Total qty', 'Prescriptions'].map(esc).join(','));
    d.by_month.forEach((row) =>
      lines.push(
        [row.month, String(row.dispense_events), String(row.total_quantity), String(row.prescriptions)].map(esc).join(',')
      )
    );
  }
  if (d.by_bimonth?.length) {
    lines.push('');
    lines.push(['Bi-Month', 'Dispense events', 'Total qty', 'Prescriptions'].map(esc).join(','));
    d.by_bimonth.forEach((row) =>
      lines.push(
        [row.bimonth, String(row.dispense_events), String(row.total_quantity), String(row.prescriptions)].map(esc).join(',')
      )
    );
  }
  if (d.by_quarter?.length) {
    lines.push('');
    lines.push(['Quarter', 'Dispense events', 'Total qty', 'Prescriptions'].map(esc).join(','));
    d.by_quarter.forEach((row) =>
      lines.push(
        [row.quarter, String(row.dispense_events), String(row.total_quantity), String(row.prescriptions)].map(esc).join(',')
      )
    );
  }
  if (d.by_halfyear?.length) {
    lines.push('');
    lines.push(['Half-Year', 'Dispense events', 'Total qty', 'Prescriptions'].map(esc).join(','));
    d.by_halfyear.forEach((row) =>
      lines.push(
        [row.halfyear, String(row.dispense_events), String(row.total_quantity), String(row.prescriptions)].map(esc).join(',')
      )
    );
  }
  if (d.hod_store) {
    lines.push('');
    lines.push(['HOD Store metric', 'Value'].map(esc).join(','));
    lines.push(['issue_events', String(d.hod_store.issue_events)].map(esc).join(','));
    lines.push(['total_quantity_all_units', String(d.hod_store.total_quantity_all_units)].map(esc).join(','));
    lines.push([esc('note'), esc(d.hod_store.note)].join(','));
    lines.push('');
    lines.push(['Day', 'Issue events', 'Total qty'].map(esc).join(','));
    (d.hod_store.by_day || []).forEach((row) =>
      lines.push([row.date || '', String(row.issue_events), String(row.total_quantity)].map(esc).join(','))
    );
    lines.push('');
    lines.push(['Medication', 'Total quantity', 'Issue events'].map(esc).join(','));
    (d.hod_store.top_medications_by_quantity || []).forEach((m) =>
      lines.push([m.name, String(m.total_quantity), String(m.issue_events)].map(esc).join(','))
    );
  }
  return lines.join('\n');
}

export default function PharmacyAnalyticsPage() {
  const { ready, handleAuthError } = usePharmacyPageAuth();
  const [viewMode, setViewMode] = useState<AnalyticsViewMode>('year');
  const [year, setYear] = useState(() => new Date().getFullYear().toString());
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');

  const reportRange = useReportDateRange(viewMode, year, startDate, endDate);

  const { handleExportCsv, handleDownloadPdf } = useAnalyticsExportHandlers({
    apiPath: "/pharmacy/analytics/summary/",
    filenameBase: "pharmacy_analytics",
    viewMode,
    year,
    startDate,
    endDate,
    queryStyle: "start",
  });

  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<PharmacyAnalyticsSummary | null>(null);
  const [dispensedItems, setDispensedItems] = useState<DispensedItemRow[]>([]);
  const [dispensedItemsTotal, setDispensedItemsTotal] = useState(0);
  const [dispensedItemsTruncated, setDispensedItemsTruncated] = useState(false);
  const [dispensedSearch, setDispensedSearch] = useState('');
  const [dispensedSort, setDispensedSort] = useState<'quantity' | 'name'>('quantity');
  const [dispensedPage, setDispensedPage] = useState(1);
  const [medicationView, setMedicationView] = useState<'chart' | 'table'>('chart');

  const range = useMemo(
    () => reportRange,
    [reportRange]
  );

  const highlightThisMonth =
    viewMode === 'range' &&
    Boolean(startDate) &&
    startDate.includes(peekServerTodayMonthPrefix());
  const highlightThisYear = viewMode === 'year' && year === peekServerTodayYear();

  const fetchReport = useCallback(async () => {
    const params = buildReportPeriodQuery(viewMode, reportRange, 'start');
    if (!params) {
      if (viewMode === 'range') toast.error('Please select start and end dates');
      return;
    }
    setLoading(true);
    try {
      const res = await pharmacyService.getAnalyticsSummary(params);
      setData(res);

      const dispensedParams = buildReportPeriodQuery(viewMode, reportRange, 'start_date');
      const url = `/reports/dispensed-prescriptions/?${dispensedParams?.toString() ?? ''}`;

      const dispensedResponse = await apiFetch<{
        dispensed_items: DispensedItemRow[];
        dispensed_items_total?: number;
        dispensed_items_truncated?: boolean;
      }>(url);
      const items = dispensedResponse.dispensed_items || [];
      setDispensedItems(items);
      setDispensedItemsTotal(dispensedResponse.dispensed_items_total ?? items.length);
      setDispensedItemsTruncated(Boolean(dispensedResponse.dispensed_items_truncated));
      setDispensedSearch('');
      setDispensedPage(1);
    } catch (e: unknown) {
      if (handleAuthError(e)) return;
      console.error(e);
      toast.error(getReadableApiError(e));
      setData(null);
      setDispensedItems([]);
      setDispensedItemsTotal(0);
      setDispensedItemsTruncated(false);
    } finally {
      setLoading(false);
    }
  }, [reportRange, viewMode, handleAuthError]);

  useEffect(() => {
    if (!ready) return;
    if (canFetchReportPeriod(viewMode, reportRange)) {
      void fetchReport();
    }
  }, [reportRange, fetchReport, ready, viewMode]);

  const setThisMonth = () => {
    const n = new Date();
    setStartDate(toApiDateString(startOfMonth(n)));
    setEndDate(toApiDateString(endOfMonth(n)));
    setViewMode('range');
  };

  const setThisYear = () => {
    setYear(new Date().getFullYear().toString());
    setViewMode('year');
  };


  const dayTrend = useMemo(() => {
    if (!data?.by_day?.length) return [];
    return data.by_day.map((d) => ({
      date: d.date?.slice(5) ?? '',
      events: d.dispense_events,
      rx: d.prescriptions,
    }));
  }, [data]);

  const monthConsumption = useMemo(() => {
    if (!data?.by_month?.length) return [];
    return data.by_month.map((row) => ({
      month: row.month ?? '',
      qty: Number(row.total_quantity),
      events: row.dispense_events,
    }));
  }, [data]);

  const topByQty = useMemo(() => {
    if (!data?.top_medications_by_quantity?.length) return [];
    return data.top_medications_by_quantity.slice(0, 15).map((m) => ({
      label: m.name.length > 22 ? `${m.name.slice(0, 22)}…` : m.name,
      full: m.name,
      qty: Number(m.total_quantity),
      events: m.dispense_events,
    }));
  }, [data]);

  const topByEvents = useMemo(() => {
    if (!data?.top_medications_by_events?.length) return [];
    return data.top_medications_by_events.slice(0, 12).map((m) => ({
      name: m.name.length > 18 ? `${m.name.slice(0, 18)}…` : m.name,
      events: m.dispense_events,
    }));
  }, [data]);

  const patientCategoryRows = useMemo(() => {
    const categories = [
      ['employee', 'Employees'],
      ['retiree', 'Retirees'],
      ['dependent', 'Dependents'],
      ['nonnpa', 'Non-NPA'],
      ['other', 'Other'],
    ] as const;
    const categoryCounts = data?.patients_by_category || {};
    const totalPatients = data?.dispensing.unique_patients || 0;

    return categories.map(([key, label], index) => {
      const count = categoryCounts[key] || 0;
      return {
        sn: index + 1,
        label,
        count,
        percentage: totalPatients > 0 ? (count / totalPatients) * 100 : 0,
      };
    });
  }, [data]);

  const rxStatusBar = useMemo(() => {
    if (!data?.prescribing?.by_status) return [];
    return Object.entries(data.prescribing.by_status).map(([name, count]) => ({
      name: name.replace(/_/g, ' '),
      count,
    }));
  }, [data]);

  const hodDayTrend = useMemo(() => {
    if (!data?.hod_store?.by_day?.length) return [];
    return data.hod_store.by_day.map((d) => ({
      date: d.date?.slice(5) ?? '',
      events: d.issue_events,
      qty: Number(d.total_quantity),
    }));
  }, [data]);

  const hodTopByQty = useMemo(() => {
    if (!data?.hod_store?.top_medications_by_quantity?.length) return [];
    return data.hod_store.top_medications_by_quantity.slice(0, 12).map((m) => ({
      name: m.name.length > 18 ? `${m.name.slice(0, 18)}…` : m.name,
      qty: Number(m.total_quantity),
      events: m.issue_events,
    }));
  }, [data]);

  const periodBreakdown = useMemo(() => {
    if (!data) return [];
    let source: any[] = [];
    let key = '';
    let label = '';
    if (viewMode === 'daily' || viewMode === 'range') {
      source = data.by_day || [];
      key = 'date';
      label = 'Day';
    } else if (viewMode === 'weekly') {
      source = data.by_week || [];
      key = 'week';
      label = 'Week';
    } else if (viewMode === 'monthly' || viewMode === 'annually' || viewMode === 'year') {
      source = data.by_month || [];
      key = 'month';
      label = 'Month';
    } else if (viewMode === 'bimonthly') {
      source = data.by_bimonth || [];
      key = 'bimonth';
      label = 'Bi-Month';
    } else if (viewMode === 'quarterly') {
      source = data.by_quarter || [];
      key = 'quarter';
      label = 'Quarter';
    } else if (viewMode === 'half-yearly') {
      source = data.by_halfyear || [];
      key = 'halfyear';
      label = 'Half-Year';
    }
    return source.map((row) => ({
      period: row[key] ?? '',
      prescriptions: row.prescriptions,
      events: row.dispense_events,
      quantity: row.total_quantity,
    }));
  }, [data, viewMode]);

  const waitingByPharmacist = useMemo(() => {
    const rows = data?.waiting_time?.by_pharmacist ?? [];
    return rows
      .filter((row) => row.average_total_minutes != null)
      .slice(0, 12)
      .map((row) => ({
        name:
          row.pharmacist.length > 20
            ? `${row.pharmacist.slice(0, 20)}…`
            : row.pharmacist,
        full: row.pharmacist,
        avg: Number(row.average_total_minutes ?? 0),
        onTime: row.within_target_percentage,
        completed: row.completed,
      }));
  }, [data]);

  const waiting = data?.waiting_time;
  const waitingSummary = waiting?.summary;

  const matchingDispensedItems = useMemo(() => {
    const query = dispensedSearch.trim().toLowerCase();
    const matches = query
      ? dispensedItems.filter((item) =>
          `${item.medication} ${item.unit}`.toLowerCase().includes(query)
        )
      : dispensedItems;
    return [...matches].sort((a, b) => {
      if (dispensedSort === 'name') {
        return a.medication.localeCompare(b.medication, undefined, {
          sensitivity: 'base',
          numeric: true,
        });
      }
      return (
        b.quantity_dispensed - a.quantity_dispensed ||
        a.medication.localeCompare(b.medication, undefined, {
          sensitivity: 'base',
          numeric: true,
        })
      );
    });
  }, [dispensedItems, dispensedSearch, dispensedSort]);

  const dispensedPageCount = Math.max(
    1,
    Math.ceil(matchingDispensedItems.length / DISPENSED_ITEMS_PAGE_SIZE)
  );
  const currentDispensedPage = Math.min(dispensedPage, dispensedPageCount);
  const visibleDispensedItems = useMemo(
    () =>
      matchingDispensedItems.slice(
        (currentDispensedPage - 1) * DISPENSED_ITEMS_PAGE_SIZE,
        currentDispensedPage * DISPENSED_ITEMS_PAGE_SIZE
      ),
    [matchingDispensedItems, currentDispensedPage]
  );

  const maxDispensedQuantity = useMemo(
    () => Math.max(0, ...dispensedItems.map((item) => item.quantity_dispensed)),
    [dispensedItems]
  );

  const dispensedItemsLabel = dispensedItemsTruncated
    ? `Top ${dispensedItems.length.toLocaleString()} of ${dispensedItemsTotal.toLocaleString()} medication/unit combinations`
    : `${dispensedItemsTotal.toLocaleString()} medication/unit combinations`;

  return (
    <DashboardLayout>
      <AnalyticsReportLayout
        reportTitle="Pharmacy analytics"
        reportDescription="Dispensing activity, waiting times, HOD store issues, top brands, new prescriptions, and patient mix."
        ReportIcon={Pill}
        reportIconClassName="text-violet-600 dark:text-violet-400"
        loading={loading}
        onGenerate={fetchReport}
        exportCsvDisabled={!data}
        onExportCsv={handleExportCsv}
        onPrint={handleDownloadPdf}
        printDisabled={!data}
        viewMode={viewMode}
        onViewModeChange={setViewMode}
        year={year}
        onYearChange={setYear}
        startDate={startDate}
        onStartDateChange={setStartDate}
        endDate={endDate}
        onEndDateChange={setEndDate}
        onThisMonth={setThisMonth}
        onThisYear={setThisYear}
        highlightThisMonth={highlightThisMonth}
        highlightThisYear={highlightThisYear}
        contentClassName="max-w-7xl mx-auto"
      >
        {data && (
          <>
            {data.scope && (
              <p className="text-xs text-muted-foreground">
                Scope: <span className="font-medium text-foreground">{data.scope.label}</span>
              </p>
            )}
            <p className="text-xs text-muted-foreground">{data.dispensing.note}</p>

            <nav aria-label="Report sections" className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-medium text-muted-foreground">Jump to</span>
              {REPORT_SECTIONS.map((section) => (
                <a
                  key={section.id}
                  href={`#${section.id}`}
                  className="rounded-full border border-border bg-background px-3 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {section.label}
                </a>
              ))}
            </nav>

            <div id="overview" className="grid scroll-mt-24 gap-4 md:grid-cols-2 lg:grid-cols-4">
              <Card className="border-l-4 border-l-blue-500">
                <CardContent className="p-4">
                  <div className="flex items-center justify-between">
                    <div>
                      <p className="text-sm text-muted-foreground">Dispense Events</p>
                      <p className="text-2xl sm:text-3xl font-bold">{data.dispensing.dispense_events}</p>
                    </div>
                    <Package className="h-10 w-10 text-blue-500 opacity-50" />
                  </div>
                </CardContent>
              </Card>
              <Card className="border-l-4 border-l-green-500">
                <CardContent className="p-4">
                  <div className="flex items-center justify-between">
                    <div>
                      <p className="text-sm text-muted-foreground">Total Quantity</p>
                      <p className="text-2xl sm:text-3xl font-bold">{Math.round(data.dispensing.total_quantity_all_units)}</p>
                    </div>
                    <BarChart3 className="h-10 w-10 text-green-500 opacity-50" />
                  </div>
                </CardContent>
              </Card>
              <Card className="border-l-4 border-l-amber-500">
                <CardContent className="p-4">
                  <div className="flex items-center justify-between">
                    <div>
                      <p className="text-sm text-muted-foreground">Prescriptions with dispensing activity</p>
                      <p className="text-2xl sm:text-3xl font-bold">{data.dispensing.prescriptions_with_activity}</p>
                      <p className="mt-1 text-xs text-muted-foreground">Distinct orders with a dispense in period</p>
                    </div>
                    <Pill className="h-10 w-10 text-amber-500 opacity-50" />
                  </div>
                </CardContent>
              </Card>
              <Card className="border-l-4 border-l-cyan-500">
                <CardContent className="p-4">
                  <div className="flex items-center justify-between">
                    <div>
                      <p className="text-sm text-muted-foreground">Unique Patients</p>
                      <p className="text-2xl sm:text-3xl font-bold">{data.dispensing.unique_patients}</p>
                    </div>
                    <Users className="h-10 w-10 text-cyan-500 opacity-50" />
                  </div>
                </CardContent>
              </Card>
            </div>

            {waiting && waitingSummary && (
              <>
                <div id="waiting-time" className="flex scroll-mt-24 items-center gap-2 pt-2">
                  <Clock className="h-5 w-5 text-amber-600" />
                  <div>
                    <h2 className="text-lg font-semibold text-foreground">Waiting time</h2>
                    <p className="text-xs text-muted-foreground">
                      {waitingSummary.completed_prescriptions.toLocaleString()} completed orders ·{' '}
                      {waitingSummary.measured_total.toLocaleString()} with measured turnaround
                    </p>
                  </div>
                </div>
                <p className="text-xs text-muted-foreground">
                  {waiting.methodology.total_wait}.
                </p>

                <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
                  <Card className="border-l-4 border-l-amber-500">
                    <CardContent className="p-4">
                      <div className="flex items-center justify-between">
                        <div>
                          <p className="text-sm text-muted-foreground">Avg total wait</p>
                          <p className="text-2xl font-bold sm:text-3xl">
                            {formatWaitMinutes(waitingSummary.average_total_minutes)}
                          </p>
                          <p className="mt-1 text-xs text-muted-foreground">
                            Median {formatWaitMinutes(waitingSummary.median_total_minutes)} · 90th{' '}
                            {formatWaitMinutes(waitingSummary.p90_total_minutes)}
                          </p>
                        </div>
                        <Clock className="h-9 w-9 text-amber-500 opacity-50" />
                      </div>
                    </CardContent>
                  </Card>
                  <Card className="border-l-4 border-l-sky-500">
                    <CardContent className="p-4">
                      <div className="flex items-center justify-between">
                        <div>
                          <p className="text-sm text-muted-foreground">Avg queue wait</p>
                          <p className="text-2xl font-bold sm:text-3xl">
                            {formatWaitMinutes(waitingSummary.average_queue_minutes)}
                          </p>
                          <p className="mt-1 text-xs text-muted-foreground">
                            Before pharmacist starts · {waitingSummary.measured_queue} measured
                          </p>
                        </div>
                        <Timer className="h-9 w-9 text-sky-500 opacity-50" />
                      </div>
                    </CardContent>
                  </Card>
                  <Card className="border-l-4 border-l-cyan-500">
                    <CardContent className="p-4">
                      <div className="flex items-center justify-between">
                        <div>
                          <p className="text-sm text-muted-foreground">Avg dispensing time</p>
                          <p className="text-2xl font-bold sm:text-3xl">
                            {formatWaitMinutes(waitingSummary.average_dispensing_minutes)}
                          </p>
                          <p className="mt-1 text-xs text-muted-foreground">
                            Start to complete · {waitingSummary.measured_dispensing} measured
                          </p>
                        </div>
                        <Hourglass className="h-9 w-9 text-cyan-500 opacity-50" />
                      </div>
                    </CardContent>
                  </Card>
                  <Card className="border-l-4 border-l-emerald-500">
                    <CardContent className="p-4">
                      <div className="flex items-center justify-between">
                        <div>
                          <p className="text-sm text-muted-foreground">
                            Within {waiting.target_minutes} min
                          </p>
                          <p className="text-2xl font-bold sm:text-3xl">
                            {formatWaitPercent(waitingSummary.within_target_percentage)}
                          </p>
                          <p className="mt-1 text-xs text-muted-foreground">
                            {waitingSummary.within_target} of {waitingSummary.measured_total} orders
                          </p>
                        </div>
                        <CheckCircle2 className="h-9 w-9 text-emerald-500 opacity-50" />
                      </div>
                    </CardContent>
                  </Card>
                </div>

                <div className="grid gap-4 lg:grid-cols-2">
                  <Card className="border-l-4 border-l-orange-500">
                    <CardHeader className="pb-2">
                      <CardTitle className="text-base">Current queue</CardTitle>
                      <CardDescription>
                        Pending or dispensing orders prescribed in the last {waiting.current_queue.window_hours} hours
                      </CardDescription>
                    </CardHeader>
                    <CardContent>
                      <p className="text-2xl font-bold sm:text-3xl">
                        {waiting.current_queue.active_prescriptions.toLocaleString()}{' '}
                        <span className="text-sm font-normal text-muted-foreground">waiting now</span>
                      </p>
                      <p className="mt-1 text-xs text-muted-foreground">
                        Avg {formatWaitMinutes(waiting.current_queue.average_wait_minutes)} · Oldest{' '}
                        {formatWaitMinutes(waiting.current_queue.longest_wait_minutes)}
                      </p>
                      <p className="mt-1 text-xs text-muted-foreground">
                        {waiting.current_queue.by_status.pending ?? 0} pending ·{' '}
                        {waiting.current_queue.by_status.dispensing ?? 0} dispensing
                      </p>
                    </CardContent>
                  </Card>
                  <Card className="border-l-4 border-l-rose-500">
                    <CardHeader className="pb-2">
                      <CardTitle className="text-base">Open backlog</CardTitle>
                      <CardDescription>
                        Partially dispensed orders plus pending/dispensing older than{' '}
                        {waiting.backlog.window_hours} hours
                      </CardDescription>
                    </CardHeader>
                    <CardContent>
                      <p className="text-2xl font-bold sm:text-3xl">
                        {waiting.backlog.active_prescriptions.toLocaleString()}{' '}
                        <span className="text-sm font-normal text-muted-foreground">open orders</span>
                      </p>
                      <p className="mt-1 text-xs text-muted-foreground">
                        Avg {formatWaitMinutes(waiting.backlog.average_wait_minutes)} · Oldest{' '}
                        {formatWaitMinutes(waiting.backlog.longest_wait_minutes)}
                      </p>
                      <p className="mt-1 text-xs text-muted-foreground">
                        {waiting.backlog.over_30_days.toLocaleString()} older than 30 days ·{' '}
                        {(waiting.backlog.by_status.partially_dispensed ?? 0).toLocaleString()} partially dispensed
                      </p>
                    </CardContent>
                  </Card>
                </div>

                <Card>
                  <CardHeader>
                    <CardTitle className="text-base">Average total wait by pharmacist</CardTitle>
                    <CardDescription>
                      {waiting.by_pharmacist.length > 12
                        ? `Top 12 of ${waiting.by_pharmacist.length} pharmacists by completed orders`
                        : `All ${waiting.by_pharmacist.length} pharmacists`}{' '}
                      · counts in axis labels and tooltip
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="h-80">
                    {waitingByPharmacist.length === 0 ? (
                      <EmptyChart />
                    ) : (
                      <ResponsiveContainer width="100%" height="100%">
                        <BarChart data={waitingByPharmacist} layout="vertical" margin={{ left: 8, right: 24 }}>
                          <CartesianGrid strokeDasharray="3 3" />
                          <XAxis type="number" tick={{ fontSize: 11 }} />
                          <YAxis
                            type="category"
                            dataKey="name"
                            width={160}
                            tick={{ fontSize: 10 }}
                            tickFormatter={(value: string, index: number) => {
                              const completed = waitingByPharmacist[index]?.completed;
                              return completed != null ? `${value} (${completed})` : value;
                            }}
                          />
                          <Tooltip
                            formatter={(value: number) => [`${Number(value).toFixed(1)} min`, 'Average total wait']}
                            labelFormatter={(_, items) => {
                              const payload = (items?.[0] as {
                                payload?: { full?: string; completed?: number };
                              })?.payload;
                              return payload
                                ? `${payload.full ?? ''} · ${payload.completed ?? 0} completed`
                                : '';
                            }}
                          />
                          <Bar dataKey="avg" name="Average total wait" fill={CHART_COLORS.warning} radius={[0, 4, 4, 0]} />
                        </BarChart>
                      </ResponsiveContainer>
                    )}
                  </CardContent>
                </Card>
              </>
            )}

            {data.hod_store && (
              <>
                <div id="hod-store" className="flex scroll-mt-24 items-start gap-2 pt-2">
                  <Warehouse className="mt-0.5 h-5 w-5 text-violet-600" />
                  <div>
                    <h2 className="text-lg font-semibold text-foreground">HOD store</h2>
                    <p className="text-xs text-muted-foreground">{data.hod_store.note}</p>
                  </div>
                </div>
                <div className="grid gap-4 md:grid-cols-2">
                  <Card className="border-l-4 border-l-violet-500">
                    <CardContent className="p-4">
                      <div className="flex items-center justify-between">
                        <div>
                          <p className="text-sm text-muted-foreground">HOD Issue Events</p>
                          <p className="text-2xl sm:text-3xl font-bold">{data.hod_store.issue_events}</p>
                        </div>
                        <Warehouse className="h-10 w-10 text-violet-500 opacity-50" />
                      </div>
                    </CardContent>
                  </Card>
                  <Card className="border-l-4 border-l-fuchsia-500">
                    <CardContent className="p-4">
                      <div className="flex items-center justify-between">
                        <div>
                          <p className="text-sm text-muted-foreground">HOD Total Quantity</p>
                          <p className="text-2xl sm:text-3xl font-bold">
                            {Math.round(data.hod_store.total_quantity_all_units)}
                          </p>
                        </div>
                        <BarChart3 className="h-10 w-10 text-fuchsia-500 opacity-50" />
                      </div>
                    </CardContent>
                  </Card>
                </div>

                <div className="grid lg:grid-cols-2 gap-6">
                  <Card>
                    <CardHeader>
                      <CardTitle className="text-base">HOD issues by day</CardTitle>
                      <CardDescription>Discretionary HOD store issues per day</CardDescription>
                    </CardHeader>
                    <CardContent className="h-72">
                      {hodDayTrend.length === 0 ? (
                        <EmptyChart />
                      ) : (
                        <ResponsiveContainer width="100%" height="100%">
                          <LineChart data={hodDayTrend}>
                            <CartesianGrid strokeDasharray="3 3" />
                            <XAxis dataKey="date" tick={{ fontSize: 11 }} />
                            <YAxis tick={{ fontSize: 11 }} />
                            <Tooltip />
                            <Legend />
                            <Line type="monotone" dataKey="events" name="Issue events" stroke={CHART_COLORS.secondary} strokeWidth={2} dot={{ r: 3 }} />
                            <Line type="monotone" dataKey="qty" name="Total qty" stroke={CHART_COLORS.warning} strokeWidth={2} dot={{ r: 3 }} />
                          </LineChart>
                        </ResponsiveContainer>
                      )}
                    </CardContent>
                  </Card>

                  <Card>
                    <CardHeader>
                      <CardTitle className="text-base">Top HOD issues by quantity</CardTitle>
                      <CardDescription>Medications issued from HOD store (not Rx dispensing)</CardDescription>
                    </CardHeader>
                    <CardContent className="h-72">
                      {hodTopByQty.length === 0 ? (
                        <EmptyChart />
                      ) : (
                        <ResponsiveContainer width="100%" height="100%">
                          <BarChart data={hodTopByQty} layout="vertical" margin={{ left: 8 }}>
                            <CartesianGrid strokeDasharray="3 3" />
                            <XAxis type="number" tick={{ fontSize: 11 }} />
                            <YAxis type="category" dataKey="name" width={110} tick={{ fontSize: 9 }} />
                            <Tooltip />
                            <Bar dataKey="qty" name="Total quantity" fill={CHART_COLORS.secondary} radius={[0, 4, 4, 0]} />
                          </BarChart>
                        </ResponsiveContainer>
                      )}
                    </CardContent>
                  </Card>
                </div>
              </>
            )}

             <div id="trends" className="grid scroll-mt-24 lg:grid-cols-2 gap-6">
              <Card>
                <CardHeader>
                  <CardTitle className="text-base">Prescriptions Dispensed by Period</CardTitle>
                  <CardDescription>Number of prescriptions dispensed in the selected period breakdown</CardDescription>
                </CardHeader>
                <CardContent className="h-72">
                  {periodBreakdown.length === 0 ? (
                    <EmptyChart />
                  ) : (
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={periodBreakdown}>
                        <CartesianGrid strokeDasharray="3 3" />
                        <XAxis dataKey="period" tick={{ fontSize: 10 }} />
                        <YAxis tick={{ fontSize: 11 }} />
                        <Tooltip />
                        <Bar dataKey="prescriptions" name="Prescriptions" fill={CHART_COLORS.primary} radius={[4, 4, 0, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  )}
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle className="text-base">Dispensing by day</CardTitle>
                  <CardDescription>Dispense lines and distinct prescriptions per day</CardDescription>
                </CardHeader>
                 <CardContent className="h-72">
                  {dayTrend.length === 0 ? (
                    <EmptyChart />
                  ) : (
                    <ResponsiveContainer width="100%" height="100%">
                      <LineChart data={dayTrend}>
                        <CartesianGrid strokeDasharray="3 3" />
                        <XAxis dataKey="date" tick={{ fontSize: 11 }} />
                        <YAxis tick={{ fontSize: 11 }} />
                        <Tooltip />
                        <Legend />
                         <Line type="monotone" dataKey="events" name="Dispense events" stroke={CHART_COLORS.primary} strokeWidth={2} dot={false} />
                         <Line type="monotone" dataKey="rx" name="Prescriptions" stroke={CHART_COLORS.secondary} strokeWidth={2} dot={false} />
                      </LineChart>
                    </ResponsiveContainer>
                  )}
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle className="text-base">Drug consumption by month</CardTitle>
                  <CardDescription>Total dispensed quantity per calendar month (mixed units — see note above)</CardDescription>
                </CardHeader>
                 <CardContent className="h-72">
                  {monthConsumption.length === 0 ? (
                    <EmptyChart />
                  ) : (
                    <ResponsiveContainer width="100%" height="100%">
                      <ComposedChart data={monthConsumption}>
                        <CartesianGrid strokeDasharray="3 3" />
                        <XAxis dataKey="month" tick={{ fontSize: 10 }} />
                        <YAxis yAxisId="qty" tick={{ fontSize: 11 }} />
                        <YAxis yAxisId="events" orientation="right" tick={{ fontSize: 11 }} />
                        <Tooltip />
                        <Legend />
                         <Bar yAxisId="qty" dataKey="qty" name="Total quantity" fill={CHART_COLORS.success} radius={[4, 4, 0, 0]} />
                         <Line
                           yAxisId="events"
                           type="monotone"
                           dataKey="events"
                           name="Dispense events"
                           stroke={CHART_COLORS.primary}
                           strokeWidth={2}
                           dot={{ r: 3 }}
                         />
                      </ComposedChart>
                    </ResponsiveContainer>
                  )}
                </CardContent>
              </Card>



              <Card>
                <CardHeader>
                  <CardTitle className="text-base">Patient Attendance by Category</CardTitle>
                  <CardDescription>Unique patients with dispenses by patient category in the selected period</CardDescription>
                </CardHeader>
                <CardContent>
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead className="w-14">S/N</TableHead>
                        <TableHead>Category</TableHead>
                        <TableHead className="text-right">Patients</TableHead>
                        <TableHead className="text-right">%</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {patientCategoryRows.map((row) => (
                        <TableRow key={row.label}>
                          <TableCell className="py-2">{row.sn}</TableCell>
                          <TableCell className="py-2 font-medium">{row.label}</TableCell>
                          <TableCell className="py-2 text-right">{row.count}</TableCell>
                          <TableCell className="py-2 text-right">{row.percentage.toFixed(1)}%</TableCell>
                        </TableRow>
                      ))}
                      <TableRow className="font-semibold">
                        <TableCell className="py-2" colSpan={2}>TOTAL</TableCell>
                        <TableCell className="py-2 text-right">{data.dispensing.unique_patients}</TableCell>
                        <TableCell className="py-2 text-right">100.0%</TableCell>
                      </TableRow>
                    </TableBody>
                  </Table>
                </CardContent>
              </Card>
            </div>

            <div className="grid lg:grid-cols-2 gap-6">
              <Card>
                <CardHeader>
                  <CardTitle className="text-base">New prescriptions by status</CardTitle>
                  <CardDescription>Written in period (not cancelled)</CardDescription>
                </CardHeader>
                <CardContent className="h-[260px]">
                  {rxStatusBar.length === 0 ? (
                    <EmptyChart />
                  ) : (
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={rxStatusBar}>
                        <CartesianGrid strokeDasharray="3 3" />
                        <XAxis dataKey="name" tick={{ fontSize: 10 }} interval={0} angle={-15} textAnchor="end" height={65} />
                        <YAxis tick={{ fontSize: 11 }} />
                        <Tooltip />
                        <Bar dataKey="count" fill="#8b5cf6" radius={[4, 4, 0, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  )}
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle className="text-base">Top brands by dispense frequency</CardTitle>
                  <CardDescription>Number of dispense lines per medication</CardDescription>
                </CardHeader>
                <CardContent className="h-[260px]">
                  {topByEvents.length === 0 ? (
                    <EmptyChart />
                  ) : (
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={topByEvents} layout="vertical" margin={{ left: 8 }}>
                        <CartesianGrid strokeDasharray="3 3" />
                        <XAxis type="number" tick={{ fontSize: 11 }} />
                        <YAxis type="category" dataKey="name" width={110} tick={{ fontSize: 9 }} />
                        <Tooltip />
                        <Bar dataKey="events" fill="#a78bfa" radius={[0, 4, 4, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  )}
                </CardContent>
              </Card>
            </div>

            <Card id="medications" className="scroll-mt-24">
              <CardHeader>
                <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
                  <div>
                    <CardTitle className="flex items-center gap-2">
                      <Pill className="h-5 w-5" />
                      Medication dispensing
                    </CardTitle>
                    <CardDescription>
                      {medicationView === 'chart'
                        ? 'Top 15 brands by total quantity dispensed. Quantities are raw units; compare within the same unit.'
                        : `${dispensedItemsLabel}${dispensedSort === 'quantity' ? ', ranked by quantity. ' : ', sorted by name. '}Quantities are raw units; compare within the same unit.`}
                    </CardDescription>
                  </div>
                  <div
                    className="flex w-fit items-center gap-1 rounded-md border border-border p-1"
                    role="group"
                    aria-label="Medication dispensing view"
                  >
                    <Button
                      type="button"
                      size="sm"
                      variant={medicationView === 'chart' ? 'secondary' : 'ghost'}
                      className="h-7 px-2 text-xs"
                      aria-pressed={medicationView === 'chart'}
                      onClick={() => setMedicationView('chart')}
                    >
                      Chart
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant={medicationView === 'table' ? 'secondary' : 'ghost'}
                      className="h-7 px-2 text-xs"
                      aria-pressed={medicationView === 'table'}
                      onClick={() => setMedicationView('table')}
                    >
                      Table
                    </Button>
                  </div>
                </div>
              </CardHeader>
              <CardContent>
                {medicationView === 'chart' ? (
                  <div className="h-[400px]">
                    {topByQty.length === 0 ? (
                      <EmptyChart />
                    ) : (
                      <ResponsiveContainer width="100%" height="100%">
                        <BarChart data={topByQty} layout="vertical" margin={{ left: 8, right: 24 }}>
                          <CartesianGrid strokeDasharray="3 3" className="stroke-muted" />
                          <XAxis type="number" tick={{ fontSize: 11 }} />
                          <YAxis type="category" dataKey="label" width={110} tick={{ fontSize: 9 }} />
                          <Tooltip
                            formatter={(v: number, name: string) => [v, name === 'qty' ? 'Total quantity' : name]}
                            labelFormatter={(_, items) =>
                              String((items?.[0] as { payload?: { full?: string } })?.payload?.full ?? '')
                            }
                          />
                          <Bar dataKey="qty" name="qty" fill="#5b21b6" radius={[0, 4, 4, 0]} />
                        </BarChart>
                      </ResponsiveContainer>
                    )}
                  </div>
                ) : (
                  <>
                    {loading ? (
                  <div className="py-10 text-center">
                    <RefreshCw className="mx-auto mb-4 h-8 w-8 animate-spin text-muted-foreground" />
                    <p className="text-muted-foreground">Loading dispensed items...</p>
                  </div>
                ) : dispensedItems.length === 0 ? (
                  <div className="py-10 text-center">
                    <Pill className="mx-auto mb-4 h-12 w-12 text-muted-foreground" />
                    <p className="text-muted-foreground">No dispensed items found for this period</p>
                  </div>
                ) : (
                  <>
                    <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                      <div className="relative w-full sm:max-w-xs">
                        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                        <Input
                          type="search"
                          value={dispensedSearch}
                          onChange={(event) => {
                            setDispensedSearch(event.target.value);
                            setDispensedPage(1);
                          }}
                          placeholder="Search medication or unit"
                          aria-label="Search dispensed items"
                          className="pl-9"
                        />
                      </div>
                      <div
                        className="flex w-fit items-center gap-1 rounded-md border border-border p-1"
                        role="group"
                        aria-label="Sort dispensed items"
                      >
                        <Button
                          type="button"
                          size="sm"
                          variant={dispensedSort === 'quantity' ? 'secondary' : 'ghost'}
                          className="h-7 px-2 text-xs"
                          aria-pressed={dispensedSort === 'quantity'}
                          onClick={() => {
                            setDispensedSort('quantity');
                            setDispensedPage(1);
                          }}
                        >
                          Quantity
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant={dispensedSort === 'name' ? 'secondary' : 'ghost'}
                          className="h-7 px-2 text-xs"
                          aria-pressed={dispensedSort === 'name'}
                          onClick={() => {
                            setDispensedSort('name');
                            setDispensedPage(1);
                          }}
                        >
                          Name
                        </Button>
                      </div>
                    </div>

                    {matchingDispensedItems.length === 0 ? (
                      <div className="rounded-lg border border-dashed border-border px-4 py-10 text-center">
                        <Search className="mx-auto mb-3 h-8 w-8 text-muted-foreground" />
                        <p className="font-medium text-foreground">No matches for “{dispensedSearch.trim()}”</p>
                        <p className="mt-1 text-xs text-muted-foreground">
                          Try a medication name or unit such as tablet or ml.
                        </p>
                        <Button
                          type="button"
                          variant="link"
                          size="sm"
                          className="mt-2"
                          onClick={() => {
                            setDispensedSearch('');
                            setDispensedPage(1);
                          }}
                        >
                          Clear search
                        </Button>
                      </div>
                    ) : (
                      <>
                        <Table>
                          <TableHeader>
                            <TableRow>
                              <TableHead className="w-12">#</TableHead>
                              <TableHead>Medication</TableHead>
                              <TableHead className="w-32 text-right">Quantity</TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {visibleDispensedItems.map((item, index) => {
                              const rank =
                                (currentDispensedPage - 1) * DISPENSED_ITEMS_PAGE_SIZE + index + 1;
                              const barWidth =
                                maxDispensedQuantity > 0
                                  ? Math.max(2, (item.quantity_dispensed / maxDispensedQuantity) * 100)
                                  : 0;
                              return (
                                <TableRow key={`${item.medication}-${item.unit}-${item.sn}`}>
                                  <TableCell className="text-sm tabular-nums text-muted-foreground">
                                    {rank}
                                  </TableCell>
                                  <TableCell>
                                    <div className="flex flex-wrap items-center gap-2">
                                      <span className="font-medium text-foreground">{item.medication}</span>
                                      <span className="rounded-full border border-border bg-muted/50 px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                                        {item.unit || 'unit n/a'}
                                      </span>
                                    </div>
                                    <div
                                      className="mt-2 h-1.5 max-w-[260px] overflow-hidden rounded-full bg-muted"
                                      aria-hidden="true"
                                    >
                                      <div
                                        className="h-full rounded-full bg-violet-500"
                                        style={{ width: `${barWidth}%` }}
                                      />
                                    </div>
                                  </TableCell>
                                  <TableCell className="text-right font-semibold tabular-nums text-foreground">
                                    {item.quantity_dispensed.toLocaleString()}
                                  </TableCell>
                                </TableRow>
                              );
                            })}
                          </TableBody>
                        </Table>

                        <div className="mt-4 flex flex-col gap-3 border-t border-border pt-3 sm:flex-row sm:items-center sm:justify-between">
                          <p className="text-xs text-muted-foreground">
                            Showing{' '}
                            {(currentDispensedPage - 1) * DISPENSED_ITEMS_PAGE_SIZE + 1}–
                            {Math.min(
                              currentDispensedPage * DISPENSED_ITEMS_PAGE_SIZE,
                              matchingDispensedItems.length
                            ).toLocaleString()}{' '}
                            of {matchingDispensedItems.length.toLocaleString()} matching{' '}
                            {matchingDispensedItems.length === 1 ? 'item' : 'items'}
                            {dispensedItemsTruncated
                              ? ` · source covers top ${dispensedItems.length.toLocaleString()} of ${dispensedItemsTotal.toLocaleString()}`
                              : ''}
                          </p>
                          {dispensedPageCount > 1 && (
                            <nav
                              aria-label="Dispensed items pagination"
                              className="flex items-center gap-2"
                            >
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                disabled={currentDispensedPage === 1}
                                onClick={() => setDispensedPage(currentDispensedPage - 1)}
                              >
                                Previous
                              </Button>
                              <span
                                aria-live="polite"
                                className="min-w-[92px] text-center text-xs text-muted-foreground"
                              >
                                Page {currentDispensedPage} of {dispensedPageCount}
                              </span>
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                disabled={currentDispensedPage === dispensedPageCount}
                                onClick={() => setDispensedPage(currentDispensedPage + 1)}
                              >
                                Next
                              </Button>
                            </nav>
                          )}
                        </div>
                      </>
                    )}
                  </>
                )}
                  </>
                )}
              </CardContent>
            </Card>
          </>
        )}
      </AnalyticsReportLayout>
    </DashboardLayout>
  );
}



function EmptyChart() {
  return <p className="text-sm text-muted-foreground h-full flex items-center justify-center">No data in this period</p>;
}
