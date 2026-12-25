/* Brings an element into view inside its own scrolling list. Unlike scrollIntoView it leaves the
   page around the list where it is, so the header doesn't slide away. */
export function showIn(el, { center = false, smooth = false } = {}) {
  const box = el?.closest(".lib-scroll");
  if (!box) { el?.scrollIntoView({ block: center ? "center" : "nearest" }); return; }
  const a = el.getBoundingClientRect(), b = box.getBoundingClientRect();
  let by = 0;
  if (center) by = a.top - b.top - Math.max(12, (b.height - a.height) / 2);
  else if (a.bottom > b.bottom) by = Math.min(a.bottom - b.bottom + 12, a.top - b.top - 12);
  if (by) box.scrollBy({ top: by, behavior: smooth ? "smooth" : "auto" });
}
