// Shared by astro.config.mjs (plain Node, hence .mjs) and the pages.

import { PROVIDER_DOCS } from "./providers.generated.mjs";

export const REPO = "Thingport/Thingport";
export const REPO_URL = `https://github.com/${REPO}`;
export const BRANCH = "main";

/** The sites Thingport imports from, in the order lists show them, so counts in the copy follow providers/. */
export const PROVIDER_NAMES = PROVIDER_DOCS.map((doc) => doc.title);

export const SITE_NAME = "Thingport";
export const TAGLINE = "Your personal 3D model library";
export const SITE_DESCRIPTION = `Thingport is a free, open-source, self-hosted library for your 3D printing models. Import from MakerWorld, Printables, Thingiverse and ${PROVIDER_NAMES.length - 3} other sites, preview STL, 3MF, STEP and OBJ files in your browser, and keep everything organized in one place.`;

export const LINKS = {
  github: REPO_URL,
  demo: "https://demo.thingport.net",
  releases: `${REPO_URL}/releases`,
  issues: `${REPO_URL}/issues`,
  discussions: `${REPO_URL}/discussions`,
  license: `${REPO_URL}/blob/${BRANCH}/LICENSE`,
  sponsors: "https://github.com/sponsors/TautvydasDerzinskas",
  coffee: "https://buymeacoffee.com/TautvydasDerzinskas",
  hosting: "https://www.simafri.com/en/managed-vps/",
};

/**
 * Comment threads (components/Comments.astro): giscus (giscus.app) keeps each in a GitHub Discussion. Each kind has
 * its own category, in the Announcement format so only giscus and maintainers start threads. Ids from `gh api graphql`.
 */
export const GISCUS = {
  repo: REPO,
  repoId: "R_kgDOUQb8fQ",
  categories: {
    blog: { name: "Blog comments", id: "DIC_kwDOUQb8fc4DJ-fO" },
    providers: { name: "Provider notes", id: "DIC_kwDOUQb8fc4DJ-gL" },
    docs: { name: "Docs feedback", id: "DIC_kwDOUQb8fc4DJ-gS" },
  },
};

/**
 * Pages with a `source` render straight from that repo Markdown file; the rest are Astro pages
 * under src/pages/docs/. `unlisted` pages are built but left out of all navigation.
 */
