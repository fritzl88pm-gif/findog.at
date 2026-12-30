import { useId } from "react";
import styles from "./winter-scene.module.css";

// Each side has its own viewBox so the chalet and cable car keep their proportions
// while the distant ridgeline can stretch across the entire chat.
export function AlpinePanorama() {
  const id = useId();
  return (
    <div className={styles.panorama}>
      <svg className={styles.peaks} viewBox="0 0 1200 240" preserveAspectRatio="none">
        <defs>
          <linearGradient id={id + "ice"} x2="0" y2="1">
            <stop stopColor="#92bbd7" />
            <stop offset="1" stopColor="#deedf6" />
          </linearGradient>
          <linearGradient id={id + "snow"} x2="0" y2="1">
            <stop stopColor="#fffaf0" />
            <stop offset="1" stopColor="#ecf8ff" />
          </linearGradient>
          <g id={id + "fir"}>
            <path fill="#52788a" d="M-3-30h6V2h-6z" />
            <path fill="currentColor" d="M0-102Q-5-81-15-69l6-1-12 20 9-2-15 24 11-2-17 23Q0 3 33-7L16-30l11 2-15-24 9 2L9-70l6 1Q5-81 0-102" />
            <path fill="#103f58" opacity=".27" d="M0-96V-3Q21-3 33-7L16-30l11 2-15-24 9 2L9-70l6 1Z" />
            <path fill="#fbfeff" d="M-16-69Q-5-84-2-101q2-6 4 0 4 16 15 32-1 5-10-2l-4-7q-4 14-9 5-13 12-10 4M-23-50l11-16q2 8 8 0-6 17-11 13-9 9-8 3M5-65q6 5 9 2l9 15q-3 4-11-3ZM-28-27q12-19 14-19 3 6 8 2-6 16-13 11-11 12-9 6M2-49q9 12 14 6l12 16q-3 6-14-4l-1 4q-5-1-11-22M-34-9l13-17q3 6 11 2-5 12-13 11-13 12-11 4M10-20q7 3 10-2L33-9q-5 4-16-3Z" />
          </g>
          <pattern id={id + "woods"} width="66" height="42" patternUnits="userSpaceOnUse">
            <path fill="#86aec4" d="M0 42V25L6 10l5 11 6-20 8 21 5-7 5 9L43 4l6 14 6-9 6 14 5-7v26Z" />
          </pattern>
        </defs>
        <path fill="#d4e6f1" d="M0 84l80-34 60 17 42-25 16 9 14-6 104 67 72-36 24 7 87-49 14 6 10-5 24 20 17-5 50 38 60-25 38 20 57-32 31 8 94 57 90-56 13 3 41-26 60 41 92-47v209H0Z" />
        <path fill={`url(#${id}ice)`} d="M0 63 48 36l25 23 14-6 62 47 72-41 18 2 65-48 18 7 32 35 13-2 33 32 26 5 39 30 55-32 18 7 39-21 73 42 39-12 55 27 99-79 13 6 38-42 23 9 30 32 19 3 42 36 42-32 37 10 54-41 49 24v184H0Z" />
        <path fill={`url(#${id}snow)`} d="M149 100l72-41 18 2 65-48-20 36-22 8 3 10-38 22 17-20-42 22 7-10ZM304 13l18 7 32 35 13-2 33 32-34-21 2 10-26-10 11 23-26-26-10-23-8 12ZM465 120l55-32 18 7 39-21-19 28-21-1-24 13 6-16ZM744 131l99-79 13 6 38-42-9 38-22 13-14 26-10-19-24 26 5-18ZM894 16l23 9 30 32 19 3 42 36-53-27 4 16-33-28-7-17-1 25ZM1087 74l54-41 49 24-34-6-12-10-23 27 4-15Z" />
        <path fill="#f3faff" d="M0 123Q67 70 137 105T312 124L404 105Q517 146 629 147T865 101L1006 127Q1128 62 1200 84V240H0Z" />
        <path fill="#b9d6e6" d="M0 80Q149 145 236 126T443 141T673 154T867 130T1042 107T1200 77V240H0Z" />
        <path fill={`url(#${id}woods)`} opacity=".55" d="M0 144q168-48 329 0T651 160T990 140L1200 91v149H0Z" />
        <path fill="#96bfd4" d="M0 110Q187 126 316 159T691 173Q951 142 1200 116V240H0Z" />
        <path fill="#e0f0f9" d="M0 115Q139 161 292 160T618 184 Q817 161 921 164T1200 115V240H0Z" />
        <path fill="#f9fdff" d="M0 175Q164 145 348 177T714 192T1200 168V240H0Z" />
        <path fill="#cde4f2" d="M0 204Q111 163 380 205T845 195Q1052 167 1200 204V240H0Z" />
        <path fill="#f4fbff" d="M0 213Q280 188 510 226Q950 171 1200 209V240H0Z" />
      </svg>
      <svg className={styles.lift} viewBox="0 0 490 240">
        <path d="M0 16Q212 116 424 132" fill="none" stroke="#486c82" strokeWidth="2" />
        <path d="M417 185l5-53h5l5 53M412 129l25 2v4l-25-2Z" fill="#436681" />
        <g className={styles.car}>
          <path d="M-7-2 7 2M0 0v9q0 4-6 5v4" stroke="#324f60" strokeWidth="3" strokeLinecap="round" fill="none" />
          <path fill="#cc3e38" d="M-18 17h36q11 17 2 34-20 6-40 0-9-17 2-34" />
          <path fill="#f85b46" d="M-18 17H9q6 16 1 36-20 1-30-2-9-17 2-34" />
          <path fill="#21465b" d="M-17 22h12v17h-16q-1-10 4-17m15 0H9q2 5 1 17H-2Zm14 0h5q4 6 4 17h-8Z" />
          <path fill="#96e2f5" d="M-16 24h7l-10 11Zm15 0h7l-7 9Z" />
          <path stroke="white" fill="none" strokeWidth="3" strokeLinecap="round" d="M-19 17q18-4 38 0m-41 27h44" />
        </g>
        <path fill="#fdfefe" d="M0 105Q113 125 207 165T489 194Q318 233 0 240Z" />
        <path fill="#b8d7e9" d="M0 169Q110 140 272 194T490 238L0 240Z" />
        <use href={`#${id}fir`} transform="translate(165 171) scale(.64)" color="#6593a5" />
        <use href={`#${id}fir`} transform="translate(126 172) scale(1.02)" color="#42768d" />
        <use href={`#${id}fir`} transform="translate(57 189) scale(1.64)" color="#285d74" />
        <use href={`#${id}fir`} transform="translate(4 204) scale(1.23)" color="#184660" />
        <path fill="#f4fbff" d="M0 187Q75 163 209 206L374 240H0Z" />
        <g transform="translate(193 199)">
          <ellipse cx="9" cy="21" rx="33" ry="5" fill="#9fc6dc" />
          <path fill="none" stroke="#674940" strokeLinecap="round" strokeWidth="3" d="M-14-3l-15-13v-6m0 6-7-1M15-3l15-7" />
          <circle r="21" fill="#e1eff5" />
          <circle cx="4" cy="-2" r="17" fill="#fff" />
          <circle cy="-25" r="15" fill="white" />
          <path fill="#26465d" d="M-18-32l2-5 5-1 2-12q12-3 21 3l-1 13 8 3-2 4Z" />
          <path fill="#df5341" d="M-11-40l22 4v3l-22-4ZM-14-17q11 6 27 1l2 7q-10 2-18 1l-9 12-6-3 9-10-8-2Z" />
          <path fill="#fa9137" d="M5-23l18 3-18 2Z" />
          <g fill="#203d51">
            <circle cx="-2" cy="-25" r="1.8" />
            <circle cx="9" cy="-25" r="1.8" />
            <circle cx="5" cy="-2" r="2" />
            <circle cx="5" cy="7" r="2" />
          </g>
        </g>
      </svg>
      <svg className={styles.village} viewBox="0 0 390 240">
        <use href={`#${id}fir`} transform="translate(273 156) scale(.94)" color="#54849d" />
        <use href={`#${id}fir`} transform="translate(103 182) scale(.75)" color="#6391a6" />
        <path fill="#f9fdff" d="M0 206Q143 176 248 140T390 106V240H0Z" />
        <g fill="#fff">
          {[0, 1, 2].map((puff) => <circle key={puff} className={styles.smoke} cx="211" cy="78" r="8" style={{ animationDelay: `-${puff * 2}s` }} />)}
        </g>
        <path fill="#915447" d="M201 76h19v34h-19Z" />
        <rect fill="white" x="198" y="72" width="25" height="8" rx="4" />
        <path fill="#925442" d="M133 143l47-38 47 38v43h-94Z" />
        <path fill="#653f3c" d="M227 143h44v42h-44ZM133 158l47-38 47 38v-19l-47-37-47 38Z" />
        <path fill="#9fc6dc" d="M180 104h53l48 39h-54Z" />
        <path stroke="#513e40" strokeWidth="7" strokeLinejoin="round" d="M120 146l60-45 54 45h47" fill="none" />
        <path stroke="#fff" strokeWidth="11" strokeLinecap="round" strokeLinejoin="round" d="M120 140l60-44h52l49 43h-48l-53-43" fill="none" />
        <path fill="#543c38" d="M170 186v-30a10 10 0 0 1 20 0v30Z" />
        <g fill="#ffda80" stroke="#593733" strokeWidth="2">
          <circle cx="180" cy="130" r="7" />
          {[143, 200, 239].map((x) => (
            <g key={x} transform={`translate(${x} 153)`}>
              <rect width="17" height="20" rx="2" />
              <path d="M8.5 0v20M0 9h17" />
            </g>
          ))}
        </g>
        <path fill="#d6eaf5" d="M20 209Q99 168 197 184T390 143V240H0Z" />
        <use href={`#${id}fir`} transform="translate(304 193) scale(1.57)" color="#2a5c76" />
        <use href={`#${id}fir`} transform="translate(372 205) scale(1.98)" color="#214c62" />
        <use href={`#${id}fir`} transform="translate(260 204) scale(.74)" color="#417789" />
        <path fill="#f5fbff" d="M0 225q85-29 182-13t208-23v51H0Z" />
      </svg>
    </div>
  );
}
