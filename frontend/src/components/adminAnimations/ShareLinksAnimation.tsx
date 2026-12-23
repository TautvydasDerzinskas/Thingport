import { keyframes } from "@emotion/react";
import Box from "@mui/material/Box";
import { ModelShape, prefersReducedMotion } from "../storageAnimations/parts";

// A page with one model on it, and the two halves of a link closing over its corner. Off, the halves hang apart, grey,
// and nothing moves.
//
// SVG rather than boxes: dark mode squares every CSS corner, and a link's ends should stay round.
const CYCLE = "3.4s ease-in-out infinite";
const joinLeft = keyframes`
  0%, 100% { transform: translate(-3px, 3px); }
  35%, 75% { transform: none; }
`;
const joinRight = keyframes`
  0%, 100% { transform: translate(3px, -3px); }
  35%, 75% { transform: none; }
`;
const pop = keyframes`
  0%, 30%, 100% { transform: scale(0.94); }
  45%, 70% { transform: scale(1.04); }
`;

const ON = "#3b82f6";
const OFF = "#9aa2ad";

export default function ShareLinksAnimation({ size = 76, on }: { size?: number; on: boolean }) {
  const moving = on && !prefersReducedMotion();
  const half = (animation: string, apart: string) =>
    ({ animation: moving ? animation : "none", transform: on ? "none" : apart }) as const;
  return (
    <Box sx={{ position: "relative", width: size, height: size }} aria-hidden>
      <Box component="svg" viewBox="0 0 76 76" sx={{ position: "absolute", inset: 0, width: size, height: size }}>
        <rect x="8" y="10" width="52" height="50" rx="5" fill="#fff" stroke="#cbd5e1" strokeWidth="2" />
        <path d="M8 20 H60" stroke="#cbd5e1" strokeWidth="2" />
        {[14, 19, 24].map((x) => (
          <circle key={x} cx={x} cy="15" r="1.5" fill="#cbd5e1" />
        ))}
      </Box>
      <Box
        sx={{
          position: "absolute",
          left: size * 0.27,
          top: size * 0.33,
          filter: on ? "none" : "grayscale(1)",
          opacity: on ? 1 : 0.5,
          animation: moving ? `${pop} ${CYCLE}` : "none",
        }}
      >
        <ModelShape kind="cube" size={size * 0.36} palette="amber" />
      </Box>
      <Box
        component="svg"
        viewBox="0 0 24 24"
        sx={{
          position: "absolute",
          right: 0,
          bottom: 0,
          width: size * 0.46,
          height: size * 0.46,
          overflow: "visible",
          fill: "none",
          strokeLinecap: "round",
          strokeLinejoin: "round",
        }}
      >
        {/* A white line under each half keeps it clear of the page behind. */}
        {(["#fff", on ? ON : OFF] as const).map((stroke, layer) => (
          <g key={stroke} stroke={stroke} strokeWidth={layer ? 2.6 : 5.4}>
            <Box component="g" sx={half(`${joinRight} ${CYCLE}`, "translate(3px, -3px)")}>
              <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
            </Box>
            <Box component="g" sx={half(`${joinLeft} ${CYCLE}`, "translate(-3px, 3px)")}>
              <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
            </Box>
          </g>
        ))}
      </Box>
    </Box>
  );
}
