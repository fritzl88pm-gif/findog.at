import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { UserVisibleError } from "@/lib/errors";
import { EOF_WITHOUT_FINAL_CLIENT_MESSAGE } from "./run-diagnostics";
import type {
  FredTurnEvent,
  FredTurnRequest,
  FredTurnResult,
} from "./turn-types";
import {
  executeFredTurn,
  type TurnServiceConfigDeps,
  type TurnServicePersistenceDeps,
  type TurnServiceUpstreamDeps,
} from "./turn-service";

const userId = "11111111-1111-4111-8111-111111111111";
const conversationId = "22222222-2222-4222-8222-222222222222";
const channelId = "fred-channel";

function summaryConv(overrides: Record<string, unknown> = {}) {
  return {
    id: conversationId,
    title: "Wie ist die Rechtslage?",
    createdAt: "2026-07-19T10:00:00.000Z",
    updatedAt: "2026-07-19T10:00:01.000Z",
    agentKey: "fred" as const,
    ...overrides,
  };
}

function storedConvRow(overrides: Record<string, unknown> = {}) {
  return {
    id: conversationId,
    title: "Alt",
    created_at: "2026-07-19T09:00:00.000Z",
    updated_at: "2026-07-19T09:00:00.000Z",
    weknora_channel_id: channelId,
    weknora_session_id: "session-existing",
    agent_key: "fred",
    weknora_agent_id: "agent-1",
    ...overrides,
  };
}

function makeUpstreamDeps(overrides: Partial<TurnServiceUpstreamDeps> = {}): TurnServiceUpstreamDeps {
  return {
    mintSession: vi.fn().mockResolvedValue({
      token: "ems_test_session_token_1234567890123456",
      expiresIn: 1800,
    }),
    fetchUpstreamConfig: vi.fn().mockResolvedValue({
      agentId: "agent-1",
      knowledgeBaseIds: ["kb-1"],
      allowWebSearch: false,
      allowFileUpload: true,
      allowImageUpload: true,
    }),
    createSession: vi.fn().mockResolvedValue({
      id: "session-1",
      signature: "session-signature",
    }),
    deriveSessionSignature: vi.fn().mockReturnValue("derived-signature"),
    openStream: vi.fn().mockImplementation(async () => {
      return new ReadableStream<Uint8Array>({
        start(ctrl) {
          const frames = [
            'data: {"response_type":"agent_query","assistant_message_id":"answer-1"}\n\n',
            'data: {"response_type":"answer","content":"Hallo ","done":false}\n\n',
            'data: {"response_type":"answer","content":"Welt","done":true}\n\n',
            'data: {"response_type":"complete","data":{}}\n\n',
          ];
          ctrl.enqueue(new TextEncoder().encode(frames.join("")));
          ctrl.close();
        },
      });
    }),
    visitorId: vi.fn().mockReturnValue("visitor-hash"),
    stopSession: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

function makePersistenceDeps(
  overrides: Partial<TurnServicePersistenceDeps> = {},
): TurnServicePersistenceDeps {
  const conv1 = summaryConv();
  const conv2 = summaryConv({ updatedAt: "2026-07-19T10:00:02.000Z" });
  return {
    recordEvent: vi.fn()
      .mockResolvedValueOnce({ conversation: conv1 })
      .mockResolvedValueOnce({ conversation: conv2, messageId: 2 }),
    loadConversation: vi.fn().mockResolvedValue(null),
    ...overrides,
  };
}

function makeConfigDeps(overrides: Partial<TurnServiceConfigDeps> = {}): TurnServiceConfigDeps {
  return {
    readFredConfig: vi.fn().mockReturnValue({
      channelId,
      publishToken: "em_publish_token_fixture_123456",
      exchangeOrigin: "https://findog.at",
    }),
    readQuickFredConfig: vi.fn().mockReturnValue(null),
    ...overrides,
  };
}

function baseRequest(overrides: Partial<FredTurnRequest> = {}): FredTurnRequest {
  return {
    clientId: userId,
    query: "Wie ist die Rechtslage?",
    origin: "web",
    agentKey: "fred",
    webSearchEnabled: false,
    ...overrides,
  };
}

function artifactStream(answer: string, completeData: Record<string, unknown> = {}): ReadableStream<Uint8Array> {
  const events = [
    { response_type: "agent_query", assistant_message_id: "answer-artifact" },
    { response_type: "answer", content: answer, done: true },
    { response_type: "complete", data: completeData },
  ];
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(
        events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
      ));
      controller.close();
    },
  });
}

function sseStream(events: unknown[]): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(
        events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
      ));
      controller.close();
    },
  });
}

async function collectEvents(
  gen: AsyncGenerator<FredTurnEvent, FredTurnResult>,
): Promise<{ events: FredTurnEvent[]; result: FredTurnResult }> {
  const events: FredTurnEvent[] = [];
  let result: FredTurnResult | undefined;
  while (true) {
    const { value, done } = await gen.next();
    if (done) {
      result = value;
      break;
    }
    events.push(value);
  }
  return { events, result: result! };
}

