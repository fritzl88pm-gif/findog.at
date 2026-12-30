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
