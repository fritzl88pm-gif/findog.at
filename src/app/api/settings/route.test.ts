import { beforeEach, describe, expect, it, vi } from "vitest";

import { isAdminUser } from "@/lib/admin-auth";
import { authenticateSupabaseRequest } from "@/lib/auth/server";
import { UserVisibleError } from "@/lib/errors";
import { getSupabaseServerClient } from "@/lib/supabase/server";
import { getWinterEnabled } from "@/lib/winter-settings";
import { GET } from "./route";

vi.mock("@/lib/admin-auth", () => ({ isAdminUser: vi.fn() }));
vi.mock("@/lib/auth/server", () => ({ authenticateSupabaseRequest: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ getSupabaseServerClient: vi.fn() }));
vi.mock("@/lib/winter-settings", () => ({ getWinterEnabled: vi.fn() }));

describe("GET /api/settings", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(getSupabaseServerClient).mockReturnValue({ auth: {} } as never);
    vi.mocked(authenticateSupabaseRequest).mockResolvedValue({ id: "user-1" });
  });

  it("returns only the user's admin capability and the global winter flag", async () => {
    vi.mocked(isAdminUser).mockResolvedValue(false);
    vi.mocked(getWinterEnabled).mockResolvedValue(true);
    const response = await GET(new Request("https://findog.at/api/settings", {
      headers: { Authorization: "Bearer token" },
    }));
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    await expect(response.json()).resolves.toEqual({ isAdmin: false, winterEnabled: true });
  });

  it("keeps admin access available if the winter setting fails", async () => {
    vi.mocked(isAdminUser).mockResolvedValue(true);
    vi.mocked(getWinterEnabled).mockRejectedValue(new Error("offline"));
    const response = await GET(new Request("https://findog.at/api/settings"));
    await expect(response.json()).resolves.toEqual({ isAdmin: true, winterEnabled: false });
  });

  it("checks authentication before fetching the winter setting", async () => {
    vi.mocked(authenticateSupabaseRequest).mockRejectedValue(new UserVisibleError("Bitte anmelden.", 401));
    const response = await GET(new Request("https://findog.at/api/settings"));
    expect(response.status).toBe(401);
    expect(getWinterEnabled).not.toHaveBeenCalled();
  });
});