export const DOCS = [
  {
    slug: "install",
    group: "Getting started",
    title: "Install with Docker Compose",
    nav: "Docker Compose",
    description: "Run Thingport on any Docker host from the pre-built images, with no build step.",
  },
  {
    slug: "install/unraid",
    source: "docs/install/unraid/README.md",
    group: "Getting started",
    title: "Install on Unraid",
    nav: "Unraid",
    description: "Run the Thingport stack on Unraid with the built-in Compose support or Compose Manager.",
  },
  {
    slug: "install/truenas",
    source: "docs/install/truenas/README.md",
    group: "Getting started",
    title: "Install on TrueNAS SCALE",
    nav: "TrueNAS SCALE",
    description: "Install Thingport from the TrueNAS community app catalog, or run it as a Custom App or over SSH.",
  },
  {
    slug: "install/casaos",
    source: "docs/install/casaos/README.md",
    group: "Getting started",
    title: "Install on CasaOS",
    nav: "CasaOS",
    description: "Run Thingport on CasaOS as a customized app or over SSH.",
  },
  {
    slug: "guides/one-container",
    source: "docs/guides/one-container.md",
    group: "Getting started",
    title: "Move to one container",
    nav: "Move to one container",
    description:
      "Running Thingport's backend and web app as two containers? Switch to the one-container setup, keeping all your data.",
  },
  {
    slug: "guides/reverse-proxy",
    source: "docs/guides/reverse-proxy.md",
    group: "Getting started",
    title: "Behind a reverse proxy",
    nav: "Reverse proxy",
    description:
      "What Nginx Proxy Manager, Caddy, Traefik or nginx in front of Thingport has to let through, and what its errors mean.",
  },
  {
    slug: "providers",
    source: "docs/PROVIDER_SETUP.md",
    group: "Providers",
    title: "Providers",
    nav: "All providers",
    description:
      "What each model site needs, side by side: sign-ins, Thingport Grab and FlareSolverr, and what it imports.",
  },
  // Each provider's page, from its manifest and docs.ts (providers/).
  ...PROVIDER_DOCS,
  {
    slug: "grab",
    source: "extension/README.md",
    group: "Companion apps",
    title: "Thingport Grab browser extension",
    nav: "Thingport Grab",
    description: `Import models straight from their own pages on all ${PROVIDER_NAMES.length} sites, and download 3MFs adapted for your slicer and printer. Pair it with your Thingport instance, and no password is saved.`,
  },
  {
    slug: "grab/privacy",
    source: "extension/PRIVACY.md",
    group: "Companion apps",
    title: "Thingport Grab privacy policy",
    nav: "Thingport Grab privacy",
    description: "What the Thingport Grab browser extension stores, what it sends, and where.",
    unlisted: true,
  },
  {
    slug: "bridge",
    source: "bridge/README.md",
    group: "Companion apps",
    title: "Thingport Bridge",
    nav: "Thingport Bridge",
    description:
      "A small desktop helper that makes “Open in slicer” work for Bambu Studio, PrusaSlicer, Cura, Anycubic Slicer Next and QIDI Studio.",
  },
  {
    slug: "guides/existing-library",
    source: "docs/guides/existing-library.md",
    group: "Add your library",
    title: "Bring your existing model library",
    nav: "Bring your library",
    description:
      "Already have folders of STLs, 3MFs and ZIPs? Choose between uploading files, uploading folders and the consume folder.",
  },
  {
    slug: "guides/upload-files",
    source: "docs/guides/upload-files.md",
    group: "Add your library",
    title: "Upload files and ZIPs",
    nav: "Upload files and ZIPs",
    description: "Add models from your computer one by one or many at once, and unpack ZIPs into models and folders.",
  },
  {
    slug: "guides/upload-folders",
    source: "docs/guides/upload-folders.md",
    group: "Add your library",
    title: "Upload a folder",
    nav: "Upload a folder",
    description:
      "Upload a whole folder tree from the browser, with each file or each folder becoming a model and the tree kept.",
  },
  {
    slug: "guides/consume-folder",
    source: "docs/guides/consume-folder.md",
    group: "Add your library",
    title: "Import a library with the consume folder",
    nav: "Consume folder",
    description:
      "Mount a folder on your server and copy your library into it. Thingport imports everything and empties it.",
  },
  {
    slug: "guides/synced-collections",
    source: "docs/guides/synced-collections.md",
    group: "Add your library",
    title: "Synced collections",
    nav: "Synced collections",
    description:
      "Link a collection or a list of likes on MakerWorld, Printables, Thingiverse or almost any other site Thingport imports from, and models added to it later are imported on their own. One collection can follow several.",
  },
  {
    slug: "guides/bookmarklet",
    source: "docs/guides/bookmarklet.md",
    group: "Add your library",
    title: "Import with a bookmarklet",
    nav: "Bookmarklet",
    description:
      "An alternative to Thingport Grab: a bookmark that opens Thingport's import dialog with the model page you're on, in any browser.",
  },
  {
    slug: "features/importing",
    source: "docs/features/importing.md",
    group: "Features",
    title: "Import from MakerWorld, Printables, Thingiverse and more",
    nav: "Importing",
    description: `Import models from ${PROVIDER_NAMES.length} sites with their files, photos, description, tags and author, plus collections and likes where a site has them, by link or with Thingport Grab.`,
  },
  {
    slug: "features/3d-previews",
    source: "docs/features/3d-previews.md",
    group: "Features",
    title: "3D previews",
    nav: "3D previews",
    description:
      "Preview STL, 3MF, OBJ and STEP files in the browser, in their own colours where a model has them, with plate thumbnails, simplified previews of very detailed models and pictures of a model on real surfaces.",
  },
  {
    slug: "features/print-quality",
    source: "docs/features/print-quality.md",
    group: "Features",
    title: "Print quality checks",
    nav: "Print quality",
    description:
      "STL, OBJ and 3MF files are checked for holes, non-manifold edges, flipped faces, loose fragments and the wrong size when a model is first opened.",
  },
  {
    slug: "features/organize-and-search",
    source: "docs/features/organize-and-search.md",
    group: "Features",
    title: "Organize and search",
    nav: "Organize and search",
    description:
      "Categories, folders, collections, tags, favourites and bookmarks, bulk actions and merges, a filter by site, sorting by name or anything else, plus search across your whole library.",
  },
  {
    slug: "features/dashboard",
    source: "docs/features/dashboard.md",
    group: "Features",
    title: "Dashboard",
    nav: "Dashboard",
    description:
      "Library stats, recent and most used models, top authors, a daily featured model, and a layout you can customize.",
  },
  {
    slug: "features/profile-and-activity",
    source: "docs/features/profile-and-activity.md",
    group: "Features",
    title: "Profile and activity",
    nav: "Profile and activity",
    description:
      "A profile with your cover, avatar, bio and links, badges for what you do, and a year-long activity heatmap and timeline of everything you've done with your library.",
  },
  {
    slug: "features/authors",
    source: "docs/features/authors.md",
    group: "Features",
    title: "Author pages",
    nav: "Author pages",
    description:
      "A page for every author whose models you've saved, with details an admin can correct, and your own designs under My models.",
  },
  {
    slug: "features/slicers",
    source: "docs/features/slicers.md",
    group: "Features",
    title: "Open in your slicer",
    nav: "Open in your slicer",
    description: "Open files straight in Bambu Studio, OrcaSlicer, PrusaSlicer, Cura and other slicers.",
  },
  {
    slug: "guides/send-to",
    source: "docs/guides/send-to.md",
    group: "Features",
    title: "Send to",
    nav: "Send to",
    description:
      "Send a model's file from its page to OctoPrint, Klipper or PrusaLink, a Home Assistant, n8n or Node-RED webhook, or an address of your own.",
  },
  {
    slug: "features/adapted-3mf",
    source: "docs/features/adapted-3mf.md",
    group: "Features",
    title: "Adapted 3MFs",
    nav: "Adapted 3MFs",
    description:
      "Open a 3MF from any site in your slicer as if it had been made there: colours, parts, plates and print settings.",
  },
  {
    slug: "features/publishing",
    source: "docs/features/publishing.md",
    group: "Features",
    title:
      "Publish to MakerWorld, Printables, Thingiverse, Creality Cloud, NexPrint, QIDI Maker, VoxelShare, Snapmaker Space, MakerOnline and eufyMake",
    nav: "Publishing",
    description:
      "Send a model from your library to MakerWorld, Printables, Thingiverse, Creality Cloud, NexPrint, QIDI Maker, VoxelShare, Snapmaker Space, MakerOnline or eufyMake, or to several at once: its details, pictures and files. For the sites that take print profiles, each 3MF is checked as the site would, with the fixes Thingport can make.",
  },
  {
    slug: "features/supporting-files",
    source: "docs/features/supporting-files.md",
    group: "Features",
    title: "Everything to print it",
    nav: "Supporting files",
    description:
      "Instructions, parts lists and a ready-to-print sliced file next to each model, opened right on its page and added to your own models, and models that came with their OpenSCAD script customized in your browser.",
  },
  {
    slug: "features/file-kinds",
    source: "docs/features/file-kinds.md",
    group: "Features",
    title: "File kinds",
    nav: "File kinds",
    description:
      "What Thingport reads each file as, by its extension or its name: model, laser, sliced and CAD files, scripts, pictures, documents, archives and more.",
  },
  {
    slug: "features/licenses",
    source: "docs/features/licenses.md",
    group: "Features",
    title: "Licences",
    nav: "Licences",
    description:
      "The licence each model was published under, shown on its page with a credit line, filtered by what it allows, and written beside its files as LICENSE.txt unless an admin turns that off.",
  },
  {
    slug: "features/downloads",
    source: "docs/features/downloads.md",
    group: "Features",
    title: "Download as ZIP",
    nav: "Download as ZIP",
    description: "Download a model, or a whole category, tag or collection, as one archive.",
  },
  {
    slug: "features/storage",
    source: "docs/features/storage.md",
    group: "Features",
    title: "Plain files on your disk",
    nav: "Storage",
    description:
      "Models stored as ordinary files, in a folder layout you choose and can change later. See what takes the disk, free up space, and fetch models again from their sites if their files go missing.",
  },
  {
    slug: "features/multi-user",
    source: "docs/features/multi-user.md",
    group: "Features",
    title: "Multi-user",
    nav: "Multi-user",
    description:
      "Separate libraries for everyone, collections and chats to share once an admin allows it, and open or invite-only registration, email verification, captcha and single sign-on.",
  },
  {
    slug: "features/social",
    source: "docs/features/social.md",
    group: "Features",
    title: "Social features",
    nav: "Social features",
    description:
      "Collections that are private, shared with the people you pick or public, found on Explore and under Shared with you, profiles to show them on, and chats with models in them, across connected instances too.",
  },
  {
    slug: "features/share-links",
    source: "docs/features/share-links.md",
    group: "Features",
    title: "Share links",
    nav: "Share links",
    description:
      "Send one model to anyone with a link. It opens a page of its own without an account, for viewing or downloading, until the day you pick.",
  },
  {
    slug: "features/connected-instances",
    source: "docs/features/connected-instances.md",
    group: "Features",
    title: "Connected instances",
    nav: "Connected instances",
    description:
      "Thingport instances connected as partners: one Explore, their models to download and copy, chats and public rooms across instances, even from a home network the internet can't reach.",
  },
  {
    slug: "features/administration",
    source: "docs/features/administration.md",
    group: "Features",
    title: "Administration",
    nav: "Administration",
    description:
      "Every instance-wide setting, from providers and storage to tools and AI, a page per area, all in the browser.",
  },
  {
    slug: "features/appearance",
    source: "docs/features/appearance.md",
    group: "Features",
    title: "Themes, colours and languages",
    nav: "Themes and languages",
    description:
      "Light, dark or system theme, an accent colour of your own, 3D renders on model cards, in English, German, Spanish, French, Lithuanian, Russian, Ukrainian, Belarusian or Simplified Chinese.",
  },
  {
    slug: "guides/system-health",
    source: "docs/guides/system-health.md",
    group: "Administration",
    title: "System Health",
    nav: "System Health",
    description:
      "Check that the database, storage, memory, internet, FlareSolverr, Thingiverse, MyMiniFactory, Thingport Grab, AI and email all work, and fix what doesn't.",
  },
  {
    slug: "guides/ai",
    source: "docs/guides/ai.md",
    group: "Administration",
    title: "AI categorization and descriptions",
    nav: "AI features",
    description:
      "Sort models into your categories, clean up their descriptions and design parts in Studio with AI, on a local model through Ollama, a cloud API or Claude.",
  },
  {
    slug: "guides/single-sign-on",
    source: "docs/guides/single-sign-on.md",
    group: "Administration",
    title: "Single sign-on (OIDC)",
    nav: "Single sign-on",
    description:
      "Let people sign in to Thingport with Authentik, Pocket ID, Keycloak or any other OpenID Connect provider, beside email and password or instead of it.",
  },
  {
    slug: "guides/connected-instances",
    source: "docs/guides/connected-instances.md",
    group: "Administration",
    title: "Set up connected instances",
    nav: "Set up connected instances",
    description:
      "Turn connected instances on, connect to another instance, answer requests and look after partners, step by step, a home instance behind its router included.",
  },
  {
    slug: "guides/backups",
    source: "docs/guides/backups.md",
    group: "Administration",
    title: "Back up Thingport",
    nav: "Backups",
    description:
      "Save every model, picture, account and setting in one file, let Thingport back itself up daily or weekly, keep backups on another disk, and restore one from the page.",
  },
  {
    slug: "guides/migrate",
    source: "docs/guides/migrate.md",
    group: "Administration",
    title: "Move to another Thingport instance",
    nav: "Migrate",
    description:
      "Bring another Thingport instance's people and libraries into this one: online with a 24-hour token, or from any release since 1.0.0 with a database dump and its storage folder.",
  },
  {
    slug: "guides/migrate-manyfold",
    source: "docs/guides/migrate-manyfold.md",
    group: "Administration",
    title: "Move from Manyfold",
    nav: "Migrate from Manyfold",
    description:
      "Bring a Manyfold library's models, with their files, pictures, tags and licences, and its collections into Thingport, read with an API key made there.",
  },
  {
    slug: "guides/api-token",
    source: "docs/guides/api-token.md",
    group: "Integrations",
    title: "Connect other apps with an API token",
    nav: "API token",
    description:
      "Generate a token that lets other apps, scripts and dashboards read your Thingport library, limited to what you allow.",
  },
  {
    slug: "guides/mcp",
    source: "docs/guides/mcp.md",
    group: "Integrations",
    title: "Connect an AI assistant with MCP",
    nav: "AI assistant (MCP)",
    description:
      "Let Claude and other AI assistants search and read your library, import models, write you a widget or a tool, and design parts in Studio, as far as you allow, over the Model Context Protocol.",
  },
  {
    slug: "guides/custom-widgets",
    source: "docs/guides/custom-widgets.md",
    group: "Integrations",
    title: "Custom dashboard widgets",
    nav: "Custom widgets",
    description: "Write your own dashboard panels in JavaScript, or install ones the community has shared.",
  },
  {
    slug: "guides/tools",
    source: "docs/guides/tools.md",
    group: "Integrations",
    title: "Tools",
    nav: "Tools",
    description:
      "Small apps that work with your library, a click away in the sidebar once bookmarked: planners, generators and calculators, a shared print queue that takes print requests, a filament shelf, notes on models and a 3D printing wiki.",
  },
  {
    slug: "guides/studio",
    source: "docs/guides/studio.md",
    group: "Integrations",
    title: "Studio",
    nav: "Studio",
    description:
      "A CAD page built for an AI to drive: describe a part, or open a 3MF with its plates and colours, and give it the print settings it goes to your slicer with. Or build it yourself from shapes and sketches.",
  },
  {
    slug: "developers",
    source: "docs/developers/overview.md",
    group: "Build for Thingport",
    title: "Build widgets and tools",
    nav: "Overview",
    description:
      "How Thingport's dashboard widgets and tools run, what they can reach, which to write, and building one by hand or with an AI assistant.",
  },
  {
    slug: "developers/first-widget",
    source: "docs/developers/first-widget.md",
    group: "Build for Thingport",
    title: "Your first widget",
    nav: "Your first widget",
    description:
      "Write a dashboard widget step by step: a panel of your newest models, with settings, labels and both themes.",
  },
  {
    slug: "developers/first-tool",
    source: "docs/developers/first-tool.md",
    group: "Build for Thingport",
    title: "Your first tool",
    nav: "Your first tool",
    description:
      "Write a tool step by step: a tray generator that models with Manifold and saves STLs into your library.",
  },
  {
    slug: "developers/sdk-reference",
    source: "docs/developers/sdk-reference.md",
    group: "Build for Thingport",
    title: "SDK reference",
    nav: "SDK reference",
    description:
      "Every member of the thingport object a widget's or a tool's script gets: the library, the theme, labels, fetch, the libraries and storage.",
  },
  {
    slug: "developers/recipes",
    source: "docs/developers/recipes.md",
    group: "Build for Thingport",
    title: "Widget and tool recipes",
    nav: "Recipes",
    description:
      "Complete widgets and tools to start from: library totals, an OctoPrint printer, a tagging helper and an OpenSCAD box.",
  },
  {
    slug: "developers/ai-assistant",
    source: "docs/developers/ai-assistant.md",
    group: "Build for Thingport",
    title: "Build with an AI assistant",
    nav: "With an AI assistant",
    description:
      "Describe a widget or a tool to Claude or another assistant over MCP, which writes it and saves it to your Thingport instance.",
  },
  {
    slug: "developers/publishing",
    source: "docs/developers/publishing.md",
    group: "Build for Thingport",
    title: "Publishing widgets and tools",
    nav: "Publishing",
    description: "Share a widget or a tool with every Thingport instance through a pull request to the repository.",
  },
  {
    slug: "contributing",
    source: "CONTRIBUTING.md",
    group: "Contributing",
    title: "Contributing to Thingport",
    nav: "Contributing",
    description: "The branch, commit and pull request workflow for Thingport contributions.",
  },
  {
    slug: "development",
    source: "docs/DEVELOPMENT.md",
    group: "Contributing",
    title: "Development setup",
    nav: "Development",
    description: "Run Thingport locally with hot reload, and run the test suites.",
  },
  {
    slug: "tool-development",
    source: "docs/TOOL_DEVELOPMENT.md",
    group: "Contributing",
    title: "Tool development",
    nav: "Tool development",
    description:
      "Write a tool for the Tools page: the folder, the metadata, the models it brings, and getting it merged.",
  },
  {
    slug: "translating",
    source: "docs/TRANSLATING.md",
    group: "Contributing",
    title: "Translating Thingport",
    nav: "Translating",
    description: "Add a language or improve one by translating a single JSON file; it appears in the app on its own.",
  },
  {
    slug: "grab/development",
    source: "extension/CONTRIBUTING.md",
    group: "Contributing",
    title: "Developing Thingport Grab",
    nav: "Thingport Grab development",
    description: "Build, run and package the Thingport Grab browser extension for Chrome, Edge and Firefox.",
  },
];

