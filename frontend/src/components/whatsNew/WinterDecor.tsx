// The "winter" decor a release's notes can ask for (release-notes JSON `decor`): snow drifting down through What's
// new's header onto a bank along its lower edge, and a snow cap on its icon. Decoration only: hidden from screen
// readers, and the snow stays still where motion is reduced.
import { keyframes } from "@emotion/react";
import Box from "@mui/material/Box";
import { alpha, useTheme } from "@mui/material/styles";

const fall = keyframes`
  from { transform: translateY(0) rotate(0deg); opacity: 0; }
  12% { opacity: 1; }
  85% { opacity: 1; }
  to { transform: translateY(var(--fall)) rotate(300deg); opacity: 0; }
`;

// Where each flake starts across the header, its size, how long it takes and how far into its fall it starts.
const FLAKES = [
  { left: 4, size: 12, duration: 7, delay: 0 },
  { left: 15, size: 9, duration: 9, delay: -3 },
  { left: 27, size: 13, duration: 8, delay: -5 },
  { left: 39, size: 9, duration: 10, delay: -1 },
  { left: 52, size: 12, duration: 7.5, delay: -4 },
  { left: 63, size: 10, duration: 9.5, delay: -2 },
  { left: 74, size: 13, duration: 8.5, delay: -6 },
  { left: 86, size: 9, duration: 10.5, delay: -7 },
  { left: 95, size: 11, duration: 8, delay: -2.5 },
];

/** Six arms with two pairs of branches each: a snowflake `size` px across. */
function Flake({ size }: { size: number }) {
  const arm = "M0 0 V-10 M0 -4.5 l-2.8 -2.8 M0 -4.5 l2.8 -2.8 M0 -7.5 l-2 -2 M0 -7.5 l2 -2";
  return (
    <svg width={size} height={size} viewBox="-11 -11 22 22" fill="none" stroke="currentColor" strokeWidth={1.6}>
      {[0, 60, 120, 180, 240, 300].map((angle) => (
        <path key={angle} d={arm} strokeLinecap="round" transform={`rotate(${angle})`} />
      ))}
    </svg>
  );
}

/** The snow over the header: put it first inside a header that's `position: relative` with its overflow hidden. */
export function WinterHeaderSnow() {
  const theme = useTheme();
  const dark = theme.palette.mode === "dark";
  const snow = dark ? theme.palette.common.white : theme.palette.background.paper;
  const edge = alpha(theme.palette.info.main, dark ? 0.45 : 0.35);
  // On a light header white flakes vanish: there they take a pale blue.
  const flake = dark ? alpha(theme.palette.common.white, 0.85) : alpha(theme.palette.info.main, 0.45);
  return (
    <Box aria-hidden sx={{ position: "absolute", inset: 0, pointerEvents: "none", zIndex: 0 }}>
      {FLAKES.map((item) => (
        <Box
          key={item.left}
          sx={{
            position: "absolute",
            top: -14,
            left: `${item.left}%`,
            lineHeight: 0,
            color: flake,
            "--fall": "120px",
            animation: `${fall} ${item.duration}s linear ${item.delay}s infinite`,
            "@media (prefers-reduced-motion: reduce)": {
              animation: "none",
              // Still, spread over the header rather than all along its top.
              transform: `translateY(${18 + ((item.left * 7) % 50)}px)`,
            },
          }}
        >
          <Flake size={item.size} />
        </Box>
      ))}
      <Box
        component="svg"
        viewBox="0 0 600 14"
        preserveAspectRatio="none"
        sx={{ position: "absolute", left: 0, bottom: -1, width: "100%", height: 14, display: "block" }}
      >
        <path
          d="M0 14 L0 8 Q40 0 90 7 Q140 13 200 5 Q260 -1 320 7 Q380 13 440 4 Q500 -1 550 7 Q580 11 600 6 L600 14 Z"
          fill={snow}
          stroke={edge}
          strokeWidth={1}
          vectorEffect="non-scaling-stroke"
        />
      </Box>
    </Box>
  );
}

/** Snow resting on the header's icon: put it inside the icon's box, which is `position: relative`. */
export function WinterIconCap() {
  const theme = useTheme();
  const dark = theme.palette.mode === "dark";
  return (
    <Box
      component="svg"
      aria-hidden
      viewBox="0 0 46 14"
      sx={{ position: "absolute", top: -5, left: -3, width: 46, height: 14, pointerEvents: "none" }}
    >
      <path
        d="M2 12 Q2 2 12 3 Q20 0 26 4 Q36 0 44 7 Q46 12 42 12 Q34 9 30 12 Q22 8 16 12 Q8 9 2 12 Z"
        fill={dark ? theme.palette.common.white : theme.palette.background.paper}
        stroke={alpha(theme.palette.info.main, dark ? 0.45 : 0.35)}
        strokeWidth={0.8}
      />
    </Box>
  );
}
