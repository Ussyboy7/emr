import { describe, expect, it } from 'vitest';
import { sectionPrimaryTotal } from './report-section-totals';

describe('sectionPrimaryTotal', () => {
  it('reads grand_total_all for the BTMC attendance statistics section', () => {
    const report = {
      clinics: [{ label: 'GOPD', rows: [] }],
      footer: { total_male: {}, total_female: {}, grand_total: {} },
      grand_total_all: 1294,
    };
    expect(sectionPrimaryTotal('attendance_statistics', report)).toBe(1294);
  });

  it('does not report zero for an attendance statistics section with data', () => {
    const total = sectionPrimaryTotal('attendance_statistics', { grand_total_all: 1155 });
    expect(total).toBeGreaterThan(0);
  });

  it('prefers summary.grand_total for sections that publish one', () => {
    expect(sectionPrimaryTotal('attendance_summary', { summary: { grand_total: 830 } })).toBe(830);
  });

  it('reads the real metric key for each section', () => {
    expect(
      sectionPrimaryTotal('radiological_services', {
        summary: { grand_total: 354, total_studies: 354 },
        data: [{}],
      }),
    ).toBe(354);
    expect(
      sectionPrimaryTotal('disease_pattern', { summary: { total_diagnosis_lines: 1073 } }),
    ).toBe(1073);
    expect(
      sectionPrimaryTotal('referral_tracking', { summary: { total_referrals: 94 }, data: [{}] }),
    ).toBe(94);
    expect(
      sectionPrimaryTotal('observation_admissions', { summary: { total_admission_events: 19 } }),
    ).toBe(19);
  });

  it('falls back to the section row count when no total is published', () => {
    expect(sectionPrimaryTotal('referral_tracking', { data: [{}, {}, {}] })).toBe(3);
  });

  it('returns zero for an errored section', () => {
    expect(sectionPrimaryTotal('disease_pattern', { error: 'boom', data: [{}] })).toBe(0);
  });
});
