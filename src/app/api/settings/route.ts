import { NextResponse } from "next/server";

import { isAdminUser } from "@/lib/admin-auth";
import { authenticateSupabaseRequest } from "@/lib/auth/server";
import { UserVisibleError } from "@/lib/errors";
import { getSupabaseServerClient } from "@/lib/supabase/server";
import { getWinterEnabled } from "@/lib/winter-settings";

export const runtime = "nodejs";

export async function GET(request: Request) {
  try {
    const supabase = getSupabaseServerClient();
    if (!supabase) throw new UserVisibleError("Einstellungen sind derzeit nicht verfügbar.", 503);
    const user = await authenticateSupabaseRequest(request, supabase);
    const [isAdmin, winterEnabled] = await Promise.all([
      isAdminUser(supabase, user.id),
      // An unavailable decoration must not prevent access to the administration.
      getWinterEnabled(supabase).catch(() => false),
    ]);
    return NextResponse.json({ isAdmin, winterEnabled }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof UserVisibleError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    return NextResponse.json({ error: "Einstellungen konnten nicht geladen werden." }, { status: 500 });
  }
}
