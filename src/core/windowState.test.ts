import { describe, expect, it } from 'vitest';
import { clampZoom, nextZoom, parseWindowState, visibleBounds, zoomKey, type Rect } from './windowState';

const main: Rect = { x: 0, y: 0, width: 1920, height: 1040 };
const right: Rect = { x: 1920, y: 0, width: 2560, height: 1400 };

describe('the window comes back where it can be seen', () => {
  it('keeps the saved place while it is on a display', () => {
    expect(visibleBounds({ x: 100, y: 80, width: 1200, height: 800 }, [main])).toEqual({ x: 100, y: 80, width: 1200, height: 800 });
    expect(visibleBounds({ x: 2000, y: 80, width: 1200, height: 800 }, [main, right])).toEqual({ x: 2000, y: 80, width: 1200, height: 800 });
    // Half off the side is where I put it.
    expect(visibleBounds({ x: -600, y: 80, width: 1200, height: 800 }, [main])).toEqual({ x: -600, y: 80, width: 1200, height: 800 });
    // Windows reports a snapped window a few pixels off the edge.
    expect(visibleBounds({ x: -7, y: 0, width: 974, height: 1040 }, [main])?.x).toBe(-7);
  });

  it('comes to the primary display when its own is gone, or the top bar is out of reach', () => {
    const centred = { x: 360, y: 120, width: 1200, height: 800 };
    expect(visibleBounds({ x: 2000, y: 80, width: 1200, height: 800 }, [main])).toEqual(centred);
    expect(visibleBounds({ x: 100, y: -500, width: 1200, height: 800 }, [main])).toEqual(centred);
    expect(visibleBounds({ x: 100, y: 1035, width: 1200, height: 800 }, [main])).toEqual(centred);
    expect(visibleBounds({ x: -1150, y: 80, width: 1200, height: 800 }, [main])).toEqual(centred);
    // A minimized window's parking place.
    expect(visibleBounds({ x: -32000, y: -32000, width: 1200, height: 800 }, [main])).toEqual(centred);
  });

  it('is never larger than its display, nor too small to use', () => {
    expect(visibleBounds({ x: 2000, y: 50, width: 2400, height: 1300 }, [main])).toEqual(main);
    expect(visibleBounds({ x: 10, y: -10, width: 1200, height: 800 }, [main])).toEqual({ x: 10, y: 0, width: 1200, height: 800 });
    expect(visibleBounds({ x: 10, y: 10, width: 5, height: 5 }, [main])).toEqual({ x: 10, y: 10, width: 480, height: 320 });
  });

  it('nothing saved or no display: Electron decides', () => {
    expect(visibleBounds(null, [main])).toBeNull();
    expect(visibleBounds({ x: 0, y: 0, width: 800, height: 600 }, [])).toBeNull();
  });

  it('reads only what makes sense', () => {
    expect(parseWindowState(null)).toEqual({ bounds: null, maximized: false, zoom: 1 });
    expect(parseWindowState('{nope')).toEqual({ bounds: null, maximized: false, zoom: 1 });
    expect(parseWindowState('{"bounds":{"x":"1","y":2,"width":3,"height":4},"maximized":"yes","zoom":"big"}')).toEqual({ bounds: null, maximized: false, zoom: 1 });
    expect(parseWindowState('{"bounds":{"x":1.4,"y":2,"width":300,"height":400},"maximized":true,"zoom":9}')).toEqual({ bounds: { x: 1, y: 2, width: 300, height: 400 }, maximized: true, zoom: 2 });
  });
});

describe('zoom', () => {
  it('goes step by step between 60 and 200%, and 0 resets', () => {
    expect([nextZoom(1, 1), nextZoom(1, -1), nextZoom(1.5, 0)]).toEqual([1.1, 0.9, 1]);
    expect(nextZoom(2, 1)).toBe(2);
    expect(nextZoom(0.6, -1)).toBe(0.6);
    expect(nextZoom(1.05, 1)).toBe(1.1);
    expect([clampZoom(0.1), clampZoom(5), clampZoom(undefined), clampZoom(NaN)]).toEqual([0.6, 2, 1, 1]);
  });

  it('reads the keys, and leaves AltGr and other chords alone', () => {
    const key = (k: string, o: Partial<{ control: boolean; alt: boolean; shift: boolean }> = {}) => zoomKey({ key: k, control: true, alt: false, shift: false, ...o });
    expect([key('+'), key('='), key('-'), key('0')]).toEqual([1, 1, -1, 0]);
    expect(key('+', { shift: true })).toBe(1); // US: Shift+= is +
    expect(key('=', { shift: true })).toBeNull(); // German: Shift+0 is =
    expect(key('_', { shift: true })).toBeNull(); // undo in readline
    expect(key('0', { alt: true })).toBeNull(); // AltGr+0 is }
    expect(key('+', { control: false })).toBeNull();
  });
});
