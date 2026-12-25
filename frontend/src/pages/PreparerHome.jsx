import { useEffect, useState } from "react";
import { Link, Navigate } from "react-router-dom";
import { Loader2, LogOut } from "lucide-react";
import { Button } from "../components/ui/button";
import { api, fileUrl } from "../lib/api";
import { useAuth } from "../lib/auth";

/* Where a preparer lands: straight in the library, or a choice when the firm keeps more than one. */
export default function PreparerHome() {
  const { logout } = useAuth();
  const [libs, setLibs] = useState(null);
  useEffect(() => { api.get("/libraries").then((r) => setLibs(r.data)).catch(() => setLibs(false)); }, []);
  if (libs === null) return <div className="min-h-screen bg-[#0B0F17] grid place-items-center"><Loader2 className="w-6 h-6 text-slate-500 animate-spin" /></div>;
  if (libs && libs.length === 1) return <Navigate to={`/libraries/${libs[0].id}`} replace />;
  return (
    <div className="min-h-screen bg-[#0B0F17] text-slate-50" data-testid="preparer-home">
      <main className="max-w-2xl mx-auto px-6 py-12 space-y-4">
        <div className="flex items-center justify-between">
          <h1 className="font-display text-lg font-semibold">{libs && libs.length ? "What are you working on?" : "Nothing to prepare yet"}</h1>
          <Button variant="ghost" size="icon" onClick={logout} title="Sign out" aria-label="Sign out"><LogOut className="w-4 h-4" /></Button>
        </div>
        {!libs && <p className="text-sm text-slate-400">Couldn't load your work. Refresh the page in a minute.</p>}
        {(libs || []).map((l) => (
          <Link key={l.id} to={`/libraries/${l.id}`} className="flex items-center gap-4 rounded-xl border border-white/10 p-4 hover:border-white/25">
            {l.items[0]?.thumb ? <img src={fileUrl(l.items[0].thumb)} alt="" className="w-10 rounded-sm" /> : <span className="w-10 aspect-[3/4] rounded-sm bg-white/5" />}
            <span><span className="block font-medium">{l.title}</span><span className="block text-sm text-slate-400">{l.items.length} {l.items.length === 1 ? "issue" : "issues"}</span></span>
          </Link>
        ))}
      </main>
    </div>
  );
}
