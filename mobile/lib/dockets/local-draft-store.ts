import { getCache, setCache } from "@/lib/offline/db";
import type { DailyDocketDraft } from "@/types/daily-dockets";

export type LocalDailyDocketDraft = {
  draft: DailyDocketDraft;
  savedAt: string;
};

function key(userId: string, projectId: string) {
  return `daily-docket:local-drafts:v1:${userId}:${projectId}`;
}

export async function listLocalDailyDocketDrafts(userId: string, projectId: string) {
  return (await getCache<LocalDailyDocketDraft[]>(key(userId, projectId)))?.value ?? [];
}

export async function saveLocalDailyDocketDraft(userId: string, projectId: string, draft: DailyDocketDraft) {
  const drafts = await listLocalDailyDocketDrafts(userId, projectId);
  const next = { draft, savedAt: new Date().toISOString() };
  await setCache(key(userId, projectId), [next, ...drafts.filter((item) => item.draft.docketId !== draft.docketId)]);
}

export async function removeLocalDailyDocketDraft(userId: string, projectId: string, docketId: string) {
  const drafts = await listLocalDailyDocketDrafts(userId, projectId);
  await setCache(key(userId, projectId), drafts.filter((item) => item.draft.docketId !== docketId));
}
