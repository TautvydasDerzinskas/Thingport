import Box from "@mui/material/Box";
import { useTheme } from "@mui/material/styles";
import type { ContentKind, FileView } from "../../api/prints";
import { extOf } from "../../utils/fileExtensions";
import { tileParts } from "../supportingFiles/TypeTile";

/** What a model with no picture shows in its place: its file's kind as a tinted panel, its glyph and its type (1A).
 *  Fills its box; decorative, as the model's name says what it is. */
export default function KindTile({
  kind,
  view,
  filename,
  large = false,
}: {
  kind?: ContentKind;
  view?: FileView | null;
  filename: string;
  /** The model page's size, rather than a card's. */
  large?: boolean;
}) {
  const theme = useTheme();
  const { background, text, Icon } = tileParts(theme, kind, view);
  const type = extOf(filename).toUpperCase();
  return (
    <Box
      aria-hidden
      sx={{
        width: "100%",
        height: "100%",
        bgcolor: background,
        color: text,
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        gap: large ? 1.5 : 0.75,
      }}
    >
      <Icon sx={{ fontSize: large ? 88 : 52 }} />
      {type && (
        <Box
          component="span"
          sx={{
            fontSize: large ? "0.8125rem" : "0.625rem",
            fontWeight: 800,
            letterSpacing: "0.06em",
            px: 0.75,
            border: "1.5px solid currentColor",
            borderRadius: theme.palette.mode === "dark" ? 0 : "4px",
          }}
        >
          {type}
        </Box>
      )}
    </Box>
  );
}

/** The corner chip of a card whose model stands on a script or CAD file (1A): says so even where a picture shows. */
export function KindChip({ kind, label }: { kind: ContentKind; label: string }) {
  const theme = useTheme();
  const { text, Icon } = tileParts(theme, kind, null);
  return (
    <Box
      component="span"
      sx={{
        display: "inline-flex",
        alignItems: "center",
        gap: 0.5,
        px: 0.75,
        py: 0.125,
        fontSize: "0.625rem",
        fontWeight: 700,
        color: text,
        bgcolor: "background.paper",
        border: 1,
        borderColor: "divider",
        borderRadius: theme.palette.mode === "dark" ? 0 : "6px",
      }}
    >
      <Icon sx={{ fontSize: 12 }} />
      {label}
    </Box>
  );
}
