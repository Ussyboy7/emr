import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { convertPermissionsFromBackend, expandRolePagesForRestrictUI, getCapabilityPageGrantNote, getPageNavConstraintNote, getRestrictUIPageEntries, groupRestrictUIPageEntries, groupPagePermissionsByModule, groupRolesByEffectivePage, normalizeRolePagePath, normalizeRolePagePaths, roleGrantsCatalogPage, sortPageModules } from './page-permissions';

type TestRole = {
  name: string;
  pages: string[];
  type?: string;
  is_active?: boolean;
};

const ROLE_DEFAULTS: TestRole = { name: 'role', pages: [], type: 'custom', is_active: true };

function grantersOf(roles: TestRole[], pageId: string): string[] {
  return (groupRolesByEffectivePage(roles).get(pageId) ?? []).map((role) => role.name);
}

describe('convertPermissionsFromBackend', () => {
  it('reads string arrays and legacy pages objects', () => {
    expect(convertPermissionsFromBackend(['/nursing'])).toEqual(['/nursing']);
    expect(convertPermissionsFromBackend({ pages: ['/pharmacy'] })).toEqual(['/pharmacy']);
    expect(convertPermissionsFromBackend(null)).toEqual([]);
  });
});

describe('sortPageModules', () => {
  it('orders known modules before unknown', () => {
    expect(sortPageModules(['Administration', 'Human Resources', 'Other'])).toEqual([
      'Human Resources',
      'Administration',
      'Other',
    ]);
  });
});

describe('expandRolePagesForRestrictUI', () => {
  it('expands parent module grants into catalog subpages', () => {
    const expanded = expandRolePagesForRestrictUI(['/pharmacy']);
    expect(expanded).toContain('/pharmacy');
    expect(expanded).toContain('/pharmacy/inventory');
    expect(expanded).toContain('/pharmacy/hod-store');
    expect(expanded).toContain('/pharmacy/requests');
  });
});

describe('getRestrictUIPageEntries', () => {
  it('marks explicit vs implied pages for parent grants', () => {
    const entries = getRestrictUIPageEntries(['/pharmacy', '/pharmacy/store']);
    const hod = entries.find((e) => e.id === '/pharmacy/hod-store');
    const store = entries.find((e) => e.id === '/pharmacy/store');
    const rx = entries.find((e) => e.id === '/pharmacy/prescriptions');
    expect(hod?.source).toBe('implied');
    expect(hod?.navNote).toContain('Pharmacy Head');
    expect(store?.source).toBe('explicit');
    expect(store?.navNote).toContain('Bode Thomas');
    expect(rx?.source).toBe('implied');
  });

  it('returns nav constraint notes for HOD and central store', () => {
    expect(getPageNavConstraintNote('/pharmacy/hod-store')).toBeDefined();
    expect(getPageNavConstraintNote('/pharmacy/prescriptions')).toBeUndefined();
  });
});

describe('groupPagePermissionsByModule', () => {
  it('groups permissions by module', () => {
    const pageIds = ['/pharmacy/prescriptions', '/laboratory/orders', 'unknown'];
    const result = groupPagePermissionsByModule(pageIds);
    expect(result).toHaveProperty('Pharmacy');
    expect(result).toHaveProperty('Laboratory');
    expect(result).toHaveProperty('Other');
  });

  it('handles empty array', () => {
    const result = groupPagePermissionsByModule([]);
    expect(result).toEqual({});
  });
});

describe('normalizeRolePagePath', () => {
  it('maps legacy nursing patient-vitals to vitals-history', () => {
    expect(normalizeRolePagePath('/nursing/patient-vitals')).toBe('/nursing/vitals-history');
  });

  it('maps legacy medical-records dependents to patients', () => {
    expect(normalizeRolePagePath('/medical-records/dependents')).toBe('/medical-records/patients');
  });
});

describe('normalizeRolePagePaths', () => {
  it('deduplicates and maps legacy paths', () => {
    expect(
      normalizeRolePagePaths(['/nursing/patient-vitals', '/nursing/vitals-history'])
    ).toEqual(['/nursing/vitals-history']);
  });

  it('collapses the legacy attendance-summary path onto attendance-statistics', () => {
    expect(normalizeRolePagePath('/medical-records/reports/attendance-summary')).toBe(
      '/medical-records/reports/attendance-statistics',
    );
  });

  it('maps the legacy physiotherapy pool queue onto physiotherapy orders', () => {
    expect(normalizeRolePagePath('/physiotherapy/pool-queue')).toBe('/physiotherapy/orders');
  });
});

/**
 * The backend resolves role paths through its own alias table, so any entry missing here
 * renders real access as "Needs role" (and hides the granting roles) on the Permissions tab.
 */
describe('legacy page-path aliases', () => {
  function readAliasTable(source: string, marker: string): Record<string, string> {
    const start = source.indexOf(marker);
    const block = source.slice(start, source.indexOf('};', start));
    const pairs: Record<string, string> = {};
    for (const match of block.matchAll(/"(\/[^"]*)":\s*"(\/[^"]*)"/g)) {
      pairs[match[1]] = match[2];
    }
    return pairs;
  }

  it('matches the backend alias table exactly', () => {
    const frontendSource = readFileSync(new URL('./page-permissions.ts', import.meta.url), 'utf8');
    const backendSource = readFileSync(
      new URL('../../backend/permissions/page_paths.py', import.meta.url),
      'utf8',
    );

    const frontendAliases = readAliasTable(frontendSource, 'LEGACY_PAGE_PATH_ALIASES: Record<string, string>');
    const backendAliases = readAliasTable(backendSource, 'LEGACY_PAGE_PATH_ALIASES = {');

    expect(frontendAliases).toEqual(backendAliases);
  });
});

