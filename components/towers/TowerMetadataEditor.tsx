"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { createSupabaseBrowser } from "@/lib/supabase";
import { towerMetadataDraft, type TowerMetadataDraft } from "@/lib/towers/metadata";

type Tower = { id: string; name?: string | null; line?: string | null; extra_data?: Record<string, unknown> | null; updated_at?: string | null };

export default function TowerMetadataEditor({ projectId, tower, onSaved }: { projectId: string; tower: Tower; onSaved: (tower: Tower) => void }) {
  const supabase = useMemo(() => createSupabaseBrowser(), []);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<TowerMetadataDraft>(() => towerMetadataDraft(tower.name ?? null, tower.line ?? null, tower.extra_data ?? null));
  const baselineDraft = useRef(draft);
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) {
      const next = towerMetadataDraft(tower.name ?? null, tower.line ?? null, tower.extra_data ?? null);
      baselineDraft.current = next;
      setDraft(next);
    }
  }, [open, tower]);

  function update<K extends keyof TowerMetadataDraft>(key: K, value: TowerMetadataDraft[K]) {
    setDraft((current) => ({ ...current, [key]: value }));
  }

  async function save() {
    setError("");
    if (!draft.name.trim()) { setError("Tower identifier is required."); return; }
    if (draft.weightTonnes.trim() && (!Number.isFinite(Number(draft.weightTonnes)) || Number(draft.weightTonnes) < 0)) {
      setError("Enter a non-negative tower weight in tonnes."); return;
    }
    setSaving(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session?.access_token) throw new Error("Your session has expired. Sign in again and retry.");
      const structuralFieldsEdited = (["towerType", "legA", "legB", "legC", "legD", "height"] as const)
        .filter((field) => draft[field].trim() !== baselineDraft.current[field].trim());
      const response = await fetch(`/api/towers/${encodeURIComponent(tower.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` },
        body: JSON.stringify({ projectId, draft, reason, structuralFieldsEdited }),
      });
      const payload = await response.json() as { error?: string; tower?: Tower };
      if (!response.ok || !payload.tower) throw new Error(payload.error || "Tower details could not be saved.");
      onSaved(payload.tower);
      setOpen(false);
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "Tower details could not be saved.");
    } finally {
      setSaving(false);
    }
  }

  const fields: Array<[keyof TowerMetadataDraft, string, string, string?]> = [
    ["name", "Tower Identifier", "e.g. 1R/2R-42"], ["line", "Line", "e.g. Northern Line"],
    ["towerType", "Tower Type", "e.g. 3DT"], ["legA", "Leg A", ""], ["legB", "Leg B", ""],
    ["legC", "Leg C", ""], ["legD", "Leg D", ""], ["bodyExtension", "Body Extension (m)", "0 = none; e.g. 3; blank = unconfirmed"],
    ["height", "Tower Height (m)", ""], ["weightTonnes", "Total Tower Weight (t)", "e.g. 59.18", "number"],
  ];

  return <>
    <button type="button" onClick={() => { setError(""); setReason(""); setOpen(true); }} className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50">Edit Tower</button>
    {open ? <div className="fixed inset-0 z-[100] flex justify-end bg-slate-950/40" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !saving) setOpen(false); }}>
      <section role="dialog" aria-modal="true" aria-labelledby="tower-edit-title" className="flex h-full w-full max-w-xl flex-col bg-white shadow-2xl">
        <header className="border-b border-slate-200 px-5 py-4">
          <div className="flex items-start justify-between gap-4"><div><h2 id="tower-edit-title" className="text-xl font-bold text-slate-900">Edit Tower</h2><p className="mt-1 text-sm text-slate-500">Enter 0 when no Body Extension exists; leave blank if unconfirmed. Configuration corrections are audited and do not change docket history.</p></div><button type="button" aria-label="Close" disabled={saving} onClick={() => setOpen(false)} className="rounded-lg px-3 py-2 text-slate-500 hover:bg-slate-100">✕</button></div>
        </header>
        <div className="flex-1 space-y-5 overflow-y-auto p-5">
          <div className="grid gap-4 sm:grid-cols-2">{fields.map(([key, label, placeholder, type]) => <label key={key} className="block text-sm font-medium text-slate-700"><span>{label}</span><input type={type || "text"} min={type === "number" ? "0" : undefined} step={type === "number" ? "any" : undefined} value={draft[key]} placeholder={placeholder} onChange={(event) => update(key, event.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2.5 text-slate-900 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100" /></label>)}</div>
          <label className="block text-sm font-medium text-slate-700">Reason for change <span className="font-normal text-slate-400">(required to correct Body Extension on a tower with operational records)</span><textarea value={reason} onChange={(event) => setReason(event.target.value)} rows={3} maxLength={1000} placeholder="For example: confirmed no Body Extension in the approved tower schedule" className="mt-1 w-full resize-y rounded-lg border border-slate-300 px-3 py-2.5 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100" /></label>
          {error ? <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</p> : null}
        </div>
        <footer className="flex justify-end gap-2 border-t border-slate-200 p-4"><button type="button" disabled={saving} onClick={() => setOpen(false)} className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 disabled:opacity-50">Cancel</button><button type="button" disabled={saving} onClick={() => void save()} className="rounded-lg bg-blue-700 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-50">{saving ? "Saving…" : "Save Tower"}</button></footer>
      </section>
    </div> : null}
  </>;
}
