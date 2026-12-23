import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import {
  ACCESS_TOKEN_COOKIE,
  ACCESS_TOKEN_EXP_COOKIE,
  AUTH_ALLOWED_PAGES_COOKIE,
  AUTH_DENIED_PAGES_COOKIE,
  AUTH_HOME_ROUTE_COOKIE,
  AUTH_IS_SUPERUSER_COOKIE,
  AUTH_NEXT_REDIRECT_COOKIE,
  AUTH_SESSION_COOKIE,
  REFRESH_TOKEN_COOKIE,
} from './lib/auth-cookie-names';
import { middleware } from './middleware';

function makeRequest(
  pathname: string,
  cookies: Record<string, string> = {},
): ReturnType<typeof middleware> {
  const url = `http://localhost${pathname}`;
  const request = new NextRequest(url);
  for (const [name, value] of Object.entries(cookies)) {
    request.cookies.set(name, value);
  }
  return middleware(request);
}

const authCookies = (pages: string[], extra: Record<string, string> = {}) => ({
  [AUTH_SESSION_COOKIE]: '1',
  [AUTH_ALLOWED_PAGES_COOKIE]: encodeURIComponent(JSON.stringify(pages)),
  ...extra,
});

const readJsonCookie = (value?: string): unknown => {
  if (!value) return null;
  try {
    return JSON.parse(value);
  } catch {
    return JSON.parse(decodeURIComponent(value));
  }
};

