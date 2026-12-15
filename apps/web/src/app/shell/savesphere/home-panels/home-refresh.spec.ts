import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { watchWhileVisible } from './home-refresh';

const setVisibility = (state: 'visible' | 'hidden'): void => {
  Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
};

describe('watchWhileVisible', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    setVisibility('visible');
  });
  afterEach(() => {
    vi.useRealTimers();
    Reflect.deleteProperty(document, 'visibilityState');
  });

  it('reads again every 60 seconds while the page is visible, and on focus', () => {
    const refresh = vi.fn();
    const stop = watchWhileVisible(refresh);
    expect(refresh).not.toHaveBeenCalled();
    vi.advanceTimersByTime(60_000);
    expect(refresh).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new Event('focus'));
    expect(refresh).toHaveBeenCalledTimes(2);
    stop();
  });

  it('reads nothing while the page is hidden and stops for good once stopped', () => {
    const refresh = vi.fn();
    const stop = watchWhileVisible(refresh);
    setVisibility('hidden');
    vi.advanceTimersByTime(180_000);
    window.dispatchEvent(new Event('focus'));
    expect(refresh).not.toHaveBeenCalled();
    setVisibility('visible');
    stop();
    vi.advanceTimersByTime(180_000);
    window.dispatchEvent(new Event('focus'));
    expect(refresh).not.toHaveBeenCalled();
  });
});
