"use client";

import React, { useRef, useState } from "react";
import { DashboardLayout } from "@/components/shared/DashboardLayout";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ReportDateFilterFields } from "@/components/reports/ReportDateFilterFields";
import { ReportSearchField } from "@/components/reports/ReportSearchField";
import { StandardPagination } from "@/components/shared/StandardPagination";
import { RefreshCw, ArrowLeft, TrendingUp, GitCompare } from "lucide-react";
import { toast } from "sonner";
import { apiFetch } from "@/lib/api-client";
import { ReportExportButtons } from "@/components/reports/ReportExportButtons";
import Link from "next/link";
import { useMrReportPeriod, useMrReportAutoFetch } from "@/hooks/use-mr-report-period";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { useMedicalRecordsPageAuth } from "@/hooks/use-medical-records-page-auth";

interface PeriodCell {
  male: number;
  female: number;
  employee: number;
  non_employee: number;
  total: number;
}

interface ComparedRow {
  sn: number;
  code: string;
  description: string;
  diagnosis: string;
  // Keyed by period start (ISO date), not by display label.
  periods: Record<string, PeriodCell>;
}

interface PeriodColumn {
  key: string;
  label: string;
}

export default function DiseasePatternComparedReport() {
  const { ready, handleAuthError } = useMedicalRecordsPageAuth();
  const period = useMrReportPeriod("monthly");
  const [data, setData] = useState<ComparedRow[]>([]);
  const [columns, setColumns] = useState<PeriodColumn[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [search, setSearch] = useState("");
  const [limit, setLimit] = useState("20");
  const [customLimit, setCustomLimit] = useState("");
  const [currentPage, setCurrentPage] = useState(1);
  const [itemsPerPage, setItemsPerPage] = useState(20);
  const [totalCount, setTotalCount] = useState(0);
  // Fetch on typing pause, not on every keystroke.
  const debouncedSearch = useDebouncedValue(search, 300);
  // Ignore responses that arrive after a newer request started.
  const requestSeqRef = useRef(0);

  const effectiveLimit = customLimit.trim()
    ? customLimit.trim()
    : limit === "custom"
      ? "20"
      : limit;

  const queryExtra = (term: string = debouncedSearch) => {
    const extra: Record<string, string> = { periods: "3" };
    if (effectiveLimit.toLowerCase() !== "all") {
      extra.limit = effectiveLimit;
    }
    extra.page = String(currentPage);
    extra.page_size = String(itemsPerPage);
    const trimmed = term.trim();
    if (trimmed) extra.search = trimmed;
    return extra;
  };

  const fetchReport = async () => {
    const params = period.buildQuery(queryExtra());
    if (!params) {
      toast.error("Please select a valid date range");
      return;
    }
    const seq = ++requestSeqRef.current;
    setIsLoading(true);
    try {
      const res = await apiFetch<{
        data: ComparedRow[];
        period_labels: string[];
        summary: {
          ranking_count: number;
          periods?: { key?: string; label: string; period_start: string }[];
        };
      }>(`/reports/disease-pattern-compared/?${params.toString()}`);
      if (seq !== requestSeqRef.current) return;
      const periods = res.summary?.periods ?? [];
      const nextColumns: PeriodColumn[] = periods.length
        ? periods.map((p) => ({ key: p.key ?? p.period_start, label: p.label }))
        : (res.period_labels ?? []).map((label) => ({ key: label, label }));
      setData(res.data ?? []);
      setColumns(nextColumns);
      setTotalCount(res.summary?.ranking_count ?? res.data?.length ?? 0);
    } catch (e: unknown) {
      if (seq !== requestSeqRef.current) return;
      if (handleAuthError(e)) return;
      toast.error(e instanceof Error ? e.message : "Failed to load report");
      setData([]);
      setColumns([]);
      setTotalCount(0);
    } finally {
      if (seq === requestSeqRef.current) setIsLoading(false);
    }
  };

  useMrReportAutoFetch(ready, period.canFetch, fetchReport, [
    period.year,
    period.startDate,
    period.endDate,
    period.viewMode,
    debouncedSearch,
    effectiveLimit,
    currentPage,
    itemsPerPage,
  ]);

  return (
    <DashboardLayout>
      <div className="container mx-auto p-4 sm:p-6 space-y-6">
        <Button variant="ghost" size="sm" className="-ml-2 gap-2" asChild>
          <Link href="/medical-records/reports"><ArrowLeft className="h-4 w-4" />Back to reports</Link>
        </Button>

        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <h1 className="text-2xl font-bold flex items-center gap-3">
            <GitCompare className="h-8 w-8 text-red-500" />
            Disease Pattern Compared
          </h1>
          <ReportExportButtons
            apiPath="/reports/disease-pattern-compared/"
            buildQuery={() => period.buildQuery(queryExtra(search))}
            filenameBase={`disease_pattern_compared_${period.filenameSuffix}`}
            disabled={data.length === 0}
          />
        </div>

        <Card>
          <CardContent className="p-4 grid md:grid-cols-6 gap-4">
            <ReportDateFilterFields
              viewMode={period.viewMode}
              onViewModeChange={(m) => {
                period.setViewMode(m);
                setCurrentPage(1);
              }}
              year={period.year}
              onYearChange={(y) => {
                period.setYear(y);
                setCurrentPage(1);
              }}
              startDate={period.startDate}
              onStartDateChange={(v) => {
                period.setStartDate(v);
                setCurrentPage(1);
              }}
              endDate={period.endDate}
              onEndDateChange={(v) => {
                period.setEndDate(v);
                setCurrentPage(1);
              }}
              yearOptions={period.years}
            />
            <div>
              <Label>Top N</Label>
              <Select
                value={limit}
                onValueChange={(v) => {
                  setLimit(v);
                  if (v !== "custom") setCustomLimit("");
                  setCurrentPage(1);
                }}
              >
                <SelectTrigger className="mt-1">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {["10", "20", "30", "50", "100"].map((n) => (
                    <SelectItem key={n} value={n}>
                      {n}
                    </SelectItem>
                  ))}
                  <SelectItem value="all">All</SelectItem>
                  <SelectItem value="custom">Custom...</SelectItem>
                </SelectContent>
              </Select>
                {(limit === "custom" || customLimit) && (
                <Input
                  type="number"
                  min={1}
                  max={1000}
                  placeholder="Enter number (e.g. 200)"
                  value={customLimit}
                  onChange={(e) => {
                    setCustomLimit(e.target.value);
                    setCurrentPage(1);
                  }}
                  className="mt-2"
                />
              )}
            </div>
            <ReportSearchField
              value={search}
              onChange={(v) => {
                setSearch(v);
                setCurrentPage(1);
              }}
            />
            <div className="flex items-end">
              <Button onClick={fetchReport} className="w-full" disabled={isLoading}>
                <TrendingUp className="h-4 w-4 mr-2" />Generate
              </Button>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>ICD-10 diagnoses across 3 periods</CardTitle>
            <CardDescription>Ending at {period.periodLabel}</CardDescription>
          </CardHeader>
          <CardContent>
            {isLoading ? (
              <RefreshCw className="h-8 w-8 animate-spin mx-auto my-8 text-muted-foreground" />
            ) : (
              <>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b">
                        <th className="text-left p-3">S/N</th>
                        <th className="text-left p-3">Code</th>
                        <th className="text-left p-3">Description</th>
                        {columns.map((column) => (
                          <th key={column.key} className="text-right p-3">{column.label}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {data.map((row) => (
                        <tr key={row.sn} className="border-b">
                          <td className="p-3">{row.sn}</td>
                          <td className="p-3 font-mono">{row.code}</td>
                          <td className="p-3">{row.description}</td>
                          {columns.map((column) => (
                            <td key={column.key} className="p-3 text-right">
                              {row.periods[column.key]?.total ?? 0}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <StandardPagination
                  currentPage={currentPage}
                  totalItems={totalCount || data.length}
                  itemsPerPage={itemsPerPage}
                  onPageChange={setCurrentPage}
                  onItemsPerPageChange={(n) => {
                    setItemsPerPage(n);
                    setCurrentPage(1);
                  }}
                  itemName="diagnoses"
                  pageSizeOptions={[10, 20, 50, 100]}
                />
              </>
            )}
          </CardContent>
        </Card>
      </div>
    </DashboardLayout>
  );
}
