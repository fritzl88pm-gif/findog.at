// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import FredNativeChatView, { type FredNativeMessage } from "./fred-native-chat-view";
import { WinterScene } from "./winter-scene";
import styles from "./winter-scene.module.css";

function renderChat(winterEnabled: boolean, messages: FredNativeMessage[] = [], readOnly = false) {
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(
    <FredNativeChatView
      accessToken="fixture"
      winterEnabled={winterEnabled}
      readOnly={readOnly}
      conversationId={messages.length ? "conversation" : ""}
      initialMessages={messages}
      renderAssistantContent={(text) => text}
      renderUserContent={(text) => text}
      onConversationUpdated={vi.fn()}
    />,
  );
  return host;
}

describe("Fred winter decorations", () => {
  it("only decorates the enabled landing, outside the transcript and composer", () => {
    const landing = renderChat(true);
    expect(landing.querySelector(`.${styles.snow}`)?.getAttribute("aria-hidden")).toBe("true");
    expect(landing.querySelector(".transcript [data-paused], .composer [data-paused]")).toBeNull();
    expect(landing.querySelectorAll("form.composer")).toHaveLength(1);
    expect(renderChat(false).querySelector("[data-paused]")).toBeNull();
  });

  it("keeps the landscape out of conversations and places a decorative crystal only in Fred's header", () => {
    const meta = { agentKey: "fred", createdAt: "2026-12-30T10:00:00Z" } as const;
    const messages: FredNativeMessage[] = [
      { ...meta, role: "user", content: "Frage" },
      { ...meta, role: "assistant", content: "Antwort" },
    ];
    const chat = renderChat(true, messages);
    expect(chat.querySelector("[data-paused]")).toBeNull();
    expect(chat.querySelector(`.assistant .message-meta .${styles.crystal}`)?.getAttribute("aria-hidden")).toBe("true");
    expect(chat.querySelector(`.user .${styles.crystal}`)).toBeNull();
    expect(renderChat(false, messages).querySelector(`.${styles.crystal}`)).toBeNull();
  });

  it("keeps the miniature outside the answer and preserves its content and actions", () => {
    const meta = { agentKey: "fred", createdAt: "2026-12-30T10:00:00Z" } as const;
    const messages: FredNativeMessage[] = [
      { ...meta, role: "assistant", id: 1, content: "Vorherige Antwort" },
      { ...meta, role: "user", content: "Neue Frage" },
      { ...meta, role: "assistant", id: 2, content: "Neue Antwort [1]" },
    ];
    const enabled = renderChat(true, messages);
    const disabled = renderChat(false, messages);
    const scene = `.${styles.answerScene}`;
    expect(enabled.querySelectorAll(scene)).toHaveLength(1);
    const miniature = enabled.querySelector(`.assistant:last-child .feedback-controls > ${scene}`);
    expect(miniature?.getAttribute("aria-hidden")).toBe("true");
    expect(miniature?.getAttribute("focusable")).toBe("false");
    expect(miniature?.textContent).toBe("");
    const contents = (host: HTMLElement) => Array.from(
      host.querySelectorAll(".fred-assistant-answer, .assistant button"), (node) => node.outerHTML,
    );
    expect(contents(enabled)).toEqual(contents(disabled));
    expect(disabled.querySelector(scene)).toBeNull();
    expect(renderChat(true, messages, true).querySelector(scene)).toBeNull();
    expect(renderChat(true, messages.slice(0, 2)).querySelector(scene)).toBeNull();
    expect(renderChat(true, [{ ...meta, role: "assistant", content: "Teilantwort" }]).querySelector(scene)).toBeNull();
  });

  it("can pause and resume the landing locally without saving a setting", () => {
    const host = document.createElement("div");
    const root = createRoot(host);
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    try {
      act(() => root.render(<WinterScene />));
      const button = host.querySelector("button")!;
      act(() => button.click());
      expect(button.getAttribute("aria-label")).toBe("Winteranimation fortsetzen");
      expect(host.querySelector('[data-paused="true"]')).not.toBeNull();
      act(() => button.click());
      expect(host.querySelector('[data-paused="false"]')).not.toBeNull();
    } finally {
      act(() => root.unmount());
      vi.unstubAllGlobals();
    }
  });
});
