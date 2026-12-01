"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { DashboardLayout } from "@/components/shared/DashboardLayout";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { ReportDateFilterFields } from "@/components/reports/ReportDateFilterFields";
import { ReportExportButtons } from "@/components/reports/ReportExportButtons";
import { useMedicalRecordsPageAuth } from "@/hooks/use-medical-records-page-auth";
import { useMrReportPeriod } from "@/hooks/use-mr-report-period";
import { apiFetch } from "@/lib/api-client";
import type { PharmacyWaitingTimeReport } from "@/lib/services";
import { toast } from "sonner";
import {
  ArrowLeft,
  CheckCircle2,
  Clock,
  Hourglass,
  Pill,
  RefreshCw,
  Timer,
} from "lucide-react";

function groupByForViewMode(viewMode: string): "day" | "week" | "month" {
  if (viewMode === "daily") return "day";
  if (viewMode === "weekly") return "week";
  return "month";
}

function formatMinutes(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(Number(value))) return "—";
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

function formatPercent(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(Number(value))) return "—";
  return `${Number(value).toFixed(1)}%`;
}

export default function PharmacyWaitingTimeReportPage() {
  const { ready, handleAuthError } = useMedicalRecordsPageAuth();
  const {
    year,
    setYear,
    startDate,
    setStartDate,
    endDate,
    setEndDate,
    viewMode,
    setViewMode,
    periodLabel,
    canFetch,
    buildQuery,
    filenameSuffix,
    years,
  } = useMrReportPeriod("all");

  const groupBy = useMemo(() => groupByForViewMode(viewMode), [viewMode]);
  const [report, setReport] = useState<PharmacyWaitingTimeReport | null>(null);
  const [isLoading, setIsLoading] = useState(false);

  const fetchReport = async () => {
    const params = buildQuery({ group_by: groupBy });
    if (!params) {
      toast.error("Please select a valid date range");
      return;
    }

    setIsLoading(true);
    try {
      const response = await apiFetch<PharmacyWaitingTimeReport>(
        `/reports/pharmacy-waiting-time/?${params.toString()}`
      );
      setReport(response);
    } catch (error: unknown) {
      console.error("Error fetching pharmacy waiting-time report:", error);
      if (handleAuthError(error)) return;
      toast.error(
        error instanceof Error
          ? error.message
          : "Failed to load pharmacy waiting-time report"
      );
      setReport(null);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    if (!ready) return;
    if (canFetch) void fetchReport();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, year, startDate, endDate, viewMode, canFetch]);

  const summary = report?.summary;
  const queue = report?.current_queue;
  const backlog = report?.backlog;

  return (
    <DashboardLayout>
      <div className="container mx-auto p-4 sm:p-6 space-y-4 sm:space-y-6">
        <div className="mb-2 print:hidden">
          <Button variant="ghost" size="sm" className="-ml-2 gap-2 px-2" asChild>
            <Link href="/medical-records/reports">
              <ArrowLeft className="h-4 w-4" />
              Back to reports
            </Link>
          </Button>
        </div>

        <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
          <div>
            <h1 className="flex items-center gap-3 text-2xl font-bold text-foreground sm:text-3xl">
              <Clock className="h-8 w-8 text-amber-500" />
              Pharmacy Waiting Time
            </h1>
            <p className="mt-1 text-muted-foreground">
              Prescription turnaround and dispensing KPIs — {periodLabel}
            </p>
          </div>
          <div className="flex items-center gap-2 print:hidden">
            <ReportExportButtons
              apiPath="/reports/pharmacy-waiting-time/"
              buildQuery={() => buildQuery({ group_by: groupBy })}
              filenameBase={`pharmacy_waiting_time_${filenameSuffix}`}
              disabled={!report}
            />
          </div>
        </div>

        <Card className="print:hidden">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Timer className="h-5 w-5" />
              Filters
            </CardTitle>
            <CardDescription>
              Waiting times are measured from the recorded prescription timestamps.
            </CardDescription>
          </CardHeader>
          <CardContent className="p-4">
            <div className="grid grid-cols-1 gap-4 md:grid-cols-4">
              <ReportDateFilterFields
                viewMode={viewMode}
                onViewModeChange={setViewMode}
                year={year}
                onYearChange={setYear}
                startDate={startDate}
                onStartDateChange={setStartDate}
                endDate={endDate}
                onEndDateChange={setEndDate}
                yearOptions={years}
              />
              <div className="flex items-end">
                <Button
                  onClick={fetchReport}
                  className="w-full"
                  disabled={isLoading}
                >
                  <RefreshCw
                    className={`mr-2 h-4 w-4 ${isLoading ? "animate-spin" : ""}`}
                  />
                  {isLoading ? "Loading..." : "Generate Report"}
                </Button>
              </div>
            </div>
          </CardContent>
        </Card>

        {isLoading && !report ? (
          <Card>
            <CardContent className="flex items-center justify-center py-16">
              <RefreshCw className="mr-3 h-8 w-8 animate-spin text-muted-foreground" />
              <span className="text-muted-foreground">Loading waiting-time KPIs...</span>
            </CardContent>
          </Card>
        ) : !report || !summary ? (
          <Card>
            <CardContent className="py-16 text-center">
              <Clock className="mx-auto mb-4 h-12 w-12 text-muted-foreground" />
              <p className="text-lg font-medium">No waiting-time data</p>
              <p className="mt-1 text-sm text-muted-foreground">
                No fully dispensed prescriptions were found for {periodLabel}.
              </p>
            </CardContent>
          </Card>
        ) : (
          <>
            <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-5">
              <Card className="border-l-4 border-l-purple-500">
                <CardContent className="p-4">
                  <p className="text-sm text-muted-foreground">Completed</p>
                  <p className="text-2xl font-bold sm:text-3xl">
                    {summary.completed_prescriptions.toLocaleString()}
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {summary.measured_total.toLocaleString()} with measured turnaround
                  </p>
                </CardContent>
              </Card>
              <Card className="border-l-4 border-l-amber-500">
                <CardContent className="p-4">
                  <p className="text-sm text-muted-foreground">Average total wait</p>
                  <p className="text-2xl font-bold sm:text-3xl">
                    {formatMinutes(summary.average_total_minutes)}
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    Median {formatMinutes(summary.median_total_minutes)} · 90th{" "}
                    {formatMinutes(summary.p90_total_minutes)}
                  </p>
                </CardContent>
              </Card>
              <Card className="border-l-4 border-l-sky-500">
                <CardContent className="p-4">
                  <p className="text-sm text-muted-foreground">Average queue wait</p>
                  <p className="text-2xl font-bold sm:text-3xl">
                    {formatMinutes(summary.average_queue_minutes)}
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {summary.measured_queue.toLocaleString()} orders with a recorded start
                  </p>
                </CardContent>
              </Card>
              <Card className="border-l-4 border-l-cyan-500">
                <CardContent className="p-4">
                  <p className="text-sm text-muted-foreground">Average dispensing time</p>
                  <p className="text-2xl font-bold sm:text-3xl">
                    {formatMinutes(summary.average_dispensing_minutes)}
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    From pharmacist start to completion
                  </p>
                </CardContent>
              </Card>
              <Card className="border-l-4 border-l-emerald-500">
                <CardContent className="p-4">
                  <p className="text-sm text-muted-foreground">
                    Within {report.target_minutes} min
                  </p>
                  <p className="text-2xl font-bold sm:text-3xl">
                    {formatPercent(summary.within_target_percentage)}
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {summary.within_target.toLocaleString()} of{" "}
                    {summary.measured_total.toLocaleString()} measured orders
                  </p>
                </CardContent>
              </Card>
            </div>

            <div className="grid gap-4 lg:grid-cols-2">
              <Card className="border-l-4 border-l-amber-500 bg-amber-500/5">
                <CardContent className="flex flex-col gap-2 p-4 sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex items-center gap-3">
                    <Hourglass className="h-6 w-6 text-amber-600" />
                    <div>
                      <p className="font-medium text-foreground">
                        Current pharmacy queue · last {queue?.window_hours ?? 24}h
                      </p>
                      <p className="text-xs text-muted-foreground">
                        Pending or dispensing orders prescribed in the recent window.
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
                    <span>
                      <strong>{queue?.active_prescriptions ?? 0}</strong> waiting now
                    </span>
                    <span>
                      Avg <strong>{formatMinutes(queue?.average_wait_minutes)}</strong>
                    </span>
                    <span>
                      Oldest <strong>{formatMinutes(queue?.longest_wait_minutes)}</strong>
                    </span>
                  </div>
                </CardContent>
              </Card>

              <Card className="border-l-4 border-l-rose-500 bg-rose-500/5">
                <CardContent className="flex flex-col gap-2 p-4 sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex items-center gap-3">
                    <Clock className="h-6 w-6 text-rose-600" />
                    <div>
                      <p className="font-medium text-foreground">Open backlog</p>
                      <p className="text-xs text-muted-foreground">
                        Partially dispensed orders plus pending/dispensing older than{' '}
                        {backlog?.window_hours ?? 24}h.
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
                    <span>
                      <strong>{backlog?.active_prescriptions ?? 0}</strong> open orders
                    </span>
                    <span>
                      Avg <strong>{formatMinutes(backlog?.average_wait_minutes)}</strong>
                    </span>
                    <span>
                      <strong>{backlog?.over_30_days ?? 0}</strong> over 30 days
                    </span>
                  </div>
                </CardContent>
              </Card>
            </div>

            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Clock className="h-5 w-5" />
                  {report.group_by_label} waiting-time breakdown
                </CardTitle>
                <CardDescription>
                  Orders completed in each period, measured from prescription received to
                  fully dispensed.
                </CardDescription>
              </CardHeader>
              <CardContent>
                {report.data.length === 0 ? (
                  <p className="py-10 text-center text-sm text-muted-foreground">
                    No completed prescriptions in this period.
                  </p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full">
                      <thead>
                        <tr className="border-b border-border">
                          <th className="p-3 text-left text-sm font-medium text-muted-foreground">Period</th>
                          <th className="p-3 text-right text-sm font-medium text-muted-foreground">Completed</th>
                          <th className="p-3 text-right text-sm font-medium text-muted-foreground">Avg total</th>
                          <th className="p-3 text-right text-sm font-medium text-muted-foreground">Median</th>
                          <th className="p-3 text-right text-sm font-medium text-muted-foreground">90th</th>
                          <th className="p-3 text-right text-sm font-medium text-muted-foreground">Avg queue</th>
                          <th className="p-3 text-right text-sm font-medium text-muted-foreground">Avg dispensing</th>
                          <th className="p-3 text-right text-sm font-medium text-muted-foreground">On time</th>
                        </tr>
                      </thead>
                      <tbody>
                        {report.data.map((row) => (
                          <tr key={row.sn} className="border-b border-border hover:bg-muted/30">
                            <td className="p-3 font-medium text-foreground">{row.period_label}</td>
                            <td className="p-3 text-right">{row.completed.toLocaleString()}</td>
                            <td className="p-3 text-right">{formatMinutes(row.average_total_minutes)}</td>
                            <td className="p-3 text-right">{formatMinutes(row.median_total_minutes)}</td>
                            <td className="p-3 text-right">{formatMinutes(row.p90_total_minutes)}</td>
                            <td className="p-3 text-right">{formatMinutes(row.average_queue_minutes)}</td>
                            <td className="p-3 text-right">{formatMinutes(row.average_dispensing_minutes)}</td>
                            <td className="p-3 text-right">{formatPercent(row.within_target_percentage)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Pill className="h-5 w-5" />
                  Pharmacist time KPIs
                </CardTitle>
                <CardDescription>
                  Completed orders attributed to the pharmacist who recorded the last
                  dispense line.
                </CardDescription>
              </CardHeader>
              <CardContent>
                {report.by_pharmacist.length === 0 ? (
                  <p className="py-10 text-center text-sm text-muted-foreground">
                    No completed prescriptions to attribute in this period.
                  </p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full">
                      <thead>
                        <tr className="border-b border-border">
                          <th className="p-3 text-left text-sm font-medium text-muted-foreground">Pharmacist</th>
                          <th className="p-3 text-right text-sm font-medium text-muted-foreground">Completed</th>
                          <th className="p-3 text-right text-sm font-medium text-muted-foreground">Avg total</th>
                          <th className="p-3 text-right text-sm font-medium text-muted-foreground">Median</th>
                          <th className="p-3 text-right text-sm font-medium text-muted-foreground">90th</th>
                          <th className="p-3 text-right text-sm font-medium text-muted-foreground">Avg queue</th>
                          <th className="p-3 text-right text-sm font-medium text-muted-foreground">Avg dispensing</th>
                          <th className="p-3 text-right text-sm font-medium text-muted-foreground">On time</th>
                        </tr>
                      </thead>
                      <tbody>
                        {report.by_pharmacist.map((row) => (
                          <tr
                            key={`${row.pharmacist_id ?? "none"}-${row.pharmacist}`}
                            className="border-b border-border hover:bg-muted/30"
                          >
                            <td className="p-3 font-medium text-foreground">{row.pharmacist}</td>
                            <td className="p-3 text-right">{row.completed.toLocaleString()}</td>
                            <td className="p-3 text-right">{formatMinutes(row.average_total_minutes)}</td>
                            <td className="p-3 text-right">{formatMinutes(row.median_total_minutes)}</td>
                            <td className="p-3 text-right">{formatMinutes(row.p90_total_minutes)}</td>
                            <td className="p-3 text-right">{formatMinutes(row.average_queue_minutes)}</td>
                            <td className="p-3 text-right">{formatMinutes(row.average_dispensing_minutes)}</td>
                            <td className="p-3 text-right">{formatPercent(row.within_target_percentage)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <CheckCircle2 className="h-5 w-5" />
                  How these times are measured
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-2 text-sm text-muted-foreground">
                <p>
                  <strong className="text-foreground">Total wait:</strong>{" "}
                  {report.methodology.total_wait}.
                </p>
                <p>
                  <strong className="text-foreground">Queue wait:</strong>{" "}
                  {report.methodology.queue_wait}.
                </p>
                <p>
                  <strong className="text-foreground">Dispensing time:</strong>{" "}
                  {report.methodology.dispensing_time}.
                </p>
                <p>{report.methodology.legacy_note}</p>
                <p>{report.methodology.current_queue_note}</p>
                <p>{report.methodology.backlog_note}</p>
                <p>{report.methodology.dispensing_start_note}</p>
                <p>{report.methodology.attribution}</p>
              </CardContent>
            </Card>
          </>
        )}
      </div>
    </DashboardLayout>
  );
}
