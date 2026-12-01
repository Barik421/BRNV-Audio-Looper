import { useCallback, useEffect, useState } from "react";

export interface Layout {
  libraryWidth: number;
  settingsWidth: number;
  libraryCollapsed: boolean;
  settingsCollapsed: boolean;
}

export const LAYOUT_LIMITS = {
  library: { min: 232, max: 520, default: 320 },
  settings: { min: 256, max: 460, default: 320 },
  mainMin: 440,
  rail: 44,
};

const DEFAULT: Layout = {
  libraryWidth: LAYOUT_LIMITS.library.default,
  settingsWidth: LAYOUT_LIMITS.settings.default,
  libraryCollapsed: false,
  settingsCollapsed: false,
};
const KEY = "brnv.audio-looper.layout.v1";

function load(): Layout {
  try {
    return { ...DEFAULT, ...(JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<Layout>) };
  } catch {
    return DEFAULT;
  }
}

/** Panel sizes and collapse state, remembered between sessions. */
export function useLayout() {
  const [layout, setLayout] = useState<Layout>(load);
  const [windowW, setWindowW] = useState(window.innerWidth);
  useEffect(() => {
    localStorage.setItem(KEY, JSON.stringify(layout));
  }, [layout]);
  useEffect(() => {
    const onResize = () => setWindowW(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  const patch = useCallback((p: Partial<Layout>) => setLayout((l) => ({ ...l, ...p })), []);

  // Effective widths: shrink side panels (settings first) so the arrangement
  // always keeps at least `mainMin` pixels, whatever the window size.
  const { library: L, settings: S, mainMin, rail } = LAYOUT_LIMITS;
  let lib = layout.libraryCollapsed ? rail : layout.libraryWidth;
  let set = layout.settingsCollapsed ? rail : layout.settingsWidth;
  let over = lib + set + mainMin + 2 - windowW;
  if (over > 0 && !layout.settingsCollapsed) {
    const d = Math.min(over, set - S.min);
    set -= d;
    over -= d;
  }
  if (over > 0 && !layout.libraryCollapsed) lib -= Math.min(over, lib - L.min);

  return { layout, patch, libraryWidth: lib, settingsWidth: set, reset: () => setLayout(DEFAULT) };
}
