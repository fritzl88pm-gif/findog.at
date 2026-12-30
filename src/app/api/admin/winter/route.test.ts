import { beforeEach, describe, expect, it, vi } from "vitest";

import { authenticateAdminRequest } from "@/lib/admin-users";
import { UserVisibleError } from "@/lib/errors";
import { getSupabaseServerClient } from "@/lib/supabase/server";
import { GET, PUT } from "./route";

vi.mock("@/lib/admin-users", () => ({ authenticateAdminRequest: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ getSupabaseServerClient: vi.fn() }));

const url = "https://findog.at/api/admin/winter";
const query = {
  from: vi.fn().mockReturnThis(),
  select: vi.fn().mockReturnThis(),
  eq: vi.fn().mockReturnThis(),
  abortSignal: vi.fn().mockReturnThis(),
  update: vi.fn().mockReturnThis(),
  single: vi.fn(),
};

function put(body: string) {
  return PUT(new Request(url, { method: "PUT", body }));
}

describe("admin winter setting", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getSupabaseServerClient).mockReturnValue(query as never);
    vi.mocked(authenticateAdminRequest).mockResolvedValue({ id: "admin-1" });
  });

  it.each([401, 403])("requires admin authentication before both operations (%i)", async (status) => {
    vi.mocked(authenticateAdminRequest).mockRejectedValue(new UserVisibleError("Nicht berechtigt.", status));
    expect((await GET(new Request(url))).status).toBe(status);
    expect((await put('{"winterEnabled":true}')).status).toBe(status);
    expect(query.from).not.toHaveBeenCalled();
  });

  it("reads only the singleton flag", async () => {
    query.single.mockResolvedValueOnce({ data: { enabled: false }, error: null });
    const response = await GET(new Request(url));
    expect(query.from).toHaveBeenCalledWith("winter_settings");
    expect(query.select).toHaveBeenCalledWith("enabled");
    expect(query.eq).toHaveBeenCalledWith("id", true);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    await expect(response.json()).resolves.toEqual({ winterEnabled: false });
  });

  it.each([true, false])("stores %s with the authenticated actor and server timestamp", async (winterEnabled) => {
    query.single.mockResolvedValueOnce({ data: { enabled: winterEnabled }, error: null });
    const response = await put(JSON.stringify({ winterEnabled }));
    expect(query.from).toHaveBeenCalledWith("winter_settings");
    expect(query.update).toHaveBeenCalledWith({
      enabled: winterEnabled,
      updated_by: "admin-1",
      updated_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
    });
    expect(query.eq).toHaveBeenCalledWith("id", true);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    await expect(response.json()).resolves.toEqual({ winterEnabled });
  });

  it.each(["{", "null", "[]", "{}", '{"winterEnabled":"false"}', '{"winterEnabled":true,"updated_by":"other"}'])(
    "rejects invalid input %s without writing",
    async (body) => {
      expect((await put(body)).status).toBe(400);
      expect(query.update).not.toHaveBeenCalled();
    },
  );

  it("reports storage failures without disclosing database errors to the administrator", async () => {
    query.single.mockResolvedValue({ data: null, error: { message: "private details" } });
    const read = await GET(new Request(url));
    const write = await put('{"winterEnabled":true}');
    for (const response of [read, write]) {
      expect(response.status).toBe(503);
      expect(await response.text()).not.toContain("private details");
    }
  });
});
