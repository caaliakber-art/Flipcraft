import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Eye, EyeOff, Film, Loader2, Pin, PinOff, Trash2, Upload } from "lucide-react";
import { Input } from "./ui/input";
import { api, errMsg, fileUrl } from "../lib/api";

/* Video Spots: short clips the team adds (reels cut from a podcast, a colleague explaining a
   change). They play in the readers' Spots, between the written ones. */
const MAX_MB = 150;
const fmtLen = (s) => (s ? `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}` : "");

// Read the clip in the browser: its length, its shape, and a still for the cover.
function readClip(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const v = document.createElement("video");
    v.muted = true; v.playsInline = true; v.preload = "auto"; v.src = url;
    const fail = () => { URL.revokeObjectURL(url); reject(new Error("This video can't be read here. Try an MP4 (H.264).")); };
    v.onerror = fail;
    v.onloadedmetadata = () => { v.currentTime = Math.min(1, (v.duration || 2) / 3); };
    v.onseeked = () => {
      const w = v.videoWidth; const h = v.videoHeight;
      if (!w || !h) return fail();
      const scale = Math.min(1, 720 / Math.max(w, h));
      const c = document.createElement("canvas"); c.width = Math.round(w * scale); c.height = Math.round(h * scale);
      c.getContext("2d").drawImage(v, 0, 0, c.width, c.height);
      c.toBlob((blob) => { URL.revokeObjectURL(url); resolve({ duration: v.duration || 0, width: w, height: h, poster: blob }); }, "image/jpeg", 0.85);
    };
  });
}

async function uploadMedia(blob, name, onProgress) {
  const fd = new FormData();
  fd.append("file", blob, name);
  const { data } = await api.post("/media", fd, { onUploadProgress: (e) => onProgress?.(e.total ? e.loaded / e.total : 0) });
  return data.path;
}

