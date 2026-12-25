import { useState } from "react";
import { toast } from "sonner";
import { Trash2 } from "lucide-react";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "./ui/alert-dialog";
import { api, errMsg } from "../lib/api";
import { useAuth } from "../lib/auth";

/* Clears one question a reader asked, wherever the dashboard shows it. Owners only. */
export function RemoveQuestion({ id, question, onRemoved }) {
  const owner = useAuth()?.account?.user?.role === "owner";
  const [busy, setBusy] = useState(false);
  const remove = async () => {
    setBusy(true);
    try {
      const { data } = await api.post(`/libraries/${id}/questions/remove`, { question });
      toast.success(data.themes_cleared ? "Question removed. Draft the themes again when you need them." : "Question removed");
      onRemoved();
    } catch (e) { toast.error(errMsg(e)); }
    setBusy(false);
  };
  if (!owner) return null;
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <button type="button" disabled={busy} title="Remove question" aria-label={`Remove question: ${question}`} data-testid="remove-question"
          className="shrink-0 grid place-items-center w-8 h-8 -my-1.5 rounded-md text-slate-500 hover:text-red-300 hover:bg-white/5 disabled:opacity-50"><Trash2 className="w-3.5 h-3.5" /></button>
      </AlertDialogTrigger>
      <AlertDialogContent className="bg-[#131B2E] border-white/10">
        <AlertDialogHeader>
          <AlertDialogTitle>Remove this question?</AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="space-y-2">
              <p className="text-slate-200 break-words line-clamp-4">“{question}”</p>
              <p>It goes from Insights, Next issue, Questions and comments, and the reader's details, every time it was asked in these words. Themes drafted since then are cleared too. This can't be undone.</p>
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction className="bg-red-600 hover:bg-red-700" onClick={remove} data-testid="remove-question-confirm">Remove</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
