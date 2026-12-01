"use client";

import React, { useRef, useState } from "react";
import { DashboardLayout } from "@/components/shared/DashboardLayout";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ReportDateFilterFields } from "@/components/reports/ReportDateFilterFields";
import { ReportSearchField } from "@/components/reports/ReportSearchField";
import { ReportExportButtons } from "@/components/reports/ReportExportButtons";
import { StandardPagination } from "@/components/shared/StandardPagination";
import { RefreshCw, ArrowLeft, SearchCheck } from "lucide-react";
import Link from "next/link";
import { toast } from "sonner";
import { apiFetch } from "@/lib/api-client";
import { useMrReportPeriod, useMrReportAutoFetch } from "@/hooks/use-mr-report-period";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { useMedicalRecordsPageAuth } from "@/hooks/use-medical-records-page-auth";

interface AuditRow {
  id: string;
  service: string;
  source: string;
  record_type: "order" | "session";
  record_id: number;
  order_id: number;
  session_id: number | null;
  record_label: string;
  date: string | null;
  patient_id: string;
  patient_name: string;
  text: string;
  codes: string[];
  candidate_codes: string[];
  status: "coded" | "candidate" | "needs_review" | "placeholder";
  confidence: "high" | "medium" | "low" | "none";
  note: string;
}

interface AuditSummary {
  total_rows: number;
  matched_rows: number;
  coded_rows: number;
  candidate_rows: number;
  needs_review_rows: number;
  placeholder_rows: number;
  distinct_codes: number;
  total_orders: number;
  orders_with_text: number;
  orders_without_text: number;
  total_sessions: number;
  sessions_with_text: number;
  sessions_without_text: number;
}

const emptySummary: AuditSummary = {
  total_rows: 0,
  matched_rows: 0,
  coded_rows: 0,
  candidate_rows: 0,
  needs_review_rows: 0,
  placeholder_rows: 0,
  distinct_codes: 0,
  total_orders: 0,
  orders_with_text: 0,
  orders_without_text: 0,
  total_sessions: 0,
  sessions_with_text: 0,
  sessions_without_text: 0,
};

const STATUS_LABELS: Record<AuditRow["status"], string> = {
  coded: "Coded",
  candidate: "Candidate",
  needs_review: "Needs review",
  placeholder: "Placeholder",
};

const STATUS_CLASSES: Record<AuditRow["status"], string> = {
  coded: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300",
  candidate: "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300",
  needs_review: "bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-300",
  placeholder: "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300",
};

function formatDate(value: string | null) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString();
}

