import { NextResponse } from "next/server";

import { authenticateSupabaseRequest } from "@/lib/auth/server";
import {
  parseBoundedMultipart,
  type BoundedMultipartFile,
} from "@/lib/attachments/bounded-multipart";
import {
  buildAttachmentContext,
  type AttachmentInput,
} from "@/lib/attachments/context";
import {
  acquireHeavyAttachmentRequest,
  type HeavyAttachmentRequestLease,
} from "@/lib/attachments/heavy-request-admission";
import {
  assertFredNativeFileTotalSize,
  fredAttachmentAggregateByteLimit,
  fredMultipartRequestByteLimit,
} from "@/lib/attachments/fred-upload-limits";
import {
  FRED_NATIVE_ATTACHMENT_TOO_LARGE_MESSAGE,
  MAX_ATTACHMENTS,
} from "@/lib/attachments/limits";
import {
  validateAttachmentBytes,
  attachmentMetadata as buildAttachmentMeta,
  attachmentKindFromMime,
  MAX_FILE_BYTES,
  MAX_IMAGE_BYTES,
} from "@/lib/attachments/validation";
import { extractDocumentsWithConfiguredModel } from "@/lib/attachments/document-fallback";
import { createConfiguredDocumentProvider } from "@/lib/attachments/document-pipeline";
import { processMineruInBatches } from "@/lib/attachments/mineru-cloud";
import { describeImage } from "@/lib/attachments/gemini-image-context";
import {
  createDeadline,
  runWithTimeout,
} from "@/lib/deadline";
import { normalizeGeneratedArtifactLinks, parseGeneratedArtifacts } from "@/lib/fred-generated-artifacts";
import { UserVisibleError } from "@/lib/errors";
import {
  extractStreamStableBfgGzCandidates,
  FINAL_ANSWER_CITATION_WAIT_MS,
  linkVerifiedBfgCitations,
  verifyBfgCitations,
  type VerifiedBfgCitation,
} from "@/lib/findok/bfg-citations";
import {
  FRED_NATIVE_STREAM_CONTENT_TYPE,
  encodeFredNativeStreamEvent,
  type FredGeneratedArtifact,
} from "@/lib/fred-native-stream";
import {
  executeFredTurn,
  type TurnServiceConfigDeps,
  type TurnServicePersistenceDeps,
  type TurnServiceUpstreamDeps,
} from "@/lib/fred/turn-service";
import {
  createFredRequestReceipt,
  transitionFredRequestReceipt,
  type FredRequestReceipt,
} from "@/lib/fred/request-ledger";
import type { FredRequestLifecycleTransition } from "@/lib/fred/turn-types";
import { getSupabaseServerClient } from "@/lib/supabase/server";
import { DEFAULT_FRED_ATTACHMENT_MODE, getScanningSettings } from "@/lib/scanning/settings";
import {
  FredEmbedConfigurationError,
  FredEmbedUpstreamError,
  FRED_EMBED_ORIGIN,
  readFredEmbedServerConfig,
  readFredFallbackEmbedServerConfig,
  readQuickFredEmbedServerConfig,
  type FredEmbedSession,
} from "@/lib/weknora/fred-embed";
import {
  getFredEmbedSession,
  getFredUpstreamConfig,
  withFredEmbedSession,
} from "@/lib/weknora/fred-embed-cache";
import {
  fredAgentName,
  type FredAgentKey,
} from "@/lib/weknora/fred-agent";
import { parseFredConversationSummary } from "@/lib/weknora/fred-history";
import {
  assertFredNativeAttachmentTotalSize,
  createFredUpstreamSession,
  deriveFredSessionSignature,
  fetchFredRecentEmbedImages,
  fredVisitorId,
  openFredUpstreamStream,
  stopFredUpstreamSession,
  type FredNativeAttachmentUpload,
  type FredUpstreamSession,
} from "@/lib/weknora/fred-native";
import {
  materializeNativeImageArtifacts,
  sanitizeProviderImageMarkupToAlt,
} from "@/lib/fred/native-image-artifacts";
import {
  FRED_CONTENT_TRANSFORMATION,
  mergeFredResearchStep,
  mergeFredSources,
  parseWeKnoraResearchEvent,
  type FredResearchStep,
  type FredSourceReference,
} from "@/lib/weknora/fred-research";
import {
  createCitationStreamFilter,
  mapOutsideCitationTags,
  publicCitedSources,
  renderCitedAnswer,
  stripCitationTags,
} from "@/lib/fred/citations";
import { stripSourceReferenceIds } from "@/lib/fred/execution-sanitize";
import {
  FRED_THINKING_TRACE_ENABLED,
  createDeepSeekThinkingTranslator,
  createThinkingCollector,
} from "@/lib/fred/thinking-trace";
import {
  finalizeExecutionTrace,
  mergeFredExecutionStep,
  mergeFredExecutionUpdate,
  parseWeKnoraExecutionEvent,
  type FredExecutionStep,
} from "@/lib/fred/execution-trace";
import {
  createGenerationRun,
  updateGenerationRun,
  formatExactModelRoute,
  type UpdateGenerationRunParams,
  EOF_WITHOUT_FINAL_CLIENT_MESSAGE,
  isPreambleRetractingToolCall,
  isUpstreamCompleteEvent,
  isAnswerDelta,
  upstreamFinalContent,
  ERROR_CODES,
} from "@/lib/fred/run-diagnostics";

export const runtime = "nodejs";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const MAX_REQUEST_BYTES = 64 * 1_024;
const MAX_QUERY_LENGTH = 50_000;
const MAX_REQUESTS_PER_WINDOW = 30;
const RATE_LIMIT_WINDOW_MS = 10 * 60 * 1_000;
const MULTIPART_INGRESS_TIMEOUT_MS = 120_000;
const TOTAL_TIMEOUT_MS = 720_000;
const PREPROCESSING_TIMEOUT_MS = 300_000;
const FRED_RESERVE_MS = 300_000;
const ATTACHMENT_HEARTBEAT_INTERVAL_MS = 15_000;
const MAX_LIVE_BFG_CITATIONS = 20;

type RateLimitEntry = { count: number; resetAt: number };
type ParsedFredChatRequest = {
  query: string;
  conversationId: string;
  webSearchEnabled: boolean;
  quickFredEnabled: boolean | undefined;
  attachments: FindogAttachment[];
};
type FredConversationRow = {
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
  weknora_channel_id: string;
  weknora_session_id: string;
  agent_key: FredAgentKey;
  weknora_agent_id: string | null;
};

type FindogAttachment = {
  kind: "image" | "file";
  name: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  bytes: Uint8Array;
};

const EMPTY_ATTACHMENT_BYTES = new Uint8Array(0);

function dropAttachmentBytes(attachments: readonly { bytes: Uint8Array }[]): void {
  for (const attachment of attachments) {
    attachment.bytes = EMPTY_ATTACHMENT_BYTES;
  }
}

const rateLimit = new Map<string, RateLimitEntry>();


function json(payload: unknown, status = 200): NextResponse {
  return NextResponse.json(payload, {
    status,
    headers: {
      "Cache-Control": "private, no-store, max-age=0",
      Vary: "Authorization",
    },
  });
}

function requireSameSiteRequest(request: Request): void {
  if (request.headers.get("sec-fetch-site")?.toLowerCase() === "cross-site") {
    throw new UserVisibleError("Diese Fred-Anfrage ist nicht erlaubt.", 403);
  }
}

function enforceRateLimit(userId: string): void {
  const now = Date.now();
  for (const [key, entry] of rateLimit) {
    if (entry.resetAt <= now) rateLimit.delete(key);
  }
  const current = rateLimit.get(userId);
  if (!current) {
    rateLimit.set(userId, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
    return;
  }
  if (current.count >= MAX_REQUESTS_PER_WINDOW) {
    throw new UserVisibleError("Zu viele Fred-Anfragen. Bitte kurz warten.", 429);
  }
  current.count += 1;
}

function validatedRequestFields(value: unknown): Omit<ParsedFredChatRequest, "attachments"> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new UserVisibleError("Die Fred-Anfrage ist ungültig.", 400);
  }
  const body = value as Record<string, unknown>;
  const query = typeof body.query === "string" ? body.query.trim() : "";
  const conversationId = typeof body.conversationId === "string" ? body.conversationId.trim() : "";
  const webSearchEnabled = body.webSearchEnabled === true;
  if (body.webSearchEnabled !== undefined && typeof body.webSearchEnabled !== "boolean") {
    throw new UserVisibleError("Die Websuche-Einstellung ist ungültig.", 400);
  }
  const quickFredEnabled = body.quickFredEnabled === undefined
    ? undefined
    : body.quickFredEnabled === true;
  if (body.quickFredEnabled !== undefined && typeof body.quickFredEnabled !== "boolean") {
    throw new UserVisibleError("Die QuickFred-Einstellung ist ungültig.", 400);
  }
  if (!query || query.length > MAX_QUERY_LENGTH) {
    throw new UserVisibleError("Bitte gib eine gültige Frage an Fred ein.", 400);
  }
  if (conversationId && !UUID_PATTERN.test(conversationId)) {
    throw new UserVisibleError("Die Fred-Unterhaltung ist ungültig.", 400);
  }
  return {
    query,
    conversationId,
    webSearchEnabled,
    quickFredEnabled,
  };
}