describe('groupRolesByEffectivePage', () => {
  it('ignores roles that are not active', () => {
    expect(
      grantersOf(
        [{ ...ROLE_DEFAULTS, name: 'Dormant Pharmacist', pages: ['/pharmacy'], is_active: false }],
        '/pharmacy/inventory',
      ),
    ).toEqual([]);
  });

  it('treats an active admin role as granting every catalog page', () => {
    const roles = [{ ...ROLE_DEFAULTS, name: 'System Administrator', pages: [], type: 'admin' }];

    expect(grantersOf(roles, '/radiology/orders')).toEqual(['System Administrator']);
    expect(grantersOf(roles, '/admin/audit')).toEqual(['System Administrator']);
    expect(grantersOf(roles, '/notifications')).toEqual(['System Administrator']);
  });

  it('ignores an inactive admin role', () => {
    expect(
      grantersOf(
        [{ ...ROLE_DEFAULTS, name: 'Retired Administrator', pages: [], type: 'admin', is_active: false }],
        '/radiology/orders',
      ),
    ).toEqual([]);
  });

  it('counts parent-path grants for their subpages', () => {
    expect(
      grantersOf([{ ...ROLE_DEFAULTS, name: 'Pharmacy Lead', pages: ['/pharmacy'] }], '/pharmacy/inventory'),
    ).toEqual(['Pharmacy Lead']);
  });

  it('does not let a scoped /admin/users grant unlock the admin dashboard', () => {
    const roles = [{ ...ROLE_DEFAULTS, name: 'Department Admin', pages: ['/admin/users'] }];

    expect(grantersOf(roles, '/admin/users')).toEqual(['Department Admin']);
    expect(grantersOf(roles, '/admin')).toEqual([]);
  });

  it('maps a stored attendance-summary grant onto both attendance pages', () => {
    const roles = [
      {
        ...ROLE_DEFAULTS,
        name: 'Records Officer',
        pages: ['/medical-records/reports/attendance-summary'],
      },
    ];

    expect(grantersOf(roles, '/medical-records/reports/attendance-statistics')).toEqual(['Records Officer']);
    expect(grantersOf(roles, '/medical-records/reports/attendance-summary')).toEqual(['Records Officer']);
  });

  it('counts an attendance-statistics grant on the attendance-summary page too', () => {
    const roles = [
      {
        ...ROLE_DEFAULTS,
        name: 'Records Officer',
        pages: ['/medical-records/reports/attendance-statistics'],
      },
    ];

    expect(grantersOf(roles, '/medical-records/reports/attendance-summary')).toEqual(['Records Officer']);
  });

  it('counts a legacy pool-queue grant on the physiotherapy orders page', () => {
    expect(
      grantersOf([{ ...ROLE_DEFAULTS, name: 'Physiotherapist', pages: ['/physiotherapy/pool-queue'] }], '/physiotherapy/orders'),
    ).toEqual(['Physiotherapist']);
  });

  it('opens the consultation room for a role that may start consultations', () => {
    expect(
      grantersOf([{ ...ROLE_DEFAULTS, name: 'Doctor', pages: ['/consultation/start'] }], '/consultation/room'),
    ).toEqual(['Doctor']);
  });

  it('counts one role once per page even when several grants overlap', () => {
    const roles = [
      { ...ROLE_DEFAULTS, name: 'Pharmacy Lead', pages: ['/pharmacy', '/pharmacy/inventory'] },
    ];

    expect(grantersOf(roles, '/pharmacy/inventory')).toEqual(['Pharmacy Lead']);
  });
});

describe('getCapabilityPageGrantNote', () => {
  it('names the Pharmacy HoD capability behind /admin/users', () => {
    expect(getCapabilityPageGrantNote('/admin/users')).toContain('Pharmacy HoD');
  });

  it('returns nothing for pages that only roles grant', () => {
    expect(getCapabilityPageGrantNote('/admin')).toBeUndefined();
    expect(getCapabilityPageGrantNote('/pharmacy/inventory')).toBeUndefined();
  });

  it('is not counted as a role grant', () => {
    const note = getCapabilityPageGrantNote('/admin/users');
    expect(note).toBeDefined();
    expect(groupRolesByEffectivePage([]).get('/admin/users')).toEqual([]);
  });
});

describe('roleGrantsCatalogPage', () => {
  it('mirrors the effective-access rules used for the page counts', () => {
    const adminRole = { ...ROLE_DEFAULTS, name: 'System Administrator', type: 'admin' };
    const inactiveRole = { ...ROLE_DEFAULTS, pages: ['/pharmacy'], is_active: false };
    const nestedRole = { ...ROLE_DEFAULTS, pages: ['/pharmacy'] };

    expect(roleGrantsCatalogPage(adminRole, '/analytics')).toBe(true);
    expect(roleGrantsCatalogPage(inactiveRole, '/pharmacy/inventory')).toBe(false);
    expect(roleGrantsCatalogPage(nestedRole, '/pharmacy/inventory')).toBe(true);
    expect(roleGrantsCatalogPage(nestedRole, '/radiology/orders')).toBe(false);
  });
});