import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../hooks/use-auth-session', () => ({
  useAuthSession: vi.fn(() => ({ session: null }))
}));
vi.mock('../../hooks/use-check-history', () => ({
  HISTORY_PAGE_SIZE: 20,
  useCheckHistory: vi.fn()
}));
vi.mock('../../hooks/use-theme', () => ({
  useTheme: vi.fn()
}));
vi.mock('../../lib/check-history', () => ({}));
vi.mock('./AccountTab', () => ({ AccountTab: vi.fn() }));
vi.mock('./OdinLogo', () => ({ OdinLogo: vi.fn() }));
vi.mock('./ThemeToggle', () => ({ ThemeToggle: vi.fn() }));

describe('active tab access check', () => {
  afterEach(() => {
    vi.resetModules();
    vi.unstubAllGlobals();
  });

  it('returns no-access without sending a message when host access is missing', async () => {
    const sendMessage = vi.fn();
    vi.stubGlobal('browser', {
      tabs: {
        query: vi.fn().mockResolvedValue([{ id: 42, url: 'https://www.youtube.com/watch?v=test' }]),
        sendMessage,
        reload: vi.fn()
      },
      permissions: {
        contains: vi.fn().mockResolvedValue(false),
        request: vi.fn()
      }
    });

    const { getActiveTabStatus } = await import('./App');
    const status = await getActiveTabStatus();

    expect(status.state).toBe('no-access');
    expect(status.label).toBe('ODIN needs access to this site');
    expect(sendMessage).not.toHaveBeenCalled();
  });
});
