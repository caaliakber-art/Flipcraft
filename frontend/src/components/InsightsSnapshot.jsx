import { useEffect, useState } from "react";
import { Copy, Download, Loader2, Share2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog";

/* The library's progress as one image for a colleague's phone. Counts only: no reader, company,
   question or email is ever drawn here, so it can be passed on. */
const W = 1080, H = 1350, P = 72;
const INK = "#ffffff", SOFT = "#a9c3dd", BAR = "#6aa9ea", RULE = "rgba(169,195,221,0.28)";
const font = (w, size) => `${w} ${size}px Roboto, "Segoe UI", Helvetica, Arial, sans-serif`;
const loadImage = (src) => new Promise((res) => { const im = new Image(); im.onload = () => res(im); im.onerror = () => res(null); im.src = src; });
const change = (now, before, unit = "") => (before === null || before === undefined ? "" : now === before ? "same as the issue before" : `${now > before ? "+" : ""}${now - before}${unit} on the issue before`);

async function draw(d) {
  const cv = document.createElement("canvas"); cv.width = W; cv.height = H;
  const x = cv.getContext("2d");
  try { await document.fonts?.ready; } catch { /* fonts optional */ }
  const g = x.createLinearGradient(0, 0, 0, H); g.addColorStop(0, "#204262"); g.addColorStop(1, "#0a1626");
  x.fillStyle = g; x.fillRect(0, 0, W, H);
  x.textBaseline = "top";
  const text = (t, tx, ty, w, size, color = INK, align = "left", max = W) => {
    x.font = font(w, size); x.fillStyle = color; x.textAlign = align;
    let s = String(t);
    if (x.measureText(s).width > max) { while (s.length > 1 && x.measureText(`${s}…`).width > max) s = s.slice(0, -1); s = `${s.trimEnd()}…`; }
    x.fillText(s, tx, ty); x.textAlign = "left";
  };
  const bar = (bx, by, w, h, r) => { x.fillStyle = BAR; x.beginPath(); x.roundRect(bx, by, w, h, r); x.fill(); };

  const mark = await loadImage("/insight-logo.svg");
  if (mark) x.drawImage(mark, P, P - 10, 220, 220 * (mark.naturalHeight || 235) / (mark.naturalWidth || 515));
  text(new Date().toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" }), W - P, P + 6, 400, 28, SOFT, "right");
  text("SDU Monthly Communique", P, 196, 500, 54);
  text(`${d.people.toLocaleString()} ${d.people === 1 ? "person has" : "people have"} read it so far`, P, 266, 400, 32, SOFT);

  // four headline numbers
  const k = d.kpis, half = (W - 2 * P) / 2;
  [[k.readers_latest, d.latest ? `readers of ${d.latest.label}` : "readers of the latest issue", change(k.readers_latest, k.readers_prev)],
    [`${k.readthrough_latest}%`, "of the issue read, on average", change(k.readthrough_latest, k.readthrough_prev, " points")],
    [k.registered, "registered readers", k.registered_new ? `+${k.registered_new} in 30 days` : ""],
    [k.questions_30, "questions asked in 30 days", ""]].forEach(([n, label, more], i) => {
    const cx = P + (i % 2) * half, cy = 344 + Math.floor(i / 2) * 178;
    x.fillStyle = RULE; x.fillRect(cx, cy, half - 32, 2);
    text(n, cx, cy + 18, 500, 72);
    text(label, cx, cy + 98, 400, 28, INK, "left", half - 40);
    if (more) text(more, cx, cy + 134, 400, 24, SOFT, "left", half - 40);
  });

  // readers of each monthly issue
  const rows = d.issues.filter((i) => i.shelf === "monthly").slice(-8);
  let y = 722;
  text("Readers, issue by issue", P, y, 500, 30);
  if (rows.length) {
    const top = Math.max(1, ...rows.map((r) => r.readers)), step = (W - 2 * P) / rows.length, base = y + 232, tall = 140;
    rows.forEach((r, i) => {
      const cx = P + step * (i + 0.5), h = r.readers ? Math.max(4, (r.readers / top) * tall) : 0, w = Math.min(64, step * 0.55);
      if (h) bar(cx - w / 2, base - h, w, h, [Math.min(6, h), Math.min(6, h), 0, 0]);
      text(r.readers, cx, base - h - 34, 500, 24, INK, "center");
      const when = r.date ? new Date(`${r.date}-01T00:00:00`).toLocaleDateString("en-GB", { month: "short", year: "2-digit" }) : r.label;
      text(when, cx, base + 12, 400, 22, SOFT, "center", step - 6);
    });
    x.fillStyle = RULE; x.fillRect(P, base, W - 2 * P, 2);
  }

  // what they read, and the industries they are in
  y = 1026;
  [["Most read, page views", d.sections, "No pages read yet"], ["Readers’ industries", d.industries, "Not given yet"]].forEach(([title, list, none], c) => {
    const cx = P + c * half, w = half - 40, few = list.slice(0, 3), top = Math.max(1, ...few.map((r) => r.n));
    text(title, cx, y, 500, 30);
    if (!few.length) text(none, cx, y + 52, 400, 26, SOFT);
    few.forEach((r, i) => {
      const ry = y + 50 + i * 54;
      text(r.name, cx, ry, 400, 25, INK, "left", w - 80); text(r.n, cx + w, ry, 400, 25, SOFT, "right");
      bar(cx, ry + 34, Math.max(6, (r.n / top) * w), 6, 3);
    });
  });
  x.fillStyle = RULE; x.fillRect(P, H - 96, W - 2 * P, 2);
  text("Integrity. Insight. Impact.", P, H - 74, 500, 26);
  text("Counts only, no reader is named", W - P, H - 74, 400, 24, SOFT, "right");
  return new Promise((res) => cv.toBlob(res, "image/png"));
}

export function SnapshotDialog({ d, onClose }) {
  const [img, setImg] = useState(null); // { blob, url }
  useEffect(() => {
    let live = true, url = "";
    draw(d).then((blob) => { if (!live || !blob) return; url = URL.createObjectURL(blob); setImg({ blob, url }); }).catch(() => live && toast.error("The snapshot couldn't be made. Please try again."));
    return () => { live = false; if (url) URL.revokeObjectURL(url); };
  }, [d]);
  const name = `sdu-communique-${new Date().toISOString().slice(0, 10)}.png`;
  const file = img && new File([img.blob], name, { type: "image/png" });
  const canShare = !!file && !!navigator.canShare?.({ files: [file] });
  const canCopy = !!navigator.clipboard?.write && typeof window.ClipboardItem !== "undefined";
  const share = () => navigator.share({ files: [file] }).catch((e) => { if (e?.name !== "AbortError") toast.error("Sharing didn't open. Download the image instead."); });
  const copy = () => navigator.clipboard.write([new window.ClipboardItem({ "image/png": img.blob })]).then(() => toast.success("Copied. Paste it into WhatsApp, Teams or an email.")).catch(() => toast.error("This browser didn't allow copying. Download the image instead."));
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md bg-[#0B0F17] border-white/10 text-slate-50 max-h-[96dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Snapshot to share</DialogTitle>
          <DialogDescription className="text-slate-400">Today's numbers as one image. It has no reader names, companies or questions.</DialogDescription>
        </DialogHeader>
        {img ? <img src={img.url} alt="Snapshot of the Communique's progress" className="w-full max-h-[62dvh] object-contain" data-testid="snapshot-image" /> : <div className="h-64 grid place-items-center"><Loader2 className="w-5 h-5 animate-spin text-slate-500" /></div>}
        <div className="flex flex-wrap gap-2">
          {canShare && <Button onClick={share} data-testid="snapshot-share"><Share2 className="w-4 h-4 mr-2" />Share</Button>}
          {canCopy && <Button variant={canShare ? "secondary" : "default"} disabled={!img} onClick={copy} data-testid="snapshot-copy"><Copy className="w-4 h-4 mr-2" />Copy image</Button>}
          {img && <Button variant="secondary" asChild><a href={img.url} download={name} data-testid="snapshot-download"><Download className="w-4 h-4 mr-2" />Download</a></Button>}
        </div>
      </DialogContent>
    </Dialog>
  );
}
