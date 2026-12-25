import { useSearchParams } from "react-router-dom";
import { BookOpen, LogOut } from "lucide-react";
import { Button } from "../components/ui/button";
import { Inbox } from "../components/Inbox";
import { TeamAlerts } from "../components/TeamAlerts";
import { ChangePassword } from "../components/Team";
import { useAuth } from "../lib/auth";

/* What someone who answers comments for SDU sees in place of the dashboard: the comments, their
   notifications and the way to the Communique itself. */
export default function Responder({ account }) {
  const { logout } = useAuth();
  const [params] = useSearchParams();
  const lib = account.library;
  return (
    <div className="min-h-screen bg-[#0B0F17] text-slate-50" data-testid="responder">
      <header className="border-b border-white/10 sticky top-0 bg-[#0B0F17]/90 backdrop-blur z-10">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 h-16 flex items-center gap-2">
          <span className="font-display font-semibold truncate mr-auto">{lib?.title || "Comments"}</span>
          <TeamAlerts me={account.user.id} />
          {lib && <Button variant="secondary" size="sm" asChild><a href={`/library/${lib.slug}`}><BookOpen className="w-4 h-4 mr-1.5" />Read</a></Button>}
          <Button variant="ghost" size="icon" onClick={logout} title="Sign out" aria-label="Sign out"><LogOut className="w-4 h-4" /></Button>
        </div>
      </header>
      <main className="max-w-3xl mx-auto px-4 sm:px-6 py-6 space-y-4">
        <div>
          <h1 className="font-display text-lg font-semibold">Comments</h1>
          <p className="text-sm text-slate-400">Your replies carry the SDU name.</p>
        </div>
        {lib ? <Inbox id={lib.id} lib={lib} focus={params.get("c")} /> : <p className="text-sm text-slate-400">There is nothing to answer yet.</p>}
      </main>
      {account.user.must_change && <ChangePassword open forced onClose={(ok) => ok && window.location.reload()} />}
    </div>
  );
}
