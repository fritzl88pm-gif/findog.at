"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useAdminEditorGuard } from "./admin-editor-guard";
import styles from "./admin-winter.module.css";

type Props = {
  accessToken: string;
  onChange: (enabled: boolean) => void;
  preview: ReactNode;
};

export default function AdminWinter({ accessToken, onChange, preview }: Props) {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved">("idle");
  const [error, setError] = useState("");
  const pending = useRef<AbortController | null>(null);
  const saving = saveState === "saving";
  useAdminEditorGuard({ dirty: false, busy: saving });

  const request = useCallback(async (next?: boolean) => {
    if (pending.current) return;
    const writing = next !== undefined;
    const controller = new AbortController();
    pending.current = controller;
    setError("");
    if (!writing) setEnabled(null);
    setSaveState(writing ? "saving" : "idle");

    const fallback = writing
      ? "Die Wintereinstellung konnte nicht gespeichert werden."
      : "Die Wintereinstellung konnte nicht geladen werden.";
    try {
      const response = await fetch("/api/admin/winter", {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          ...(writing ? { "Content-Type": "application/json" } : {}),
        },
        method: writing ? "PUT" : "GET",
        body: writing ? JSON.stringify({ winterEnabled: next }) : undefined,
        cache: "no-store",
        signal: controller.signal,
      });
      const data = await response.json();
      if (controller.signal.aborted) return;
      if (!response.ok || typeof data?.winterEnabled !== "boolean" || (writing && data.winterEnabled !== next)) {
        setSaveState("idle");
        setError(typeof data?.error === "string" && data.error ? data.error : fallback);
        return;
      }
      setEnabled(data.winterEnabled);
      if (writing) setSaveState("saved");
      onChange(data.winterEnabled);
    } catch {
      if (!controller.signal.aborted) {
        setSaveState("idle");
        setError(fallback);
      }
    } finally {
      if (!controller.signal.aborted) pending.current = null;
    }
  }, [accessToken, onChange]);

  useEffect(() => {
    const timer = window.setTimeout(() => void request(), 0);
    return () => {
      window.clearTimeout(timer);
      pending.current?.abort();
      pending.current = null;
    };
  }, [request]);

  let status = "Änderungen werden sofort gespeichert.";
  if (enabled === null) status = "Einstellung wird geladen…";
  else if (saving) status = "Wird gespeichert…";
  else if (saveState === "saved") status = enabled ? "Winteranimationen eingeschaltet." : "Winteranimationen ausgeschaltet.";

  return (
    <div className="form-generator-card">
      <div className={styles.preview}>
        {preview}
        <span className={styles.caption}>Vorschau</span>
      </div>
      <div className={styles.row}>
        <div className="form-generator-heading">
          <h2 id="winter-label">Winteranimationen für alle</h2>
          <p id="winter-help">Die Änderung gilt ab dem nächsten Chatstart. Bei „Bewegung reduzieren“ bleibt die Winterlandschaft still.</p>
        </div>
        <button
          type="button"
          className={styles.toggle}
          role="switch"
          aria-checked={enabled === true}
          aria-labelledby="winter-label"
          aria-describedby="winter-help"
          disabled={enabled === null || saving}
          onClick={() => void request(!enabled)}
        >
          <span aria-hidden="true">{enabled === null ? "–" : enabled ? "Ein" : "Aus"}</span>
          <span className={styles.track} aria-hidden="true" />
        </button>
      </div>
      {error ? (
        <div className="error-box" role="alert">
          {error}
          <button type="button" className="secondary-button" onClick={() => void request(enabled === null ? undefined : !enabled)}>
            {enabled === null ? "Erneut laden" : "Erneut speichern"}
          </button>
        </div>
      ) : (
        <p role="status" className={styles.status}>{status}</p>
      )}
    </div>
  );
}
