import type { SupabaseClient } from "@supabase/supabase-js";

import { UserVisibleError } from "./errors";

type SettingsClient = Pick<SupabaseClient, "from">;

export async function getWinterEnabled(supabase: SettingsClient): Promise<boolean> {
  const { data, error } = await supabase
    .from("winter_settings")
    .select("enabled")
    .eq("id", true)
    .abortSignal(AbortSignal.timeout(2500))
    .single();

  if (error || typeof data?.enabled !== "boolean") {
    throw new UserVisibleError("Die Wintereinstellung konnte nicht geladen werden.", 503);
  }
  return data.enabled;
}

export async function setWinterEnabled(supabase: SettingsClient, userId: string, enabled: boolean): Promise<boolean> {
  const { data, error } = await supabase
    .from("winter_settings")
    .update({ enabled, updated_at: new Date().toISOString(), updated_by: userId })
    .eq("id", true)
    .select("enabled")
    .single();

  if (error || data?.enabled !== enabled) {
    throw new UserVisibleError("Die Wintereinstellung konnte nicht gespeichert werden.", 503);
  }
  return data.enabled;
}
