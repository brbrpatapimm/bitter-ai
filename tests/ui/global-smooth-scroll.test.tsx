// @vitest-environment jsdom
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { GlobalSmoothScroll, findSmoothScrollTarget } from "@/components/global-smooth-scroll";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function makeScrollableDiv(scrollHeight = 600, clientHeight = 200, scrollTop = 0) {
  const div = document.createElement("div");
  div.style.overflowY = "auto";
  Object.defineProperty(div, "scrollHeight", { value: scrollHeight, configurable: true });
  Object.defineProperty(div, "clientHeight", { value: clientHeight, configurable: true });
  div.scrollTop = scrollTop;
  return div;
}

describe("GlobalSmoothScroll 60fps wheel momentum", () => {
  it("targets standard overflow-y-auto containers and skips Monaco, xterm, and SmoothScrollArea", () => {
    const standard = makeScrollableDiv();
    const child = document.createElement("span");
    standard.appendChild(child);
    document.body.appendChild(standard);
    expect(findSmoothScrollTarget(child, 100)).toBe(standard);

    const monaco = makeScrollableDiv();
    monaco.classList.add("monaco-editor");
    const monacoChild = document.createElement("div");
    monaco.appendChild(monacoChild);
    document.body.appendChild(monaco);
    expect(findSmoothScrollTarget(monacoChild, 100)).toBeNull();

    const lenisArea = makeScrollableDiv();
    lenisArea.setAttribute("data-scroll-physics", "lenis-silky-momentum");
    const lenisChild = document.createElement("div");
    lenisArea.appendChild(lenisChild);
    document.body.appendChild(lenisArea);
    expect(findSmoothScrollTarget(lenisChild, 100)).toBeNull();

    standard.remove();
    monaco.remove();
    lenisArea.remove();
  });

  it("animates wheel scroll smoothly across frames, settles cleanly, and yields on pointerdown", () => {
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      frames.push(cb);
      return frames.length;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});

    render(<GlobalSmoothScroll />);

    const panel = makeScrollableDiv(800, 200, 0);
    const inner = document.createElement("div");
    panel.appendChild(inner);
    document.body.appendChild(panel);

    const wheelEvt = new WheelEvent("wheel", { deltaY: 100, bubbles: true, cancelable: true });
    inner.dispatchEvent(wheelEvt);
    expect(wheelEvt.defaultPrevented).toBe(true);
    expect(frames.length).toBe(1);

    // Step several 16.6ms (60fps) frames
    let ts = performance.now();
    for (let i = 0; i < 40 && frames.length > 0; i++) {
      ts += 16.6;
      const next = frames.shift()!;
      next(ts);
    }
    expect(panel.scrollTop).toBeGreaterThan(95);
    expect(panel.scrollTop).toBeLessThanOrEqual(110);

    // Trigger another scroll and interrupt with pointerdown
    const wheelEvt2 = new WheelEvent("wheel", { deltaY: 100, bubbles: true, cancelable: true });
    inner.dispatchEvent(wheelEvt2);
    window.dispatchEvent(new Event("pointerdown"));
    const beforeInterrupt = panel.scrollTop;
    while (frames.length > 0) {
      ts += 16.6;
      frames.shift()!(ts);
    }
    expect(panel.scrollTop).toBe(beforeInterrupt);

    panel.remove();
  });
});
