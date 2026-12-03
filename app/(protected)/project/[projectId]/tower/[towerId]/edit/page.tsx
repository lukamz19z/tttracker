import { redirect } from "next/navigation";

/** Legacy URL now returns to Tower Details, where the permission-checked editor lives. */
export default async function LegacyEditTowerRedirect({ params }: { params: Promise<{ projectId: string; towerId: string }> }) {
  const { projectId, towerId } = await params;
  redirect(`/project/${encodeURIComponent(projectId)}/tower/${encodeURIComponent(towerId)}`);
}
