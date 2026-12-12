import Box from "@mui/material/Box";
import { segmentFill } from "./SegmentedBar";

export type SharePart = { key: string; value: number; color: string; hatched?: boolean };

type Props = {
  parts: SharePart[];
  /** How much of the track the parts fill, 0 to 1: e.g. a folder's share of the one it's in. */
  fill?: number;
  width?: number;
};

/** A row's size at a glance: a short track, filled to its share and split by what fills it, in proportion. Hidden from
 *  screen readers, as the row's own text says the same. Parts of zero draw nothing. */
export default function ShareBar({ parts, fill = 1, width = 72 }: Props) {
  const shown = parts.filter((part) => part.value > 0);
  return (
    <Box
      aria-hidden
      sx={{ width, height: 6, borderRadius: 3, overflow: "hidden", bgcolor: "action.hover", flexShrink: 0 }}
    >
      <Box
        sx={{
          display: "flex",
          gap: "1px",
          height: 1,
          // At least a sliver, so a small folder still shows what it holds.
          width: `${Math.max(shown.length ? 4 : 0, Math.min(1, fill) * 100)}%`,
        }}
      >
        {shown.map((part) => (
          <Box key={part.key} sx={{ flexGrow: part.value, flexBasis: 0, background: segmentFill(part) }} />
        ))}
      </Box>
    </Box>
  );
}
