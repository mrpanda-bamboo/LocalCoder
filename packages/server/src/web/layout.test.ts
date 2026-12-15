import { describe, expect, test } from "bun:test";
import { fitLayout, MAIN_MIN, PANE_MIN, PANE_SHARE, SIDEBAR_W } from "./layout";

describe("fitLayout", () => {
  test("a wide window keeps everything side by side and the chat at least MAIN_MIN", () => {
    const l = fitLayout(1760, true, true, 1400);
    expect(l.sidebarFloats).toBe(false);
    expect(l.paneFloats).toBe(false);
    expect(1760 - SIDEBAR_W - l.paneWidth).toBeGreaterThanOrEqual(MAIN_MIN);
  });
  test("a stored width wider than the room is clamped, not lost", () => {
    expect(fitLayout(1200, false, true, 2000).paneWidth).toBe(1200 - 52 - MAIN_MIN);
    expect(fitLayout(2560, false, true, 1600).paneWidth).toBe(1600);
  });
  test("the panel keeps to about two thirds even on a huge window", () => {
    const l = fitLayout(1920, true, true, 1400);
    expect(l.paneWidth).toBe(Math.floor((1920 - SIDEBAR_W) * PANE_SHARE));
    expect(l.mainWidth).toBeGreaterThan(560);
  });
  test("the sidebar floats first when sidebar, chat and panel do not fit", () => {
    const l = fitLayout(1000, true, true, 460);
    expect(l.sidebarFloats).toBe(true);
    expect(l.paneFloats).toBe(false);
    expect(fitLayout(1000, true, false, 460).sidebarFloats).toBe(false);
  });
  test("the panel covers the window when even the rail layout is too tight", () => {
    expect(fitLayout(780, false, true, 460).paneFloats).toBe(true);
    expect(fitLayout(1100, false, true, 460).paneWidth).toBeGreaterThanOrEqual(PANE_MIN);
  });
  test("bad stored widths fall back to the default", () => {
    expect(fitLayout(1800, false, true, NaN).paneWidth).toBe(460);
    expect(fitLayout(1800, false, true, 0).paneWidth).toBe(460);
  });
});