export function DiagnosisSourceAuditPage({
  title,
  apiPath,
  filenamePrefix,
  icon: Icon,
  iconClass,
  description,
}: {
  title: string;
  apiPath: string;
  filenamePrefix: string;
  icon: React.ComponentType<{ className?: string }>;
  iconClass: string;
  description: string;
}) {
  const { ready, handleAuthError } = useMedicalRecordsPageAuth();
  const {
    buildQuery,
    canFetch,
    year,
    startDate,
    endDate,
    viewMode,
    setViewMode,
    setYear,
    setStartDate,
    setEndDate,
    years,
    periodLabel,
    filenameSuffix,
  } = useMrReportPeriod("all");
  const [data, setData] = useState<AuditRow[]>([]);
  const [summary, setSummary] = useState<AuditSummary>(emptySummary);
  const [isLoading, setIsLoading] = useState(false);
  const [search, setSearch] = useState("");
  const [source, setSource] = useState("all");
  const [status, setStatus] = useState("all");
  const [currentPage, setCurrentPage] = useState(1);
  const [itemsPerPage, setItemsPerPage] = useState(50);
  const debouncedSearch = useDebouncedValue(search, 300);
  const requestSeqRef = useRef(0);

  const searchExtra = (term: string = debouncedSearch) => {
    const queryExtra: Record<string, string> = {
      page: String(currentPage),
      page_size: String(itemsPerPage),
    };
    if (source !== "all") queryExtra.source = source;
    if (status !== "all") queryExtra.status = status;
    const trimmed = term.trim();
    if (trimmed) queryExtra.search = trimmed;
    return queryExtra;
  };

  const fetchReport = async () => {
    const params = buildQuery(searchExtra());
    if (!params) {
      toast.error("Please select a valid date range");
      return;
    }
    const seq = ++requestSeqRef.current;
    setIsLoading(true);
    try {
      const res = await apiFetch<{ data: AuditRow[]; summary: AuditSummary }>(
        `${apiPath}?${params.toString()}`
      );
      if (seq !== requestSeqRef.current) return;
      setData(res.data ?? []);
      setSummary({ ...emptySummary, ...(res.summary ?? {}) });
    } catch (e: unknown) {
      if (seq !== requestSeqRef.current) return;
      if (handleAuthError(e)) return;
      toast.error(e instanceof Error ? e.message : "Failed to load audit report");
      setData([]);
      setSummary(emptySummary);
    } finally {
      if (seq === requestSeqRef.current) setIsLoading(false);
    }
  };

  useMrReportAutoFetch(ready, canFetch, fetchReport, [
    year,
    startDate,
    endDate,
    viewMode,
    debouncedSearch,
    source,
    status,
    currentPage,
    itemsPerPage,
  ]);

  const hasData = (summary.total_rows ?? 0) > 0;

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
              <Icon className={`h-8 w-8 ${iconClass}`} />
              {title}
            </h1>
            <p className="text-muted-foreground mt-1">
              Read-only source audit — {periodLabel}
            </p>
          </div>
          <div className="flex items-center gap-2 print:hidden">
            <ReportExportButtons
              apiPath={apiPath}
              buildQuery={() => buildQuery(searchExtra(search))}
              filenameBase={`${filenamePrefix}_${filenameSuffix}`}
              disabled={!hasData}
            />
          </div>
        </div>

        <Card className="print:hidden">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <SearchCheck className="h-5 w-5" />
              Filters
            </CardTitle>
            <CardDescription>{description}</CardDescription>
          </CardHeader>
          <CardContent className="p-4">
            <div className="grid grid-cols-1 md:grid-cols-3 lg:grid-cols-6 gap-4">
              <ReportDateFilterFields
                viewMode={viewMode}
                onViewModeChange={(v) => {
                  setViewMode(v);
                  setCurrentPage(1);
                }}
                year={year}
                onYearChange={(v) => {
                  setYear(v);
                  setCurrentPage(1);
                }}
                startDate={startDate}
                onStartDateChange={(v) => {
                  setStartDate(v);
                  setCurrentPage(1);
                }}
                endDate={endDate}
                onEndDateChange={(v) => {
                  setEndDate(v);
                  setCurrentPage(1);
                }}
                yearOptions={years}
              />
              <div>
                <Label>Source</Label>
                <Select
                  value={source}
                  onValueChange={(v) => {
                    setSource(v);
                    setCurrentPage(1);
                  }}
                >
                  <SelectTrigger className="mt-1">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All sources</SelectItem>
                    <SelectItem value="order">Orders</SelectItem>
                    <SelectItem value="session">Sessions</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>Status</Label>
                <Select
                  value={status}
                  onValueChange={(v) => {
                    setStatus(v);
                    setCurrentPage(1);
                  }}
                >
                  <SelectTrigger className="mt-1">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All statuses</SelectItem>
                    <SelectItem value="coded">Coded</SelectItem>
                    <SelectItem value="candidate">Candidate</SelectItem>
                    <SelectItem value="needs_review">Needs review</SelectItem>
                    <SelectItem value="placeholder">Placeholder</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <ReportSearchField
                value={search}
                onChange={(v) => {
                  setSearch(v);
                  setCurrentPage(1);
                }}
                placeholder="Search text, patient, or code…"
              />
              <div className="flex items-end">
                <Button onClick={() => void fetchReport()} className="w-full" disabled={isLoading}>
                  <SearchCheck className="h-4 w-4 mr-2" />
                  {isLoading ? "Loading..." : "Refresh"}
                </Button>
              </div>
            </div>
          </CardContent>
        </Card>

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <Card>
            <CardContent className="py-4">
              <p className="text-xs text-muted-foreground">Text rows</p>
              <p className="text-2xl font-semibold">{summary.total_rows}</p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="py-4">
              <p className="text-xs text-muted-foreground">Coded</p>
              <p className="text-2xl font-semibold text-emerald-600">{summary.coded_rows}</p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="py-4">
              <p className="text-xs text-muted-foreground">Needs review</p>
              <p className="text-2xl font-semibold text-rose-600">{summary.needs_review_rows}</p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="py-4">
              <p className="text-xs text-muted-foreground">Placeholders</p>
              <p className="text-2xl font-semibold text-muted-foreground">{summary.placeholder_rows}</p>
            </CardContent>
          </Card>
        </div>

        <p className="text-xs text-muted-foreground">
          {summary.orders_with_text} of {summary.total_orders} orders have text
          ({summary.orders_without_text} blank); {summary.sessions_with_text} of{" "}
          {summary.total_sessions} completed sessions have text ({summary.sessions_without_text}{" "}
          blank). {summary.candidate_rows} candidate descriptions and {summary.distinct_codes}{" "}
          distinct codes found.
        </p>

        <Card>
          <CardHeader>
            <CardTitle>Order and session text</CardTitle>
            <CardDescription>
              Read-only. No diagnosis codes are written by this report.
            </CardDescription>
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
                        <th className="text-left p-3 whitespace-nowrap">Date</th>
                        <th className="text-left p-3">Patient</th>
                        <th className="text-left p-3">Source</th>
                        <th className="text-left p-3 min-w-[280px]">Text</th>
                        <th className="text-left p-3">Codes</th>
                        <th className="text-left p-3">Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="p-6 text-center text-muted-foreground">
                            No order or session text matches these filters.
                          </td>
                        </tr>
                      ) : (
                        data.map((row) => (
                          <tr key={row.id} className="border-b align-top">
                            <td className="p-3 whitespace-nowrap">{formatDate(row.date)}</td>
                            <td className="p-3">
                              <div className="font-medium">{row.patient_name || "—"}</div>
                              <div className="text-xs text-muted-foreground">{row.patient_id}</div>
                            </td>
                            <td className="p-3">
                              <div>{row.source}</div>
                              <div className="text-xs text-muted-foreground">{row.record_label}</div>
                            </td>
                            <td className="p-3 whitespace-pre-wrap break-words max-w-[520px]">
                              {row.text}
                            </td>
                            <td className="p-3">
                              {row.codes.length > 0 ? (
                                <div className="flex flex-wrap gap-1">
                                  {row.codes.map((code) => (
                                    <span
                                      key={code}
                                      className="rounded bg-emerald-100 px-1.5 py-0.5 font-mono text-xs text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300"
                                    >
                                      {code}
                                    </span>
                                  ))}
                                </div>
                              ) : row.candidate_codes.length > 0 ? (
                                <div className="text-xs text-amber-700 dark:text-amber-300">
                                  Possible: {row.candidate_codes.join(", ")}
                                </div>
                              ) : (
                                <span className="text-muted-foreground">—</span>
                              )}
                            </td>
                            <td className="p-3">
                              <span
                                className={`inline-block rounded px-2 py-0.5 text-xs font-medium ${STATUS_CLASSES[row.status]}`}
                              >
                                {STATUS_LABELS[row.status]}
                              </span>
                              <div className="mt-1 text-xs text-muted-foreground">{row.note}</div>
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
                <StandardPagination
                  currentPage={currentPage}
                  totalItems={summary.matched_rows || data.length}
                  itemsPerPage={itemsPerPage}
                  onPageChange={setCurrentPage}
                  onItemsPerPageChange={(n) => {
                    setItemsPerPage(n);
                    setCurrentPage(1);
                  }}
                  itemName="text rows"
                  pageSizeOptions={[20, 50, 100, 200]}
                />
              </>
            )}
          </CardContent>
        </Card>
      </div>
    </DashboardLayout>
  );
}
