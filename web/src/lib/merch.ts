import type { ImageMetadata } from "astro";
import mistyRidges from "../assets/merch/wallpapers/misty-ridges.jpg";
import silk from "../assets/merch/wallpapers/silk.jpg";
import constellation from "../assets/merch/wallpapers/constellation.jpg";
import blueprint from "../assets/merch/wallpapers/blueprint.jpg";
import terminal from "../assets/merch/wallpapers/terminal.jpg";
import printDay from "../assets/merch/wallpapers/print-day.jpg";

export type Wallpaper = { name: string; file: string; alt: string; img: ImageMetadata };

/** 3840 × 2160 JPEGs; `file` names the download. */
export const WALLPAPERS: Wallpaper[] = [
  {
    name: "Misty ridges",
    file: "misty-ridges",
    alt: "Misty mountain ridges at sunrise, the Thingport logo as the sun and a boy fishing from the wordmark in a lake",
    img: mistyRidges,
  },
  { name: "Silk", file: "silk", alt: "The Thingport logo dissolving into a glowing silk wave", img: silk },
  {
    name: "Constellation",
    file: "constellation",
    alt: "A night sky with the Thingport logo drawn as a constellation beside the Milky Way",
    img: constellation,
  },
  { name: "Blueprint", file: "blueprint", alt: "The Thingport logo as a technical blueprint drawing", img: blueprint },
  {
    name: "Terminal",
    file: "terminal",
    alt: "The Thingport logo in green ASCII on a glowing terminal screen",
    img: terminal,
  },
  {
    name: "Print day",
    file: "print-day",
    alt: "A cartoon 3D printer printing the Thingport logo among colourful confetti",
    img: printDay,
  },
];

/** Placeholders until the models are ready. */
export const PRINT_SLOTS = 6;
