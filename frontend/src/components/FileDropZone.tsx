import { useRef, useState } from "react";
import Box from "@mui/material/Box";
import Typography from "@mui/material/Typography";
import { alpha, keyframes } from "@mui/material/styles";
import FileUploadOutlinedIcon from "@mui/icons-material/FileUploadOutlined";
import { dragAction } from "./fileDrop";

const overlayIn = keyframes`
  from { opacity: 0; transform: scale(0.98); }
  to { opacity: 1; transform: none; }
`;

type Props = {
  /** Files dropped on it. */
  onFiles: (files: File[]) => void;
  /** The overlay's line while files are dragged over it, and a shorter one under it. */
  title: string;
  hint?: string;
  disabled?: boolean;
  children: React.ReactNode;
};

/** An area files can be dropped on: while they're dragged over it, an overlay says what dropping does. */
export default function FileDropZone({ onFiles, title, hint, disabled, children }: Props) {
  const [over, setOver] = useState(false);
  // dragenter and dragleave fire for every child crossed, so count them rather than trust the last one.
  const depth = useRef(0);
  const action = (event: React.DragEvent) => dragAction(event.dataTransfer.types, disabled);
  return (
    <Box
      sx={{ position: "relative" }}
      onDragEnter={(event) => {
        const does = action(event);
        if (does === "pass") return;
        event.preventDefault();
        if (does === "hold") return;
        depth.current += 1;
        setOver(true);
      }}
      onDragOver={(event) => {
        const does = action(event);
        if (does === "pass") return;
        event.preventDefault();
        event.dataTransfer.dropEffect = does === "take" ? "copy" : "none";
      }}
      onDragLeave={(event) => {
        if (action(event) === "pass") return;
        depth.current = Math.max(0, depth.current - 1);
        if (depth.current === 0) setOver(false);
      }}
      onDrop={(event) => {
        const does = action(event);
        if (does === "pass") return;
        event.preventDefault();
        depth.current = 0;
        setOver(false);
        if (does === "hold") return;
        const files = Array.from(event.dataTransfer.files);
        if (files.length) onFiles(files);
      }}
    >
      {children}
      {over && !disabled && (
        <Box
          aria-hidden
          sx={(theme) => ({
            position: "absolute",
            inset: 0,
            zIndex: 2,
            pointerEvents: "none",
            display: "grid",
            placeItems: "center",
            alignContent: "center",
            gap: 0.5,
            textAlign: "center",
            p: 2,
            borderRadius: 1,
            border: `2px dashed ${theme.palette.primary.main}`,
            bgcolor: alpha(theme.palette.background.paper, 0.92),
            animation: `${overlayIn} 150ms ease-out`,
            "@media (prefers-reduced-motion: reduce)": { animation: "none" },
          })}
        >
          <FileUploadOutlinedIcon color="primary" />
          <Typography variant="body2" fontWeight={600}>
            {title}
          </Typography>
          {hint && (
            <Typography variant="caption" color="text.secondary">
              {hint}
            </Typography>
          )}
        </Box>
      )}
    </Box>
  );
}