function validatedAttachment(file: BoundedMultipartFile, kind: "image" | "file"): FindogAttachment {
  const validated = validateAttachmentBytes({
    kind,
    name: file.name,
    mimeType: file.mimeType,
    sizeBytes: file.sizeBytes,
    bytes: file.bytes,
  });
  return {
    kind: validated.kind,
    name: validated.name,
    mimeType: validated.mimeType,
    sizeBytes: validated.sizeBytes,
    sha256: validated.sha256,
    bytes: validated.bytes,
  };
}

function attachmentToInput(a: FindogAttachment): AttachmentInput {
  const mappedKind = attachmentKindFromMime(a.mimeType);
  return {
    kind: mappedKind,
    name: a.name,
    mimeType: a.mimeType,
    sizeBytes: a.sizeBytes,
    sha256: a.sha256,
    bytes: a.bytes,
  };
}


async function readJsonRequestBody(request: Request): Promise<ParsedFredChatRequest> {
  const declaredLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_REQUEST_BYTES) {
    throw new UserVisibleError("Die Fred-Anfrage ist zu groß.", 413);
  }
  if (!request.body) {
    throw new UserVisibleError("Die Fred-Anfrage enthält kein JSON.", 400);
  }
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let byteLength = 0;
  let text = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      byteLength += value.byteLength;
      if (byteLength > MAX_REQUEST_BYTES) {
        await reader.cancel();
        throw new UserVisibleError("Die Fred-Anfrage ist zu groß.", 413);
      }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
  } finally {
    reader.releaseLock();
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new UserVisibleError("Die Fred-Anfrage enthält kein gültiges JSON.", 400);
  }
  return { ...validatedRequestFields(value), attachments: [] };
}

async function readMultipartRequestBody(
  request: Request,
  enforceNativeAggregateLimit: boolean,
  signal: AbortSignal,
): Promise<ParsedFredChatRequest> {
  const maxMultipartBytes = fredMultipartRequestByteLimit(enforceNativeAggregateLimit);
  const tooLargeMessage = enforceNativeAggregateLimit
    ? "Die Fred-Anfrage ist zu groß (maximal 35 MB Anhänge)."
    : "Die Fred-Anfrage ist zu groß.";
  const declaredLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > maxMultipartBytes) {
    throw new UserVisibleError(tooLargeMessage, 413);
  }
  const contentType = request.headers.get("content-type") ?? "";
  const multipart = await parseBoundedMultipart({
    request,
    signal,
    contentType,
    maxBytes: maxMultipartBytes,
    maxFileAggregateBytes: fredAttachmentAggregateByteLimit(enforceNativeAggregateLimit),
    maxTotalFiles: MAX_ATTACHMENTS,
    tooManyFilesMessage: `Bitte maximal ${MAX_ATTACHMENTS} Anhänge pro Anfrage hochladen.`,
    fileRules: {
      image: {
        maxCount: MAX_ATTACHMENTS,
        maxBytes: MAX_IMAGE_BYTES,
        tooManyMessage: `Bitte maximal ${MAX_ATTACHMENTS} Bilder pro Anfrage hochladen.`,
        tooLargeMessage: "Ein Bild darf maximal 10 MB groß sein.",
      },
      attachment: {
        maxCount: MAX_ATTACHMENTS,
        maxBytes: MAX_FILE_BYTES,
        tooManyMessage: `Bitte maximal ${MAX_ATTACHMENTS} Dateien pro Anfrage hochladen.`,
        tooLargeMessage: "Eine Datei darf maximal 20 MB groß sein.",
      },
    },
    fieldRules: {
      payload: {
        maxCount: 1,
        maxBytes: MAX_REQUEST_BYTES,
        invalidMessage: "Die Fred-Anfrage enthält kein gültiges Payload.",
      },
    },
    emptyMessage: "Die Fred-Anfrage ist leer.",
    invalidMessage: "Die Fred-Anfrage enthält keine gültigen Formulardaten.",
    tooLargeMessage,
    fileAggregateTooLargeMessage: enforceNativeAggregateLimit
      ? FRED_NATIVE_ATTACHMENT_TOO_LARGE_MESSAGE
      : "Die Fred-Anhänge sind zusammen zu groß. Bitte reduziere die Gesamtgröße.",
  });
  const payload = multipart.fields.find((field) => field.name === "payload")?.value;
  if (payload === undefined) {
    throw new UserVisibleError("Die Fred-Anfrage enthält kein gültiges Payload.", 400);
  }
  let value: unknown;
  try {
    value = JSON.parse(payload);
  } catch {
    throw new UserVisibleError("Die Fred-Anfrage enthält kein gültiges JSON-Payload.", 400);
  }
  const images = multipart.files.filter((file) => file.fieldName === "image");
  const files = multipart.files.filter((file) => file.fieldName === "attachment");
  if (enforceNativeAggregateLimit) {
    assertFredNativeFileTotalSize(
      multipart.files.map((file) => ({ size: file.sizeBytes })),
    );
  }
  const attachments: FindogAttachment[] = [];
  for (const entry of images) {
    attachments.push(validatedAttachment(entry, "image"));
  }
  for (const entry of files) {
    attachments.push(validatedAttachment(entry, "file"));
  }
  return { ...validatedRequestFields(value), attachments };
}

function requireActiveRequest(request: Request): void {
  if (request.signal.aborted) {
    throw new UserVisibleError("Die Fred-Anfrage wurde abgebrochen.", 400);
  }
}

function ingressAbortError(signal: AbortSignal): UserVisibleError {
  return signal.reason instanceof UserVisibleError
    ? signal.reason
    : new UserVisibleError("Die Fred-Anfrage hat beim Einlesen zu lange gedauert.", 504);
}

async function awaitWithIngressSignal<T>(
  operation: Promise<T>,
  signal: AbortSignal | undefined,
): Promise<T> {
  if (!signal) return operation;
  if (signal.aborted) throw ingressAbortError(signal);

  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(ingressAbortError(signal));
    signal.addEventListener("abort", onAbort, { once: true });
    void operation.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

async function readRequestBody(
  request: Request,
  enforceNativeAggregateLimit = false,
  multipartSignal?: AbortSignal,
): Promise<ParsedFredChatRequest> {
  const contentType = request.headers.get("content-type")?.toLowerCase() ?? "";
  if (contentType.startsWith("multipart/form-data")) {
    if (!multipartSignal) {
      throw new UserVisibleError("Die Fred-Anfrage konnte nicht sicher eingelesen werden.", 503);
    }
    return readMultipartRequestBody(request, enforceNativeAggregateLimit, multipartSignal);
  }
  if (contentType.startsWith("application/json")) {
    return readJsonRequestBody(request);
  }
  throw new UserVisibleError("Die Fred-Anfrage muss JSON oder Formulardaten enthalten.", 415);
}

async function recordEvent(options: {
  supabase: NonNullable<ReturnType<typeof getSupabaseServerClient>>;
  userId: string;
  channelId: string;
  sessionId: string;
  eventId: string;
  eventType: "message_sent" | "message_received";
  content: string;
  occurredAt: string;
  attachments?: FindogAttachment[];
  webSearchEnabled?: boolean;
  agentKey: FredAgentKey;
  weknoraAgentId: string;
  displayContent?: string;
  researchTrace?: FredResearchStep[];
  executionTrace?: FredExecutionStep[];
  sourceReferences?: FredSourceReference[];
}) {
  const payload = {
    client_id: options.userId,
    channel_id: options.channelId,
    session_id: options.sessionId,
    event_id: options.eventId,
    event_type: options.eventType,
    content: options.content,
    occurred_at: options.occurredAt,
    attachments: (options.attachments ?? []).map(buildAttachmentMeta),
    web_search_enabled: options.webSearchEnabled ?? false,
    agent_key: options.agentKey,
    weknora_agent_id: options.weknoraAgentId,
    ...(options.displayContent !== undefined ? {
      display_content: options.displayContent,
      research_trace: options.researchTrace ?? [],
      execution_trace: options.executionTrace ?? [],
      source_references: options.sourceReferences ?? [],
      content_transformation: FRED_CONTENT_TRANSFORMATION,
    } : {}),
  };
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const { data, error } = await options.supabase.rpc("record_fred_native_event", { payload });
    if (!error) {
      const result = data as Record<string, unknown>;
      const conversation = parseFredConversationSummary(data);
      if (!("message_id" in result)) return { conversation, messageId: undefined };
      const messageId = typeof result.message_id === "number"
        ? result.message_id
        : Number(result.message_id);
      if (!Number.isFinite(messageId) || messageId <= 0 || !Number.isSafeInteger(messageId)) {
        throw new UserVisibleError("Ungültige Fred-Nachrichten-ID.", 503);
      }
      return { conversation, messageId };
    }
  }
  throw new UserVisibleError("Der Fred-Verlauf konnte nicht gespeichert werden.", 503);
}

