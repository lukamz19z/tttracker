import { supabase } from "@/lib/supabase";

export type MobileNotification = {
  id: string;
  event_type: string;
  title: string;
  message: string;
  severity: string;
  read_at: string | null;
  archived_at: string | null;
  action_route: string | null;
  action_params: Record<string, unknown> | null;
  created_at: string;
};
export type MobileNotificationSummary = { unreadCount: number; criticalCount: number; warningCount: number; recent: MobileNotification[] };
const EMPTY: MobileNotificationSummary = { unreadCount: 0, criticalCount: 0, warningCount: 0, recent: [] };
const STALE_MS = 120_000;
const snapshots = new Map<string, { at: number; value: MobileNotificationSummary }>();
const requests = new Map<string, Promise<MobileNotificationSummary>>();

export async function getMobileNotificationSummary(userId: string, force = false): Promise<MobileNotificationSummary> {
  if (!userId) return EMPTY;
  const cached = snapshots.get(userId);
  if (!force && cached && Date.now() - cached.at < STALE_MS) return cached.value;
  const pending = requests.get(userId);
  if (pending) return pending;
  const task = (async () => {
    const { data, count, error } = await supabase.from("user_notifications")
      .select("id,event_type,title,message,severity,read_at,archived_at,action_route,action_params,created_at", { count: "exact" })
      .eq("user_id", userId).is("read_at", null).is("archived_at", null)
      .order("created_at", { ascending: false }).limit(20);
    if (error) throw error;
    const rows = (data ?? []) as MobileNotification[];
    const value = {
      unreadCount: count ?? rows.length,
      criticalCount: rows.filter(row => row.severity === "critical").length,
      warningCount: rows.filter(row => row.severity === "warning").length,
      recent: rows.slice(0, 2),
    };
    snapshots.set(userId, { at: Date.now(), value });
    return value;
  })();
  const tracked = task.finally(() => { if (requests.get(userId) === tracked) requests.delete(userId); });
  requests.set(userId, tracked);
  return tracked;
}

export function invalidateMobileNotificationSummary(userId?: string) {
  if (userId) snapshots.delete(userId);
  else snapshots.clear();
}
