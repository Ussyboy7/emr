"use client";

import React, { useState, useEffect, useMemo } from "react";
import { DashboardLayout } from "@/components/shared/DashboardLayout";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { ReportDateFilterFields } from "@/components/reports/ReportDateFilterFields";
import {
  RefreshCw,
  ArrowLeft,
  UserPlus,
  Calendar,
  TrendingUp,
  Users,
  } from "lucide-react";
  import { toast } from "sonner";
  import { apiFetch } from "@/lib/api-client";
  import { ReportExportButtons } from "@/components/reports/ReportExportButtons";
  import Link from "next/link";
import { useMrReportPeriod, useMrReportAutoFetch } from "@/hooks/use-mr-report-period";
import { useMedicalRecordsPageAuth } from "@/hooks/use-medical-records-page-auth";

interface DailyRow {
  date: string;
  category: string;
  count: number;
  first_time?: number;
  backfilled?: number;
}

interface NewRegs {
  total: number;
  by_category: Record<string, number>;
  first_time_patients?: number;
  backfilled_patients?: number;
  paper_record_patients?: number;
  by_category_first_time?: Record<string, number>;
  by_category_backfilled?: Record<string, number>;
  daily_data: DailyRow[];
  start_date: string | null;
  end_date: string | null;
}

const CATEGORY_LABELS: Record<string, string> = {
  employee: "Employee",
  retiree: "Retiree",
  dependent: "Dependent",
  nonnpa: "Non-NPA",
};

