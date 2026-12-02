"use client";
import { qualityLegLabel, toggleQualityLeg } from "@/lib/quality/leg";

export function QualityLegCheckboxes({value,onChange}:{value?:string|null;onChange:(value:string|null)=>void}) {
  return <fieldset className="rounded-xl border border-slate-200 p-3">
    <legend className="px-1 text-sm font-semibold text-slate-700">Tower legs</legend>
    <div className="flex flex-wrap gap-4">
      {["A","B","C","D"].map(leg=><label key={leg} className="inline-flex items-center gap-2 text-sm">
        <input type="checkbox" checked={(value||"").includes(leg)} onChange={()=>onChange(toggleQualityLeg(value,leg))}/>
        Leg {leg}
      </label>)}
      <button type="button" className="text-sm font-semibold text-blue-700 underline" onClick={()=>onChange(null)}>Clear</button>
    </div>
    <p className="mt-2 text-xs text-slate-500">{qualityLegLabel(value)}</p>
  </fieldset>;
}