async function loadOwnedConversation(options: {
  supabase: NonNullable<ReturnType<typeof getSupabaseServerClient>>;
  userId: string;
  conversationId: string;
}): Promise<FredConversationRow | null> {
  if (!options.conversationId) return null;
  const { data, error } = await options.supabase
    .from("fred_conversations")
    .select("id,title,created_at,updated_at,weknora_channel_id,weknora_session_id,agent_key,weknora_agent_id")
    .eq("id", options.conversationId)
    .eq("client_id", options.userId)
    .maybeSingle();
  if (error) {
    throw new UserVisibleError("Die Fred-Unterhaltung konnte nicht geladen werden.", 503);
  }
  if (!data) {
    throw new UserVisibleError("Die Fred-Unterhaltung wurde nicht gefunden.", 404);
  }
  return data as FredConversationRow;
}

async function resolveUpstreamSession(options: {
  conversation: FredConversationRow | null;
  channelId: string;
  publishToken: string;
  session: FredEmbedSession;
  config: ReturnType<typeof readFredEmbedServerConfig>;
  signal: AbortSignal;
}): Promise<FredUpstreamSession> {
  if (!options.conversation) {
    return withFredEmbedSession(
      { config: options.config, signal: options.signal, session: options.session },
      (session) => createFredUpstreamSession({
        session,
        config: options.config,
        signal: options.signal,
      }),
    );
  }

  const row = options.conversation;
  if (row.weknora_channel_id !== options.channelId) {
    throw new UserVisibleError("Diese Fred-Unterhaltung gehört zu einer älteren Kanalkonfiguration.", 409);
  }
  return {
    id: row.weknora_session_id,
    signature: deriveFredSessionSignature(
      { channelId: options.channelId, publishToken: options.publishToken },
      row.weknora_session_id,
    ),
  };
}

async function persistGeneratedArtifacts(options: {
  supabase: NonNullable<ReturnType<typeof getSupabaseServerClient>>;
  userId: string;
  conversationId: string;
  messageId: number;
  upstreamMessageId: string;
  artifacts: Array<Omit<FredGeneratedArtifact, "id"> & { sourceUri: string }>;
}): Promise<FredGeneratedArtifact[]> {
  const rows = options.artifacts.map((artifact) => ({
    id: crypto.randomUUID(), fileName: artifact.fileName, fileSize: artifact.fileSize,
    fileType: artifact.fileType, upstreamIndex: artifact.upstreamIndex,
    upstreamMessageId: options.upstreamMessageId, sourceUri: artifact.sourceUri,
  }));
  const { data, error } = await options.supabase.from("fred_messages")
    .update({ artifacts: rows })
    .eq("id", options.messageId).eq("conversation_id", options.conversationId).eq("client_id", options.userId)
    .select("artifacts").maybeSingle();
  if (error || !data) throw new UserVisibleError("Die erzeugten Dateien konnten nicht gespeichert werden.", 503);
  return Array.isArray(data.artifacts) ? data.artifacts.flatMap((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return [];
    const row = item as Record<string, unknown>;
    return typeof row.id === "string" && typeof row.fileName === "string" && typeof row.fileType === "string"
      && Number.isSafeInteger(row.fileSize) && Number.isSafeInteger(row.upstreamIndex)
      ? [{ id: row.id, fileName: row.fileName, fileSize: row.fileSize as number, fileType: row.fileType, upstreamIndex: row.upstreamIndex as number }]
      : [];
  }) : [];
}

function upstreamDelta(value: unknown): { content?: string } {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const event = value as Record<string, unknown>;
  const responseType = typeof event.response_type === "string" ? event.response_type : "";
  if (responseType === "answer" || event.type === "answer") {
    return { content: typeof event.content === "string" ? event.content : undefined };
  }
  if (!responseType && typeof event.content === "string") {
    return { content: event.content };
  }
  return {};
}

function sseData(frame: string): string | null {
  const lines = frame.split(/\r?\n/u);
  const data = lines
    .filter((line) => line === "data" || line.startsWith("data:"))
    .map((line) => line.startsWith("data:") ? line.slice(5).trimStart() : "")
    .join("\n");
  return data || null;
}

type FredServerConfig = ReturnType<typeof readFredEmbedServerConfig>;

function buildWebTurnUpstream(
  registeredConfigs: Map<string, FredServerConfig>,
): TurnServiceUpstreamDeps {
  const serverConfig = (channelId: string): FredServerConfig => {
    const value = registeredConfigs.get(channelId);
    if (!value) throw new UserVisibleError("Fred ist nicht vollständig konfiguriert.", 503);
    return value;
  };
  const embedSession = (params: { sessionToken: string; channelId: string }): FredEmbedSession => ({
    token: params.sessionToken,
    expiresIn: 0,
    channelId: params.channelId,
    embedOrigin: FRED_EMBED_ORIGIN,
  });
  // Session tokens come from the shared cache. A call WeKnora rejects with an
  // expired or unknown token is retried once with a freshly minted one.
  return {
    translateThinking: FRED_THINKING_TRACE_ENABLED ? createDeepSeekThinkingTranslator() : undefined,
    async mintSession(params) {
      const session = await getFredEmbedSession({
        config: serverConfig(params.channelId),
        signal: params.signal,
      });
      return { token: session.token, expiresIn: session.expiresIn };
    },
    async fetchUpstreamConfig(params) {
      return getFredUpstreamConfig({
        config: serverConfig(params.channelId),
        signal: params.signal,
      });
    },
    async createSession(params) {
      const config = serverConfig(params.channelId);
      const session = await withFredEmbedSession(
        { config, signal: params.signal, session: embedSession(params) },
        (activeSession) => createFredUpstreamSession({
          session: activeSession,
          config,
          signal: params.signal,
        }),
      );
      return { id: session.id, signature: session.signature };
    },
    deriveSessionSignature(params) {
      return deriveFredSessionSignature(
        { channelId: params.channelId, publishToken: params.publishToken },
        params.sessionId,
      );
    },
    async openStream(params) {
      const config = serverConfig(params.channelId);
      const response = await withFredEmbedSession(
        { config, signal: params.signal, session: embedSession(params) },
        (activeSession) => openFredUpstreamStream({
          session: activeSession,
          config,
          upstreamConfig: {
            agentId: params.agentId,
            knowledgeBaseIds: params.knowledgeBaseIds,
            allowWebSearch: params.webSearchEnabled,
            allowFileUpload: params.allowFileUpload ?? false,
            allowImageUpload: params.allowImageUpload ?? false,
          },
          upstreamSession: { id: params.sessionId, signature: params.sessionSignature },
          visitorId: params.visitorId,
          query: params.query,
          webSearchEnabled: params.webSearchEnabled,
          ...(params.nativeAttachments ? { nativeAttachments: params.nativeAttachments } : {}),
          signal: params.signal,
        }),
      );
      if (!response.body) {
        throw new UserVisibleError("Fred hat keinen Antwortstream geliefert.", 502);
      }
      return response.body;
    },
    visitorId: (publishToken, userId) => fredVisitorId(publishToken, userId),
    async stopSession(params) {
      await stopFredUpstreamSession({
        session: embedSession(params),
        config: serverConfig(params.channelId),
        upstreamSession: { id: params.sessionId, signature: params.sessionSignature },
        messageId: params.messageId,
        signal: params.signal,
      });
    },
  };
}

