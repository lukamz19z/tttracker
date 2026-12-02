"use client";

import { useState } from "react";
import { normalizeMemberMarks } from "@/lib/quality/member-marks";

export function MemberMarksField({ value, onChange, disabled = false }: { value: string[]; onChange: (value: string[]) => void; disabled?: boolean }) {
  const [draft, setDraft] = useState("");
  function add(raw = draft) {
    const marks = normalizeMemberMarks(raw);
    if (!marks.length) return;
    onChange(normalizeMemberMarks([...value, ...marks]));
    setDraft("");
  }
  return <div className="space-y-2">
    <label className="block text-sm font-medium text-slate-700">Member marks</label>
    <div className="flex flex-wrap gap-2">
      {value.map(mark => <span key={mark} className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-3 py-1 text-sm text-slate-800">
        {mark}<button type="button" disabled={disabled} aria-label={`Remove member ${mark}`} onClick={() => onChange(value.filter(item => item !== mark))} className="font-bold text-slate-500 disabled:opacity-40">×</button>
      </span>)}
      {!value.length && <span className="text-sm text-slate-500">Not Assigned</span>}
    </div>
    <div className="flex gap-2">
      <input value={draft} disabled={disabled} onChange={event => {const raw=event.target.value;if(/[,;]$/.test(raw)){add(raw);}else setDraft(raw);}} onKeyDown={event => {if(event.key==="Enter"){event.preventDefault();add();}}} className="min-w-0 flex-1 rounded border border-slate-300 px-3 py-2 text-sm" placeholder="Add member mark" />
      <button type="button" disabled={disabled || !draft.trim()} onClick={() => add()} className="rounded border border-slate-300 px-3 py-2 text-sm disabled:opacity-50">Add</button>
    </div>
    <p className="text-xs text-slate-500">Separate multiple marks with commas or semicolons.</p>
  </div>;
}
