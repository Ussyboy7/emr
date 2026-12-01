import { test, expect, type BrowserContext, type Page } from '@playwright/test';

const COOKIE_URL = 'http://localhost:3001';

const mockUser = {
  id: 1,
  username: 'idle-verify',
  first_name: 'Idle',
  last_name: 'Verify',
  is_active: true,
  is_superuser: true,
  permissions: { pages: ['/dashboard'], denied_pages: [], actions: {}, capabilities: [] },
};

async function mockAuthenticatedContext(context: BrowserContext) {
  const now = Date.now();
  await context.addCookies([
    { name: 'emr_access_token', value: 'fake-access', url: COOKIE_URL },
    { name: 'emr_access_exp', value: `${now + 60 * 60 * 1000}`, url: COOKIE_URL },
    { name: 'emr_refresh_token', value: 'fake-refresh', url: COOKIE_URL },
    { name: 'emr_refresh_exp', value: `${now + 8 * 60 * 60 * 1000}`, url: COOKIE_URL },
    { name: 'emr_auth', value: '1', url: COOKIE_URL },
    { name: 'emr_is_superuser', value: '1', url: COOKIE_URL },
    {
      name: 'emr_allowed_pages',
      value: encodeURIComponent(JSON.stringify(['/dashboard'])),
      url: COOKIE_URL,
    },
    { name: 'emr_home', value: '/dashboard', url: COOKIE_URL },
  ]);

  await context.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    let body: unknown = {};

    if (path.endsWith('/accounts/auth/me/')) {
      body = mockUser;
    } else if (path.endsWith('/organization/security-settings/')) {
      body = { idle_session_timeout_minutes: 30 };
    } else if (path.includes('/notifications/')) {
      body = { count: 0, results: [] };
    } else if (path.includes('/organization/clinics/')) {
      body = { count: 0, results: [] };
    } else if (path.includes('/common/server-time/')) {
      body = { server_time: new Date().toISOString() };
    }

    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(body),
    });
  });
}

async function openDashboard(context: BrowserContext, now: number): Promise<Page> {
  const page = await context.newPage();
  await page.clock.install({ time: new Date(now) });
  await page.goto('/dashboard');
  await page.waitForTimeout(750);
  return page;
}

test('idle timeout redirects each open tab exactly once', async ({ context }) => {
  await mockAuthenticatedContext(context);

  const now = Date.now();
  const loginRequests: string[] = [];
  const pages = await Promise.all([0, 1, 2].map(() => openDashboard(context, now)));

  for (const page of pages) {
    page.on('request', (request) => {
      if (new URL(request.url()).pathname === '/login') {
        loginRequests.push(request.url());
      }
    });
  }

  await Promise.all(pages.map((page) => page.clock.fastForward(31 * 60 * 1000)));

  for (const page of pages) {
    await expect(page).toHaveURL(/\/login\?next=%2Fdashboard&reason=idle_timeout/);
  }

  await pages[0].waitForTimeout(1000);
  expect(loginRequests).toHaveLength(3);

  await Promise.all(pages.map((page) => page.clock.fastForward(60 * 1000)));
  await pages[0].waitForTimeout(500);
  expect(loginRequests).toHaveLength(3);
});
