import { NextResponse } from "next/server";

import { authenticateAdminRequest } from "@/lib/admin-users";
import { UserVisibleError } from "@/lib/errors";
import { getSupabaseServerClient } from "@/lib/supabase/server";
import { getWinterEnabled, setWinterEnabled } from "@/lib/winter-settings";

export const runtime = "nodejs";

function json(payload: unknown, status = 200) {
  return NextResponse.json(payload, { status, headers: { "Cache-Control": "no-store" } });
}

function errorResponse(error: unknown) {
  if (error instanceof UserVisibleError) return json({ error: error.message }, error.status);
  return json({ error: "Die Wintereinstellung konnte nicht verarbeitet werden." }, 500);
}

async function requireAdmin(request: Request) {
  const supabase = getSupabaseServerClient();
  if (!supabase) throw new UserVisibleError("Administration ist derzeit nicht verfügbar.", 503);
  const user = await authenticateAdminRequest(request, supabase);
  return { supabase, user };
}

export async function GET(request: Request) {
  try {
    const { supabase } = await requireAdmin(request);
    return json({ winterEnabled: await getWinterEnabled(supabase) });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function PUT(request: Request) {
  try {
    const { supabase, user } = await requireAdmin(request);
    const body: unknown = await request.json().catch(() => null);
    if (
      !body || typeof body !== "object" || Array.isArray(body)
      || Object.keys(body).length !== 1 || !("winterEnabled" in body)
      || typeof body.winterEnabled !== "boolean"
    ) {
      throw new UserVisibleError("Die Anfrage muss genau den Schalter winterEnabled als Wahrheitswert enthalten.", 400);
    }
    return json({ winterEnabled: await setWinterEnabled(supabase, user.id, body.winterEnabled) });
  } catch (error) {
    return errorResponse(error);
  }
}
