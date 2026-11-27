// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';

vi.mock('@/lib/client-logger', () => ({
  logError: vi.fn(),
  logInfo: vi.fn(),
  logWarn: vi.fn(),
}));

const mockCurrentUser = { id: 1, name: 'Dr Test' };
vi.mock('./use-current-user', () => ({
  useCurrentUser: vi.fn(() => ({ currentUser: mockCurrentUser })),
}));

vi.mock('@/lib/api-client', () => ({
  getStoredAccessToken: vi.fn(() => 'test-token'),
}));

vi.mock('@/lib/notifications-storage', () => ({
  getUnreadNotificationCount: vi.fn(() => Promise.resolve(3)),
  normalizeNotificationFromWs: vi.fn((n: any) => n),
}));

vi.mock('@/lib/constants', () => ({
  NOTIFICATION_WS_MAX_RECONNECT_ATTEMPTS: 3,
  NOTIFICATION_WS_PING_INTERVAL_MS: 30000,
  NOTIFICATION_WS_RECONNECT_DELAY_MS: 1000,
}));

class MockWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static instances: MockWebSocket[] = [];

  readyState = MockWebSocket.CONNECTING;
  url: string;
  onopen: ((ev: any) => void) | null = null;
  onclose: ((ev: any) => void) | null = null;
  onmessage: ((ev: any) => void) | null = null;
  onerror: ((ev: any) => void) | null = null;
  send = vi.fn();
  close = vi.fn(() => {
    this.readyState = MockWebSocket.CLOSED;
    this.onclose?.({ code: 1000 } as any);
  });

  constructor(url: string) {
    this.url = url;
    MockWebSocket.instances.push(this);
    setTimeout(() => {
      if (this.readyState !== MockWebSocket.CLOSED) {
        this.readyState = MockWebSocket.OPEN;
        this.onopen?.({} as any);
      }
    }, 0);
  }
}

import { useNotificationWebSocket } from './use-notification-websocket';

describe('useNotificationWebSocket', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    MockWebSocket.instances = [];
    vi.stubGlobal('WebSocket', MockWebSocket);
    vi.stubGlobal('process', { env: { NEXT_PUBLIC_API_URL: 'http://localhost:8001' } });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('returns initial state with isConnected false', () => {
    const { result } = renderHook(() => useNotificationWebSocket({ enabled: false }));
    expect(result.current.isConnected).toBe(false);
    expect(result.current.unreadCount).toBe(0);
  });

  it('exposes sendMessage and markAsRead', () => {
    const { result } = renderHook(() => useNotificationWebSocket({ enabled: false }));
    expect(typeof result.current.sendMessage).toBe('function');
    expect(typeof result.current.markAsRead).toBe('function');
    expect(typeof result.current.connect).toBe('function');
    expect(typeof result.current.disconnect).toBe('function');
  });

  it('disconnect clears websocket reference', () => {
    const { result } = renderHook(() => useNotificationWebSocket({ enabled: false }));
    act(() => { result.current.disconnect(); });
    expect(result.current.isConnected).toBe(false);
  });

  it('keeps one socket when the parent re-renders with new inline callbacks', () => {
    const { rerender } = renderHook(
      ({ tick }: { tick: number }) =>
        useNotificationWebSocket({
          enabled: true,
          onNotification: () => void tick,
          onUnreadCountChange: () => void tick,
        }),
      { initialProps: { tick: 0 } },
    );

    expect(MockWebSocket.instances).toHaveLength(1);

    rerender({ tick: 1 });
    rerender({ tick: 2 });

    expect(MockWebSocket.instances).toHaveLength(1);
    expect(MockWebSocket.instances[0].close).not.toHaveBeenCalled();
  });

  it('does not reconnect after unmount', () => {
    vi.useFakeTimers();
    const { unmount } = renderHook(() =>
      useNotificationWebSocket({ enabled: true, onNotification: () => {}, onUnreadCountChange: () => {} }),
    );

    expect(MockWebSocket.instances).toHaveLength(1);
    unmount();

    act(() => {
      vi.advanceTimersByTime(60_000);
    });

    expect(MockWebSocket.instances).toHaveLength(1);
  });

  it('resolves a relative NEXT_PUBLIC_WS_URL against the page origin', () => {
    vi.stubGlobal('process', {
      env: { NEXT_PUBLIC_API_URL: '/api', NEXT_PUBLIC_WS_URL: '/ws/' },
    });

    renderHook(() => useNotificationWebSocket({ enabled: true }));

    expect(MockWebSocket.instances).toHaveLength(1);
    expect(MockWebSocket.instances[0].url).toBe(
      'ws://localhost:3000/ws/notifications/?token=test-token',
    );
  });
});