describe("executeFredTurn", () => {
  let upstream: TurnServiceUpstreamDeps;
  let persistence: TurnServicePersistenceDeps;
  let config: TurnServiceConfigDeps;

  beforeEach(() => {
    upstream = makeUpstreamDeps();
    persistence = makePersistenceDeps();
    config = makeConfigDeps();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("streams a full answer and persists both sides", async () => {
    const gen = executeFredTurn(baseRequest(), upstream, persistence, config);
    const { events, result } = await collectEvents(gen);

    expect(events).toHaveLength(4); // conversation + 2 deltas + final
    expect(events[0]).toEqual({
      type: "conversation",
      conversation: expect.objectContaining({ id: conversationId, agentKey: "fred" }),
    });
    expect(events[1]).toEqual({ type: "delta", content: "Hallo " });
    expect(events[2]).toEqual({ type: "delta", content: "Welt" });
    expect(events[3]).toEqual({
      type: "final",
      answer: "Hallo Welt",
      assistantMessageId: 2,
      conversation: expect.objectContaining({ id: conversationId }),
      researchTrace: [],
      sourceReferences: [],
    });

    expect(result.answer).toBe("Hallo Welt");
    expect(result.rawAnswer).toBe("Hallo Welt");
    expect(result.stopped).toBe(false);

    expect(persistence.recordEvent).toHaveBeenCalledTimes(2);
    expect(persistence.recordEvent).toHaveBeenNthCalledWith(1, expect.objectContaining({
      clientId: userId,
      eventType: "message_sent",
      content: "Wie ist die Rechtslage?",
    }));
    expect(persistence.recordEvent).toHaveBeenNthCalledWith(2, expect.objectContaining({
      clientId: userId,
      eventType: "message_received",
      content: "Hallo Welt",
      displayContent: "Hallo Welt",
    }));
  });

  it("persists and propagates artifacts carried by the completion event", async () => {
    const persistedArtifact = {
      id: "artifact-1",
      fileName: "report.txt",
      fileSize: 12,
      fileType: ".txt",
      upstreamIndex: 0,
    };
    upstream = makeUpstreamDeps({
      openStream: vi.fn().mockResolvedValue(artifactStream(
        "[Report](sandbox:/workspace/output/report.txt)",
        { artifacts: [{ file_name: "report.txt", file_size: 12, file_type: ".txt", handle: "resource://report" }] },
      )),
    });
    persistence = makePersistenceDeps({
      persistGeneratedArtifacts: vi.fn().mockResolvedValue([persistedArtifact]),
    });

    const { events, result } = await collectEvents(
      executeFredTurn(baseRequest(), upstream, persistence, config),
    );

    expect(persistence.persistGeneratedArtifacts).toHaveBeenCalledWith(expect.objectContaining({
      upstreamMessageId: "answer-artifact",
      artifacts: [{
        fileName: "report.txt", fileSize: 12, fileType: ".txt", upstreamIndex: 0, sourceUri: "resource://report",
      }],
    }));
    expect(events.at(-1)).toMatchObject({ type: "final", answer: "Report", artifacts: [persistedArtifact] });
    expect(result).toMatchObject({ answer: "Report", artifacts: [persistedArtifact] });
  });

  it("keeps a text-only answer when the completion event carries no artifacts", async () => {
    upstream = makeUpstreamDeps({
      openStream: vi.fn().mockResolvedValue(artifactStream("[Report](sandbox:/workspace/output/report.txt)")),
    });
    persistence = makePersistenceDeps({
      persistGeneratedArtifacts: vi.fn(),
    });

    const { events, result } = await collectEvents(
      executeFredTurn(baseRequest(), upstream, persistence, config),
    );

    expect(events.at(-1)).toMatchObject({
      type: "final",
      answer: "[Report](sandbox:/workspace/output/report.txt)",
    });
    expect(result.artifacts).toBeUndefined();
    expect(persistence.persistGeneratedArtifacts).not.toHaveBeenCalled();
  });

  it("finishes at the completion event while WeKnora keeps the stream open", async () => {
    const cancel = vi.fn();
    upstream = makeUpstreamDeps({
      openStream: vi.fn().mockResolvedValue(new ReadableStream<Uint8Array>({
        start(controller) {
          // A first turn's session title would follow later; the stream stays open.
          controller.enqueue(new TextEncoder().encode([
            'data: {"response_type":"agent_query","assistant_message_id":"answer-1"}\n\n',
            'data: {"response_type":"answer","content":"Fertig","done":true}\n\n',
            'data: {"response_type":"complete","data":{}}\n\n',
          ].join("")));
        },
        cancel,
      })),
    });

    const { events, result } = await collectEvents(
      executeFredTurn(baseRequest(), upstream, persistence, config),
    );

    expect(events.at(-1)).toMatchObject({ type: "final", answer: "Fertig" });
    expect(result).toMatchObject({ answer: "Fertig", stopped: false });
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(upstream.stopSession).not.toHaveBeenCalled();
  });

  it("advances the durable request receipt with exact persisted message IDs", async () => {
    const onRequestTransition = vi.fn().mockResolvedValue(undefined);
    persistence = makePersistenceDeps({
      recordEvent: vi.fn()
        .mockResolvedValueOnce({ conversation: summaryConv(), messageId: 41 })
        .mockResolvedValueOnce({
          conversation: summaryConv({ updatedAt: "2026-07-19T10:00:02.000Z" }),
          messageId: 42,
        }),
    });

    await collectEvents(executeFredTurn(baseRequest({
      requestId: "77777777-7777-4777-8777-777777777777",
      userEventId: "88888888-8888-4888-8888-888888888888",
      assistantEventId: "99999999-9999-4999-8999-999999999999",
      onRequestTransition,
    }), upstream, persistence, config));

    expect(onRequestTransition.mock.calls).toEqual([
      [{ status: "user_persisted", conversationId, userMessageId: 41 }],
      [{ status: "generating" }],
      [{ status: "completed", assistantMessageId: 42 }],
    ]);
  });

  it("emits final upstream and verified citation research steps exactly once", async () => {
    const gz = "RV/1234567/2099";
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({
      dokumentId: "doc-final",
      segmentId: "segment-final",
      indexName: "findok-bfg",
      dokumentPdfMediaUrl: "findok/resources/pdf/segment-final/doc-final.pdf",
      dokumentTitel: `BFG 01.01.2099, ${gz}`,
      titel: "Verifizierte Entscheidung",
    }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    })));
    upstream.openStream = vi.fn().mockResolvedValue(new ReadableStream<Uint8Array>({
      start(ctrl) {
        ctrl.enqueue(new TextEncoder().encode([
          `data: ${JSON.stringify({ response_type: "answer", content: `Siehe ${gz}.`, done: true })}\n\n`,
          'data: {"response_type":"references","data":{"event_id":"sources-final","references":[{"document_name":"EStG.md","chunk_id":"chunk-final","kb_id":"kb-final"}]}}\n\n',
          'data: {"response_type":"complete","data":{}}',
        ].join("")));
        ctrl.close();
      },
    }));

    const { events } = await collectEvents(
      executeFredTurn(baseRequest(), upstream, persistence, config),
    );
    const researchStepIds = events.flatMap((event) =>
      event.type === "research" ? [event.step.id] : []
    );

    expect(researchStepIds.filter((id) => id === "sources-final")).toHaveLength(1);
    expect(researchStepIds.filter((id) => id === `findok:${gz}`)).toHaveLength(1);
  });

  it("continues an owned stored WeKnora session", async () => {
    persistence.loadConversation = vi.fn().mockResolvedValue(storedConvRow());

    const gen = executeFredTurn(
      baseRequest({ conversationId }),
      upstream,
      persistence,
      config,
    );
    const { events } = await collectEvents(gen);

    expect(events.at(-1)).toMatchObject({ type: "final" });
    expect(persistence.loadConversation).toHaveBeenCalledWith({
      clientId: userId,
      conversationId,
    });
    expect(upstream.deriveSessionSignature).toHaveBeenCalledWith({
      channelId,
      publishToken: "em_publish_token_fixture_123456",
      sessionId: "session-existing",
    });
    expect(upstream.createSession).not.toHaveBeenCalled();
  });

  it("throws when conversation is not found", async () => {
    persistence.loadConversation = vi.fn().mockResolvedValue(null);

    const gen = executeFredTurn(
      baseRequest({ conversationId }),
      upstream,
      persistence,
      config,
    );
    await expect(collectEvents(gen)).rejects.toThrow("nicht gefunden");
  });

  it("throws on agent key mismatch with stored conversation", async () => {
    persistence.loadConversation = vi.fn().mockResolvedValue(
      storedConvRow({ agent_key: "quickfred" }),
    );

    const gen = executeFredTurn(
      baseRequest({ conversationId, agentKey: "fred" }),
      upstream,
      persistence,
      config,
    );
    await expect(collectEvents(gen)).rejects.toThrow("bereits festgelegt");
  });

  it("uses QuickFred config when agentKey is quickfred", async () => {
    config.readQuickFredConfig = vi.fn().mockReturnValue({
      channelId: "qf-channel",
      publishToken: "em_qf_token_1234567890abcdef",
      exchangeOrigin: "https://findog.at",
      expectedAgentId: "agent-qf",
    });
    upstream.fetchUpstreamConfig = vi.fn().mockResolvedValue({
      agentId: "agent-qf",
      knowledgeBaseIds: [],
      allowWebSearch: false,
      allowFileUpload: false,
      allowImageUpload: false,
    });

    const gen = executeFredTurn(
      baseRequest({ agentKey: "quickfred" }),
      upstream,
      persistence,
      config,
    );
    const { events } = await collectEvents(gen);

    expect(events.at(-1)).toMatchObject({ type: "final" });
    expect(config.readQuickFredConfig).toHaveBeenCalled();
    expect(upstream.mintSession).toHaveBeenCalledWith(expect.objectContaining({
      channelId: "qf-channel",
    }));
  });

  it("throws on empty answer from upstream", async () => {
    upstream.openStream = vi.fn().mockImplementation(async () => {
      return new ReadableStream<Uint8Array>({
        start(ctrl) {
          ctrl.enqueue(new TextEncoder().encode(
            'data: {"response_type":"complete","data":{}}\n\n',
          ));
          ctrl.close();
        },
      });
    });

    const gen = executeFredTurn(baseRequest(), upstream, persistence, config);
    await expect(collectEvents(gen)).rejects.toThrow("keine Antwort");
  });

  it("rejects EOF after a plausible answer when no completion event arrived", async () => {
    const onRequestTransition = vi.fn().mockResolvedValue(undefined);
    persistence = makePersistenceDeps({
      recordEvent: vi.fn().mockResolvedValueOnce({
        conversation: summaryConv(),
        messageId: 41,
      }),
    });
    upstream.openStream = vi.fn().mockResolvedValue(new ReadableStream<Uint8Array>({
      start(ctrl) {
        ctrl.enqueue(new TextEncoder().encode([
          'data: {"response_type":"agent_query","assistant_message_id":"answer-truncated"}\n\n',
          'data: {"response_type":"answer","content":"Nur ein Präfix","done":true}\n\n',
        ].join("")));
        ctrl.close();
      },
    }));

    const gen = executeFredTurn(
      baseRequest({ onRequestTransition }),
      upstream,
      persistence,
      config,
    );

    expect(await gen.next()).toMatchObject({
      done: false,
      value: { type: "conversation" },
    });
    expect(await gen.next()).toEqual({
      done: false,
      value: { type: "delta", content: "Nur ein Präfix" },
    });
    expect(await gen.next()).toEqual({
      done: false,
      value: { type: "error", error: EOF_WITHOUT_FINAL_CLIENT_MESSAGE },
    });
    await expect(gen.next()).rejects.toThrow(EOF_WITHOUT_FINAL_CLIENT_MESSAGE);

    expect(persistence.recordEvent).toHaveBeenCalledTimes(1);
    expect(onRequestTransition.mock.calls).toEqual([
      [{ status: "user_persisted", conversationId, userMessageId: 41 }],
      [{ status: "generating" }],
      [{ status: "failed", failurePhase: "streaming", errorCode: "turn_failed" }],
    ]);
    expect(upstream.stopSession).toHaveBeenCalledWith(expect.objectContaining({
      messageId: "answer-truncated",
    }));
  });

  it("accepts a completion event in the final unterminated SSE frame", async () => {
    upstream.openStream = vi.fn().mockResolvedValue(new ReadableStream<Uint8Array>({
      start(ctrl) {
        ctrl.enqueue(new TextEncoder().encode([
          'data: {"response_type":"answer","content":"Vollständig","done":true}\n\n',
          'data: {"response_type":"complete","data":{}}',
        ].join("")));
        ctrl.close();
      },
    }));

    const { events, result } = await collectEvents(
      executeFredTurn(baseRequest(), upstream, persistence, config),
    );

    expect(result).toMatchObject({ answer: "Vollständig", stopped: false });
    expect(events.at(-1)).toMatchObject({ type: "final", answer: "Vollständig" });
    expect(persistence.recordEvent).toHaveBeenCalledTimes(2);
  });

  it("throws on unsupported upstream events", async () => {
    upstream.openStream = vi.fn().mockImplementation(async () => {
      return new ReadableStream<Uint8Array>({
        start(ctrl) {
          ctrl.enqueue(new TextEncoder().encode(
            'data: {"response_type":"tool_approval_required","data":{"tool_call_id":"a-1","tool_name":"danger"}}\n\n',
          ));
          ctrl.close();
        },
      });
    });

    const gen = executeFredTurn(baseRequest(), upstream, persistence, config);
    await expect(collectEvents(gen)).rejects.toThrow("Bestätigung");
  });

  it("uses the caller-provided assistant event id", async () => {
    const assistantEventId = "22222222-2222-4222-8222-222222222222";
    const gen = executeFredTurn(
      baseRequest({ assistantEventId }),
      upstream,
      persistence,
      config,
    );
    await collectEvents(gen);

    expect(persistence.recordEvent).toHaveBeenNthCalledWith(2, expect.objectContaining({
      eventId: assistantEventId,
      eventType: "message_received",
    }));
  });

  it("stops upstream and skips assistant persistence when aborted", async () => {
    const abortController = new AbortController();
    upstream.openStream = vi.fn().mockResolvedValue(new ReadableStream<Uint8Array>({
      start(ctrl) {
        ctrl.enqueue(new TextEncoder().encode(
          'data: {"response_type":"agent_query","assistant_message_id":"answer-stop"}\n\n',
        ));
      },
    }));

    const gen = executeFredTurn(
      baseRequest({ signal: abortController.signal }),
      upstream,
      persistence,
      config,
    );
    const first = await gen.next();
    expect(first.value).toMatchObject({ type: "conversation" });

    const pending = gen.next();
    await vi.waitFor(() => expect(upstream.openStream).toHaveBeenCalled());
    abortController.abort();
    const stopped = await pending;

    expect(stopped.done).toBe(true);
    expect(stopped.value).toMatchObject({ stopped: true, answer: "" });
    expect(upstream.stopSession).toHaveBeenCalledWith(expect.objectContaining({
      messageId: "answer-stop",
    }));
    expect(persistence.recordEvent).toHaveBeenCalledTimes(1);
  });

  it("retracts an agent preamble on a tool call and persists the completion's final content", async () => {
    upstream.openStream = vi.fn().mockResolvedValue(sseStream([
      { response_type: "agent_query", assistant_message_id: "answer-1" },
      { response_type: "answer", content: "Ich suche in der Wissensbasis. " },
      { response_type: "tool_call", id: "call-1", data: { tool_name: "knowledge_search" } },
      { response_type: "tool_result", id: "call-1", data: { tool_name: "knowledge_search", success: true } },
      { response_type: "answer", content: "Die Antwort " },
      { response_type: "answer", content: "lautet 42." },
      { response_type: "complete", data: { final_content: "Die Antwort lautet **42**." } },
    ]));

    const { events, result } = await collectEvents(
      executeFredTurn(baseRequest(), upstream, persistence, config),
    );

    expect(events.filter((event) => event.type === "delta" || event.type === "replace")).toEqual([
      { type: "delta", content: "Ich suche in der Wissensbasis. " },
      { type: "replace", answer: "" },
      { type: "delta", content: "Die Antwort " },
      { type: "delta", content: "lautet 42." },
    ]);
    expect(events.at(-1)).toMatchObject({ type: "final", answer: "Die Antwort lautet **42**." });
    expect(result.rawAnswer).toBe("Die Antwort lautet **42**.");
    expect(persistence.recordEvent).toHaveBeenNthCalledWith(2, expect.objectContaining({
      eventType: "message_received",
      content: "Die Antwort lautet **42**.",
    }));
  });

  it("keeps streamed text across a final_answer tool call and without final content", async () => {
    upstream.openStream = vi.fn().mockResolvedValue(sseStream([
      { response_type: "agent_query", assistant_message_id: "answer-1" },
      { response_type: "answer", content: "Antwort " },
      { response_type: "tool_call", id: "call-final", data: { tool_name: "final_answer" } },
      { response_type: "answer", content: "bleibt" },
      { response_type: "complete", data: {} },
    ]));

    const { events, result } = await collectEvents(
      executeFredTurn(baseRequest(), upstream, persistence, config),
    );

    expect(events.some((event) => event.type === "replace")).toBe(false);
    expect(result.rawAnswer).toBe("Antwort bleibt");
  });

  it.each([
    ["the stream errors with the deadline reason", true],
    ["only the abort signal fires", false],
  ])("reports a deadline as a failed turn when %s", async (_label, streamErrorsOnAbort) => {
    const abortController = new AbortController();
    const onRequestTransition = vi.fn().mockResolvedValue(undefined);
    persistence.recordEvent = vi.fn()
      .mockResolvedValueOnce({ conversation: summaryConv(), messageId: 1 })
      .mockResolvedValueOnce({ conversation: summaryConv(), messageId: 2 });
    upstream.openStream = vi.fn().mockImplementation(async ({ signal }: { signal: AbortSignal }) => (
      new ReadableStream<Uint8Array>({
        start(ctrl) {
          ctrl.enqueue(new TextEncoder().encode(
            'data: {"response_type":"agent_query","assistant_message_id":"answer-timeout"}\n\n',
          ));
          if (streamErrorsOnAbort) {
            signal.addEventListener("abort", () => ctrl.error(signal.reason), { once: true });
          }
        },
      })
    ));
    const timeout = new UserVisibleError("Die Verarbeitung der Anfrage hat zu lange gedauert.", 504);

    const gen = executeFredTurn(
      baseRequest({ signal: abortController.signal, onRequestTransition }),
      upstream,
      persistence,
      config,
    );
    const events: FredTurnEvent[] = [];
    const drained = (async () => {
      for await (const event of gen) events.push(event);
    })();
    await vi.waitFor(() => expect(upstream.openStream).toHaveBeenCalled());
    abortController.abort(timeout);

    await expect(drained).rejects.toBe(timeout);
    expect(events.at(-1)).toEqual({ type: "error", error: timeout.message });
    expect(onRequestTransition).toHaveBeenLastCalledWith({
      status: "failed",
      failurePhase: "streaming",
      errorCode: "turn_timeout",
    });
    expect(upstream.stopSession).toHaveBeenCalledWith(expect.objectContaining({
      messageId: "answer-timeout",
    }));
    expect(persistence.recordEvent).toHaveBeenCalledTimes(1);
  });
});

