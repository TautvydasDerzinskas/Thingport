import Box from "@mui/material/Box";
import Skeleton from "@mui/material/Skeleton";
import Typography from "@mui/material/Typography";
import { alpha, type Theme } from "@mui/material/styles";
import LockOutlinedIcon from "@mui/icons-material/LockOutlined";
import { MANIFESTS } from "../index.generated";
import { accent, ModelCount, sunken, Thumb, type SkeletonProps, type TileProps } from "../collectionTile";

const RADIUS = "12px";
// Its red, which white text reads well on as it is.
const RED = accent("redpah");
// Opaque, so the red behind the grid shows only in its gaps: the dark theme's sunken shade alone lets it through.
const EMPTY = {
  bgcolor: "background.paper",
  backgroundImage: (theme: Theme) => `linear-gradient(${sunken(theme)}, ${sunken(theme)})`,
};

/** Its elephant in the text colour around it: white on the red footer, faint on an empty cover. */
function Mark({ size, faint }: { size: number; faint?: boolean }) {
  const { viewBox, path } = MANIFESTS.redpah.brand.logo;
  return (
    <Box
      component="svg"
      viewBox={viewBox}
      aria-hidden="true"
      sx={{ width: size, height: size, flex: "none", display: "block", opacity: faint ? 0.35 : 1 }}
    >
      <path d={path} fillRule="evenodd" fill="currentColor" />
    </Box>
  );
}

/** Redpah: four of its pictures in a square, its red showing between them, over a red footer carrying its elephant
 *  beside the list's name and count, and a lock on a private one. Its only list is the user's likes. */
export function Tile({ provider, collection }: TileProps) {
  const thumbs = collection.thumbnails.slice(0, 4);
  return (
    <Box sx={{ borderRadius: RADIUS, overflow: "hidden", bgcolor: RED }}>
      {thumbs.length ? (
        <Box sx={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: "2px" }}>
          {[0, 1, 2, 3].map((index) => (
            <Thumb key={index} src={thumbs[index]} sx={{ aspectRatio: "1 / 1", ...EMPTY }} />
          ))}
        </Box>
      ) : (
        <Box sx={{ display: "grid", placeItems: "center", aspectRatio: "1 / 1", ...EMPTY, color: "text.secondary" }}>
          <Mark size={44} faint />
        </Box>
      )}
      <Box sx={{ display: "flex", alignItems: "center", gap: 1, px: 1.25, py: 1, color: "common.white" }}>
        <Mark size={24} />
        <Box sx={{ minWidth: 0 }}>
          <Box sx={{ display: "flex", alignItems: "center", gap: 0.5, minWidth: 0 }}>
            <Typography noWrap sx={{ fontWeight: 700, fontSize: "0.875rem", color: "inherit" }}>
              {collection.name}
            </Typography>
            {collection.private && <LockOutlinedIcon sx={{ fontSize: 13, flex: "none" }} />}
          </Box>
          <Typography sx={{ fontSize: "0.75rem", color: (theme) => alpha(theme.palette.common.white, 0.9) }}>
            <ModelCount count={collection.model_count} provider={provider} />
          </Typography>
        </Box>
      </Box>
    </Box>
  );
}

/** Its tile's shape while the collections load. */
export function TileSkeleton({ lines }: SkeletonProps): JSX.Element {
  return (
    <Box aria-hidden sx={{ borderRadius: RADIUS, overflow: "hidden", bgcolor: RED }}>
      <Skeleton variant="rectangular" sx={{ width: "100%", height: "auto", aspectRatio: "1 / 1", ...EMPTY }} />
      <Box
        sx={{
          display: "flex",
          alignItems: "center",
          gap: 1,
          px: 1.25,
          py: 1,
          // Its lines on the red footer, which the default shade would vanish into.
          "& .MuiSkeleton-root": { bgcolor: (theme) => alpha(theme.palette.common.white, 0.2) },
        }}
      >
        <Skeleton variant="rectangular" width={24} height={24} sx={{ flex: "none" }} />
        <Box sx={{ minWidth: 0, flex: 1 }}>{lines}</Box>
      </Box>
    </Box>
  );
}
