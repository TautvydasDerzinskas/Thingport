import type { ProviderDocs } from "../_lib/types";

export default {
  summary: "your own sign-in, for the files, which Thingport Grab sends; its models read without one.",
  about:
    "Prusa Research's repository, called PrusaPrinters until the 2022 rename. It runs several design contests a month and pays contributors in prusameters, points that turn into vouchers for Prusa's own shop.",
  description:
    "Import Printables models and collections with your sign-in for the files, which Thingport Grab sends; your likes and private collections through Grab too.",
  signIn: "Yours, for the files",
  note: {
    text: "Printables hands a model's files to signed-in users only, and Grab sends your two-hour sign-in as you browse it. It also reads your private collections and likes there.",
    on: ["grab", "likes"],
  },
  highlight: {
    title: "Its files need your sign-in, from Grab",
    text: "Printables hands a model's files to signed-in users only. Your sign-in lasts about two hours and only your browser renews it, so visit Printables signed in, with Thingport Grab, before importing.",
  },
} satisfies ProviderDocs;