describe("upstreamQuery", () => {
  it("passes upstreamQuery to openStream when provided, but persists query unchanged", async () => {
    const upstream = makeUpstreamDeps();
    const persistence = makePersistenceDeps();
    const config = makeConfigDeps();

    const gen = executeFredTurn(
      baseRequest({
        query: "Originale Frage",
        upstreamQuery: "Erweiterte Frage mit Anhangsinhalt",
      }),
      upstream,
      persistence,
      config,
    );
    await collectEvents(gen);

    // openStream should receive upstreamQuery
    expect(upstream.openStream).toHaveBeenCalledWith(
      expect.objectContaining({ query: "Erweiterte Frage mit Anhangsinhalt" }),
    );

    // recordEvent (message_sent) should receive the original query
    expect(persistence.recordEvent).toHaveBeenNthCalledWith(1, expect.objectContaining({
      content: "Originale Frage",
      eventType: "message_sent",
    }));
  });

  it("falls back to query when upstreamQuery is absent", async () => {
    const upstream = makeUpstreamDeps();
    const persistence = makePersistenceDeps();
    const config = makeConfigDeps();

    const gen = executeFredTurn(
      baseRequest({ query: "Nur eine Frage" }),
      upstream,
      persistence,
      config,
    );
    await collectEvents(gen);

    expect(upstream.openStream).toHaveBeenCalledWith(
      expect.objectContaining({ query: "Nur eine Frage" }),
    );
  });
});

