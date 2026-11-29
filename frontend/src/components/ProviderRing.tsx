import Box from "@mui/material/Box";
import type { Theme } from "@mui/material/styles";

export type RingFill = string | ((theme: Theme) => string);

export const ringFill = (fill: RingFill, theme: Theme) => (typeof fill === "function" ? fill(theme) : fill);

type Props = {
  /** One segment each, in this order clockwise from the top. */
  colours: string[];
  /** The number in the middle: how many there are. */
  count?: number;
  size: number;
  countSize: number;
  /** The colour of what it sits on, for its hole. */
  hole: RingFill;
};

/** A ring with one segment per provider in its colour and how many there are in the middle, standing in for their logos
 *  past three: a collection's sources, a model's sites. Its hole is a disc in `hole` rather than a mask, so in dark
 *  mode, square everywhere, the hole turns square with the ring. */
export default function ProviderRing({ colours, count = colours.length, size, countSize, hole }: Props) {
  const step = 360 / colours.length;
  // A small gap between segments, so neighbours in similar colours stay apart; none round a single one.
  const gap = colours.length === 1 ? 0 : colours.length > 6 ? 5 : 8;
  const stops = colours
    .map((colour, index) => {
      const from = index * step + gap / 2;
      const to = (index + 1) * step - gap / 2;
      return `transparent ${from - gap / 2}deg ${from}deg, ${colour} ${from}deg ${to}deg, transparent ${to}deg ${to + gap / 2}deg`;
    })
    .join(", ");
  return (
    <Box aria-hidden sx={{ position: "relative", width: size, height: size }}>
      <Box sx={{ position: "absolute", inset: 0, borderRadius: "50%", background: `conic-gradient(${stops})` }} />
      <Box
        sx={{
          position: "absolute",
          inset: Math.max(3, Math.round(size * 0.16)),
          display: "grid",
          placeItems: "center",
          borderRadius: "50%",
          bgcolor: (theme) => ringFill(hole, theme),
          fontSize: countSize,
          fontWeight: 800,
          lineHeight: 1,
          color: (theme) => theme.thingport.headingText,
        }}
      >
        {count}
      </Box>
    </Box>
  );
}
