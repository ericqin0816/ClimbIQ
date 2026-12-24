/** Chamfered scoreboard numerals drawn as strokes, so the clock looks the same
 * on every device without shipping a font. Decorative: callers supply the text. */
const GLYPHS: Record<string, string> = {
  "0": "M2 5 5 2H11L14 5V21L11 24H5L2 21Z",
  "1": "M3.6 6.6 8.2 2H10V26",
  "2": "M1 2H11L14 5V10L2 21.5V24H16",
  "3": "M1 2H11L14 5V10L11 13H4M11 13 14 16V21L11 24H1",
  "4": "M11 26V2H9.4L2 15.5V19H16",
  "5": "M15 2H2.5V12H11L14 15V21L11 24H1",
  "6": "M13 2H8L2 8V21L5 24H11L14 21V15L11 12H2.5",
  "7": "M1 2H14V5L6.5 26",
  "8": "M5 13 2 10V5L5 2H11L14 5V10L11 13H5L2 16V21L5 24H11L14 21V16L11 13",
  "9": "M3 24H8L14 18V5L11 2H5L2 5V11L5 14H13.5",
  "-": "M3 13H13",
};

export function TimerDigits({ value, tone = "solid" }: { value: string; tone?: "solid" | "idle" | "unsure" }) {
  let x = 0;
  const glyphs = [...value].map((character, index) => {
    const left = x;
    x += character === "." ? 6 : 19;
    return character === "."
      ? <rect key={index} x={left - 0.6} y={21.6} width={4} height={4.4} className="timer-point" />
      : <path key={index} d={GLYPHS[character] ?? GLYPHS["-"]} transform={`translate(${left} 0)`} />;
  });
  // The wall leans five degrees, and so does the clock.
  return <svg className={`timer-digits timer-${tone}`} viewBox={`0 0 ${x + 1} 26`} aria-hidden="true" focusable="false">
    <g transform="translate(2.2 0) skewX(-5)">
      {tone === "unsure" && <g className="timer-outline">{glyphs}</g>}
      <g className="timer-face">{glyphs}</g>
    </g>
  </svg>;
}

export default TimerDigits;