describe("researchDisplayMode", () => {
  it("simple mode emits no execution events and persists empty execution trace", async () => {
    const upstream = makeUpstreamDeps({
      openStream: vi.fn().mockImplementation(async () => {
        return new ReadableStream<Uint8Array>({
          start(ctrl) {
            const frames = [
              'data: {"response_type":"agent_query","assistant_message_id":"answer-1"}\n\n',
              'data: {"response_type":"thinking","data":{"event_id":"t1","content":"secret"}}\n\n',
              'data: {"response_type":"tool_call","data":{"tool_call_id":"c1","tool_name":"knowledge_search"}}\n\n',
              'data: {"response_type":"answer","content":"Hallo","done":true}\n\n',
              'data: {"response_type":"complete","data":{}}\n\n',
            ];
            ctrl.enqueue(new TextEncoder().encode(frames.join("")));
            ctrl.close();
          },
        });
      }),
    });
    const persistence = makePersistenceDeps();
    const config = makeConfigDeps();

    const gen = executeFredTurn(
      baseRequest({
        query: "Frage",
        researchDisplayMode: "simple",
      }),
      upstream,
      persistence,
      config,
    );
    const { events } = await collectEvents(gen);

    const execEvents = events.filter((e) => e.type === "execution");
    expect(execEvents).toHaveLength(0);

    const researchEvents = events.filter((e) => e.type === "research");
    expect(researchEvents.length).toBeGreaterThan(0);

    expect(persistence.recordEvent).toHaveBeenNthCalledWith(2, expect.objectContaining({
      eventType: "message_received",
      executionTrace: [],
    }));
  });

  it("advanced mode emits typed sanitized execution events and persists execution trace", async () => {
    const upstream = makeUpstreamDeps({
      openStream: vi.fn().mockImplementation(async () => {
        return new ReadableStream<Uint8Array>({
          start(ctrl) {
            const frames = [
              'data: {"response_type":"agent_query","assistant_message_id":"answer-1"}\n\n',
              'data: {"response_type":"thinking","data":{"event_id":"t1","content":"secret reasoning"}}\n\n',
              'data: {"response_type":"tool_call","data":{"tool_call_id":"c1","tool_name":"todo_write","arguments":{"todos":[{"id":"1","task":"Task A","status":"in_progress"}]}}}\n\n',
              'data: {"response_type":"answer","content":"Ergebnis","done":true}\n\n',
              'data: {"response_type":"complete","data":{}}\n\n',
            ];
            ctrl.enqueue(new TextEncoder().encode(frames.join("")));
            ctrl.close();
          },
        });
      }),
    });
    const persistence = makePersistenceDeps();
    const config = makeConfigDeps();

    const gen = executeFredTurn(
      baseRequest({
        query: "Frage",
        researchDisplayMode: "advanced",
      }),
      upstream,
      persistence,
      config,
    );
    const { events } = await collectEvents(gen);

    const execEvents = events.filter((e) => e.type === "execution");
    expect(execEvents.length).toBeGreaterThanOrEqual(3);
    expect(execEvents[0]).toMatchObject({
      type: "execution",
      step: {
        id: "analysis:phase",
        kind: "analysis",
        label: "Analysiert die Anfrage",
        status: "running",
      },
    });
    // The reasoning text of the thinking event never leaves the server.
    expect(JSON.stringify(events)).not.toContain("secret reasoning");
    expect(execEvents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "execution",
          step: expect.objectContaining({
            id: "analysis:phase",
            kind: "analysis",
            status: "completed",
            label: "Anfrage analysiert",
          }),
        }),
        expect.objectContaining({
          type: "execution",
          step: expect.objectContaining({
            id: expect.stringMatching(/^planning:[a-z0-9]+$/u),
            kind: "planning",
            label: "Rechercheplan wird aktualisiert",
          }),
        }),
      ]),
    );

    const finalEvent = events.find((e) => e.type === "final");
    expect(finalEvent).toMatchObject({
      type: "final",
      executionTrace: expect.arrayContaining([
        expect.objectContaining({ id: "analysis:phase", kind: "analysis", status: "completed" }),
        expect.objectContaining({ id: expect.stringMatching(/^planning:/u), kind: "planning" }),
      ]),
    });

    expect(persistence.recordEvent).toHaveBeenNthCalledWith(2, expect.objectContaining({
      eventType: "message_received",
      executionTrace: expect.arrayContaining([
        expect.objectContaining({ id: "analysis:phase", kind: "analysis" }),
      ]),
    }));
  });

  it("extracts direct native tool results into sourceReferences and persists them in final event and storage", async () => {
    const upstream = makeUpstreamDeps({
      openStream: vi.fn().mockImplementation(async () => {
        return new ReadableStream<Uint8Array>({
          start(ctrl) {
            const frames = [
              'data: {"response_type":"agent_query","assistant_message_id":"answer-1"}\n\n',
              'data: {"response_type":"tool_result","data":{"tool_call_id":"web-1","tool_name":"web_search","results":[{"url":"https://www.bmf.gv.at/tax","title":"BMF Tax"}]}}\n\n',
              'data: {"response_type":"tool_result","data":{"tool_call_id":"kb-1","tool_name":"search_knowledge","results":[{"knowledge_title":"EStG 2025","chunk_id":"chk-1","knowledge_base_id":"kb-at"}]}}\n\n',
              'data: {"response_type":"answer","content":"Hier ist die Antwort.","done":true}\n\n',
              'data: {"response_type":"complete","data":{}}\n\n',
            ];
            ctrl.enqueue(new TextEncoder().encode(frames.join("")));
            ctrl.close();
          },
        });
      }),
    });
    const persistence = makePersistenceDeps();
    const config = makeConfigDeps();

    const gen = executeFredTurn(
      baseRequest({
        query: "Frage zu Steuern",
        researchDisplayMode: "advanced",
      }),
      upstream,
      persistence,
      config,
    );
    const { events } = await collectEvents(gen);

    const finalEvent = events.find((e) => e.type === "final");
    // Advanced mode never sends knowledge-base / chunk ids to the browser ...
    expect(finalEvent).toMatchObject({
      type: "final",
      sourceReferences: [
        { kind: "web", url: "https://www.bmf.gv.at/tax", title: "BMF Tax" },
        { kind: "knowledge", doc: "EStG 2025" },
      ],
    });
    expect(JSON.stringify(finalEvent)).not.toContain("chk-1");
    expect(JSON.stringify(finalEvent)).not.toContain("kb-at");
    // ... while the stored references keep them for server-side use.

    expect(persistence.recordEvent).toHaveBeenNthCalledWith(2, expect.objectContaining({
      eventType: "message_received",
      sourceReferences: [
        { kind: "web", url: "https://www.bmf.gv.at/tax", title: "BMF Tax" },
        { kind: "knowledge", doc: "EStG 2025", chunkId: "chk-1", knowledgeBaseId: "kb-at" },
      ],
    }));
  });

  it("yields NO direct-result sourceReferences in simple/default mode for the same native direct-result stream", async () => {
    const upstream = makeUpstreamDeps({
      openStream: vi.fn().mockImplementation(async () => {
        return new ReadableStream<Uint8Array>({
          start(ctrl) {
            const frames = [
              'data: {"response_type":"agent_query","assistant_message_id":"answer-1"}\n\n',
              'data: {"response_type":"tool_result","data":{"tool_call_id":"web-1","tool_name":"web_search","results":[{"url":"https://www.bmf.gv.at/tax","title":"BMF Tax"}]}}\n\n',
              'data: {"response_type":"tool_result","data":{"tool_call_id":"kb-1","tool_name":"search_knowledge","results":[{"knowledge_title":"EStG 2025","chunk_id":"chk-1","knowledge_base_id":"kb-at"}]}}\n\n',
              'data: {"response_type":"answer","content":"Hier ist die einfache Antwort.","done":true}\n\n',
              'data: {"response_type":"complete","data":{}}\n\n',
            ];
            ctrl.enqueue(new TextEncoder().encode(frames.join("")));
            ctrl.close();
          },
        });
      }),
    });
    const persistence = makePersistenceDeps();
    const config = makeConfigDeps();

    const gen = executeFredTurn(
      baseRequest({
        query: "Einfache Frage",
        researchDisplayMode: "simple",
      }),
      upstream,
      persistence,
      config,
    );
    const { events } = await collectEvents(gen);

    const finalEvent = events.find((e) => e.type === "final");
    expect(finalEvent).toMatchObject({
      type: "final",
      sourceReferences: [],
    });

    expect(persistence.recordEvent).toHaveBeenNthCalledWith(2, expect.objectContaining({
      eventType: "message_received",
      sourceReferences: [],
    }));
  });

  it("keeps explicit references available in simple mode", async () => {
    const upstream = makeUpstreamDeps({
      openStream: vi.fn().mockImplementation(async () => {
        return new ReadableStream<Uint8Array>({
          start(ctrl) {
            const frames = [
              'data: {"response_type":"agent_query","assistant_message_id":"answer-1"}\n\n',
              'data: {"response_type":"references","data":{"references":[{"document_name":"EStG.md","chunk_id":"chk-1","kb_id":"kb-1"}]}}\n\n',
              'data: {"response_type":"answer","content":"Antwort mit Quellen.","done":true}\n\n',
              'data: {"response_type":"complete","data":{}}\n\n',
            ];
            ctrl.enqueue(new TextEncoder().encode(frames.join("")));
            ctrl.close();
          },
        });
      }),
    });
    const persistence = makePersistenceDeps();
    const config = makeConfigDeps();

    const gen = executeFredTurn(
      baseRequest({
        query: "Frage mit expliziten Quellen",
        researchDisplayMode: "simple",
      }),
      upstream,
      persistence,
      config,
    );
    const { events } = await collectEvents(gen);

    const finalEvent = events.find((e) => e.type === "final");
    expect(finalEvent).toMatchObject({
      type: "final",
      sourceReferences: [
        { kind: "knowledge", doc: "EStG.md", chunkId: "chk-1", knowledgeBaseId: "kb-1" },
      ],
    });

    expect(persistence.recordEvent).toHaveBeenNthCalledWith(2, expect.objectContaining({
      eventType: "message_received",
      sourceReferences: [
        { kind: "knowledge", doc: "EStG.md", chunkId: "chk-1", knowledgeBaseId: "kb-1" },
      ],
    }));
  });

  it("Telegram/default path remains final-only and does not gain direct-result metadata", async () => {
    const upstream = makeUpstreamDeps({
      openStream: vi.fn().mockImplementation(async () => {
        return new ReadableStream<Uint8Array>({
          start(ctrl) {
            const frames = [
              'data: {"response_type":"agent_query","assistant_message_id":"answer-1"}\n\n',
              'data: {"response_type":"tool_result","data":{"tool_call_id":"web-1","tool_name":"web_search","results":[{"url":"https://www.bmf.gv.at/tax","title":"BMF Tax"}]}}\n\n',
              'data: {"response_type":"answer","content":"Telegram Antwort.","done":true}\n\n',
              'data: {"response_type":"complete","data":{}}\n\n',
            ];
            ctrl.enqueue(new TextEncoder().encode(frames.join("")));
            ctrl.close();
          },
        });
      }),
    });
    const persistence = makePersistenceDeps();
    const config = makeConfigDeps();

    const gen = executeFredTurn(
      baseRequest({
        query: "Telegram Anfrage",
        origin: "telegram",
        telegramIntegrationId: "tele-1",
        // researchDisplayMode is omitted in Telegram requests
      }),
      upstream,
      persistence,
      config,
    );
    const { events, result } = await collectEvents(gen);

    expect(result.answer).toBe("Telegram Antwort.");
    const finalEvent = events.find((e) => e.type === "final");
    expect(finalEvent).toMatchObject({
      type: "final",
      answer: "Telegram Antwort.",
      sourceReferences: [],
    });

    expect(persistence.recordEvent).toHaveBeenNthCalledWith(2, expect.objectContaining({
      eventType: "message_received",
      sourceReferences: [],
    }));
  });
});

