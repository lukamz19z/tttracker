import { useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import { normalizeMemberMarks } from "../../../lib/quality/member-marks";
import { qualityStyles as q } from "@/components/quality/QualityShell";

export function MemberMarksInput({ value, onChange, disabled = false }: { value: string[]; onChange: (value: string[]) => void; disabled?: boolean }) {
  const [draft, setDraft] = useState("");
  const add = (raw = draft) => {const marks=normalizeMemberMarks(raw);if(marks.length){onChange(normalizeMemberMarks([...value,...marks]));setDraft("");}};
  return <View style={{gap:8}}>
    <Text style={q.fieldLabel}>Member marks</Text>
    <View style={{flexDirection:"row",flexWrap:"wrap",gap:6}}>{value.length?value.map(mark=><View key={mark} style={{flexDirection:"row",alignItems:"center",gap:5,backgroundColor:"#e2e8f0",borderRadius:16,paddingHorizontal:10,paddingVertical:5}}><Text>{mark}</Text><Pressable disabled={disabled} onPress={()=>onChange(value.filter(entry=>entry!==mark))}><Text style={{fontWeight:"800"}}>×</Text></Pressable></View>):<Text style={q.muted}>Not Assigned</Text>}</View>
    <View style={{flexDirection:"row",gap:8,alignItems:"center"}}><TextInput editable={!disabled} value={draft} onChangeText={text=>{if(/[,;]$/.test(text))add(text);else setDraft(text);}} onSubmitEditing={()=>add()} returnKeyType="done" placeholder="Add member mark" style={[q.input,{flex:1}]} /><Pressable disabled={disabled||!draft.trim()} onPress={()=>add()} style={q.secondary}><Text>Add</Text></Pressable></View>
  </View>;
}
