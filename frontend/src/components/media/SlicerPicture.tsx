import { useState } from "react";
import { keyframes } from "@emotion/react";
import Box from "@mui/material/Box";
import { alpha } from "@mui/material/styles";
import { useRenderColor } from "../../hooks/useAccentColor";
import { renderSwatch } from "../../theme";

const fadeIn = keyframes`from { opacity: 0; } to { opacity: 1; }`;

/** The picture a slicer embedded in its file, on a card. It's small and on a clear background, so it sits centred on
 *  the soft backdrop a plate's render has, never drawn past twice its size, where a photo fills the card (4B). */
export default function SlicerPicture({ src, alt }: { src: string; alt: string }) {
  const tint = renderSwatch(useRenderColor()).color;
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  return (
    <Box
      sx={{
        width: "100%",
        height: "100%",
        display: "grid",
        placeItems: "center",
        background: (theme) =>
          `radial-gradient(circle at 50% 48%, ${alpha(tint, theme.palette.mode === "dark" ? 0.2 : 0.14)} 0%, transparent 68%)`,
      }}
    >
      <Box
        component="img"
        src={src}
        alt={alt}
        loading="lazy"
        onLoad={(event) => {
          const img = event.currentTarget;
          setSize({ width: img.naturalWidth, height: img.naturalHeight });
        }}
        sx={{
          width: "88%",
          height: "88%",
          objectFit: "contain",
          maxWidth: size ? `${size.width * 2}px` : "88%",
          maxHeight: size ? `${size.height * 2}px` : "88%",
          opacity: size ? 1 : 0,
          animation: size ? `${fadeIn} 200ms ease-out` : "none",
          "@media (prefers-reduced-motion: reduce)": { animation: "none" },
        }}
      />
    </Box>
  );
}
