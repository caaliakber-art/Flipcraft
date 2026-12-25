import { useEffect, useRef, useState } from "react";
import { Loader2, Lock, Send } from "lucide-react";
import { toast } from "sonner";
import { TagBox, tagKeys } from "./TagBox";
import { errMsg, publicApi, staffHeaders } from "../lib/api";
import { showIn } from "../lib/scroll";

/* The reply box, right under the conversation it answers. A colleague chooses between answering
   the reader and leaving a note only SDU sees, which is where one tags a colleague to answer. */
export function ReplyBox({ slug, root, viewer, onDone, onCancel, onError }) {
  const staff = viewer?.kind === "staff";
  const split = staff && (root.author_kind === "reader" || root.audience === "public");
  const [text, setText] = useState("");
  const [tags, setTags] = useState([]);
  const [people, setPeople] = useState(null);
  const [note, setNote] = useState(false);
  const [busy, setBusy] = useState(false);
  const box = useRef(null);
  useEffect(() => { showIn(box.current); }, []);
  useEffect(() => {
    let live = true;
    publicApi.get(`/public/libraries/${slug}/mentions`, { params: { parent: root.id, internal: note }, headers: staffHeaders() }).then((r) => live && setPeople(r.data)).catch(() => {});
    return () => { live = false; };
  }, [slug, root.id, note]);
  const everyone = root.audience === "public";
  const who = (root.author_name || "the reader").split(" ")[0];
  const asksColleague = split && !note && tags.some((t) => t.team && text.includes(`@${t.name}`));
  const send = async () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    try {
      const { data } = await publicApi.post(`/public/libraries/${slug}/comments`, { body: text.trim(), parent: root.id, internal: note, mentions: tagKeys(text, tags) }, { headers: staffHeaders() });
      toast.success(data.status === "pending" ? "Sent for approval. Readers see it once a moderator publishes it." : note ? "Note added. Only SDU can see it." : "Reply sent");
      onDone();
    } catch (e) { setBusy(false); if (!onError?.(e)) toast.error(errMsg(e)); }
  };
  const tab = (on) => `h-7 px-3 rounded-full text-[12px] flex items-center gap-1.5 ${on ? "bg-white text-[#0f1f33]" : "border border-white/15 text-white/75 hover:bg-white/10"}`;
  return (
    <div ref={box} className={`mt-3 rounded-xl border p-2.5 space-y-2 ${note ? "border-[#8fb7ff]/40 bg-[#8fb7ff]/[0.07]" : "border-white/15 bg-black/15"}`} data-testid="reply-box">
      {split && <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Who sees this reply">
        <button type="button" role="radio" aria-checked={!note} onClick={() => setNote(false)} className={tab(!note)} data-testid="reply-reader">{everyone ? "Reply to all readers" : `Reply to ${who}`}</button>
        <button type="button" role="radio" aria-checked={note} onClick={() => setNote(true)} className={tab(note)} data-testid="reply-internal"><Lock className="w-3 h-3" />Note to SDU only</button>
      </div>}
      <TagBox value={text} onChange={setText} tags={tags} onTags={setTags} people={people} canAdd={!!viewer?.owner} rows={3} autoFocus
        placeholder={staff ? "Type @ to tag someone" : "Your reply"} testid="reply-body"
        className="block w-full rounded-lg bg-black/25 border border-white/15 px-3 py-2 pr-10 text-[14px] text-white placeholder:text-white/35 focus:outline-none focus:border-[#9db8d4] resize-none" />
      {asksColleague && <p className="text-[12px] text-amber-200/90 leading-snug" data-testid="reply-warn">{everyone ? "Every reader" : who} will see this. Asking a colleague? <button type="button" onClick={() => setNote(true)} className="underline underline-offset-2 hover:text-white">Keep it inside SDU</button></p>}
      <div className="flex justify-end gap-2">
        <button type="button" onClick={onCancel} className="h-8 px-3 rounded-full text-[12.5px] text-white/70 hover:bg-white/10">Cancel</button>
        <button type="button" onClick={send} disabled={busy || !text.trim()} className="h-8 px-3.5 rounded-full bg-white text-[#0f1f33] text-[12.5px] font-medium flex items-center gap-1.5 disabled:opacity-50" data-testid="reply-send">{busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}{note ? "Add note" : "Reply"}</button>
      </div>
    </div>
  );
}
