import { useState } from "react";
import { toast } from "sonner";
import { Loader2, Trash2 } from "lucide-react";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "./ui/alert-dialog";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { api, errMsg } from "../lib/api";
import { useAuth } from "../lib/auth";

const count = (n, one, many = `${one}s`) => `${n.toLocaleString("en-IN")} ${n === 1 ? one : many}`;
const tidy = (s) => s.trim().split(/\s+/).join(" ");

/* Deletes a whole library for good. Owners only, never while it holds issues, and only once its
   name has been typed. The server checks all three again. */
export function RemoveLibrary({ id, onRemoved }) {
  const owner = useAuth()?.account?.user?.role === "owner";
  const [d, setD] = useState(null);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  if (!owner) return null;
  const ask = async () => {
    setBusy(true);
    try { const r = await api.get(`/libraries/${id}/remove`); setD(r.data); setName(""); setOpen(true); } catch (e) { toast.error(errMsg(e)); }
    setBusy(false);
  };
  const remove = async (e) => {
    e.preventDefault();
    setBusy(true);
    try { await api.post(`/libraries/${id}/remove`, { name }); toast.success(`${d.title} is deleted`); onRemoved(); } catch (err) { toast.error(errMsg(err)); setBusy(false); }
  };
  const match = d && tidy(name) === tidy(d.title);
  return (
    <div className="rounded-xl border border-red-400/25 p-5 space-y-3" data-testid="remove-library-card">
      <h2 className="font-semibold flex items-center gap-2"><Trash2 className="w-4 h-4" />Delete this library</h2>
      <p className="text-sm text-slate-400">For a library you no longer need, such as a trial. Its readers go with it. A library that holds issues can't be deleted.</p>
      <Button variant="secondary" className="w-full text-red-300" onClick={ask} disabled={busy} data-testid="remove-library">{busy && !open && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}Delete library</Button>
      <AlertDialog open={open} onOpenChange={(o) => !busy && setOpen(o)}>
        <AlertDialogContent className="bg-[#131B2E] border-white/10">
          {d?.issues > 0 ? (
            <>
              <AlertDialogHeader>
                <AlertDialogTitle className="break-words">{d.title} can't be deleted</AlertDialogTitle>
                <AlertDialogDescription data-testid="remove-library-refused">It holds {count(d.issues, "issue")} and {count(d.readers, "reader")}. To delete it, first take every issue out on the Issues tab and save. Nothing has been changed.</AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter><AlertDialogCancel>Close</AlertDialogCancel></AlertDialogFooter>
            </>
          ) : d && (
            <form onSubmit={remove} className="space-y-4">
              <AlertDialogHeader>
                <AlertDialogTitle className="break-words">Delete {d.title}?</AlertDialogTitle>
                <AlertDialogDescription asChild>
                  <div className="space-y-2">
                    <p className="text-slate-200" data-testid="remove-library-counts">This removes {count(d.readers, "reader")}, {count(d.comments, "comment")}, {count(d.questions, "question")} and {count(d.videos, "Spots video")}.</p>
                    <p>Everything kept about those readers in this library goes too: their profiles, desks, reading history, invitations and any files your team added. Links to the library stop working. Your other libraries are not touched.</p>
                    <p>This can't be undone.</p>
                  </div>
                </AlertDialogDescription>
              </AlertDialogHeader>
              <label className="block space-y-1.5 text-sm">
                <span>Type <b className="break-words">{d.title}</b> to confirm</span>
                <Input value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" autoCapitalize="off" spellCheck={false} data-testid="remove-library-name" />
              </label>
              <AlertDialogFooter>
                <AlertDialogCancel type="button" disabled={busy}>Cancel</AlertDialogCancel>
                <Button type="submit" className="bg-red-600 hover:bg-red-700 text-white" disabled={!match || busy} data-testid="remove-library-confirm">{busy && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}Delete for good</Button>
              </AlertDialogFooter>
            </form>
          )}
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
