/* Points a reader at the field that needs another look: a small sideways nudge, a coloured edge
   until they type in it, and the cursor placed there. Readers who prefer less motion get the
   edge and the cursor without the movement. */
export function nudge(el, focus = true) {
  if (!el) return;
  el.setAttribute("aria-invalid", "true");
  el.addEventListener("input", () => el.removeAttribute("aria-invalid"), { once: true });
  if (focus) el.focus({ preventScroll: true });
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
  el.animate?.([0, -4, 3, -2, 0].map((x) => ({ transform: `translateX(${x}px)` })), { duration: 280, easing: "ease-out" });
}

/* The same, for a field the form is about to show: waits until React has drawn it. */
export const nudgeIn = (form, testid) => requestAnimationFrame(() => nudge(form?.querySelector(`[data-testid="${testid}"]`)));

/* onInvalidCapture on a form: the browser reports every empty or mistyped field; only the first moves. */
export const nudgeInvalid = (e) => { if (e.target === e.currentTarget.querySelector("input:invalid, textarea:invalid, select:invalid")) nudge(e.target, false); };
