import { useEffect, useRef, type RefObject } from "react";

// What every window over the app shares: Escape closes only the one on top, Tab stays inside it, and the
// keyboard goes back to where it was when it closes.
const open: symbol[] = [];
const FOCUSABLE = 'a[href], button:not(:disabled), input:not(:disabled):not([hidden]), select:not(:disabled), textarea:not(:disabled), summary, [tabindex]:not([tabindex="-1"])';

export function useOverlay(box: RefObject<HTMLElement | null>, onClose: () => void) {
  const close = useRef(onClose); close.current = onClose;
  const from = useRef(document.activeElement as HTMLElement | null); // read while drawing: a field in the window may take the focus at once
  useEffect(() => {
    const me = Symbol(), before = from.current;
    open.push(me);
    const el = box.current;
    // A field that asked for the focus has it by now; otherwise the window itself takes it, so nothing looks chosen.
    if (el && !el.contains(document.activeElement)) { el.tabIndex = -1; el.focus({ preventScroll: true }); }
    const onKey = (e: KeyboardEvent) => {
      if (open[open.length - 1] !== me) return;
      if (e.key === "Escape" && !e.defaultPrevented) { e.preventDefault(); e.stopPropagation(); close.current(); return; }
      if (e.key !== "Tab" || e.ctrlKey || !box.current) return;
      const list = [...box.current.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((x) => x.offsetParent !== null);
      if (!list.length) { e.preventDefault(); return; }
      const at = document.activeElement, first = list[0], last = list[list.length - 1];
      if (!box.current.contains(at) || (e.shiftKey ? at === first || at === box.current : at === last)) { e.preventDefault(); (e.shiftKey ? last : first).focus(); }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      open.splice(open.indexOf(me), 1);
      if (before?.isConnected && before !== document.body) before.focus({ preventScroll: true });
    };
  }, [box]);
}
