// @vitest-environment jsdom
import { createElement } from 'react';
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';

const state = vi.hoisted(() => ({
  clinics: [] as { id: number; name: string; location?: string; is_active?: boolean }[],
}));

vi.mock('@/lib/services', () => ({
  roomService: {
    getRooms: vi.fn(),
    getListStats: vi.fn(),
  },
  adminService: {
    getClinics: vi.fn(),
  },
}));

vi.mock('@/hooks/use-outpatient-clinic-types', () => ({
  useOutpatientClinicTypes: () => ({ names: [], types: [], loading: false, error: null, refetch: vi.fn() }),
}));

vi.mock('@/hooks/use-clinic', () => ({
  useClinic: () => ({ activeClinicId: null, allClinics: state.clinics, loading: false }),
}));

import { adminService, roomService } from '@/lib/services';
import { RoomsAdminManager } from './RoomsAdminManager';

const ROOM = {
  id: 1,
  name: 'Consulting Room 1',
  room_number: 'C1',
  location: '',
  floor: '',
  specialty: '',
  room_type: 'consultation',
  status: 'active',
  capacity: 8,
  is_active: true,
  location_clinic: 1,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
} as const;

describe('RoomsAdminManager facility labels', () => {
  afterEach(() => cleanup());

  beforeEach(() => {
    state.clinics = [];
    vi.mocked(roomService.getRooms).mockReset().mockResolvedValue({ results: [ROOM as never], count: 1 });
    vi.mocked(roomService.getListStats).mockReset().mockResolvedValue({ total: 1, active: 1, inactive: 0, maintenance: 0 });
    vi.mocked(adminService.getClinics).mockReset();
  });

  it('shows one all-clinics choice in the location filter', async () => {
    render(createElement(RoomsAdminManager));

    await waitFor(() => {
      const clinicFilter = screen.getAllByRole('combobox').find((control) =>
        control.textContent?.includes('All Clinics'),
      );
      expect(clinicFilter?.textContent?.trim()).toBe('All Clinics');
    });
  });

  it('can hide room status KPI cards when embedded in a facility overview', () => {
    render(createElement(RoomsAdminManager, { showHeader: false, showStats: false }));

    expect(screen.queryByText('Total', { exact: true })).toBeNull();
  });

  it('relabels rooms from the shared clinic list without refetching rooms or facilities', async () => {
    const { rerender } = render(createElement(RoomsAdminManager));

    await waitFor(() => expect(screen.getByText('Consulting Room 1')).toBeTruthy());
    expect(roomService.getRooms).toHaveBeenCalledTimes(1);

    // The shell's clinic list resolves after the rooms list, as it does on the page.
    state.clinics = [{ id: 1, name: 'Bode Thomas Clinic', location: 'Bode Thomas, Surulere, Lagos', is_active: true }];
    rerender(createElement(RoomsAdminManager));

    await waitFor(() =>
      expect(screen.getByText('Bode Thomas Clinic • Bode Thomas, Surulere, Lagos')).toBeTruthy(),
    );
    expect(roomService.getRooms).toHaveBeenCalledTimes(1);
    expect(adminService.getClinics).not.toHaveBeenCalled();
  });
});