function buildWebTurnPersistence(
  supabase: NonNullable<ReturnType<typeof getSupabaseServerClient>>,
  preloadedConversation: FredConversationRow | null,
): TurnServicePersistenceDeps {
  return {
    async recordEvent(params) {
      return recordEvent({
        supabase,
        userId: params.clientId,
        channelId: params.channelId,
        sessionId: params.sessionId,
        eventId: params.eventId,
        eventType: params.eventType,
        content: params.content,
        occurredAt: params.occurredAt,
        attachments: [],
        webSearchEnabled: params.webSearchEnabled,
        agentKey: params.agentKey,
        weknoraAgentId: params.weknoraAgentId,
        displayContent: params.displayContent,
        researchTrace: params.researchTrace,
        executionTrace: params.executionTrace,
        sourceReferences: params.sourceReferences,
      });
    },
    async loadConversation(params) {
      // The route has already loaded this user's conversation for the turn.
      if (preloadedConversation?.id === params.conversationId) return preloadedConversation;
      return loadOwnedConversation({
        supabase,
        userId: params.clientId,
        conversationId: params.conversationId,
      });
    },
    async loadRecentMessages(params) {
      const { data, error } = await supabase
        .from("fred_messages")
        .select("role,content")
        .eq("conversation_id", params.conversationId)
        .eq("client_id", params.clientId)
        .order("provider_created_at", { ascending: false, nullsFirst: true })
        .order("id", { ascending: false })
        .limit(params.limit);
      if (error) throw new UserVisibleError("Fred-Nachrichten konnten nicht geladen werden.", 503);
      return (data ?? []).reverse().flatMap((row) =>
        (row.role === "user" || row.role === "assistant") && typeof row.content === "string"
          ? [{ role: row.role as "user" | "assistant", content: row.content }]
          : []);
    },
    async persistGeneratedArtifacts(params) {
      return persistGeneratedArtifacts({
        supabase,
        userId: params.clientId,
        conversationId: params.conversationId,
        messageId: params.messageId,
        upstreamMessageId: params.upstreamMessageId,
        artifacts: params.artifacts,
      });
    },
  };
}

function buildWebTurnConfig(
  registeredConfigs: Map<string, FredServerConfig>,
): TurnServiceConfigDeps {
  return {
    readFredConfig: () => {
      const value = readFredEmbedServerConfig();
      registeredConfigs.set(value.channelId, value);
      return value;
    },
    readQuickFredConfig: () => {
      try {
        const value = readQuickFredEmbedServerConfig();
        registeredConfigs.set(value.channelId, value);
        return value;
      } catch {
        return null;
      }
    },
    readFredFallbackConfig: () => {
      try {
        const value = readFredFallbackEmbedServerConfig();
        registeredConfigs.set(value.channelId, value);
        return value;
      } catch {
        return null;
      }
    },
  };
}

// The web chat always shows the advanced research display (execution timeline
// and source cards); there is no per-user switch any more.
const WEB_RESEARCH_DISPLAY_MODE = "advanced" as const;

