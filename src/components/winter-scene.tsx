"use client";

import { memo, useState, type CSSProperties } from "react";
import { AlpinePanorama } from "./alpine-panorama";
import styles from "./winter-scene.module.css";

function Crystal() {
  return (
    <svg viewBox="-12 -12 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" aria-hidden="true">
      {[0, 60, 120, 180, 240, 300].map((angle) => (
        <path key={angle} transform={`rotate(${angle})`} d="M0 0V-10.5M-3-8l3 2.5L3-8" />
      ))}
    </svg>
  );
}

export function AnswerCrystal({ pending = false }: { pending?: boolean }) {
  return (
    <span aria-hidden="true" className={pending ? styles.thinking : styles.crystal}>
      <Crystal />
    </span>
  );
}

export function AnswerWinterScene() {
  return (
    <svg className={styles.answerScene} viewBox="0 0 148 44" preserveAspectRatio="xMaxYMid meet" aria-hidden="true" focusable="false">
      <path fill="#e1f1fb" d="M1 38Q25 23 48 31T89 28Q119 19 147 38Q79 47 1 38" />
      <path fill="#bddced" d="M6 39q19-7 44-1t48-3q21-5 47 4-70 8-139 0" />
      {[22, 38, 124].map((x, i) => (
        <g key={x} transform={`translate(${x} 37) scale(${[.71, 1, .84][i]})`}>
          <path fill="#38758a" d="M-1 0v-6h-11l7-10h-4l6-9h-3l6-12 6 12H3l6 9H5l7 10H1v6Z" />
          <path fill="#e0f3ff" d="M-6-25l6-12 6 12-6-4ZM-9-16l5-8 4 2 4-2 5 8-9-3Zm-3 10 6-9 6 3 6-3 6 9-12-4Z" />
        </g>
      ))}
      <ellipse cx="70" cy="39" rx="17" ry="3" fill="#90bed7" />
      <g stroke="#775542" strokeWidth="1.7" fill="none" strokeLinecap="round">
        <path className={styles.wave} d="M62 26l-9-8v-4m0 4-4-1" />
        <path d="M77 26l9-4h11m-6 0 2-3" />
      </g>
      <g fill="white" stroke="#90bed7">
        <circle cx="69" cy="29" r="10.5" />
        <circle cx="69" cy="13" r="8" />
      </g>
      <path fill="#22485e" d="M58 10V7l5-1V1h11v5h5v3Z" />
      <path fill="#dd5140" d="M63 4h11v2H63Zm-2 13q6 3 15 0l1 4-11 1-3 8-4-2 3-7Z" />
      <path fill="#ed8a24" d="M71 13l11 1-11 2Z" />
      <g fill="#18374e">
        <circle cx="68" cy="12" r="1" /><circle cx="74" cy="12" r="1" />
        <circle cx="71" cy="26" r="1.3" /><circle cx="71" cy="32" r="1.3" />
      </g>
      <g className={styles.robin}>
        <path fill="#775542" d="M86 14q-1-8 6-6 5 2 6 7l7 1-8 3q-11 6-11-5" />
        <path fill="#ef7435" d="M86 12q8 0 8 8-8 2-8-8" />
        <path fill="#203849" d="M86 12v3l-5-2Zm7 1q5-1 7 4-6 1-7-4" />
        <circle cx="89" cy="11" r="1" fill="#192d3e" />
      </g>
      <g fill="#72b5da">
        {[11, 48, 108, 139].map((x, i) => (
          <circle key={x} cx={x} cy="3" r="1.7" className={styles.flurry} style={{ animationDelay: `${i * .27}s` }} />
        ))}
      </g>
    </svg>
  );
}

// Staggered starts keep the snowfall evenly distributed, including on first paint.
function snowflake(_: unknown, i: number) {
  const crystal = i % 7 === 0;
  const size = crystal ? 15 + i % 9 : 3 + (i * 3) % 5;
  const duration = 12 + (i * 11) % 13;
  return (
    <i
      key={i}
      style={{
        left: `${(i * 61.8) % 100}%`,
        width: size,
        height: size,
        animationDuration: `${duration}s`,
        animationDelay: `-${duration * ((i * 27) % 61) / 61}s`,
        "--drift": `${(i % 3 ? 1 : -1) * (12 + i % 21)}px`,
      } as CSSProperties}
    >
      {crystal ? <Crystal /> : null}
    </i>
  );
}

export const WinterScene = memo(function WinterScene({ preview = false }: { preview?: boolean }) {
  const [paused, setPaused] = useState(false);
  const label = paused ? "Winteranimation fortsetzen" : "Winteranimation pausieren";
  return (
    <div className={preview ? styles.preview : styles.scene} data-paused={paused}>
      <div className={styles.sky} aria-hidden="true" />
      <div className={styles.terrain} aria-hidden="true">
        <AlpinePanorama />
      </div>
      <div className={styles.snow} aria-hidden="true">
        {Array.from({ length: 60 }, snowflake)}
      </div>
      {!preview && (
        <button type="button" className={styles.pause} aria-label={label} title={label} onClick={() => setPaused(!paused)}>
          <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
            <path d={paused ? "M4 2l10 6-10 6Z" : "M4 2h3v12H4zm5 0h3v12H9z"} />
          </svg>
        </button>
      )}
    </div>
  );
});