describe("executeFredTurn Gedankengang", () => {
  const english = "I should check the commuter allowance in weknora://doc/99ada6f9-5075-445c-b071-ccc7718f4b02 chunk 32";
  const german = "Ich prüfe die Pendlerpauschale gemäß § 16 Abs. 1 Z 6 EStG.";

  function thinkingUpstream() {
    return makeUpstreamDeps({
      openStream: vi.fn().mockImplementation(async () => sseStream([
        { response_type: "agent_query", assistant_message_id: "answer-1" },
        { id: "th-1", response_type: "thinking", content: english.slice(0, 20), done: false, data: {} },
        { id: "th-1", response_type: "thinking", content: english.slice(20), done: false, data: {} },
        { id: "th-1", response_type: "thinking", content: "", done: true, data: {} },
        { response_type: "tool_call", data: { tool_call_id: "c1", tool_name: "knowledge_search", arguments: { query: "pendler" } } },
        { response_type: "answer", content: "Ergebnis", done: true },
        { response_type: "complete", data: {} },
      ])),
    });
  }

  async function run(options: {
    request?: Partial<FredTurnRequest>;
    translate?: TurnServiceUpstreamDeps["translateThinking"];
  }) {
    const upstream = thinkingUpstream();
    if (options.translate) upstream.translateThinking = options.translate;
    const persistence = makePersistenceDeps();
    const { events } = await collectEvents(executeFredTurn(
      baseRequest({ researchDisplayMode: "advanced", ...options.request }),
      upstream,
      persistence,
      makeConfigDeps(),
    ));
    return { events, persistence };
  }

  const thinkingSteps = (events: FredTurnEvent[]) => events.flatMap((event) =>
    event.type === "execution" && event.step.kind === "thinking" ? [event.step] : []);

  it("delivers and persists a translated, sanitized German block for any user", async () => {
    const translate = vi.fn().mockResolvedValue(german);
    const { events, persistence } = await run({ translate });

    expect(translate).toHaveBeenCalledTimes(1);
    const sent = String(translate.mock.calls[0][0]);
    expect(sent).not.toMatch(/weknora|99ada6f9/u);
    expect(sent).toContain("Fundstelle");

    const streamed = thinkingSteps(events);
    expect(streamed).toHaveLength(1);
    expect(streamed[0]).toMatchObject({ kind: "thinking", label: "Gedankengang", detail: german });

    const final = events.find((event) => event.type === "final");
    const finalTrace = final?.type === "final" ? final.executionTrace ?? [] : [];
    const kinds = finalTrace.map((step) => step.kind);
    // placed right after the analysis marker, before the tool step that followed the thought
    expect(kinds.indexOf("thinking")).toBe(kinds.indexOf("analysis") + 1);
    expect(kinds.indexOf("thinking")).toBeLessThan(kinds.indexOf("knowledge"));
    expect(persistence.recordEvent).toHaveBeenNthCalledWith(2, expect.objectContaining({
      executionTrace: expect.arrayContaining([expect.objectContaining({ kind: "thinking", detail: german })]),
    }));
    // the English source text never reaches the client or storage
    expect(JSON.stringify(events)).not.toContain("commuter allowance");
    expect(JSON.stringify(vi.mocked(persistence.recordEvent).mock.calls)).not.toContain("commuter allowance");
  });

  it("delivers the same German-only payload to a non-admin user (no gating, English never reaches the client)", async () => {
    const translate = vi.fn().mockResolvedValue(german);
    const { events, persistence } = await run({ request: { clientId: "22222222-2222-4222-8222-222222222222" }, translate });

    expect(thinkingSteps(events)).toHaveLength(1);
    const payload = JSON.stringify([events, vi.mocked(persistence.recordEvent).mock.calls]);
    expect(payload).toContain(german);
    expect(payload).not.toContain("commuter allowance");
    expect(payload).not.toMatch(/weknora:\/\/|99ada6f9/u);
  });

  it("does nothing without a translator dependency or in simple (Telegram) mode", async () => {
    const withoutTranslator = await run({});
    expect(thinkingSteps(withoutTranslator.events)).toEqual([]);

    const translate = vi.fn().mockResolvedValue(german);
    const simple = await run({ request: { researchDisplayMode: "simple" }, translate });
    expect(translate).not.toHaveBeenCalled();
    expect(simple.events.some((event) => event.type === "execution")).toBe(false);
  });

  it("drops the block silently when translation fails or returns nothing", async () => {
    for (const translate of [
      vi.fn().mockRejectedValue(new Error("deepseek down")),
      vi.fn().mockResolvedValue(null),
    ]) {
      const { events, persistence } = await run({ translate });
      expect(translate).toHaveBeenCalledTimes(1);
      expect(thinkingSteps(events)).toEqual([]);
      expect(events.some((event) => event.type === "error")).toBe(false);
      const final = events.find((event) => event.type === "final");
      expect(final).toMatchObject({ type: "final", answer: "Ergebnis" });
      const payload = JSON.stringify([events, vi.mocked(persistence.recordEvent).mock.calls]);
      expect(payload).not.toContain("commuter allowance");
      expect(payload).not.toContain("deepseek down");
    }
  });

  it("does not block the answer stream on a slow translation", async () => {
    vi.useFakeTimers();
    try {
      const translate = vi.fn().mockImplementation(() => new Promise(() => undefined));
      const upstream = thinkingUpstream();
      upstream.translateThinking = translate;
      const gen = executeFredTurn(
        baseRequest({ researchDisplayMode: "advanced" }),
        upstream,
        makePersistenceDeps(),
        makeConfigDeps(),
      );
      const collected = collectEvents(gen);
      // answer deltas are delivered long before the (never finishing) translation is given up on
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(3_100);
      const { events } = await collected;
      expect(events.find((event) => event.type === "delta")).toMatchObject({ content: "Ergebnis" });
      expect(thinkingSteps(events)).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("executeFredTurn citation tags", () => {
  const chunkId = "2d9470d0-2723-444a-8bfa-fcced491c15d";
  const kbId = "e0282ab8-b94f-4553-962e-68705201cf9a";
  const tag = `<kb doc="DBA_Deutschland_Fassung_2026-07-13.md" chunk_id="${chunkId}" kb_id="${kbId}" />`;

  function citedUpstream(answerParts: string[], finalContent?: string): TurnServiceUpstreamDeps {
    return makeUpstreamDeps({
      openStream: vi.fn().mockResolvedValue(sseStream([
        { response_type: "agent_query", assistant_message_id: "answer-1" },
        ...answerParts.map((content) => ({ response_type: "answer", content, done: false })),
        { response_type: "complete", data: finalContent ? { content: finalContent } : {} },
      ])),
    });
  }

  it("never streams raw tags, even when a tag is split across deltas", async () => {
    const full = `Der Betrag ist 5 €${" "}${tag}. Zweiter Satz ${tag} Ende.`;
    // Cut inside the tag and inside the attribute value.
    const cuts = [full.indexOf("<kb") + 2, full.indexOf("chunk_id") + 4, full.lastIndexOf("<kb") + 1];
    const parts = [
      full.slice(0, cuts[0]),
      full.slice(cuts[0], cuts[1]),
      full.slice(cuts[1], cuts[2]),
      full.slice(cuts[2]),
    ];
    const { events } = await collectEvents(executeFredTurn(
      baseRequest(),
      citedUpstream(parts),
      makePersistenceDeps(),
      makeConfigDeps(),
    ));
    const streamed = events.flatMap((event) => event.type === "delta" ? [event.content] : []).join("");
    expect(streamed).not.toMatch(/[<>]|doc=|chunk_id|kb_id|\.md/u);
    expect(streamed).toContain("Der Betrag ist 5 €");
    expect(streamed).toContain("Zweiter Satz");
  });

  it("replaces the streamed text with numbered markers in the final event and keeps ids server-side", async () => {
    const persistence = makePersistenceDeps();
    const { events, result } = await collectEvents(executeFredTurn(
      baseRequest({ researchDisplayMode: "advanced" }),
      citedUpstream([`Betrag 5 € ${tag}. Nochmals ${tag}.`]),
      persistence,
      makeConfigDeps(),
    ));
    const final = events.find((event) => event.type === "final");
    expect(final).toMatchObject({
      type: "final",
      answer: "Betrag 5 €⟦1⟧. Nochmals⟦1⟧.",
      citedSources: [{ kind: "knowledge", doc: "DBA_Deutschland_Fassung_2026-07-13.md" }],
    });
    expect(JSON.stringify(final)).not.toContain(chunkId);
    expect(JSON.stringify(final)).not.toContain(kbId);

    // Stored answer keeps the tags (readers render them with renderCitedAnswer); ids stay in the DB.
    expect(persistence.recordEvent).toHaveBeenNthCalledWith(2, expect.objectContaining({
      eventType: "message_received",
      displayContent: `Betrag 5 € ${tag}. Nochmals ${tag}.`,
      sourceReferences: [expect.objectContaining({ kind: "knowledge", chunkId, knowledgeBaseId: kbId })],
    }));
    // The Telegram/other consumers get the stored form and convert it themselves.
    expect(result.answer).toContain(tag);
  });

  it("does not let BFG linking rewrite citation tag attributes", async () => {
    const gz = "RV/1234567/2099";
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({
      dokumentId: "doc-final",
      segmentId: "segment-final",
      indexName: "findok-bfg",
      dokumentPdfMediaUrl: "findok/resources/pdf/segment-final/doc-final.pdf",
      dokumentTitel: `BFG 01.01.2099, ${gz}`,
      titel: "Verifizierte Entscheidung",
    }), { status: 200, headers: { "Content-Type": "application/json" } })));
    const gzTag = `<kb doc="BFG_RV_1234567_2099.md" chunk_id="${chunkId}" kb_id="${kbId}" />`;
    const { events } = await collectEvents(executeFredTurn(
      baseRequest(),
      citedUpstream([`Siehe ${gz} ${gzTag}.`]),
      makePersistenceDeps(),
      makeConfigDeps(),
    ));
    const final = events.find((event) => event.type === "final");
    expect(final).toMatchObject({ type: "final", answer: expect.stringMatching(/⟦1⟧\.$/u) });
    expect(final && final.type === "final" ? final.answer : "").toContain("](");
    vi.unstubAllGlobals();
  });
});

describe("executeFredTurn Fred-Fallback", () => {
  const fallbackChannel = "fred-fallback-channel";
  const fallbackAgent = "agent-fallback";
  const refusal = "Sorry, this request was blocked by the content safety policy. Please try rephrasing your question.";
  const note = "\n\n_Antwort über Ersatzmodell erstellt._";
  const refusedMessage = "Fred konnte die Anfrage nicht beantworten. Bitte formuliere sie um.";

  const answerEvents = (text: string, id = "answer-primary") => [
    { response_type: "agent_query", assistant_message_id: id },
    { response_type: "answer", content: text, done: true },
    { response_type: "complete", data: {} },
  ];
  const fallbackOk = () => sseStream(answerEvents("Ersatzantwort", "answer-fallback"));

  function fallbackConfigDeps(overrides: Partial<TurnServiceConfigDeps> = {}) {
    return makeConfigDeps({
      readFredFallbackConfig: vi.fn().mockReturnValue({
        channelId: fallbackChannel,
        publishToken: "em_fallback_publish_token_fixture_1",
        exchangeOrigin: "https://findog.at",
        expectedAgentId: fallbackAgent,
      }),
      ...overrides,
    });
  }

  function fallbackUpstream(
    primary: () => ReadableStream<Uint8Array> | Promise<ReadableStream<Uint8Array>>,
    fallback: () => ReadableStream<Uint8Array> | Promise<ReadableStream<Uint8Array>> = fallbackOk,
    overrides: Partial<TurnServiceUpstreamDeps> = {},
  ) {
    return makeUpstreamDeps({
      fetchUpstreamConfig: vi.fn().mockImplementation(async ({ channelId: c }: { channelId: string }) => ({
        agentId: c === fallbackChannel ? fallbackAgent : "agent-1",
        knowledgeBaseIds: ["kb-1"],
        allowWebSearch: false,
        allowFileUpload: true,
      })),
      createSession: vi.fn().mockImplementation(async ({ channelId: c }: { channelId: string }) => ({
        id: c === fallbackChannel ? "session-fallback" : "session-1",
        signature: "session-signature",
      })),
      openStream: vi.fn().mockImplementation(async (params: { channelId: string }) => (
        params.channelId === fallbackChannel ? fallback() : primary()
      )),
      ...overrides,
    });
  }

  function persistenceWithIds(overrides: Partial<TurnServicePersistenceDeps> = {}) {
    return makePersistenceDeps({
      recordEvent: vi.fn()
        .mockResolvedValueOnce({ conversation: summaryConv(), messageId: 1 })
        .mockResolvedValueOnce({ conversation: summaryConv(), messageId: 2 }),
      ...overrides,
    });
  }

  const persistedContents = (persistence: TurnServicePersistenceDeps) =>
    (persistence.recordEvent as ReturnType<typeof vi.fn>).mock.calls.map(
      ([params]) => `${params.content}|${params.displayContent ?? ""}`,
    ).join("\n");

  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });
  afterEach(() => {
    warn.mockRestore();
  });

  it("retries a refusal on the fallback channel without persisting or delivering the refusal", async () => {
    const upstream = fallbackUpstream(() => sseStream(answerEvents(refusal)));
    const persistence = persistenceWithIds();
    const { events, result } = await collectEvents(executeFredTurn(
      baseRequest({ requestId: "req-1", researchDisplayMode: "advanced" }),
      upstream,
      persistence,
      fallbackConfigDeps(),
    ));

    // The refusal was streamed once, then retracted before the replacement.
    const replaceIndex = events.findIndex((event) => event.type === "replace");
    expect(replaceIndex).toBeGreaterThan(events.findIndex((event) => event.type === "delta"));
    expect(events[replaceIndex]).toEqual({ type: "replace", answer: "" });
    expect(events.slice(replaceIndex + 1)).toContainEqual({
      type: "research",
      step: { id: "fallback", kind: "tool", status: "running", label: "Fred formuliert neu …" },
    });
    expect(events.slice(replaceIndex + 1)).toContainEqual({
      type: "execution",
      step: expect.objectContaining({ id: "fallback", status: "running" }),
    });
    expect(events.at(-2)).toEqual({
      type: "execution",
      step: expect.objectContaining({ id: "fallback", status: "completed" }),
    });
    const deltaAfter = events.slice(replaceIndex + 1).filter((event) => event.type === "delta");
    expect(deltaAfter).toEqual([{ type: "delta", content: "Ersatzantwort" }]);
    expect(events.at(-1)).toMatchObject({
      type: "final",
      answer: `Ersatzantwort${note}`,
      assistantMessageId: 2,
    });
    expect(result.answer).toBe(`Ersatzantwort${note}`);

    // Own upstream session on the fallback channel, primary message stopped.
    expect(upstream.mintSession).toHaveBeenLastCalledWith(expect.objectContaining({ channelId: fallbackChannel }));
    expect(upstream.createSession).toHaveBeenCalledTimes(2);
    expect(upstream.createSession).toHaveBeenLastCalledWith(expect.objectContaining({ channelId: fallbackChannel }));
    expect(upstream.openStream).toHaveBeenLastCalledWith(expect.objectContaining({
      channelId: fallbackChannel,
      sessionId: "session-fallback",
      agentId: fallbackAgent,
    }));
    expect(upstream.stopSession).toHaveBeenCalledWith(expect.objectContaining({
      channelId: channelId,
      messageId: "answer-primary",
    }));

    // Stored in the original conversation/session/agent; note only in displayContent.
    expect(persistence.recordEvent).toHaveBeenCalledTimes(2);
    expect(persistence.recordEvent).toHaveBeenNthCalledWith(2, expect.objectContaining({
      channelId,
      sessionId: "session-1",
      agentKey: "fred",
      weknoraAgentId: "agent-1",
      eventType: "message_received",
      content: "Ersatzantwort",
      displayContent: `Ersatzantwort${note}`,
    }));
    expect(persistedContents(persistence)).not.toContain("content safety policy");
    expect(events.some((event) => event.type === "final" && event.answer.includes("content safety"))).toBe(false);
    expect(warn).toHaveBeenCalledWith("fred fallback", { requestId: "req-1", reason: "refusal" });
  });

  it("does not emit replace when nothing was streamed yet", async () => {
    const upstream = fallbackUpstream(() => sseStream([
      { response_type: "agent_query", assistant_message_id: "answer-primary" },
      { response_type: "complete", data: { content: refusal } },
    ]));
    const { events } = await collectEvents(executeFredTurn(
      baseRequest(), upstream, persistenceWithIds(), fallbackConfigDeps(),
    ));
    expect(events.some((event) => event.type === "replace")).toBe(false);
    expect(events.at(-1)).toMatchObject({ type: "final", answer: `Ersatzantwort${note}` });
  });

  it("detects the refusal after stripping citation tags, case-insensitively", async () => {
    const upstream = fallbackUpstream(() => sseStream(answerEvents(
      `<kb doc="a.md" chunk_id="c1" kb_id="k1" />  ${refusal.toUpperCase()}`,
    )));
    const persistence = persistenceWithIds();
    await collectEvents(executeFredTurn(baseRequest(), upstream, persistence, fallbackConfigDeps()));
    expect(warn).toHaveBeenCalledWith("fred fallback", expect.objectContaining({ reason: "refusal" }));
    expect(persistedContents(persistence)).not.toMatch(/content safety/iu);
  });

  it.each([
    ["empty answer", () => sseStream([
      { response_type: "agent_query", assistant_message_id: "answer-primary" },
      { response_type: "complete", data: {} },
    ]), "empty"],
    ["fatal error event", () => sseStream([
      { response_type: "agent_query", assistant_message_id: "answer-primary" },
      { response_type: "error", content: "boom" },
    ]), "stream_error"],
    ["EOF without completion", () => sseStream([
      { response_type: "agent_query", assistant_message_id: "answer-primary" },
      { response_type: "answer", content: "halb", done: false },
    ]), "stream_error"],
    ["invalid stream frame", () => new ReadableStream<Uint8Array>({
      start(ctrl) {
        ctrl.enqueue(new TextEncoder().encode("data: {nope\n\n"));
        ctrl.close();
      },
    }), "stream_error"],
    ["read exception", () => new ReadableStream<Uint8Array>({
      start(ctrl) { ctrl.error(new Error("socket hang up")); },
    }), "upstream_error"],
  ])("falls back on %s", async (_label, primary, reason) => {
    const upstream = fallbackUpstream(primary);
    const persistence = persistenceWithIds();
    const { events } = await collectEvents(executeFredTurn(
      baseRequest({ requestId: "req-2" }), upstream, persistence, fallbackConfigDeps(),
    ));
    expect(events.at(-1)).toMatchObject({ type: "final", answer: `Ersatzantwort${note}` });
    expect(persistence.recordEvent).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledWith("fred fallback", { requestId: "req-2", reason });
  });

  it("falls back when opening the stream throws", async () => {
    const upstream = fallbackUpstream(() => { throw new Error("ECONNRESET"); });
    const { events } = await collectEvents(executeFredTurn(
      baseRequest({ requestId: "req-3" }), upstream, persistenceWithIds(), fallbackConfigDeps(),
    ));
    expect(events.at(-1)).toMatchObject({ type: "final", answer: `Ersatzantwort${note}` });
    expect(warn).toHaveBeenCalledWith("fred fallback", { requestId: "req-3", reason: "upstream_error" });
  });

  it("persists fallback artifacts with the fallback upstream message id", async () => {
    const persistGeneratedArtifacts = vi.fn().mockResolvedValue([]);
    const upstream = fallbackUpstream(
      () => sseStream(answerEvents(refusal)),
      () => artifactStream("[R](sandbox:/workspace/output/report.txt)", {
        artifacts: [{ file_name: "report.txt", file_size: 12, file_type: ".txt", handle: "resource://report" }],
      }),
    );
    await collectEvents(executeFredTurn(
      baseRequest(), upstream, persistenceWithIds({ persistGeneratedArtifacts }), fallbackConfigDeps(),
    ));
    expect(persistGeneratedArtifacts).toHaveBeenCalledWith(expect.objectContaining({
      messageId: 2,
      upstreamMessageId: "answer-artifact",
    }));
  });

  describe("does not fall back", () => {
    async function expectNoFallback(
      upstream: TurnServiceUpstreamDeps,
      request: FredTurnRequest,
      config: TurnServiceConfigDeps,
      persistence = persistenceWithIds(),
    ) {
      const outcome = await collectEvents(executeFredTurn(request, upstream, persistence, config))
        .then((value) => ({ value }), (error: unknown) => ({ error }));
      expect(upstream.mintSession).not.toHaveBeenCalledWith(expect.objectContaining({ channelId: fallbackChannel }));
      expect(upstream.createSession).not.toHaveBeenCalledWith(expect.objectContaining({ channelId: fallbackChannel }));
      expect(warn).not.toHaveBeenCalledWith("fred fallback", expect.anything());
      return outcome;
    }

    it("for QuickFred", async () => {
      const quickChannel = "quickfred-channel";
      const upstream = fallbackUpstream(() => sseStream(answerEvents(refusal)), fallbackOk, {
        fetchUpstreamConfig: vi.fn().mockResolvedValue({
          agentId: "agent-quick", knowledgeBaseIds: [], allowWebSearch: false, allowFileUpload: false,
        }),
      });
      const outcome = await expectNoFallback(upstream, baseRequest({ agentKey: "quickfred" }), fallbackConfigDeps({
        readQuickFredConfig: vi.fn().mockReturnValue({
          channelId: quickChannel,
          publishToken: "em_quick_publish_token_fixture_1",
          exchangeOrigin: "https://findog.at",
          expectedAgentId: "agent-quick",
        }),
      }));
      expect(outcome).toHaveProperty("value");
    });

    it("when the fallback is not configured", async () => {
      const upstream = fallbackUpstream(() => { throw new Error("ECONNRESET"); });
      const outcome = await expectNoFallback(upstream, baseRequest(), makeConfigDeps());
      expect(outcome).toHaveProperty("error");
    });

    it("when the fallback uses Fred's own channel", async () => {
      const upstream = fallbackUpstream(() => { throw new Error("ECONNRESET"); });
      const outcome = await expectNoFallback(upstream, baseRequest(), fallbackConfigDeps({
        readFredFallbackConfig: vi.fn().mockReturnValue({
          channelId, publishToken: "em_x_publish_token_fixture_12", exchangeOrigin: "https://findog.at",
          expectedAgentId: fallbackAgent,
        }),
      }));
      expect(outcome).toHaveProperty("error");
      expect(upstream.openStream).toHaveBeenCalledTimes(1);
    });

    it("on an explicit user stop", async () => {
      const abortController = new AbortController();
      const upstream = fallbackUpstream(() => new ReadableStream<Uint8Array>({
        start(ctrl) {
          ctrl.enqueue(new TextEncoder().encode(
            'data: {"response_type":"agent_query","assistant_message_id":"answer-primary"}\n\n',
          ));
        },
      }));
      const gen = executeFredTurn(
        baseRequest({ signal: abortController.signal }), upstream, persistenceWithIds(), fallbackConfigDeps(),
      );
      const done = collectEvents(gen);
      await vi.waitFor(() => expect(upstream.openStream).toHaveBeenCalled());
      abortController.abort();
      const { result } = await done;
      expect(result.stopped).toBe(true);
      expect(upstream.createSession).toHaveBeenCalledTimes(1);
      expect(warn).not.toHaveBeenCalledWith("fred fallback", expect.anything());
    });

    it("on a request deadline", async () => {
      const abortController = new AbortController();
      const timeout = new UserVisibleError("Die Verarbeitung der Anfrage hat zu lange gedauert.", 504);
      const upstream = fallbackUpstream(() => new ReadableStream<Uint8Array>({
        start(ctrl) {
          ctrl.enqueue(new TextEncoder().encode(
            'data: {"response_type":"agent_query","assistant_message_id":"answer-primary"}\n\n',
          ));
          abortController.signal.addEventListener("abort", () => ctrl.error(abortController.signal.reason), { once: true });
        },
      }));
      const done = collectEvents(executeFredTurn(
        baseRequest({ signal: abortController.signal }), upstream, persistenceWithIds(), fallbackConfigDeps(),
      )).catch((error: unknown) => error);
      await vi.waitFor(() => expect(upstream.openStream).toHaveBeenCalled());
      abortController.abort(timeout);
      expect(await done).toBe(timeout);
      expect(upstream.createSession).toHaveBeenCalledTimes(1);
      expect(warn).not.toHaveBeenCalledWith("fred fallback", expect.anything());
    });

    it("on unsupported upstream events", async () => {
      const upstream = fallbackUpstream(() => sseStream([
        { response_type: "agent_query", assistant_message_id: "answer-primary" },
        { response_type: "tool_approval_required", data: { tool_call_id: "a-1", tool_name: "danger" } },
      ]));
      const outcome = await expectNoFallback(upstream, baseRequest(), fallbackConfigDeps());
      expect(outcome).toMatchObject({ error: expect.objectContaining({ status: 409 }) });
    });

    it("when the conversation is not found (before the user event is persisted)", async () => {
      const persistence = persistenceWithIds({ loadConversation: vi.fn().mockResolvedValue(null) });
      const upstream = fallbackUpstream(() => sseStream(answerEvents("x")));
      const outcome = await expectNoFallback(
        upstream, baseRequest({ conversationId }), fallbackConfigDeps(), persistence,
      );
      expect(outcome).toMatchObject({ error: expect.objectContaining({ status: 404 }) });
      expect(persistence.recordEvent).not.toHaveBeenCalled();
    });
  });

  it("reports the original error when the fallback agent binding does not match", async () => {
    const upstream = fallbackUpstream(() => sseStream(answerEvents(refusal)), fallbackOk, {
      fetchUpstreamConfig: vi.fn().mockImplementation(async ({ channelId: c }: { channelId: string }) => ({
        agentId: c === fallbackChannel ? "someone-else" : "agent-1",
        knowledgeBaseIds: [], allowWebSearch: false, allowFileUpload: false,
      })),
    });
    const persistence = persistenceWithIds();
    const events: FredTurnEvent[] = [];
    await expect((async () => {
      for await (const event of executeFredTurn(baseRequest(), upstream, persistence, fallbackConfigDeps())) {
        events.push(event);
      }
    })()).rejects.toMatchObject({ message: refusedMessage, status: 502 });
    expect(upstream.createSession).toHaveBeenCalledTimes(1);
    expect(persistence.recordEvent).toHaveBeenCalledTimes(1);
    expect(events.at(-1)).toEqual({ type: "error", error: refusedMessage });
  });

  it("fails with a friendly message and exactly one failed transition when the fallback refuses too", async () => {
    const onRequestTransition = vi.fn().mockResolvedValue(undefined);
    const upstream = fallbackUpstream(
      () => sseStream(answerEvents(refusal)),
      () => sseStream(answerEvents(refusal, "answer-fallback")),
    );
    const persistence = persistenceWithIds();
    const events: FredTurnEvent[] = [];
    await expect((async () => {
      for await (const event of executeFredTurn(
        baseRequest({ onRequestTransition }), upstream, persistence, fallbackConfigDeps(),
      )) events.push(event);
    })()).rejects.toMatchObject({ message: refusedMessage, status: 502 });

    expect(events.at(-1)).toEqual({ type: "error", error: refusedMessage });
    expect(events.some((event) => event.type === "final")).toBe(false);
    expect(persistence.recordEvent).toHaveBeenCalledTimes(1);
    const statuses = onRequestTransition.mock.calls.map(([transition]) => transition.status);
    expect(statuses.filter((status) => status === "failed")).toHaveLength(1);
    expect(statuses).not.toContain("completed");
    expect(statuses.at(-1)).toBe("failed");
    expect(upstream.createSession).toHaveBeenCalledTimes(2);
    expect(upstream.openStream).toHaveBeenCalledTimes(2);
  });

  it("ends a successful fallback with exactly one completed transition and no failed one", async () => {
    const onRequestTransition = vi.fn().mockResolvedValue(undefined);
    await collectEvents(executeFredTurn(
      baseRequest({ onRequestTransition }),
      fallbackUpstream(() => sseStream(answerEvents(refusal))),
      persistenceWithIds(),
      fallbackConfigDeps(),
    ));
    expect(onRequestTransition.mock.calls.map(([transition]) => transition.status)).toEqual([
      "user_persisted", "generating", "completed",
    ]);
  });

  describe("history", () => {
    const run = async (persistence: TurnServicePersistenceDeps, upstream = fallbackUpstream(
      () => sseStream(answerEvents(refusal)),
    )) => {
      await collectEvents(executeFredTurn(
        baseRequest({ query: "Aktuelle Frage?" }), upstream, persistence, fallbackConfigDeps(),
      ));
      return (upstream.openStream as ReturnType<typeof vi.fn>).mock.calls.map(([params]) => params.query as string);
    };

    it("prepends a compact history without the current question", async () => {
      const loadRecentMessages = vi.fn().mockResolvedValue([
        { role: "user", content: "Frage 1" },
        { role: "assistant", content: `Antwort 1 <kb doc="a.md" chunk_id="c1" kb_id="k1" />` },
        { role: "user", content: "Aktuelle Frage?" },
      ]);
      const [primaryQuery, fallbackQuery] = await run(persistenceWithIds({ loadRecentMessages }));
      expect(primaryQuery).toBe("Aktuelle Frage?");
      expect(fallbackQuery).toBe(
        "[Bisheriger Gesprächsverlauf – nur Kontext]\nNutzer: Frage 1\nFred: Antwort 1\n[Ende Verlauf]\n\nAktuelle Frage?",
      );
      expect(loadRecentMessages).toHaveBeenCalledWith({
        clientId: userId, conversationId, limit: 7,
      });
    });

    it("keeps the last 6 messages, truncated to 2000 chars and 8000 chars in total", async () => {
      const long = "x".repeat(5_000);
      const messages = Array.from({ length: 8 }, (_, index) => ({
        role: index % 2 === 0 ? "user" as const : "assistant" as const,
        content: `${index}${long}`,
      }));
      const [, fallbackQuery] = await run(persistenceWithIds({
        loadRecentMessages: vi.fn().mockResolvedValue(messages),
      }));
      const body = fallbackQuery.split("[Ende Verlauf]")[0];
      const lines = body.split("\n").slice(1).filter(Boolean);
      expect(lines.length).toBeLessThanOrEqual(4); // 4 × 2000 = 8000 fits, 5 does not
      expect(lines.every((line) => line.length <= 2_000 + "Nutzer: ".length)).toBe(true);
      expect(body).not.toContain("0xxx");
      expect(body).toContain("7xxx");
      expect(fallbackQuery.endsWith("\n\nAktuelle Frage?")).toBe(true);
    });

    it("sends only the question without the loader or when it fails", async () => {
      const [, withoutDep] = await run(persistenceWithIds());
      expect(withoutDep).toBe("Aktuelle Frage?");
      const [, failing] = await run(persistenceWithIds({
        loadRecentMessages: vi.fn().mockRejectedValue(new Error("db down")),
      }));
      expect(failing).toBe("Aktuelle Frage?");
    });
  });
});

