// @vitest-environment jsdom
import { createElement } from 'react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';

const state = vi.hoisted(() => ({
  locations: [] as { value: string; label: string; id: number }[],
}));

vi.mock('@/lib/services', () => ({
  roomService: {
    getRooms: vi.fn(),
    getListStats: vi.fn(),
  },
}));

vi.mock('@/hooks/use-location-options', () => ({
  useLocationOptions: () => ({ locations: state.locations, loading: false, error: null, refetch: vi.fn() }),
}));

vi.mock('@/hooks/use-outpatient-clinic-types', () => ({
  useOutpatientClinicTypes: () => ({ names: [], types: [], loading: false, error: null, refetch: vi.fn() }),
}));

vi.mock('@/hooks/use-clinic', () => ({
  useClinic: () => ({ activeClinicId: null }),
}));

import { roomService } from '@/lib/services';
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
  beforeEach(() => {
    state.locations = [];
    vi.mocked(roomService.getRooms).mockReset().mockResolvedValue({ results: [ROOM as never], count: 1 });
    vi.mocked(roomService.getListStats).mockReset().mockResolvedValue({ total: 1, active: 1, inactive: 0, maintenance: 0 });
  });

  it('relabels rooms when facility options arrive without refetching the list', async () => {
    const { rerender } = render(createElement(RoomsAdminManager));

    await waitFor(() => expect(screen.getByText('Consulting Room 1')).toBeTruthy());
    expect(roomService.getRooms).toHaveBeenCalledTimes(1);

    // Facility options resolve after the rooms list, as they do on the page.
    state.locations = [
      { value: 'Bode Thomas Clinic', label: 'Bode Thomas Clinic • Bode Thomas, Surulere, Lagos', id: 1 },
    ];
    rerender(createElement(RoomsAdminManager));

    await waitFor(() =>
      expect(screen.getByText('Bode Thomas Clinic • Bode Thomas, Surulere, Lagos')).toBeTruthy(),
    );
    expect(roomService.getRooms).toHaveBeenCalledTimes(1);
  });
});