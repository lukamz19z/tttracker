import { useState } from "react";
import { Pressable, Text } from "react-native";
import { QualityMultiSelect } from "./QualityMultiSelect";
import { qualityLegLabel, toggleQualityLeg } from "../../../lib/quality/leg";
export function QualityLegField({ value, onChange }: { value?: string | null; onChange: (value: string | null) => void }) {
  const [open, setOpen] = useState(false);
  return <><Pressable accessibilityRole="button" onPress={() => setOpen(true)} style={{ minHeight: 48, justifyContent: "center", padding: 10, borderWidth: 1, borderColor: "#cbd5e1", borderRadius: 10 }}><Text>{qualityLegLabel(value)}</Text></Pressable><QualityMultiSelect visible={open} title="Assign tower legs" options={["A","B","C","D"].map(id=>({id,label:`Leg ${id}`}))} selectedIds={[...(value||"")]} onToggle={id=>onChange(toggleQualityLeg(value,id))} onClose={()=>setOpen(false)} emptyMessage="No tower legs available." /></>;
}
