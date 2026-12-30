// Shared attachment limits (safe to import from client components).
export const MAX_ATTACHMENTS = 50;
export const MAX_FILE_BYTES = 20 * 1024 * 1024; // 20 MiB
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MiB

export const MAX_NATIVE_ATTACHMENT_TOTAL_BYTES = 35 * 1024 * 1024;
export const MAX_NATIVE_ATTACHMENT_TOTAL_MB = 35;
export const FRED_NATIVE_ATTACHMENT_TOO_LARGE_MESSAGE =
  "Die Fred-Anhänge sind zusammen zu groß (maximal 35 MB). Bitte reduziere die Gesamtgröße.";

// Preprocessed attachments go through MinerU (batched) or the Luna fallback,
// not into the WeKnora request, so the aggregate stays at the previous 200 MiB.
export const MAX_PREPROCESSED_ATTACHMENT_BYTES = 200 * 1024 * 1024;