export default function NewRegistrationsReport() {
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
  const [data, setData] = useState<NewRegs | null>(null);
  const [isLoading, setIsLoading] = useState(false);

  const fetchReport = async () => {
    setIsLoading(true);
    try {
      const params = buildQuery();
      if (!params) {
        toast.error("Please select a valid date range");
        setIsLoading(false);
        return;
      }
      const url = `/reports/new-registrations/?${params.toString()}`;
      const response = await apiFetch<NewRegs>(url);
      setData(response);
    } catch (error: any) {
      console.error("Error fetching new registrations:", error);
      toast.error(error.message || "Failed to load new registrations");
      setData(null);
    } finally {
      setIsLoading(false);
    }
  };

  useMrReportAutoFetch(ready, canFetch, fetchReport, [year, startDate, endDate, viewMode]);

  // Group daily_data by date for table view
  const dailyTotals = useMemo(() => {
    type Day = {
      date: string;
      total: number;
      new_count: number;
      backfilled: number;
      by_cat: Record<string, number>;
    };
    if (!data) return [] as Day[];
    const map: Record<string, Day> = {};
    for (const row of data.daily_data) {
      if (!map[row.date]) {
        map[row.date] = { date: row.date, total: 0, new_count: 0, backfilled: 0, by_cat: {} };
      }
      const firstTime = row.first_time ?? 0;
      map[row.date].total += row.count;
      map[row.date].new_count += firstTime;
      map[row.date].backfilled += row.backfilled ?? row.count - firstTime;
      map[row.date].by_cat[row.category] = (map[row.date].by_cat[row.category] || 0) + row.count;
    }
    return Object.values(map).sort((a, b) => a.date.localeCompare(b.date));
  }, [data]);

  const newRegistrations = data?.first_time_patients ?? 0;
  const backfilledPatients =
    data?.backfilled_patients ?? data?.paper_record_patients ?? 0;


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

        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl sm:text-3xl font-bold text-foreground flex items-center gap-3">
              <UserPlus className="h-8 w-8 text-emerald-500" />
              New Patient Registrations
            </h1>
            <p className="text-muted-foreground mt-1">
              Patients registered in {periodLabel} — new registrations kept apart from
              paper-record backfill
            </p>
          </div>
          <div className="flex items-center gap-2 print:hidden">
            <ReportExportButtons
              apiPath="/reports/new-registrations/"
              buildQuery={() => buildQuery()}
              filenameBase={`new_registrations_${filenameSuffix}`}
              disabled={!data}
            />
          </div>
        </div>

        <Card className="print:hidden">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Calendar className="h-5 w-5" />
              Filters
            </CardTitle>
            <CardDescription>Adjust date range</CardDescription>
          </CardHeader>
          <CardContent className="p-4">
            <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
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
                <Button onClick={fetchReport} className="w-full" disabled={isLoading}>
                  <TrendingUp className="h-4 w-4 mr-2" />
                  {isLoading ? "Loading..." : "Generate Report"}
                </Button>
              </div>
            </div>
          </CardContent>
        </Card>

        {isLoading ? (
          <Card>
            <CardContent className="py-12 text-center">
              <RefreshCw className="h-8 w-8 mx-auto mb-4 animate-spin text-muted-foreground" />
              <p className="text-muted-foreground">Loading report data...</p>
            </CardContent>
          </Card>
        ) : data ? (
          <>
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <Card className="border-l-4 border-l-emerald-500">
                <CardContent className="p-4">
                  <div className="flex items-center justify-between">
                    <div>
                      <p className="text-sm text-muted-foreground">New registrations</p>
                      <p className="text-2xl sm:text-3xl font-bold">
                        {newRegistrations.toLocaleString()}
                      </p>
                      <p className="text-xs text-muted-foreground mt-1">
                        First-time patients (no prior paper record)
                      </p>
                    </div>
                    <UserPlus className="h-10 w-10 text-emerald-500 opacity-50" />
                  </div>
                </CardContent>
              </Card>
              <Card className="border-l-4 border-l-teal-500">
                <CardContent className="p-4">
                  <div className="flex items-center justify-between">
                    <div>
                      <p className="text-sm text-muted-foreground">Register records in period</p>
                      <p className="text-2xl sm:text-3xl font-bold">{data.total.toLocaleString()}</p>
                      <p className="text-xs text-muted-foreground mt-1">
                        New registrations plus backfilled records
                      </p>
                    </div>
                    <Users className="h-10 w-10 text-teal-500 opacity-50" />
                  </div>
                </CardContent>
              </Card>
              <Card className="border-l-4 border-l-amber-500">
                <CardContent className="p-4">
                  <div className="flex items-center justify-between">
                    <div>
                      <p className="text-sm text-muted-foreground">Backfilled from paper records</p>
                      <p className="text-2xl sm:text-3xl font-bold">
                        {backfilledPatients.toLocaleString()}
                      </p>
                      <p className="text-xs text-muted-foreground mt-1">
                        Existing patients onboarded from manual records, not new attendances
                      </p>
                    </div>
                    <Users className="h-10 w-10 text-amber-500 opacity-50" />
                  </div>
                </CardContent>
              </Card>
              {Object.entries(data.by_category || {}).map(([k, v]) => (
                <Card key={k} className="border-l-4 border-l-sky-500">
                  <CardContent className="p-4">
                    <div className="flex items-center justify-between">
                      <div>
                        <p className="text-sm text-muted-foreground">{CATEGORY_LABELS[k] || k}</p>
                        <p className="text-2xl sm:text-3xl font-bold">{v.toLocaleString()}</p>
                        <p className="text-xs text-muted-foreground mt-1">
                          {data.total > 0 ? ((v / data.total) * 100).toFixed(1) : "0.0"}% of total
                        </p>
                        <p className="text-xs text-muted-foreground mt-1">
                          {(data.by_category_first_time?.[k] ?? 0).toLocaleString()} new ·{" "}
                          {(data.by_category_backfilled?.[k] ?? v).toLocaleString()} backfilled
                        </p>
                      </div>
                      <Users className="h-10 w-10 text-sky-500 opacity-50" />
                    </div>
                  </CardContent>
                </Card>
              ))}
            </div>

            <Card>
              <CardHeader>
                <CardTitle className="text-base flex items-center gap-2">
                  <TrendingUp className="h-4 w-4" />
                  Daily breakdown — {periodLabel}
                </CardTitle>
                <CardDescription>
                  {dailyTotals.length} days with registrations — new vs backfilled
                </CardDescription>
              </CardHeader>
              <CardContent>
                {dailyTotals.length === 0 ? (
                  <div className="text-center py-12">
                    <UserPlus className="h-12 w-12 mx-auto mb-4 text-muted-foreground" />
                    <p className="text-lg font-medium mb-1">No new registrations in this period</p>
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="border-b border-border">
                          <th className="text-left p-2 font-medium text-muted-foreground">Date</th>
                          <th className="text-right p-2 font-medium text-muted-foreground">New</th>
                          <th className="text-right p-2 font-medium text-muted-foreground">Backfilled</th>
                          <th className="text-right p-2 font-medium text-muted-foreground">Employee</th>
                          <th className="text-right p-2 font-medium text-muted-foreground">Retiree</th>
                          <th className="text-right p-2 font-medium text-muted-foreground">Dependent</th>
                          <th className="text-right p-2 font-medium text-muted-foreground">Non-NPA</th>
                          <th className="text-right p-2 font-medium text-muted-foreground">Total</th>
                        </tr>
                      </thead>
                      <tbody>
                        {dailyTotals.map((d) => (
                          <tr key={d.date} className="border-b border-border hover:bg-muted/30">
                            <td className="p-2 font-medium">{d.date}</td>
                            <td className="p-2 text-right">{d.new_count.toLocaleString()}</td>
                            <td className="p-2 text-right">{d.backfilled.toLocaleString()}</td>
                            <td className="p-2 text-right">{(d.by_cat.employee || 0).toLocaleString()}</td>
                            <td className="p-2 text-right">{(d.by_cat.retiree || 0).toLocaleString()}</td>
                            <td className="p-2 text-right">{(d.by_cat.dependent || 0).toLocaleString()}</td>
                            <td className="p-2 text-right">{(d.by_cat.nonnpa || 0).toLocaleString()}</td>
                            <td className="p-2 text-right font-semibold">{d.total.toLocaleString()}</td>
                          </tr>
                        ))}
                        <tr className="border-t-2 border-border bg-muted/50 font-bold">
                          <td className="p-2">TOTAL</td>
                          <td className="p-2 text-right">{newRegistrations.toLocaleString()}</td>
                          <td className="p-2 text-right">{backfilledPatients.toLocaleString()}</td>
                          <td className="p-2 text-right">{(data.by_category.employee || 0).toLocaleString()}</td>
                          <td className="p-2 text-right">{(data.by_category.retiree || 0).toLocaleString()}</td>
                          <td className="p-2 text-right">{(data.by_category.dependent || 0).toLocaleString()}</td>
                          <td className="p-2 text-right">{(data.by_category.nonnpa || 0).toLocaleString()}</td>
                          <td className="p-2 text-right">{data.total.toLocaleString()}</td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                )}
              </CardContent>
            </Card>
          </>
        ) : (
          <Card>
            <CardContent className="py-12 text-center">
              <UserPlus className="h-12 w-12 mx-auto mb-4 text-muted-foreground" />
              <p className="text-lg font-medium mb-1">No data available</p>
            </CardContent>
          </Card>
        )}
      </div>
    </DashboardLayout>
  );
}
