import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const cookies = new Map<string, string>();

const createStorage = () => {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
    clear: () => values.clear(),
  };
};

const documentStub = {
  get cookie() {
    return [...cookies.entries()].map(([name, value]) => `${name}=${value}`).join('; ');
  },
  set cookie(value: string) {
    const [pair] = value.split(';');
    const separator = pair.indexOf('=');
    if (separator < 0) return;
    const name = pair.slice(0, separator).trim();
    const cookieValue = pair.slice(separator + 1);
    if (value.includes('Max-Age=0')) {
      cookies.delete(name);
    } else {
      cookies.set(name, cookieValue);
    }
  },
};

const createWindow = () => {
  const replace = vi.fn();
  return {
    location: {
      pathname: '/consultation/room/12',
      hostname: 'localhost',
      replace,
    },
    localStorage: createStorage(),
    sessionStorage: createStorage(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  };
};

describe('redirectToLogin', () => {
  let windowStub: ReturnType<typeof createWindow>;

  beforeEach(() => {
    cookies.clear();
    vi.resetModules();
    windowStub = createWindow();
    vi.stubGlobal('window', windowStub);
    vi.stubGlobal('document', documentStub);
    vi.stubGlobal('localStorage', windowStub.localStorage);
    vi.stubGlobal('sessionStorage', windowStub.sessionStorage);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('redirects once across repeated calls and a full page reload', async () => {
    const firstLoad = await import('./api-client');

    firstLoad.redirectToLogin('idle_timeout');
    firstLoad.redirectToLogin('idle_timeout');
    expect(windowStub.location.replace).toHaveBeenCalledTimes(1);

    vi.resetModules();
    const secondLoad = await import('./api-client');
    secondLoad.redirectToLogin('idle_timeout');

    expect(windowStub.location.replace).toHaveBeenCalledTimes(1);
    expect(windowStub.sessionStorage.getItem('emr_login_redirect_started')).not.toBeNull();
  });

  it('allows a later redirect after tokens are stored again', async () => {
    const client = await import('./api-client');

    client.redirectToLogin('idle_timeout');
    expect(windowStub.location.replace).toHaveBeenCalledTimes(1);

    client.storeTokens('access-token', 'refresh-token', 3600);
    vi.resetModules();
    const afterLogin = await import('./api-client');
    afterLogin.redirectToLogin('idle_timeout');

    expect(windowStub.location.replace).toHaveBeenCalledTimes(2);
  });
});
