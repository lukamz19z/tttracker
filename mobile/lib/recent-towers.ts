import AsyncStorage from "@react-native-async-storage/async-storage";

export type RecentTower = { id: string; label: string; openedAt: string };

function recentKey(userId: string, projectId: string) {
  return `tttracker:recent-towers:v1:${userId}:${projectId}`;
}

export async function recordRecentTower(userId: string, projectId: string, tower: Pick<RecentTower, "id" | "label">) {
  if (!userId || !projectId || !tower.id || !tower.label) return;
  const key = recentKey(userId, projectId);
  let current: RecentTower[] = [];
  try {
    const raw = await AsyncStorage.getItem(key);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    if (Array.isArray(parsed)) current = parsed.filter((item): item is RecentTower => Boolean(item && typeof item === "object" && typeof item.id === "string" && typeof item.label === "string"));
  } catch { /* A malformed recent list is safely replaced by this visit. */ }
  const next = [{ ...tower, openedAt: new Date().toISOString() }, ...current.filter(item => item.id !== tower.id)].slice(0, 5);
  await AsyncStorage.setItem(key, JSON.stringify(next));
}

export async function readRecentTowers(userId: string, projectId: string): Promise<RecentTower[]> {
  if (!userId || !projectId) return [];
  try {
    const raw = await AsyncStorage.getItem(recentKey(userId, projectId));
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((item): item is RecentTower => Boolean(item && typeof item === "object" && typeof item.id === "string" && typeof item.label === "string")).slice(0, 5) : [];
  } catch { return []; }
}