const mockLiveMe = (payload: unknown, status = 200) => {
  const fetchMock = vi.fn().mockResolvedValue(
    new Response(JSON.stringify(payload), {
      status,
      headers: { 'Content-Type': 'application/json' },
    }),
  );
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('middleware', () => {
  it('allows public login and landing routes', async () => {
    expect((await makeRequest('/login')).status).toBe(200);
    expect((await makeRequest('/')).status).toBe(200);
  });

  it('redirects unauthenticated users to login with next param', async () => {
    const response = await makeRequest('/nursing');
    expect(response.status).toBe(307);
    expect(response.headers.get('location')).toContain('/login');
    expect(response.headers.get('location')).toContain('next=%2Fnursing');
    expect(response.cookies.get(AUTH_NEXT_REDIRECT_COOKIE)?.value).toBe('/nursing');
  });

  it('allows superusers through without page checks', async () => {
    const response = await makeRequest('/admin/users', {
      [AUTH_SESSION_COOKIE]: '1',
      [AUTH_IS_SUPERUSER_COOKIE]: '1',
    });
    expect(response.status).toBe(200);
  });

  it('allows nested routes when parent page is permitted', async () => {
    const response = await makeRequest(
      '/medical-records/patients/42',
      authCookies(['/medical-records/patients']),
    );
    expect(response.status).toBe(200);
  });

  it('allows global pages for authenticated users', async () => {
    const response = await makeRequest('/notifications', authCookies(['/nursing', '/notifications']));
    expect(response.status).toBe(200);
  });

  it('redirects to login when permissions cookie is missing', async () => {
    const response = await makeRequest('/nursing', {
      [AUTH_SESSION_COOKIE]: '1',
    });
    expect(response.status).toBe(307);
    expect(response.headers.get('location')).toContain('/login');
    expect(response.headers.get('location')).toContain('reason=missing_permissions');
    expect(response.cookies.get(AUTH_SESSION_COOKIE)?.value).toBe('');
  });

  it('redirects to no-access when allowed pages list is empty', async () => {
    const response = await makeRequest('/nursing', authCookies([]));
    expect(response.status).toBe(307);
    expect(response.headers.get('location')).toContain('/no-access');
  });

  it('redirects disallowed routes to home route cookie', async () => {
    const response = await makeRequest(
      '/pharmacy',
      authCookies(['/nursing'], { [AUTH_HOME_ROUTE_COOKIE]: encodeURIComponent('/nursing') }),
    );
    expect(response.status).toBe(307);
    expect(response.headers.get('location')).toContain('/nursing');
  });

  it('blocks admin child routes when only user management is granted', async () => {
    const response = await makeRequest(
      '/admin/clinics',
      authCookies(['/admin/users'], { [AUTH_HOME_ROUTE_COOKIE]: encodeURIComponent('/admin/users') }),
    );
    expect(response.status).toBe(307);
    expect(response.headers.get('location')).toContain('/admin/users');
  });

  it('blocks admin dashboard when only user management is granted', async () => {
    const response = await makeRequest(
      '/admin',
      authCookies(['/admin/users'], { [AUTH_HOME_ROUTE_COOKIE]: encodeURIComponent('/admin/users') }),
    );
    expect(response.status).toBe(307);
    expect(response.headers.get('location')).toContain('/admin/users');
  });

  it('blocks nested routes when parent is allowed but page is per-user denied', async () => {
    const response = await makeRequest(
      '/nursing/pool-queue',
      {
        ...authCookies(['/nursing', '/nursing/procedures']),
        [AUTH_DENIED_PAGES_COOKIE]: encodeURIComponent(JSON.stringify(['/nursing/pool-queue'])),
      },
    );
    expect(response.status).toBe(307);
    expect(response.headers.get('location')).toContain('/nursing');
  });

  it('allows sibling routes when only one child page is denied', async () => {
    const response = await makeRequest(
      '/nursing/procedures',
      {
        ...authCookies(['/nursing', '/nursing/procedures']),
        [AUTH_DENIED_PAGES_COOKIE]: encodeURIComponent(JSON.stringify(['/nursing/pool-queue'])),
      },
    );
    expect(response.status).toBe(200);
  });

  it('accepts unexpired access token without session cookie', async () => {
    const futureExp = String(Date.now() + 60_000);
    const response = await makeRequest('/nursing', {
      [ACCESS_TOKEN_COOKIE]: 'token-value',
      [ACCESS_TOKEN_EXP_COOKIE]: futureExp,
      [AUTH_ALLOWED_PAGES_COOKIE]: encodeURIComponent(JSON.stringify(['/nursing'])),
    });
    expect(response.status).toBe(200);
  });

  it('refreshes a stale page cookie from live permissions and opens the care session', async () => {
    const livePages = ['/help', '/nursing', '/nursing/wards'];
    const fetchMock = mockLiveMe({
      is_superuser: false,
      permissions: { pages: livePages, denied_pages: [] },
    });

    const response = await makeRequest('/wards/admissions/97', {
      ...authCookies(['/help']),
      [ACCESS_TOKEN_COOKIE]: 'live-access-token',
    });

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain('/api/v1/accounts/auth/me/');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer live-access-token');
    expect(readJsonCookie(response.cookies.get(AUTH_ALLOWED_PAGES_COOKIE)?.value)).toEqual(livePages);
  });

  it('redirects to live home and refreshes cookies when live permissions still deny the route', async () => {
    const livePages = ['/nursing/procedures'];
    mockLiveMe({
      is_superuser: false,
      permissions: { pages: livePages, denied_pages: [] },
    });

    const response = await makeRequest('/pharmacy', {
      ...authCookies(['/nursing']),
      [ACCESS_TOKEN_COOKIE]: 'live-access-token',
    });

    expect(response.status).toBe(307);
    expect(response.headers.get('location')).toContain('/nursing/procedures');
    expect(readJsonCookie(response.cookies.get(AUTH_ALLOWED_PAGES_COOKIE)?.value)).toEqual(livePages);
  });

  it('lets the client refresh when the access token is rejected and a refresh token exists', async () => {
    const fetchMock = mockLiveMe({ detail: 'token expired' }, 401);

    const response = await makeRequest('/wards/admissions/97', {
      ...authCookies(['/help']),
      [ACCESS_TOKEN_COOKIE]: 'expired-access-token',
      [REFRESH_TOKEN_COOKIE]: 'valid-refresh-token',
    });

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('falls back to the cookie home route when the live permission check fails', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('backend unavailable')));

    const response = await makeRequest('/pharmacy', {
      ...authCookies(['/nursing'], { [AUTH_HOME_ROUTE_COOKIE]: encodeURIComponent('/nursing') }),
      [ACCESS_TOKEN_COOKIE]: 'live-access-token',
    });

    expect(response.status).toBe(307);
    expect(response.headers.get('location')).toContain('/nursing');
  });

  it('does not call the live account when the page cookie already allows the route', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const response = await makeRequest('/wards/admissions/97', {
      ...authCookies(['/nursing']),
      [ACCESS_TOKEN_COOKIE]: 'live-access-token',
    });

    expect(response.status).toBe(200);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
