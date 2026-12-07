import type { ProviderDocs } from "../_lib/types";

export default {
  summary: "one App Token, set by an admin, or each user's own account.",
  about:
    "The original: MakerBot put it up in 2008, and millions of designs later it is still where much of 3D printing's common stock lives, most of it openly licensed. It belongs to UltiMaker now, after MakerBot's merger.",
  description: "Import Thingiverse things, collections and likes, with an admin's App Token or your own account.",
  signIn: "Admin's App Token or own account",
  highlight: {
    title: "An admin's App Token, or your own account",
    text: "Once an admin saves an App Token, Thingiverse is connected for everyone. Without one, connect your own Thingiverse account from its menu in Configuration, Providers. Publishing to Thingiverse needs your own too.",
    link: "providers/thingiverse#your-own-thingiverse-account",
  },
} satisfies ProviderDocs;