describe("native attachments", () => {
  const nativeAttachment = {
    kind: "file" as const,
    name: "beleg.pdf",
    sizeBytes: 4,
    bytes: new Uint8Array([0x25, 0x50, 0x44, 0x46]),
  };
  const attachmentMeta = {
    kind: "file" as const,
    name: "beleg.pdf",
    mime_type: "application/pdf",
    size_bytes: 4,
    sha256: "0".repeat(64),
  };

  it("forwards native attachments to openStream and keeps them server-only", async () => {
    const upstream = makeUpstreamDeps();
    const persistence = makePersistenceDeps();
    const { events } = await collectEvents(executeFredTurn(
      baseRequest({
        query: "Bitte prüfen",
        attachments: [attachmentMeta],
        nativeAttachments: [nativeAttachment],
      }),
      upstream,
      persistence,
      makeConfigDeps(),
    ));

    expect(upstream.openStream).toHaveBeenCalledWith(expect.objectContaining({
      query: "Bitte prüfen",
      nativeAttachments: [nativeAttachment],
      allowFileUpload: true,
      allowImageUpload: true,
    }));
    expect(persistence.recordEvent).toHaveBeenNthCalledWith(1, expect.objectContaining({
      content: "Bitte prüfen",
      attachments: [attachmentMeta],
    }));
    expect(persistence.recordEvent).toHaveBeenNthCalledWith(2, expect.objectContaining({
      attachments: [],
    }));
    expect(JSON.stringify(events)).not.toContain("beleg.pdf");
    expect(JSON.stringify(events)).not.toContain("nativeAttachments");
  });

  it("fails with a clear German message when the primary channel disallows the needed upload type", async () => {
    const upstream = makeUpstreamDeps({
      fetchUpstreamConfig: vi.fn().mockResolvedValue({
        agentId: "agent-1",
        knowledgeBaseIds: ["kb-1"],
        allowWebSearch: false,
        allowFileUpload: false,
        allowImageUpload: false,
      }),
    });
    const persistence = makePersistenceDeps();
    const events: FredTurnEvent[] = [];
    await expect((async () => {
      for await (const event of executeFredTurn(
        baseRequest({ query: "Bitte prüfen", nativeAttachments: [nativeAttachment] }),
        upstream,
        persistence,
        makeConfigDeps(),
      )) events.push(event);
    })()).rejects.toMatchObject({ status: 400 });

    expect(events.at(-1)).toEqual({
      type: "error",
      error: "Datei-Upload ist für Fred derzeit nicht freigeschaltet.",
    });
    expect(upstream.openStream).not.toHaveBeenCalled();
    expect(persistence.recordEvent).not.toHaveBeenCalled();
  });

  it("passes the same native attachments to the fallback agent", async () => {
    const fallbackChannel = "fred-fallback-channel";
    const refusal = "Sorry, this request was blocked by the content safety policy. Please try rephrasing your question.";
    const upstream = makeUpstreamDeps({
      fetchUpstreamConfig: vi.fn().mockImplementation(async ({ channelId: c }: { channelId: string }) => ({
        agentId: c === fallbackChannel ? "agent-fallback" : "agent-1",
        knowledgeBaseIds: ["kb-1"],
        allowWebSearch: false,
        allowFileUpload: true,
        allowImageUpload: true,
      })),
      createSession: vi.fn().mockImplementation(async ({ channelId: c }: { channelId: string }) => ({
        id: c === fallbackChannel ? "session-fallback" : "session-1",
        signature: "session-signature",
      })),
      openStream: vi.fn().mockImplementation(async (params: { channelId: string }) => (
        params.channelId === fallbackChannel
          ? sseStream([
            { response_type: "agent_query", assistant_message_id: "answer-fallback" },
            { response_type: "answer", content: "Ersatzantwort", done: true },
            { response_type: "complete", data: {} },
          ])
          : sseStream([
            { response_type: "agent_query", assistant_message_id: "answer-primary" },
            { response_type: "answer", content: refusal, done: true },
            { response_type: "complete", data: {} },
          ])
      )),
    });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const config = makeConfigDeps({
      readFredFallbackConfig: vi.fn().mockReturnValue({
        channelId: fallbackChannel,
        publishToken: "em_fallback_publish_token_fixture_1",
        exchangeOrigin: "https://findog.at",
        expectedAgentId: "agent-fallback",
      }),
    });
    try {
      const { events } = await collectEvents(executeFredTurn(
        baseRequest({ query: "Bitte prüfen", nativeAttachments: [nativeAttachment] }),
        upstream,
        makePersistenceDeps(),
        config,
      ));
      expect(events.some((event) => event.type === "final")).toBe(true);
      expect(upstream.openStream).toHaveBeenCalledTimes(2);
      expect(vi.mocked(upstream.openStream).mock.calls[0][0]).toMatchObject({
        nativeAttachments: [nativeAttachment],
      });
      expect(vi.mocked(upstream.openStream).mock.calls[1][0]).toMatchObject({
        channelId: fallbackChannel,
        nativeAttachments: [nativeAttachment],
      });
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("does not use the fallback when its channel disallows the needed upload type", async () => {
    const fallbackChannel = "fred-fallback-channel";
    const refusal = "Sorry, this request was blocked by the content safety policy. Please try rephrasing your question.";
    const upstream = makeUpstreamDeps({
      fetchUpstreamConfig: vi.fn().mockImplementation(async ({ channelId: c }: { channelId: string }) => ({
        agentId: c === fallbackChannel ? "agent-fallback" : "agent-1",
        knowledgeBaseIds: ["kb-1"],
        allowWebSearch: false,
        allowFileUpload: c !== fallbackChannel,
        allowImageUpload: false,
      })),
      createSession: vi.fn().mockImplementation(async ({ channelId: c }: { channelId: string }) => ({
        id: c === fallbackChannel ? "session-fallback" : "session-1",
        signature: "session-signature",
      })),
      openStream: vi.fn().mockImplementation(async () => sseStream([
        { response_type: "agent_query", assistant_message_id: "answer-primary" },
        { response_type: "answer", content: refusal, done: true },
        { response_type: "complete", data: {} },
      ])),
    });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const config = makeConfigDeps({
      readFredFallbackConfig: vi.fn().mockReturnValue({
        channelId: fallbackChannel,
        publishToken: "em_fallback_publish_token_fixture_1",
        exchangeOrigin: "https://findog.at",
        expectedAgentId: "agent-fallback",
      }),
    });
    try {
      const outcome = await collectEvents(executeFredTurn(
        baseRequest({ query: "Bitte prüfen", nativeAttachments: [nativeAttachment] }),
        upstream,
        makePersistenceDeps(),
        config,
      )).then((value) => ({ value }), (error: unknown) => ({ error }));
      expect(outcome).toHaveProperty("error");
      expect(upstream.openStream).toHaveBeenCalledTimes(1);
      expect(upstream.openStream).not.toHaveBeenCalledWith(expect.objectContaining({
        channelId: fallbackChannel,
      }));
      expect(upstream.createSession).not.toHaveBeenCalledWith(expect.objectContaining({
        channelId: fallbackChannel,
      }));
    } finally {
      vi.restoreAllMocks();
    }
  });
});
