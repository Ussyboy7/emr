"use client";

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { formatDisplayDate } from '@/lib/dates';
import { medicalHistorySummaryFromRecord } from '@/lib/clinical-overview-utils';
import { AlertTriangle, Edit, FileText } from 'lucide-react';

type PatientMedicalHistorySummaryProps = {
  record: unknown;
  onUpdate: () => void;
  loading?: boolean;
};

export function PatientMedicalHistorySummary({
  record,
  onUpdate,
  loading = false,
}: PatientMedicalHistorySummaryProps) {
  const summary = medicalHistorySummaryFromRecord(record as Record<string, unknown> | null);

  const updatedLabel = summary.updatedAt ? formatDisplayDate(summary.updatedAt) : '';
  const socialItems = [
    { label: 'Smoking', value: summary.socialHistory.smoking },
    { label: 'Alcohol', value: summary.socialHistory.alcohol },
    { label: 'Exercise', value: summary.socialHistory.exercise },
    { label: 'Occupation', value: summary.socialHistory.occupation },
  ];

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <CardTitle className="flex items-center gap-2 text-base">
              <FileText className="h-4 w-4 text-blue-500" />
              Medical History
            </CardTitle>
            <CardDescription>
              Patient-level record. Fill it once, then update it when something changes.
            </CardDescription>
          </div>
          <Button variant="outline" size="sm" onClick={onUpdate} disabled={loading}>
            <Edit className="h-4 w-4 mr-2" />
            Update History
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {loading ? (
          <p className="text-sm text-muted-foreground">Loading medical history...</p>
        ) : !summary.hasHistory ? (
          <p className="text-sm text-muted-foreground">
            No medical history recorded yet. Use Update History if details are available.
          </p>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-sm">
            <div className="rounded-md border p-3">
              <p className="text-xs font-medium text-muted-foreground mb-1.5">Allergies</p>
              {summary.allergies.length > 0 ? (
                <div className="flex flex-wrap gap-1">
                  {summary.allergies.map((allergy, index) => (
                    <Badge key={index} className="bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400">
                      {allergy}
                    </Badge>
                  ))}
                </div>
              ) : (
                <p className="text-muted-foreground">No known allergies</p>
              )}
            </div>
            <div className="rounded-md border p-3">
              <p className="text-xs font-medium text-muted-foreground mb-1.5">Chronic Conditions</p>
              {summary.chronicConditions.length > 0 ? (
                <ul className="space-y-1">
                  {summary.chronicConditions.map((condition, index) => (
                    <li key={index} className="flex items-start gap-1.5">
                      <AlertTriangle className="h-3 w-3 text-amber-500 mt-1 shrink-0" />
                      <span>{condition}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-muted-foreground">None reported</p>
              )}
            </div>
            <div className="rounded-md border p-3">
              <p className="text-xs font-medium text-muted-foreground mb-1.5">Surgical History</p>
              {summary.surgicalHistory.length > 0 ? (
                <p>{summary.surgicalHistory.join('; ')}</p>
              ) : (
                <p className="text-muted-foreground">None reported</p>
              )}
            </div>
            <div className="rounded-md border p-3">
              <p className="text-xs font-medium text-muted-foreground mb-1.5">Family History</p>
              {summary.familyHistory.length > 0 ? (
                <p>{summary.familyHistory.join('; ')}</p>
              ) : (
                <p className="text-muted-foreground">None reported</p>
              )}
            </div>
            <div className="rounded-md border p-3 md:col-span-2">
              <p className="text-xs font-medium text-muted-foreground mb-1.5">Social History</p>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                {socialItems.map((item) => (
                  <div key={item.label}>
                    <p className="text-xs text-muted-foreground">{item.label}</p>
                    <p className="font-medium">{item.value || '—'}</p>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
        {summary.hasHistory && updatedLabel ? (
          <p className="text-xs text-muted-foreground">
            Last updated {updatedLabel}
            {summary.updatedByName ? ` by ${summary.updatedByName}` : ''}
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}