const NAV_DOCS = DOCS.filter((d) => !d.unlisted);

/** NAV_DOCS by sidebar group, in order. Providers counts the sites, not its "All providers" page. */
export const DOCS_GROUPS = [...new Set(NAV_DOCS.map((d) => d.group))].map((group) => {
  const docs = NAV_DOCS.filter((d) => d.group === group);
  return { group, docs, count: group === "Providers" ? PROVIDER_DOCS.length : docs.length };
});

/** The docs sidebar (Starlight's): the docs home, then each group, collapsed unless it holds the page you're on. */
export const DOCS_SIDEBAR = [
  { label: "Overview", link: "/docs/" },
  ...DOCS_GROUPS.map(({ group, docs, count }) => ({
    label: group,
    collapsed: true,
    badge: { text: String(count), class: "group-count" },
    items: docs.map((d) => ({
      label: d.nav,
      link: `/docs/${d.slug}/`,
      // Lets the sidebar show each provider's logo beside its name.
      ...(d.slug.startsWith("providers/") && { attrs: { "data-provider": d.slug.slice("providers/".length) } }),
    })),
  })),
];

/** Repo files that have a page on this site, so links between them stay on the site. */
export const SITE_ROUTES_BY_SOURCE = {
  "README.md": "",
  ...Object.fromEntries(DOCS.filter((d) => d.source).map((d) => [d.source, `docs/${d.slug}/`])),
};
