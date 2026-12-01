// @vitest-environment jsdom
import { createElement, type ButtonHTMLAttributes, type HTMLAttributes, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('@/lib/services', () => ({
  adminService: {
    getRoles: vi.fn(),
    updateRole: vi.fn(),
  },
}));

vi.mock('@/components/ui/button', () => ({
  Button: ({ children, ...props }: ButtonHTMLAttributes<HTMLButtonElement>) =>
    createElement('button', props, children),
}));

vi.mock('@/components/ui/card', () => ({
  Card: ({ children, ...props }: HTMLAttributes<HTMLDivElement>) =>
    createElement('div', props, children),
  CardContent: ({ children, ...props }: HTMLAttributes<HTMLDivElement>) =>
    createElement('div', props, children),
}));

vi.mock('@/components/ui/input', () => ({
  Input: (props: HTMLAttributes<HTMLInputElement>) => createElement('input', props),
}));

vi.mock('@/components/ui/badge', () => ({
  Badge: ({ children, ...props }: HTMLAttributes<HTMLSpanElement>) =>
    createElement('span', props, children),
}));

vi.mock('@/components/ui/checkbox', () => ({
  Checkbox: () => createElement('input', { type: 'checkbox' }),
}));

vi.mock('@/components/ui/select', () => ({
  Select: ({ children }: { children: ReactNode }) => createElement('div', null, children),
  SelectContent: ({ children }: { children: ReactNode }) => createElement('div', null, children),
  SelectItem: ({ children }: { children: ReactNode }) => createElement('div', null, children),
  SelectTrigger: ({ children }: { children: ReactNode }) => createElement('button', null, children),
  SelectValue: ({ placeholder }: { placeholder?: string }) => createElement('span', null, placeholder),
}));

vi.mock('@/components/ui/dialog', () => ({
  Dialog: ({ open, children }: { open: boolean; children: ReactNode }) =>
    (open ? createElement('div', null, children) : null),
  DialogContent: ({ children }: { children: ReactNode }) => createElement('div', null, children),
  DialogDescription: ({ children }: { children: ReactNode }) => createElement('div', null, children),
  DialogFooter: ({ children }: { children: ReactNode }) => createElement('div', null, children),
  DialogHeader: ({ children }: { children: ReactNode }) => createElement('div', null, children),
  DialogTitle: ({ children }: { children: ReactNode }) => createElement('h2', null, children),
}));

import { adminService } from '@/lib/services';
import { PermissionsCatalogTab } from './PermissionsCatalogTab';

describe('PermissionsCatalogTab assignment shortcut', () => {
  beforeEach(() => {
    vi.mocked(adminService.getRoles).mockReset().mockResolvedValue({
      results: [
        {
          id: 1,
          name: 'Pharmacist',
          description: '',
          type: 'custom',
          is_active: true,
          permissions: { pages: [] },
        },
      ],
    } as never);
  });

  afterEach(() => cleanup());

  it('reports page counts to the page shell instead of rendering its own summary cards', async () => {
    const onStatsChange = vi.fn();

    render(createElement(PermissionsCatalogTab, { onStatsChange }));

    await waitFor(() =>
      expect(onStatsChange).toHaveBeenCalledWith({ total: 108, global: 5, granted: 0, unassigned: 103 }),
    );
    expect(screen.queryByText('Total Pages')).toBeNull();
  });

  it('refetches roles when the page creates one elsewhere', async () => {
    const { rerender } = render(createElement(PermissionsCatalogTab, { refreshKey: 0 }));

    await waitFor(() => expect(adminService.getRoles).toHaveBeenCalledTimes(1));
    rerender(createElement(PermissionsCatalogTab, { refreshKey: 1 }));

    await waitFor(() => expect(adminService.getRoles).toHaveBeenCalledTimes(2));
  });

  it('opens the existing role assignment editor from a Needs role row button', async () => {
    render(createElement(PermissionsCatalogTab));

    const assignButton = await screen.findByRole('button', {
      name: 'Add an access role for Prescriptions',
    });
    fireEvent.click(assignButton);

    await waitFor(() =>
      expect(screen.getByText('Tick the access roles that should grant this page:')).toBeTruthy(),
    );
    expect(screen.getByRole('heading', { name: 'Prescriptions' })).toBeTruthy();
  });
});