function streamTextOnlyTurn(options: {
  request: Request;
  supabase: NonNullable<ReturnType<typeof getSupabaseServerClient>>;
  userId: string;
  body: ParsedFredChatRequest;
  agentKey: FredAgentKey;
  researchDisplayMode: "simple" | "advanced";
  receipt: FredRequestReceipt;
  storedConversation: FredConversationRow | null;
}): Response {
  const encoder = new TextEncoder();
  const registeredConfigs = new Map<string, FredServerConfig>();
  const streamAbort = new AbortController();
  const onRequestAbort = () => streamAbort.abort(options.request.signal.reason);
  if (options.request.signal.aborted) onRequestAbort();
  else options.request.signal.addEventListener("abort", onRequestAbort, { once: true });
  let resolveTurnFinished: () => void = () => undefined;
  const turnFinished = new Promise<void>((resolve) => {
    resolveTurnFinished = resolve;
  });
  const deadline = createDeadline(TOTAL_TIMEOUT_MS, {
    timeoutMessage: "Die Verarbeitung der Anfrage hat zu lange gedauert.",
  });
  // The generating mark is ledger bookkeeping, so the turn does not wait for
  // it. Later transitions are written after it to keep the receipt in order.
  let generatingTransition: Promise<void> = Promise.resolve();
  const onDeadlineAbort = () => {
    if (!streamAbort.signal.aborted) streamAbort.abort(deadline.signal.reason);
  };
  deadline.signal.addEventListener("abort", onDeadlineAbort, { once: true });
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let errorSent = false;
      try {
        const turn = executeFredTurn(
          {
            clientId: options.userId,
            ...(options.body.conversationId
              ? { conversationId: options.body.conversationId }
              : {}),
            query: options.body.query,
            origin: "web",
            requestId: options.receipt.requestId,
            agentKey: options.agentKey,
            webSearchEnabled: options.body.webSearchEnabled,
            researchDisplayMode: options.researchDisplayMode,
            userEventId: options.receipt.userEventId,
            assistantEventId: options.receipt.assistantEventId,
            onRequestTransition: async (transition: FredRequestLifecycleTransition) => {
              if (transition.status === "generating") {
                generatingTransition = transitionFredRequestReceipt({
                  supabase: options.supabase,
                  requestId: options.receipt.requestId,
                  ...transition,
                }).catch(() => {
                  console.warn("fred_request_generating_transition_failed", {
                    requestId: options.receipt.requestId,
                  });
                });
                return;
              }
              await generatingTransition;
              try {
                await transitionFredRequestReceipt({
                  supabase: options.supabase,
                  requestId: options.receipt.requestId,
                  ...transition,
                });
              } catch (error) {
                // The answer is already persisted when the turn completes. A
                // stale receipt is surfaced by the completeness check; it must
                // not turn a delivered answer into an error.
                if (transition.status !== "completed") throw error;
                console.warn("fred_request_completion_transition_failed", {
                  requestId: options.receipt.requestId,
                });
              }
            },
            signal: streamAbort.signal,
          },
          buildWebTurnUpstream(registeredConfigs),
          buildWebTurnPersistence(options.supabase, options.storedConversation),
          buildWebTurnConfig(registeredConfigs),
        );
        while (true) {
          const { value, done } = await turn.next();
          if (done) break;
          if (value.type === "cancelled") continue;
          if (value.type === "error") errorSent = true;
          controller.enqueue(encoder.encode(encodeFredNativeStreamEvent(value)));
        }
      } catch (error) {
        if (!errorSent && !options.request.signal.aborted) {
          controller.enqueue(encoder.encode(encodeFredNativeStreamEvent({
            type: "error",
            error: error instanceof UserVisibleError
              ? error.message
              : "Fred konnte die Anfrage nicht abschließen.",
          })));
        }
      } finally {
        deadline.signal.removeEventListener("abort", onDeadlineAbort);
        deadline.dispose();
        options.request.signal.removeEventListener("abort", onRequestAbort);
        resolveTurnFinished();
        try { controller.close(); } catch { /* already closed */ }
      }
    },
    async cancel(reason) {
      streamAbort.abort(reason);
      deadline.dispose();
      await turnFinished;
    },
  });
  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": FRED_NATIVE_STREAM_CONTENT_TYPE,
      "Cache-Control": "private, no-store, max-age=0",
      Vary: "Authorization",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export async function POST(request: Request) {
  let lifetimeAbort: AbortController | undefined;
  let onRequestAbort: (() => void) | undefined;
  let cleanupResources: (() => void) | undefined;
  let outerReceipt: FredRequestReceipt | undefined;
  let outerSupabase: NonNullable<ReturnType<typeof getSupabaseServerClient>> | undefined;
  let admissionLease: HeavyAttachmentRequestLease | undefined;
  let ingressDeadline: ReturnType<typeof createDeadline> | undefined;
  let pendingReceipt: Promise<FredRequestReceipt> | undefined;
  let retainedAttachments: FindogAttachment[] | undefined;
  const releaseAdmission = () => {
    admissionLease?.release();
    admissionLease = undefined;
  };
  try {
    const supabase = getSupabaseServerClient();
    if (!supabase) throw new UserVisibleError("Fred ist derzeit nicht verfügbar.", 503);
    outerSupabase = supabase;
    const user = await authenticateSupabaseRequest(request, supabase);
    requireSameSiteRequest(request);
    requireActiveRequest(request);
    const isMultipartRequest = request.headers.get("content-type")?.toLowerCase()
      .startsWith("multipart/form-data") === true;
    let ingressAttachmentMode = DEFAULT_FRED_ATTACHMENT_MODE;
    let ingressScanningSettings: Awaited<ReturnType<typeof getScanningSettings>> | undefined;
    if (isMultipartRequest) {
      // Settings are small control-plane data. Resolve them before reserving
      // the single large-body slot so a stalled lookup cannot block uploads.
      ingressScanningSettings = await getScanningSettings(supabase);
      ingressAttachmentMode = ingressScanningSettings.fredAttachmentMode;
      requireActiveRequest(request);
      ingressDeadline = createDeadline(MULTIPART_INGRESS_TIMEOUT_MS, {
        parentSignal: request.signal,
        timeoutMessage: "Der Upload hat zu lange gedauert. Bitte erneut versuchen.",
      });
      ingressDeadline.throwIfExpired();
      try {
        admissionLease = acquireHeavyAttachmentRequest();
      } catch (error) {
        void request.body?.cancel(error).catch(() => undefined);
        throw error;
      }
    }
    // Fail-fast overload must not burn a user's rate-limit allowance.
    enforceRateLimit(user.id);
    const body = await readRequestBody(
      request,
      ingressAttachmentMode === "weknora_native",
      ingressDeadline?.signal,
    );
    retainedAttachments = body.attachments;
    ingressDeadline?.throwIfExpired();
    if (isMultipartRequest && body.attachments.length === 0) {
      releaseAdmission();
    }
    requireActiveRequest(request);
    const researchDisplayMode = WEB_RESEARCH_DISPLAY_MODE;
    const storedConversation = await awaitWithIngressSignal(
      loadOwnedConversation({
        supabase,
        userId: user.id,
        conversationId: body.conversationId,
      }),
      ingressDeadline?.signal,
    );
    requireActiveRequest(request);
    const requestedAgentKey: FredAgentKey = body.quickFredEnabled === true
      ? "quickfred"
      : "fred";
    if (
      storedConversation
      && body.quickFredEnabled !== undefined
      && storedConversation.agent_key !== requestedAgentKey
    ) {
      throw new UserVisibleError(
        "Der Agent ist für diese Unterhaltung bereits festgelegt.",
        409,
      );
    }
    const agentKey = storedConversation?.agent_key ?? requestedAgentKey;
    const selectedAgentName = fredAgentName(agentKey);
    pendingReceipt = createFredRequestReceipt({
      supabase,
      clientId: user.id,
      origin: "web",
      agentKey,
      content: body.query,
      conversationId: storedConversation?.id,
      webSearchEnabled: body.webSearchEnabled,
    });
    const requestReceipt = await awaitWithIngressSignal(
      pendingReceipt,
      ingressDeadline?.signal,
    );
    outerReceipt = requestReceipt;
    pendingReceipt = undefined;
    requireActiveRequest(request);
    ingressDeadline?.dispose();
    ingressDeadline = undefined;
    const fredAttachmentMode = body.attachments.length > 0
      ? ingressAttachmentMode
      : DEFAULT_FRED_ATTACHMENT_MODE;
    if (fredAttachmentMode === "weknora_native") {
      assertFredNativeAttachmentTotalSize([...body.attachments]);
    }
    if (body.attachments.length === 0) {
      return streamTextOnlyTurn({
        request,
        supabase,
        userId: user.id,
        body,
        agentKey,
        researchDisplayMode,
        receipt: requestReceipt,
        storedConversation,
      });
    }
    if (!ingressScanningSettings) {
      throw new UserVisibleError("Die Fred-Anhänge konnten nicht sicher konfiguriert werden.", 503);
    }
    const attachmentSettings = ingressScanningSettings;
    let config: ReturnType<typeof readFredEmbedServerConfig>;
    if (agentKey === "quickfred") {
      try {
        const quickFredConfig = readQuickFredEmbedServerConfig();
        const fredConfig = readFredEmbedServerConfig();
        if (quickFredConfig.channelId === fredConfig.channelId) {
          throw new UserVisibleError(
            "QuickFred benötigt einen eigenen WeKnora-Kanal.",
            503,
          );
        }
        config = quickFredConfig;
      } catch (error) {
        if (error instanceof UserVisibleError) throw error;
        throw new UserVisibleError(
          "QuickFred ist noch nicht vollständig eingerichtet.",
          503,
        );
      }
    } else {
      config = readFredEmbedServerConfig();
    }

    lifetimeAbort = new AbortController();
    const deadline = createDeadline(TOTAL_TIMEOUT_MS, {
      parentSignal: lifetimeAbort.signal,
      timeoutMessage: "Die Verarbeitung der Anfrage hat zu lange gedauert.",
    });
    let attachmentHeartbeat: ReturnType<typeof setInterval> | undefined;
    let activeUpstreamReader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    let requestUpstreamStop: (() => Promise<void>) | undefined;
    let upstreamCancelRequested = false;
    let cleanedUp = false;
    // Run diagnostics are best-effort. They are written in order in the
    // background, so neither the stream nor its cancellation waits for them.
    let runWrites: Promise<string | null> = Promise.resolve(null);
    const recordRun = (update: Omit<UpdateGenerationRunParams, "supabase" | "runId">) => {
      const occurredAt = new Date();
      runWrites = runWrites.then(async (runId) => {
        if (runId) await updateGenerationRun({ supabase, runId, occurredAt, ...update });
        return runId;
      });
    };
    // The generating mark is ledger bookkeeping, so the stream does not wait
    // for it. Later transitions are written after it to keep the order.
    let generatingTransition: Promise<void> = Promise.resolve();
    let streamStarted = false;
    let lastTerminalStatus: string | null = null;
    let requestLedgerTerminal = false;
    let requestFailurePhase: "preprocessing" | "connecting" | "streaming" = "preprocessing";
    const clearAttachmentHeartbeat = () => {
      if (attachmentHeartbeat !== undefined) {
        clearInterval(attachmentHeartbeat);
        attachmentHeartbeat = undefined;
      }
    };
    const cleanup = () => {
      if (cleanedUp) return;
      cleanedUp = true;
      clearAttachmentHeartbeat();
      deadline.dispose();
      if (onRequestAbort) request.signal.removeEventListener("abort", onRequestAbort);
      dropAttachmentBytes(body.attachments);
      releaseAdmission();
    };
    cleanupResources = cleanup;
    const stopAndCancelUpstream = async (reason?: unknown) => {
      const stopPromise = requestUpstreamStop?.().catch(() => undefined) ?? Promise.resolve();
      let cancelPromise = Promise.resolve();
      if (activeUpstreamReader && !upstreamCancelRequested) {
        upstreamCancelRequested = true;
        cancelPromise = activeUpstreamReader.cancel(reason).catch(() => undefined);
      }
      await Promise.all([stopPromise, cancelPromise]);
    };
    onRequestAbort = () => {
      lifetimeAbort?.abort(request.signal.reason);
      const upstreamCleanup = stopAndCancelUpstream(request.signal.reason);
      cleanup();
      void upstreamCleanup;
    };
    if (request.signal.aborted) {
      onRequestAbort();
      throw new UserVisibleError("Die Fred-Anfrage wurde abgebrochen.", 400);
    }
    request.signal.addEventListener("abort", onRequestAbort, { once: true });

    const encoder = new TextEncoder();
    const send = (controller: ReadableStreamDefaultController<Uint8Array>, event: Parameters<typeof encodeFredNativeStreamEvent>[0]) => {
      if (!lifetimeAbort!.signal.aborted) {
        controller.enqueue(encoder.encode(encodeFredNativeStreamEvent(event)));
      }
    };

    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        let acceptingCitationUpdates = true;
        let attachmentStatusPending = false;
        let sawCompleteEvent = false;
        let firstDeltaRecorded = false;
        let errorAlreadyEmitted = false;
        try {
          let upstreamQuery = body.query;

          // Create generation run before preprocessing
          const totalAttachmentBytes = body.attachments.reduce((sum, a) => sum + a.sizeBytes, 0);
          const modelRoute = "weknora:pending";
          runWrites = createGenerationRun({
            supabase,
            clientId: user.id,
            requestId: requestReceipt.requestId,
            attachmentCount: body.attachments.length,
            attachmentTotalBytes: totalAttachmentBytes,
            modelRoute,
          });

          const sendAttachmentStatus = () => {
            attachmentStatusPending = true;
            send(controller, { type: "status", label: "Dokumente werden analysiert …" });
          };
          const clearAttachmentStatus = () => {
            clearAttachmentHeartbeat();
            if (!attachmentStatusPending) return;
            attachmentStatusPending = false;
            send(controller, { type: "status_clear" });
          };

          if (body.attachments.length > 0 && fredAttachmentMode === "weknora_native") {
            sendAttachmentStatus();
            attachmentHeartbeat = setInterval(sendAttachmentStatus, ATTACHMENT_HEARTBEAT_INTERVAL_MS);
          } else if (body.attachments.length > 0) {
            sendAttachmentStatus();
            attachmentHeartbeat = setInterval(sendAttachmentStatus, ATTACHMENT_HEARTBEAT_INTERVAL_MS);
            try {
              const attachmentInputs = body.attachments.map(attachmentToInput);
              const configuredDocumentProvider = createConfiguredDocumentProvider({
                getSettings: async () => attachmentSettings,
                mineruProvider: (files, options = {}) => processMineruInBatches(files, options),
                omnirouteProvider: (files, options) => extractDocumentsWithConfiguredModel(files, {
                  signal: options?.signal,
                }),
              });
              const combined = await runWithTimeout(
                async (signal) => buildAttachmentContext(body.query, attachmentInputs, {
                  documentProvider: (files, options = {}) => configuredDocumentProvider(files, {
                    ...options,
                    signal,
                  }),
                  geminiProvider: (uri) => describeImage(uri, { signal }),
                }),
                {
                  deadline,
                  timeoutMs: PREPROCESSING_TIMEOUT_MS,
                  reserveMs: FRED_RESERVE_MS,
                  timeoutMessage: "Die Anhänge konnten nicht analysiert werden.",
                },
              );
              upstreamQuery = combined;
              dropAttachmentBytes(attachmentInputs);
              dropAttachmentBytes(body.attachments);
              releaseAdmission();
            } catch (error) {
              lastTerminalStatus = "failed";
              recordRun({
                status: "failed",
                failurePhase: "preprocessing",
                errorCode: ERROR_CODES.PREPROCESSING_FAILED,
              });
              await transitionFredRequestReceipt({
                supabase,
                requestId: requestReceipt.requestId,
                status: "failed",
                failurePhase: "preprocessing",
                errorCode: "preprocessing_failed",
              });
              requestLedgerTerminal = true;
              if (!lifetimeAbort!.signal.aborted) {
                send(controller, {
                  type: "error",
                  error: error instanceof UserVisibleError
                    ? error.message
                    : "Die Anhänge konnten nicht analysiert werden.",
                });
              }
              try { controller.close(); } catch { /* already closed */ }
              cleanup();
              return;
            } finally {
              clearAttachmentHeartbeat();
            }
            clearAttachmentStatus();
          }

          // Transition to connecting before upstream setup
          requestFailurePhase = "connecting";
          recordRun({ status: "connecting" });

          // Later calls of this turn (stop, image lookup) use the token that
          // opened the stream, which may have replaced a rejected one.
          let embedSession = await getFredEmbedSession({
            config,
            signal: deadline.signal,
          });
          const [upstreamConfig, upstreamSession] = await Promise.all([
            getFredUpstreamConfig({ config, signal: deadline.signal }),
            resolveUpstreamSession({
              conversation: storedConversation,
              channelId: config.channelId,
              publishToken: config.publishToken,
              session: embedSession,
              config,
              signal: deadline.signal,
            }),
          ]);
          if (
            config.expectedAgentId
            && upstreamConfig.agentId !== config.expectedAgentId
          ) {
            throw new UserVisibleError(
              "Der QuickFred-Kanal ist nicht an den erwarteten Agenten gebunden.",
              503,
            );
          }
          if (
            storedConversation?.weknora_agent_id
            && storedConversation.weknora_agent_id !== upstreamConfig.agentId
          ) {
            throw new UserVisibleError(
              "Die Agentenkonfiguration dieser Unterhaltung hat sich geändert.",
              409,
            );
          }
          if (body.webSearchEnabled && !upstreamConfig.allowWebSearch) {
            throw new UserVisibleError(
              `Die Websuche ist für ${selectedAgentName} nicht freigeschaltet.`,
              400,
            );
          }
          if (fredAttachmentMode === "weknora_native" && !upstreamConfig.allowFileUpload) {
            throw new UserVisibleError(
              "Datei-Upload ist für Fred derzeit nicht freigeschaltet.",
              400,
            );
          }
          if (
            fredAttachmentMode === "weknora_native"
            && body.attachments.some((attachment) => attachment.kind === "image")
            && !upstreamConfig.allowImageUpload
          ) {
            throw new UserVisibleError(
              "Bild-Upload ist für Fred derzeit nicht freigeschaltet.",
              400,
            );
          }

          // Update model route to exact known route after upstream config is fetched
          recordRun({
            modelRoute: formatExactModelRoute({ agentKey, agentId: upstreamConfig.agentId }),
          });

          const userOccurredAt = new Date().toISOString();
          const { conversation, messageId: userMessageId } = await recordEvent({
            supabase,
            userId: user.id,
            channelId: config.channelId,
            sessionId: upstreamSession.id,
            eventId: requestReceipt.userEventId,
            eventType: "message_sent",
            content: body.query,
            occurredAt: userOccurredAt,
            attachments: body.attachments,
            webSearchEnabled: body.webSearchEnabled,
            agentKey,
            weknoraAgentId: upstreamConfig.agentId,
          });
          if (userMessageId === undefined) {
            throw new UserVisibleError("Die gespeicherte Anfrage hat keine Nachrichten-ID.", 503);
          }
          await transitionFredRequestReceipt({
            supabase,
            requestId: requestReceipt.requestId,
            status: "user_persisted",
            conversationId: conversation.id,
            userMessageId,
          });
          send(controller, { type: "conversation", conversation });
          if (conversation?.id) recordRun({ conversationId: conversation.id });

          generatingTransition = transitionFredRequestReceipt({
            supabase,
            requestId: requestReceipt.requestId,
            status: "generating",
          }).catch(() => {
            console.warn("fred_request_generating_transition_failed", {
              requestId: requestReceipt.requestId,
            });
          });
          const upstream = await withFredEmbedSession(
            { config, signal: deadline.signal, session: embedSession },
            (session) => {
              embedSession = session;
              return openFredUpstreamStream({
                session,
                config,
                upstreamConfig,
                upstreamSession,
                visitorId: fredVisitorId(config.publishToken, user.id),
                query: upstreamQuery,
                webSearchEnabled: body.webSearchEnabled,
                signal: deadline.signal,
                ...(fredAttachmentMode === "weknora_native"
                  ? { nativeAttachments: body.attachments satisfies readonly FredNativeAttachmentUpload[] }
                  : {}),
              });
            },
          );
          const upstreamReader = upstream.body!.getReader();
          activeUpstreamReader = upstreamReader;
          streamStarted = true;
          requestFailurePhase = "streaming";
          recordRun({ status: "streaming" });
          dropAttachmentBytes(body.attachments);
          releaseAdmission();
          const decoder = new TextDecoder();
          let upstreamMsgId = "";
          let stopRequested = false;
          requestUpstreamStop = async () => {
            if (!upstreamMsgId || stopRequested) return;
            stopRequested = true;
            await stopFredUpstreamSession({
              session: embedSession,
              config,
              upstreamSession,
              messageId: upstreamMsgId,
              signal: AbortSignal.timeout(5_000),
            });
          };

          let buffer = "";
          const isAdvanced = researchDisplayMode === "advanced";
          const answerChunks: string[] = [];
          let finalContent = "";
          let researchTrace: FredResearchStep[] = [];
          let executionTrace: FredExecutionStep[] = [];
          const thinking = isAdvanced && FRED_THINKING_TRACE_ENABLED
            ? createThinkingCollector({
              translate: createDeepSeekThinkingTranslator(),
              currentStepId: () => executionTrace[executionTrace.length - 1]?.id,
              signal: lifetimeAbort!.signal,
            })
            : null;
          let sourceReferences: FredSourceReference[] = [];
          // Citation tags (`<kb …/>`) may arrive split across deltas; they never reach the client.
          const citationFilter = createCitationStreamFilter();
          let generatedArtifacts: Array<Omit<FredGeneratedArtifact, "id"> & { sourceUri: string }> = [];
          let persistedGeneratedArtifacts: FredGeneratedArtifact[] = [];
          const verifiedCitations = new Map<string, VerifiedBfgCitation>();
          const verifyFinalCitations = async (text: string) => {
            const candidates = [
              ...new Set(extractStreamStableBfgGzCandidates(text, true)),
            ].slice(0, MAX_LIVE_BFG_CITATIONS);
            if (candidates.length === 0) return;
            const verification = await verifyBfgCitations(candidates, fetch, {
              signal: deadline.signal,
              maxWaitMs: FINAL_ANSWER_CITATION_WAIT_MS,
              onMetrics: (metrics) => console.info("findok citation verification", {
                path: "fred_chat",
                ...metrics,
              }),
            });
            for (const resolution of verification.verified) {
              if (!acceptingCitationUpdates) return;
              verifiedCitations.set(resolution.gz, resolution);
              sourceReferences = mergeFredSources(sourceReferences, [{
                kind: "web",
                url: resolution.fullTextUrl,
                title: `BFG ${resolution.gz}: ${resolution.title}`.slice(0, 512),
              }]);
              const verificationStep: FredResearchStep = {
                id: `findok:${resolution.gz}`,
                kind: "sources",
                status: "completed",
                label: `BFG-Fundstelle ${resolution.gz} verifiziert`,
              };
              researchTrace = mergeFredResearchStep(researchTrace, verificationStep);
              send(controller, { type: "research", step: verificationStep });

              if (isAdvanced) {
                const execVerificationStep: FredExecutionStep = {
                  id: `findok:${resolution.gz}`,
                  kind: "sources",
                  status: "completed",
                  label: `BFG-Fundstelle ${resolution.gz} verifiziert`,
                };
                executionTrace = mergeFredExecutionStep(executionTrace, execVerificationStep);
                send(controller, { type: "execution", step: execVerificationStep });
              }
            }
          };
          const processFrame = (frame: string) => {
            const data = sseData(frame);
            if (!data || data === "[DONE]") return;
            let parsed: unknown;
            try {
              parsed = JSON.parse(data);
            } catch {
              throw new UserVisibleError("Fred hat ein ungültiges Streaming-Ereignis geliefert.", 502);
            }
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
              const upstreamEvent = parsed as Record<string, unknown>;
              if (
                upstreamEvent.response_type === "agent_query"
                && typeof upstreamEvent.assistant_message_id === "string"
              ) {
                upstreamMsgId = upstreamEvent.assistant_message_id;
              }
            }
            const research = parseWeKnoraResearchEvent(parsed, { includeDirectSources: isAdvanced });
            if (research.fatalError) {
              throw new UserVisibleError(
                `${selectedAgentName} konnte die Anfrage nicht abschließen.`,
                502,
              );
            }
            if (research.unsupported) {
              throw new UserVisibleError("Diese Fred-Aktion benötigt eine zusätzliche Bestätigung, die hier noch nicht unterstützt wird.", 409);
            }
            sourceReferences = mergeFredSources(sourceReferences, research.sources);
            if (research.step) {
              researchTrace = mergeFredResearchStep(researchTrace, research.step);
              clearAttachmentStatus();
              send(controller, { type: "research", step: research.step });
            }
            if (isAdvanced) {
              // Before the merge: a non-thinking event ends the open block anchored on the step it follows.
              thinking?.ingest(parsed);
              const merged = mergeFredExecutionUpdate(executionTrace, parseWeKnoraExecutionEvent(parsed));
              executionTrace = merged.trace;
              if (merged.touched.length > 0) clearAttachmentStatus();
              for (const step of merged.touched) send(controller, { type: "execution", step });
              for (const step of thinking?.drain() ?? []) {
                executionTrace = mergeFredExecutionStep(executionTrace, step);
                send(controller, { type: "execution", step });
              }
            }
            // Track upstream complete event for EOF detection
            if (isUpstreamCompleteEvent(parsed)) {
              sawCompleteEvent = true;
              clearAttachmentStatus();
              finalContent = upstreamFinalContent(parsed) || finalContent;
              if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
                const envelopeId = (parsed as Record<string, unknown>).id;
                // WeKnora's complete-event id is the request/stream id. The
                // artifact endpoint needs the assistant message id carried by
                // the earlier agent_query event; use the envelope only as a
                // fallback for providers that omit that event.
                if (!upstreamMsgId && typeof envelopeId === "string" && envelopeId.trim()) {
                  upstreamMsgId = envelopeId.trim();
                }
              }
              const parsedArtifacts = parseGeneratedArtifacts(parsed);
              if (parsedArtifacts.length > 0) generatedArtifacts = parsedArtifacts.map((artifact) => ({ ...artifact, id: "" }));
            }

            if (isPreambleRetractingToolCall(parsed) && answerChunks.length > 0) {
              answerChunks.length = 0;
              send(controller, { type: "replace", answer: "" });
              citationFilter.reset();
            }
            const event = upstreamDelta(parsed);
            if (event.content) {
              if (isAnswerDelta(parsed)) clearAttachmentStatus();
              answerChunks.push(event.content);
              const visibleContent = citationFilter.push(event.content);
              if (visibleContent) send(controller, { type: "delta", content: visibleContent });
              // Record first real answer delta
              if (!firstDeltaRecorded && isAnswerDelta(parsed)) {
                firstDeltaRecorded = true;
                recordRun({ firstDelta: true });
              }
            }
          };

          while (true) {
            const { value, done } = await upstreamReader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const frames = buffer.split(/\r?\n\r?\n/u);
            buffer = frames.pop() ?? "";
            for (const frame of frames) processFrame(frame);
            // `complete` is WeKnora's last meaningful event and already carries
            // the persisted artifacts. On a session's first turn WeKnora keeps
            // the stream open for up to 3 s to send a title Findog does not use.
            if (sawCompleteEvent) {
              upstreamCancelRequested = true;
              void upstreamReader.cancel().catch(() => undefined);
              break;
            }
          }
          if (!sawCompleteEvent) {
            buffer += decoder.decode();
            if (buffer.trim()) processFrame(buffer);
          }

          // EOF detection: stream ended without a complete/final answer
          if (!sawCompleteEvent && !errorAlreadyEmitted) {
            lastTerminalStatus = "failed";
            recordRun({
              status: "failed",
              failurePhase: "streaming",
              errorCode: ERROR_CODES.UPSTREAM_EOF_WITHOUT_FINAL,
            });
            await generatingTransition;
            await transitionFredRequestReceipt({
              supabase,
              requestId: requestReceipt.requestId,
              status: "failed",
              failurePhase: "streaming",
              errorCode: "upstream_eof_without_final",
            });
            requestLedgerTerminal = true;
            errorAlreadyEmitted = true;
            send(controller, {
              type: "error",
              error: EOF_WITHOUT_FINAL_CLIENT_MESSAGE,
            });
            try { controller.close(); } catch { /* already closed */ }
            cleanup();
            return;
          }

          // In agent mode the completion carries the answer WeKnora persisted,
          // after preambles were dropped and artifact references reconciled.
          const rawAnswer = finalContent || answerChunks.join("");
          const plainFinalAnswer = rawAnswer.trim();
          if (!plainFinalAnswer) {
            throw new UserVisibleError(
              `${selectedAgentName} hat keine Antwort geliefert.`,
              502,
            );
          }
          if (isAdvanced) {
            for (const step of (await thinking?.settle()) ?? []) {
              executionTrace = mergeFredExecutionStep(executionTrace, step);
              send(controller, { type: "execution", step });
            }
            executionTrace = finalizeExecutionTrace(executionTrace);
          }
          await verifyFinalCitations(stripCitationTags(plainFinalAnswer));
          // Citation tags stay in the stored answer; readers render them with renderCitedAnswer.
          const finalAnswer = mapOutsideCitationTags(
            plainFinalAnswer,
            (segment) => linkVerifiedBfgCitations(segment, [...verifiedCitations.values()], { target: "fullText" }),
          );
          let displayAnswer = normalizeGeneratedArtifactLinks(finalAnswer, generatedArtifacts);
          const hasImageAttachments = (body.attachments ?? []).some((a) => a.kind === "image");
          if (
            fredAttachmentMode === "weknora_native"
            && hasImageAttachments
            && userMessageId !== undefined
          ) {
            try {
              const discoveryAbort = new AbortController();
              const timeoutHandle = setTimeout(() => discoveryAbort.abort(), 5_000);
              const onDeadlineAbort = () => discoveryAbort.abort();
              deadline.signal.addEventListener("abort", onDeadlineAbort);

              try {
                const trustedImages = await fetchFredRecentEmbedImages({
                  session: embedSession,
                  config,
                  upstreamSession,
                  visitorId: fredVisitorId(config.publishToken, user.id),
                  signal: discoveryAbort.signal,
                });

                const materialized = await materializeNativeImageArtifacts({
                  supabase,
                  userId: user.id,
                  conversationId: conversation.id,
                  userMessageId,
                  rawContent: finalAnswer,
                  trustedImages,
                  userAttachments: body.attachments,
                });

                displayAnswer = materialized.displayContent;
              } finally {
                clearTimeout(timeoutHandle);
                deadline.signal.removeEventListener("abort", onDeadlineAbort);
              }
            } catch {
              displayAnswer = sanitizeProviderImageMarkupToAlt(finalAnswer);
            }
          }
          const citedAnswer = renderCitedAnswer(displayAnswer);
          sourceReferences = mergeFredSources(sourceReferences, citedAnswer.cited);
          const { conversation: finalConversation, messageId: assistantMessageId } = await recordEvent({
            supabase,
            userId: user.id,
            channelId: config.channelId,
            sessionId: upstreamSession.id,
            eventId: requestReceipt.assistantEventId,
            eventType: "message_received",
            content: rawAnswer,
            occurredAt: new Date().toISOString(),
            displayContent: displayAnswer,
            researchTrace,
            executionTrace: isAdvanced ? executionTrace : [],
            sourceReferences,
            agentKey,
            weknoraAgentId: upstreamConfig.agentId,
          });
          if (assistantMessageId === undefined) {
            throw new UserVisibleError("Die gespeicherte Antwort hat keine Nachrichten-ID.", 503);
          }
          if (generatedArtifacts.length > 0 && upstreamMsgId) {
            persistedGeneratedArtifacts = await persistGeneratedArtifacts({
              supabase, userId: user.id, conversationId: finalConversation.id,
              messageId: assistantMessageId, upstreamMessageId: upstreamMsgId, artifacts: generatedArtifacts,
            });
          }
          try {
            await generatingTransition;
            await transitionFredRequestReceipt({
              supabase,
              requestId: requestReceipt.requestId,
              status: "completed",
              assistantMessageId,
            });
          } catch {
            // The answer is already persisted. A stale receipt is surfaced by
            // the completeness check; it must not turn the answer into an error.
            console.warn("fred_request_completion_transition_failed", {
              requestId: requestReceipt.requestId,
            });
          }
          requestLedgerTerminal = true;
          // Mark run completed
          lastTerminalStatus = "completed";
          recordRun({
            status: "completed",
            completed: true,
            ...(finalConversation?.id ? { conversationId: finalConversation.id } : {}),
          });
          const finalEvent: Parameters<typeof encodeFredNativeStreamEvent>[0] = {
            type: "final",
            answer: citedAnswer.text,
            conversation: finalConversation,
            researchTrace,
            executionTrace: isAdvanced ? executionTrace : undefined,
            sourceReferences: isAdvanced ? stripSourceReferenceIds(sourceReferences) : sourceReferences,
            ...(citedAnswer.cited.length > 0 ? { citedSources: publicCitedSources(citedAnswer.cited) } : {}),
            ...(persistedGeneratedArtifacts.length > 0 ? { artifacts: persistedGeneratedArtifacts } : {}),
          };
          if (assistantMessageId !== undefined) {
            finalEvent.assistantMessageId = assistantMessageId;
          }
          send(controller, finalEvent);
          if (!lifetimeAbort!.signal.aborted) {
            try { controller.close(); } catch { /* already closed */ }
          }
        } catch (error) {
          acceptingCitationUpdates = false;
          const cancelled = lifetimeAbort!.signal.aborted;
          if (!requestLedgerTerminal) {
            try {
              await generatingTransition;
              await transitionFredRequestReceipt({
                supabase,
                requestId: requestReceipt.requestId,
                status: cancelled ? "cancelled" : "failed",
                failurePhase: requestFailurePhase,
                errorCode: cancelled
                  ? "request_cancelled"
                  : deadline.signal.aborted ? "turn_timeout" : "turn_failed",
              });
              requestLedgerTerminal = true;
            } catch {
              // A stale receipt is surfaced by the daily completeness check.
            }
          }
          if (lastTerminalStatus === null) {
            lastTerminalStatus = cancelled ? "cancelled" : "failed";
            const isTimeout = deadline.signal.aborted;
            recordRun({
              status: cancelled ? "cancelled" : "failed",
              ...(!cancelled ? {
                failurePhase: streamStarted ? "streaming" : "connecting",
                errorCode: isTimeout ? ERROR_CODES.TIMEOUT : ERROR_CODES.UNEXPECTED_ERROR,
              } : {}),
            });
          }
          await stopAndCancelUpstream(error);
          if (!lifetimeAbort!.signal.aborted && !errorAlreadyEmitted) {
            errorAlreadyEmitted = true;
            const visibleError = deadline.signal.aborted
              ? deadline.signal.reason
              : error;
            send(controller, {
              type: "error",
              error: visibleError instanceof UserVisibleError
                ? visibleError.message
                : `${selectedAgentName} konnte die Anfrage nicht abschließen.`,
            });
          }
          try { controller.close(); } catch { /* already closed */ }
        } finally {
          acceptingCitationUpdates = false;
          dropAttachmentBytes(body.attachments);
          cleanup();
          releaseAdmission();
        }
      },
      async cancel(reason) {
        lifetimeAbort?.abort(reason);
        releaseAdmission();
        const upstreamCleanup = stopAndCancelUpstream(reason);
        cleanup();
        // Mark run cancelled — exactly one terminal state, no later failed
        if (lastTerminalStatus === null) {
          lastTerminalStatus = "cancelled";
          recordRun({ status: "cancelled" });
        }
        if (!requestLedgerTerminal) {
          await generatingTransition;
          await transitionFredRequestReceipt({
            supabase,
            requestId: requestReceipt.requestId,
            status: "cancelled",
            failurePhase: requestFailurePhase,
            errorCode: "request_cancelled",
          });
          requestLedgerTerminal = true;
        }
        await upstreamCleanup;
      },
    });

    return new Response(stream, {
      headers: {
        "Content-Type": `${FRED_NATIVE_STREAM_CONTENT_TYPE}; charset=utf-8`,
        "Cache-Control": "private, no-cache, no-transform",
        "X-Accel-Buffering": "no",
        Vary: "Authorization",
      },
    });
  } catch (error) {
    if (!request.bodyUsed) void request.body?.cancel(error).catch(() => undefined);
    ingressDeadline?.dispose();
    ingressDeadline = undefined;
    // No downstream work can use these bytes after setup failed. Drop the
    // contiguous buffers before any best-effort audit write can stall.
    if (retainedAttachments) {
      dropAttachmentBytes(retainedAttachments);
      retainedAttachments.splice(0);
    }
    releaseAdmission();
    cleanupResources?.();
    lifetimeAbort?.abort(error);
    const lateReceipt = pendingReceipt;
    const lateReceiptSupabase = outerSupabase;
    const lateReceiptErrorCode = error instanceof UserVisibleError && error.status === 504
      ? "request_setup_timed_out"
      : "request_setup_failed";
    pendingReceipt = undefined;
    if (lateReceipt && lateReceiptSupabase) {
      // If receipt creation completed just after setup already failed, close
      // that audit row asynchronously instead of leaving it in `received`.
      void lateReceipt.then((receipt) => transitionFredRequestReceipt({
        supabase: lateReceiptSupabase,
        requestId: receipt.requestId,
        status: "failed",
        failurePhase: "ingress",
        errorCode: lateReceiptErrorCode,
      })).catch(() => undefined);
    }
    if (outerReceipt && outerSupabase) {
      try {
        await transitionFredRequestReceipt({
          supabase: outerSupabase,
          requestId: outerReceipt.requestId,
          status: "failed",
          failurePhase: "ingress",
          errorCode: "request_setup_failed",
        });
      } catch {
        // The original setup failure remains the user-visible error.
      }
    }
    if (error instanceof UserVisibleError) return json({ error: error.message }, error.status);
    if (error instanceof FredEmbedConfigurationError) {
      return json({ error: "Fred ist noch nicht vollständig eingerichtet." }, 503);
    }
    if (error instanceof FredEmbedUpstreamError) {
      return json({ error: "Fred ist derzeit nicht erreichbar. Bitte später erneut versuchen." }, 502);
    }
    return json({ error: "Fred konnte die Anfrage nicht verarbeiten." }, 500);
  }
}
