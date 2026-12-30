import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { MAX_ATTACHMENTS } from "@/lib/attachments/validation";

const migration = readFileSync(
  fileURLToPath(new URL(
    "../../supabase/migrations/20261230120000_fred_attachment_limit_50.sql",
    import.meta.url,
  )),
  "utf8",
);

describe("Fred attachment limit 50 migration", () => {
  it("keeps the TypeScript attachment limit aligned with the SQL checks", () => {
    expect(MAX_ATTACHMENTS).toBe(50);
    expect(migration).toMatch(
      new RegExp(`jsonb_array_length\\(attachments_value\\) > ${MAX_ATTACHMENTS}`, "u"),
    );
    expect(migration).toMatch(
      new RegExp(`image_count > ${MAX_ATTACHMENTS} or attachment_size_bytes > 10485760`, "u"),
    );
    expect(migration).toMatch(
      new RegExp(`file_count > ${MAX_ATTACHMENTS} or attachment_size_bytes > 20971520`, "u"),
    );
    expect(migration).toContain("at most fifty items");
  });

  it("widens the fred_messages attachments shape constraint to the same limit", () => {
    expect(migration).toMatch(/drop constraint if exists fred_messages_attachments_shape/i);
    expect(migration).toMatch(
      new RegExp(
        `add constraint fred_messages_attachments_shape[\\s\\S]*?jsonb_array_length\\(attachments\\) <= ${MAX_ATTACHMENTS}`,
        "u",
      ),
    );
  });

  it("preserves the current RPC body, signature, security, search_path and grants", () => {
    expect(migration).toMatch(/create or replace function public\.record_fred_native_event\(payload jsonb\)/i);
    expect(migration).toMatch(/returns jsonb[\s\S]*?language plpgsql[\s\S]*?security invoker[\s\S]*?set search_path = ''/i);
    expect(migration).toMatch(/execution_trace_value := coalesce\(payload -> 'execution_trace', '\[\]'::jsonb\)/i);
    expect(migration).toMatch(/revoke all on function public\.record_fred_native_event\(jsonb\)[\s\S]*?from public, anon, authenticated/i);
    expect(migration).toMatch(/grant execute on function public\.record_fred_native_event\(jsonb\)[\s\S]*?to service_role/i);
  });
});