export function SpotVideos({ id, items }) {
  const [rows, setRows] = useState(null);
  const [file, setFile] = useState(null);
  const [form, setForm] = useState({ title: "", caption: "", flipbook_id: "", page: "" });
  const [busy, setBusy] = useState(null); // null | progress 0..1
  const pick = useRef(null);
  const load = useCallback(() => api.get(`/libraries/${id}/reels`).then((r) => setRows(r.data)).catch((e) => { setRows([]); toast.error(errMsg(e)); }), [id]);
  useEffect(() => { load(); }, [load]);

  const choose = (f) => {
    if (!f) return;
    if (!/^video\/(mp4|webm|quicktime)$/.test(f.type)) return toast.error("Choose an MP4, WEBM or MOV video");
    if (f.size > MAX_MB * 1024 * 1024) return toast.error(`Keep videos under ${MAX_MB} MB. A one-minute reel at 1080p is usually 20 to 60 MB.`);
    setFile(f);
    if (!form.title) setForm((x) => ({ ...x, title: f.name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").slice(0, 140) }));
  };

  const add = async () => {
    if (!file || form.title.trim().length < 2) return;
    setBusy(0);
    try {
      const clip = await readClip(file);
      const video = await uploadMedia(file, file.name, (p) => setBusy(p * 0.95));
      const poster = await uploadMedia(clip.poster, "cover.jpg");
      await api.post(`/libraries/${id}/reels`, {
        video, poster, title: form.title.trim(), caption: form.caption.trim(), duration: Math.round(clip.duration * 10) / 10,
        width: clip.width, height: clip.height, flipbook_id: form.flipbook_id, page: form.page ? Math.max(0, Number(form.page) - 1) : 0,
      });
      toast.success("Added to Spots");
      setFile(null); setForm({ title: "", caption: "", flipbook_id: "", page: "" }); if (pick.current) pick.current.value = "";
      load();
    } catch (e) { toast.error(e?.response ? errMsg(e) : e.message); }
    setBusy(null);
  };

  const edit = async (r, ch) => {
    try { const { data } = await api.put(`/libraries/${id}/reels/${r.id}`, ch); setRows((xs) => xs.map((x) => (x.id === r.id ? data : x))); }
    catch (e) { toast.error(errMsg(e)); }
  };
  const remove = async (r) => {
    if (!window.confirm(`Remove "${r.title}" from Spots? Readers won't see it again.`)) return;
    try { await api.delete(`/libraries/${id}/reels/${r.id}`); setRows((xs) => xs.filter((x) => x.id !== r.id)); }
    catch (e) { toast.error(errMsg(e)); }
  };

  return (
    <div className="space-y-6" data-testid="spot-videos">
      <section className="rounded-xl border border-white/10 bg-white/[0.015] p-4 space-y-3">
        <div>
          <h2 className="font-display font-semibold">Add a video to Spots</h2>
          <p className="text-xs text-slate-400 mt-1">Upright (9:16) clips under a minute or two work best: a reel from the podcast, or a colleague explaining one change. Readers see it in Spots between the written ones, newest first.</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <input ref={pick} type="file" accept="video/mp4,video/webm,video/quicktime" className="hidden" onChange={(e) => choose(e.target.files?.[0])} data-testid="reel-file" />
          <button onClick={() => pick.current?.click()} className="h-9 px-4 rounded-md border border-white/15 hover:bg-white/5 text-sm flex items-center gap-2"><Film className="w-4 h-4" />{file ? "Choose another" : "Choose a video"}</button>
          {file && <span className="text-sm text-slate-300 truncate max-w-[50%]">{file.name} · {Math.round(file.size / 1024 / 1024)} MB</span>}
        </div>
        {file && (
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="space-y-1 sm:col-span-2"><span className="text-xs text-slate-400">Title readers see</span>
              <Input value={form.title} maxLength={140} onChange={(e) => setForm({ ...form, title: e.target.value })} data-testid="reel-title" /></label>
            <label className="space-y-1 sm:col-span-2"><span className="text-xs text-slate-400">One or two lines under it (optional)</span>
              <Input value={form.caption} maxLength={600} onChange={(e) => setForm({ ...form, caption: e.target.value })} /></label>
            <label className="space-y-1"><span className="text-xs text-slate-400">Goes with an issue (optional)</span>
              <select value={form.flipbook_id} onChange={(e) => setForm({ ...form, flipbook_id: e.target.value })} className="w-full h-9 rounded-md bg-transparent border border-white/15 px-2 text-sm">
                <option value="">None</option>
                {items.map((i) => <option key={i.flipbook_id} value={i.flipbook_id}>{i.label || i.title}</option>)}
              </select></label>
            <label className="space-y-1"><span className="text-xs text-slate-400">Page in that issue (optional)</span>
              <Input type="number" min={1} value={form.page} disabled={!form.flipbook_id} onChange={(e) => setForm({ ...form, page: e.target.value })} /></label>
            <div className="sm:col-span-2 flex items-center gap-3">
              <button onClick={add} disabled={busy != null || form.title.trim().length < 2} className="h-9 px-4 rounded-md bg-blue-500 hover:bg-blue-400 disabled:opacity-50 text-white text-sm flex items-center gap-2" data-testid="reel-add">
                {busy != null ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}{busy != null ? `Uploading ${Math.round(busy * 100)}%` : "Add to Spots"}
              </button>
              <button onClick={() => { setFile(null); if (pick.current) pick.current.value = ""; }} disabled={busy != null} className="text-sm text-slate-400 hover:text-slate-200">Cancel</button>
            </div>
          </div>
        )}
      </section>

      <section className="space-y-2">
        <h2 className="font-display font-semibold">Videos in Spots</h2>
        {rows == null ? <Loader2 className="w-4 h-4 animate-spin text-slate-400" /> : !rows.length ? <p className="text-sm text-slate-500">None yet.</p> : (
          <ul className="space-y-2">
            {rows.map((r) => {
              const it = items.find((i) => i.flipbook_id === r.flipbook_id);
              return (
                <li key={r.id} className={`flex items-center gap-3 rounded-lg border border-white/10 p-2 ${r.hidden ? "opacity-55" : ""}`} data-testid="reel-row">
                  {r.poster ? <img src={fileUrl(r.poster)} alt="" className="w-12 h-[72px] object-cover rounded" /> : <span className="w-12 h-[72px] rounded bg-white/5 grid place-items-center"><Film className="w-4 h-4" /></span>}
                  <div className="min-w-0 flex-1">
                    <p className="text-sm text-slate-100 truncate">{r.title}</p>
                    <p className="text-xs text-slate-500 truncate">{[fmtLen(r.duration), it ? `${it.label || it.title}${r.page ? `, page ${r.page + 1}` : ""}` : "", r.pinned ? "Shown first" : "", r.hidden ? "Hidden from readers" : ""].filter(Boolean).join(" · ")}</p>
                  </div>
                  <button title={r.pinned ? "Stop showing first" : "Show first in Spots"} onClick={() => edit(r, { pinned: !r.pinned })} className="w-8 h-8 grid place-items-center rounded hover:bg-white/5">{r.pinned ? <PinOff className="w-4 h-4" /> : <Pin className="w-4 h-4" />}</button>
                  <button title={r.hidden ? "Show to readers" : "Hide from readers"} onClick={() => edit(r, { hidden: !r.hidden })} className="w-8 h-8 grid place-items-center rounded hover:bg-white/5">{r.hidden ? <Eye className="w-4 h-4" /> : <EyeOff className="w-4 h-4" />}</button>
                  <button title="Remove" onClick={() => remove(r)} className="w-8 h-8 grid place-items-center rounded hover:bg-white/5 text-red-300"><Trash2 className="w-4 h-4" /></button>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
