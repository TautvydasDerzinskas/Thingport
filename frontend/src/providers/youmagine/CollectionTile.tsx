import Box from "@mui/material/Box";
import Skeleton from "@mui/material/Skeleton";
import Typography from "@mui/material/Typography";
import { alpha } from "@mui/material/styles";
import FolderIcon from "@mui/icons-material/Folder";
import { stillSkeletonsSx } from "../../components/importQueue/queueParts";
import { accent, ModelCount, sunken, Thumb, type SkeletonProps, type TileProps } from "../collectionTile";

const RADIUS = "12px";
const STRIP = { display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: "3px", p: "3px" };

/** YouMagine, as its featured designs read: one big picture with the name over it, its blue rule under that, and the
 *  next three pictures in a strip below, on a white card with round corners. Its only list is the user's wishlist,
 *  counted by a folder, as the site's wishlist button draws it. */
export function Tile({ provider, collection }: TileProps) {
  return (
    <Box
      sx={{
        borderRadius: RADIUS,
        overflow: "hidden",
        border: 1,
        borderColor: "divider",
        bgcolor: "background.paper",
      }}
    >
      <Box sx={{ position: "relative", aspectRatio: "16 / 10" }}>
        <Thumb src={collection.thumbnails[0]} sx={{ position: "absolute", inset: 0, height: "100%" }} />
        <Box
          sx={{
            position: "absolute",
            inset: 0,
            background: (theme) => `linear-gradient(transparent 45%, ${alpha(theme.palette.common.black, 0.72)})`,
          }}
        />
        <Box sx={{ position: "absolute", left: 10, right: 10, bottom: 8, color: "common.white" }}>
          <Typography noWrap sx={{ fontWeight: 700, fontSize: "0.875rem", color: "inherit" }}>
            {collection.name}
          </Typography>
          <Box
            sx={{
              display: "flex",
              alignItems: "center",
              gap: 0.5,
              fontSize: "0.75rem",
              color: (theme) => alpha(theme.palette.common.white, 0.9),
            }}
          >
            <FolderIcon sx={{ fontSize: 12 }} />
            <ModelCount count={collection.model_count} provider={provider} />
          </Box>
        </Box>
      </Box>
      <Box sx={{ height: 3, bgcolor: accent(provider) }} />
      <Box sx={STRIP}>
        {[1, 2, 3].map((index) => (
          <Thumb key={index} src={collection.thumbnails[index]} sx={{ aspectRatio: "1 / 1", borderRadius: "4px" }} />
        ))}
      </Box>
    </Box>
  );
}

/** Its tile's shape while the collections load. */
export function TileSkeleton({ lines, provider }: SkeletonProps): JSX.Element {
  return (
    <Box
      aria-hidden
      sx={{ borderRadius: RADIUS, overflow: "hidden", border: 1, borderColor: "divider", ...stillSkeletonsSx }}
    >
      <Box sx={{ position: "relative", aspectRatio: "16 / 10", bgcolor: sunken }}>
        <Box sx={{ position: "absolute", left: 10, right: 10, bottom: 8 }}>{lines}</Box>
      </Box>
      <Box
        sx={{ height: 3, bgcolor: (theme) => alpha(accent(provider), theme.palette.mode === "dark" ? 0.5 : 0.35) }}
      />
      <Box sx={STRIP}>
        {[1, 2, 3].map((index) => (
          <Skeleton
            key={index}
            variant="rectangular"
            sx={{ width: "100%", height: "auto", aspectRatio: "1 / 1", borderRadius: "4px" }}
          />
        ))}
      </Box>
    </Box>
  );
}
