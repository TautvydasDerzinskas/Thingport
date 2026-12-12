import React from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Breadcrumbs from "@mui/material/Breadcrumbs";
import Chip from "@mui/material/Chip";
import CircularProgress from "@mui/material/CircularProgress";
import Dialog from "@mui/material/Dialog";
import DialogContent from "@mui/material/DialogContent";
import DialogTitle from "@mui/material/DialogTitle";
import IconButton from "@mui/material/IconButton";
import InputAdornment from "@mui/material/InputAdornment";
import Link from "@mui/material/Link";
import List from "@mui/material/List";
import ListItem from "@mui/material/ListItem";
import ListItemButton from "@mui/material/ListItemButton";
import ListItemIcon from "@mui/material/ListItemIcon";
import ListItemText from "@mui/material/ListItemText";
import Skeleton from "@mui/material/Skeleton";
import Stack from "@mui/material/Stack";
import TextField from "@mui/material/TextField";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import useMediaQuery from "@mui/material/useMediaQuery";
import { keyframes, useTheme, type Theme } from "@mui/material/styles";
import ClearIcon from "@mui/icons-material/Clear";
import CloseIcon from "@mui/icons-material/Close";
import FolderIcon from "@mui/icons-material/Folder";
import GavelOutlinedIcon from "@mui/icons-material/GavelOutlined";
import ImageOutlinedIcon from "@mui/icons-material/ImageOutlined";
import InsertDriveFileOutlinedIcon from "@mui/icons-material/InsertDriveFileOutlined";
import LayersOutlinedIcon from "@mui/icons-material/LayersOutlined";
import MoreVertIcon from "@mui/icons-material/MoreVert";
import PersonOutlineIcon from "@mui/icons-material/PersonOutline";
import PhotoLibraryIcon from "@mui/icons-material/PhotoLibrary";
import PrintOutlinedIcon from "@mui/icons-material/PrintOutlined";
import SearchIcon from "@mui/icons-material/Search";
import ThreeDRotationOutlinedIcon from "@mui/icons-material/ThreeDRotationOutlined";
import ViewInArOutlinedIcon from "@mui/icons-material/ViewInArOutlined";
import WarningAmberIcon from "@mui/icons-material/WarningAmber";
import {
  adminApi,
  STORAGE_GROUPS,
  StoredFileError,
  type StorageFile,
  type StorageFileKind,
  type StorageFolder,
  type StorageGroup,
  type StorageListing,
  type StorageSearchResult,
  type SupportingFilter,
} from "../../api/admin";
import { UnauthorizedError } from "../../api/client";
import ShareBar from "../../components/charts/ShareBar";
import { segmentFill } from "../../components/charts/SegmentedBar";
import Segmented from "../../components/controls/Segmented";
import { visuallyHiddenSx } from "../../components/importQueue/queueParts";
import { skipReasonKey } from "../../components/importQueue/skipReason";
import { useConfirm } from "../../components/ConfirmProvider";
import { useToast } from "../../components/ToastProvider";
import { statusTint } from "../../theme";
import { readUser } from "../../utils/auth";
import { formatFileSize } from "../../utils/fileSize";
import StorageFileMenu, { siteName, type MenuAnchor } from "./StorageFileMenu";
import StorageTree from "./StorageTree";
import {
  actionsFor,
  ancestorsOf,
  groupParts,
  groupStyles,
  isSearching,
  NO_QUERY,
  sortFiles,
  sortFolders,
  topGroups,
  type BrowserQuery,
  type FileAction,
  type SortBy,
} from "./storageBrowserModel";

type Props = {
  onClose: () => void;
  onUnauthorized?: () => void;
  /** Opens on what this clean-up of supporting files would delete: Free up space's "Show these files". */
  supporting?: SupportingFilter | null;
};

const KIND_ICONS: Record<StorageFileKind, typeof InsertDriveFileOutlinedIcon> = {
  plate: ViewInArOutlinedIcon,
  file: InsertDriveFileOutlinedIcon,
  prepared: PrintOutlinedIcon,
  license: GavelOutlinedIcon,
  image: ImageOutlinedIcon,
  description: ImageOutlinedIcon,
  thumb: ImageOutlinedIcon,
  render: ImageOutlinedIcon,
  preview: ThreeDRotationOutlinedIcon,
  slicer: LayersOutlinedIcon,
};

// The server's reasons for turning a file action down, said in the page's language; any other says the server's own.
const REFUSALS: Record<string, string> = {
  not_missing: "notMissing",
  no_site_files_restore: "noSiteRestore",
  site_files_restoring: "restoring",
  last_stand_alone_file: "lastFile",
};

// A row the disk couldn't read: the warning sign in place of its icon, and its line in the theme's warning text, which
// stays readable small on a light panel.
const unreadableIcon = <WarningAmberIcon sx={{ color: "warning.main" }} />;
const warningLine = { sx: { color: (theme: Theme) => statusTint(theme, "warning").text } };

// Rows coming in: a short fade up, none with reduced motion.
const appear = keyframes`from { opacity: 0; transform: translateY(4px); } to { opacity: 1; transform: none; }`;
const appearing = {
  animation: `${appear} 180ms ease-out`,
  "@media (prefers-reduced-motion: reduce)": { animation: "none" },
} as const;

/** The managed model files, and the supporting files, pictures, 3D previews and slicer copies beside them, as they're
 *  laid out on disk now (mock set 8): a folder tree beside one folder's list, a search across all of storage, and a
 *  menu on each file. */
export default function StorageBrowserDialog({ onClose, onUnauthorized, supporting = null }: Props) {
  const { t, i18n } = useTranslation(["app", "common"]);
  const theme = useTheme();
  const fullScreen = useMediaQuery(theme.breakpoints.down("sm"));
  const wide = useMediaQuery(theme.breakpoints.up("md"));
  const navigate = useNavigate();
  const confirm = useConfirm();
  const toast = useToast();
  const me = readUser()?.id;
  const [folder, setFolder] = React.useState("");
  const [sortBy, setSortBy] = React.useState<SortBy>("size");
  const [expanded, setExpanded] = React.useState<ReadonlySet<string>>(() => new Set([""]));
  const [listings, setListings] = React.useState<ReadonlyMap<string, StorageListing>>(() => new Map());
  const [errors, setErrors] = React.useState<ReadonlyMap<string, string>>(() => new Map());
  const [query, setQuery] = React.useState<BrowserQuery>({ ...NO_QUERY, supporting });
  const [results, setResults] = React.useState<{ key: string; result: StorageSearchResult } | null>(null);
  // With the search it answered, so an error of an earlier one isn't shown over a newer.
  const [searchError, setSearchError] = React.useState<{ key: string; message: string } | null>(null);
  const [menu, setMenu] = React.useState<{ file: StorageFile; anchor: MenuAnchor; inResults: boolean } | null>(null);
  const [busy, setBusy] = React.useState<string | null>(null);
  // Bumped when files change: what was read before is read again.
  const [version, setVersion] = React.useState(0);
  const generation = React.useRef(0);
  // Each folder being read, with the generation that asked: a read of an older one doesn't hold a new one back.
  const inFlight = React.useRef(new Map<string, number>());

  const searchKey = isSearching(query) ? JSON.stringify(query) : null;
  const searching = searchKey !== null;
  // Each folder listed, or open in the tree where it's shown, is read once, and again after a change; a search shows
  // no folder's list.
  const wanted = React.useMemo(() => {
    const paths = new Set(wide ? expanded : []);
    if (!searching) paths.add(folder);
    return [...paths];
  }, [folder, expanded, wide, searching]);
  React.useEffect(() => {
    for (const path of wanted) {
      if (listings.has(path) || errors.has(path) || inFlight.current.get(path) === generation.current) continue;
      const asked = generation.current;
      inFlight.current.set(path, asked);
      adminApi.browseStorage(path).then(
        (listing) => {
          if (asked !== generation.current) return;
          inFlight.current.delete(path);
          setListings((prev) => new Map(prev).set(path, listing));
        },
        (err: unknown) => {
          if (asked !== generation.current) return;
          inFlight.current.delete(path);
          if (err instanceof UnauthorizedError) onUnauthorized?.();
          else setErrors((prev) => new Map(prev).set(path, err instanceof Error ? err.message : String(err)));
        },
      );
    }
  }, [wanted, listings, errors, onUnauthorized]);
  // A dialog closed with reads out drops what they bring.
  React.useEffect(() => () => void (generation.current += 1), []);

  // Asked again after a change, as the folders are read again.
  const requestKey = searchKey && `${version}:${searchKey}`;
  React.useEffect(() => {
    if (!requestKey) return;
    let active = true;
    // Typing settles before it's asked.
    const timer = window.setTimeout(() => {
      const asked = JSON.parse(requestKey.slice(requestKey.indexOf(":") + 1)) as BrowserQuery;
      adminApi.searchStorage(asked).then(
        (result) => {
          if (!active) return;
          setSearchError(null);
          setResults({ key: requestKey, result });
        },
        (err: unknown) => {
          if (!active) return;
          if (err instanceof UnauthorizedError) onUnauthorized?.();
          else setSearchError({ key: requestKey, message: err instanceof Error ? err.message : String(err) });
        },
      );
    }, 250);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [requestKey, onUnauthorized]);

  const reload = () => {
    generation.current += 1;
    setListings(new Map());
    setErrors(new Map());
    setVersion((value) => value + 1);
  };

  const retry = (path: string) =>
    setErrors((prev) => {
      const next = new Map(prev);
      next.delete(path);
      return next;
    });

  const openFolder = (path: string) => {
    setFolder(path);
    setExpanded((prev) => new Set([...prev, ...ancestorsOf(path)]));
  };
  const toggle = (path: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (!next.delete(path)) next.add(path);
      return next;
    });
  const toggleGroup = (group: StorageGroup) =>
    setQuery((prev) => ({
      ...prev,
      groups: prev.groups.includes(group) ? prev.groups.filter((each) => each !== group) : [...prev.groups, group],
    }));

  const fail = (err: unknown) => {
    if (err instanceof UnauthorizedError) return onUnauthorized?.();
    const refusal = err instanceof StoredFileError && err.code ? REFUSALS[err.code] : undefined;
    toast({
      severity: "error",
      message: refusal
        ? t(`adminSettings.storageBrowser.refused.${refusal}`)
        : err instanceof Error
          ? err.message
          : String(err),
    });
  };

  async function act(file: StorageFile, action: FileAction) {
    if (action === "open") return navigate(`/models/${file.print_id}`);
    if (action === "show") {
      setQuery(NO_QUERY);
      return openFolder(file.folder);
    }
    if (action === "download") return adminApi.downloadStoredFile(file.path, file.name).catch(fail);
    const names = { name: file.name, model: file.print_name, owner: file.owner_name };
    if (action === "delete" || action === "forget") {
      const ok = await confirm({
        title: t(`adminSettings.storageBrowser.confirm.${action}Title`, names),
        // Whose file it is: an admin's own isn't told of to anyone.
        message: t(`adminSettings.storageBrowser.confirm.${action}Message${file.owner_id === me ? "Own" : ""}`, names),
        confirmLabel: t(`adminSettings.storageBrowser.actions.${action}`),
        destructive: true,
      });
      if (!ok) return;
    }
    if (!file.file_id) return;
    setBusy(file.path);
    try {
      const outcome = await adminApi.actOnStoredFile(file.print_id, file.file_id, action);
      const done =
        action === "restore"
          ? outcome.done
            ? "restored"
            : outcome.waiting
              ? "restoreWaiting"
              : "restoreLeft"
          : action === "delete"
            ? "deleted"
            : "forgotten";
      toast({
        severity: action === "restore" && !outcome.done && !outcome.waiting ? "warning" : "success",
        message: t(`adminSettings.storageBrowser.done.${done}`, {
          ...names,
          site: siteName(file.site),
          reason: outcome.reason ? t(skipReasonKey(outcome.reason)) : "",
        }),
      });
      reload();
    } catch (err) {
      fail(err);
    } finally {
      setBusy(null);
    }
  }

  const listing = listings.get(folder) ?? null;
  const error = errors.get(folder) ?? null;
  const current = results && results.key === requestKey ? results.result : null;
  const shownError = searchError && searchError.key === requestKey ? searchError.message : null;
  const shownResults = searchKey ? (current ?? results?.result ?? null) : null;
  const atTop = folder === "";
  const empty = listing && !listing.folders.length && !listing.files.length;
  const styles = groupStyles(theme);
  const onMenu = (file: StorageFile, inResults: boolean) => (anchor: MenuAnchor) =>
    setMenu({ file, anchor, inResults });

  return (
    <Dialog open onClose={onClose} fullWidth maxWidth={wide ? "lg" : "md"} fullScreen={fullScreen}>
      <DialogTitle sx={{ pr: 6 }}>
        {t("adminSettings.storageBrowser.title")}
        <IconButton aria-label={t("common:close")} onClick={onClose} sx={{ position: "absolute", right: 8, top: 8 }}>
          <CloseIcon />
        </IconButton>
      </DialogTitle>
      <Stack
        direction={{ xs: "column", sm: "row" }}
        spacing={1.5}
        alignItems={{ sm: "center" }}
        sx={{ px: 3, pb: 1.5 }}
      >
        <TextField
          size="small"
          value={query.text}
          onChange={(event) => setQuery((prev) => ({ ...prev, text: event.target.value }))}
          placeholder={t("adminSettings.storageBrowser.search")}
          sx={{ flex: 1 }}
          slotProps={{
            htmlInput: { "aria-label": t("adminSettings.storageBrowser.search"), maxLength: 200 },
            input: {
              startAdornment: (
                <InputAdornment position="start">
                  <SearchIcon fontSize="small" />
                </InputAdornment>
              ),
              endAdornment: query.text ? (
                <InputAdornment position="end">
                  <Tooltip title={t("adminSettings.storageBrowser.clearText")}>
                    <IconButton
                      size="small"
                      aria-label={t("adminSettings.storageBrowser.clearText")}
                      onClick={() => setQuery((prev) => ({ ...prev, text: "" }))}
                    >
                      <ClearIcon fontSize="small" />
                    </IconButton>
                  </Tooltip>
                </InputAdornment>
              ) : undefined,
            },
          }}
        />
        <Segmented
          label={t("adminSettings.storageBrowser.sortLabel")}
          value={sortBy}
          onChange={setSortBy}
          options={[
            { value: "name", label: t("adminSettings.storageBrowser.sort.name") },
            { value: "size", label: t("adminSettings.storageBrowser.sort.size") },
          ]}
        />
      </Stack>
      <DialogContent dividers sx={{ p: 0, minHeight: 440, display: "flex" }}>
        {wide && (
          <Box sx={{ width: 260, flexShrink: 0, borderRight: 1, borderColor: "divider", overflowY: "auto" }}>
            <StorageTree
              listings={listings}
              errors={errors}
              onRetry={retry}
              selected={searchKey ? "\0" : folder}
              expanded={expanded}
              sortBy={sortBy}
              onToggle={toggle}
              onSelect={(path) => {
                setQuery(NO_QUERY);
                openFolder(path);
              }}
            />
          </Box>
        )}
        <Box sx={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column" }}>
          {searchKey ? (
            <SearchBand
              query={query}
              result={current}
              onClear={() => setQuery(NO_QUERY)}
              onClearSupporting={() => setQuery((prev) => ({ ...prev, supporting: null }))}
            />
          ) : (
            <Breadcrumbs sx={{ px: 2, py: 1.25, borderBottom: 1, borderColor: "divider" }} maxItems={6}>
              {atTop ? (
                <Typography color="text.primary">{t("adminSettings.storageBrowser.root")}</Typography>
              ) : (
                <Link component="button" type="button" underline="hover" onClick={() => openFolder("")}>
                  {t("adminSettings.storageBrowser.root")}
                </Link>
              )}
              {(listing?.crumbs ?? []).map((crumb, index, crumbs) =>
                index === crumbs.length - 1 ? (
                  <Typography key={crumb.path} color="text.primary" sx={{ wordBreak: "break-all" }}>
                    {crumb.label ?? crumb.name}
                  </Typography>
                ) : (
                  <Link
                    key={crumb.path}
                    component="button"
                    type="button"
                    underline="hover"
                    onClick={() => openFolder(crumb.path)}
                  >
                    {crumb.label ?? crumb.name}
                  </Link>
                ),
              )}
            </Breadcrumbs>
          )}
          <Stack
            component="fieldset"
            direction="row"
            spacing={0.75}
            useFlexGap
            flexWrap="wrap"
            sx={{ px: 2, py: 1, m: 0, border: 0, minWidth: 0 }}
          >
            <Box component="legend" sx={visuallyHiddenSx}>
              {t("adminSettings.storageBrowser.groupsLabel")}
            </Box>
            {STORAGE_GROUPS.map((group) => {
              const on = query.groups.includes(group);
              return (
                <Chip
                  key={group}
                  size="small"
                  clickable
                  aria-pressed={on}
                  color={on ? "primary" : "default"}
                  variant={on ? "filled" : "outlined"}
                  onClick={() => toggleGroup(group)}
                  icon={
                    <Box
                      component="span"
                      sx={{ width: 10, height: 10, borderRadius: "50%", background: segmentFill(styles[group]) }}
                    />
                  }
                  label={t(`adminSettings.storageBrowser.groups.${group}`)}
                />
              );
            })}
            <Chip
              size="small"
              clickable
              aria-pressed={query.missing}
              color="warning"
              variant={query.missing ? "filled" : "outlined"}
              onClick={() => setQuery((prev) => ({ ...prev, missing: !prev.missing }))}
              icon={<WarningAmberIcon />}
              label={
                query.missing && current
                  ? t("adminSettings.storageBrowser.missingCount", {
                      files: new Intl.NumberFormat(i18n.language).format(current.total.files),
                    })
                  : t("adminSettings.storageBrowser.missing")
              }
            />
          </Stack>

          <Box sx={{ flex: 1, overflowY: "auto" }}>
            {searchKey ? (
              <>
                {shownError && (
                  <Alert severity="error" sx={{ m: 2 }}>
                    {shownError}
                  </Alert>
                )}
                {!shownResults && !shownError && <RowsSkeleton />}
                {shownResults && !shownResults.files.length && (
                  <Stack spacing={1} alignItems="center" sx={{ p: 4 }}>
                    <Typography color="text.secondary">{t("adminSettings.storageBrowser.noMatches")}</Typography>
                    <Link component="button" type="button" onClick={() => setQuery(NO_QUERY)}>
                      {t("adminSettings.storageBrowser.backToFolders")}
                    </Link>
                  </Stack>
                )}
                {shownResults && shownResults.files.length > 0 && (
                  <Box
                    aria-busy={!current}
                    sx={{
                      opacity: current ? 1 : 0.55,
                      transition: "opacity 150ms",
                      "@media (prefers-reduced-motion: reduce)": { transition: "none" },
                    }}
                  >
                    <List dense disablePadding>
                      {sortFiles(shownResults.files, sortBy).map((file) => (
                        <FileRow
                          key={file.path}
                          file={file}
                          inResults
                          busy={busy === file.path}
                          onOpen={() => void act(file, "show")}
                          // Rows of an earlier search wait for the new one before they're acted on.
                          onMenu={
                            current && actionsFor(file, { me, inResults: true }).length ? onMenu(file, true) : undefined
                          }
                        />
                      ))}
                    </List>
                  </Box>
                )}
              </>
            ) : (
              <>
                {error && (
                  <Alert
                    severity="error"
                    sx={{ m: 2 }}
                    action={
                      <Button color="inherit" size="small" onClick={() => retry(folder)}>
                        {t("common:retry")}
                      </Button>
                    }
                  >
                    {error}
                  </Alert>
                )}
                {!listing && !error && <RowsSkeleton />}
                {empty && (
                  <Typography color="text.secondary" sx={{ p: 3, textAlign: "center" }}>
                    {t("adminSettings.storageBrowser.empty")}
                  </Typography>
                )}
                {listing && !empty && (
                  <StorageListingView
                    listing={listing}
                    atTop={atTop}
                    me={me}
                    sortBy={sortBy}
                    busy={busy}
                    onOpenFolder={openFolder}
                    onOpenModel={(file) => void act(file, "open")}
                    onMenu={(file) => onMenu(file, false)}
                  />
                )}
              </>
            )}
          </Box>
        </Box>
      </DialogContent>
      {menu && (
        <StorageFileMenu
          file={menu.file}
          actions={actionsFor(menu.file, { me, inResults: menu.inResults })}
          anchor={menu.anchor}
          onClose={() => setMenu(null)}
          onPick={(action) => void act(menu.file, action)}
        />
      )}
    </Dialog>
  );
}

function RowsSkeleton() {
  return (
    <Box sx={{ p: 2 }}>
      {[0, 1, 2, 3].map((row) => (
        <Skeleton key={row} height={44} />
      ))}
    </Box>
  );
}

/** What a search shows, how much of it, and the way back to the folders. */
export function SearchBand({
  query,
  result,
  onClear,
  onClearSupporting,
}: {
  query: BrowserQuery;
  result: StorageSearchResult | null;
  onClear: () => void;
  onClearSupporting: () => void;
}) {
  const { t, i18n } = useTranslation("app");
  const theme = useTheme();
  const tint = statusTint(theme, query.supporting ? "warning" : "info");
  const summary = result
    ? t("adminSettings.storageBrowser.resultsSummary", {
        count: result.total.files,
        files: new Intl.NumberFormat(i18n.language).format(result.total.files),
        size: formatFileSize(result.total.bytes),
      })
    : null;
  const filter = query.supporting;
  return (
    <Stack
      direction="row"
      spacing={1}
      alignItems="center"
      sx={{ px: 2, py: 1, borderBottom: 1, borderColor: "divider", bgcolor: tint.background }}
    >
      <Typography variant="body2" sx={{ flex: 1, minWidth: 0, color: tint.text }}>
        {filter ? (
          <>
            <b>{t("adminSettings.storageBrowser.wouldDelete")}</b>{" "}
            {[
              filter.kinds
                .map((kind) => t(`adminSettings.freeSpace.supporting.kinds.${kind}`, { defaultValue: kind }))
                .join(", "),
              t(
                filter.imported_only
                  ? "adminSettings.storageBrowser.fromImports"
                  : "adminSettings.storageBrowser.fromAnyone",
              ),
              summary,
            ]
              .filter(Boolean)
              .join(" · ")}
          </>
        ) : (
          (summary ?? t("adminSettings.storageBrowser.searching"))
        )}
        {result && result.total.files > result.files.length && (
          <>
            {" · "}
            {t("adminSettings.storageBrowser.biggestShown", { count: result.files.length })}
          </>
        )}
      </Typography>
      <Tooltip title={t(filter ? "adminSettings.storageBrowser.clearShown" : "adminSettings.storageBrowser.clear")}>
        <IconButton
          size="small"
          aria-label={t(filter ? "adminSettings.storageBrowser.clearShown" : "adminSettings.storageBrowser.clear")}
          onClick={filter ? onClearSupporting : onClear}
        >
          <CloseIcon fontSize="small" />
        </IconButton>
      </Tooltip>
    </Stack>
  );
}

/** A folder's folders and files, with one warning above them when the disk couldn't read some of what's here. */
export function StorageListingView({
  listing,
  atTop,
  me,
  sortBy = "name",
  busy = null,
  onOpenFolder,
  onOpenModel,
  onMenu,
}: {
  listing: StorageListing;
  atTop: boolean;
  me: string | undefined;
  sortBy?: SortBy;
  busy?: string | null;
  onOpenFolder: (path: string) => void;
  onOpenModel: (file: StorageFile) => void;
  onMenu?: (file: StorageFile) => (anchor: MenuAnchor) => void;
}) {
  const { t } = useTranslation("app");
  // The folder itself counts when the disk couldn't list all of it.
  const unreadable =
    (listing.error_code ? 1 : 0) +
    listing.folders.filter((entry) => entry.error_code !== null).length +
    listing.files.filter((file) => file.location === "unreadable").length;
  return (
    <>
      {unreadable > 0 && (
        <Alert severity="warning" sx={{ mx: 2, mt: 2, mb: 1 }}>
          {t("adminSettings.storageBrowser.unreadable", { count: unreadable })}
          {/* The folder's own code, as an unreadable row shows its. */}
          {listing.error_code ? ` · ${listing.error_code}` : null}
        </Alert>
      )}
      <List dense disablePadding>
        {sortFolders(listing.folders, sortBy).map((entry) => (
          <FolderRow
            key={entry.path}
            entry={entry}
            atTop={atTop}
            of={listing.total.bytes}
            onOpen={() => onOpenFolder(entry.path)}
          />
        ))}
        {sortFiles(listing.files, sortBy).map((file) => (
          <FileRow
            key={file.path}
            file={file}
            busy={busy === file.path}
            // Another user's model isn't one an admin can open.
            onOpen={file.owner_id === me ? () => onOpenModel(file) : undefined}
            onMenu={onMenu && actionsFor(file, { me, inResults: false }).length ? onMenu(file) : undefined}
          />
        ))}
      </List>
    </>
  );
}

/** A size, and how much of the folder it's in that is, right-aligned in a row. */
function SizeColumn({ children, bar }: { children: React.ReactNode; bar?: React.ReactNode }) {
  return (
    <Stack alignItems="flex-end" spacing={0.5} sx={{ flexShrink: 0, ml: 2, minWidth: 72 }}>
      <Typography variant="body2" color="text.secondary" sx={{ whiteSpace: "nowrap" }}>
        {children}
      </Typography>
      {bar}
    </Stack>
  );
}

function FolderRow({
  entry,
  atTop,
  of,
  onOpen,
}: {
  entry: StorageFolder;
  atTop: boolean;
  /** The folder it's in holds this many bytes. */
  of: number;
  onOpen: () => void;
}) {
  const { t, i18n } = useTranslation("app");
  const theme = useTheme();
  const unreadable = entry.error_code !== null;
  const share = of > 0 ? entry.bytes / of : 0;
  const percent = new Intl.NumberFormat(i18n.language, { style: "percent", maximumFractionDigits: 0 }).format(share);
  const content = (
    <>
      <ListItemIcon sx={{ minWidth: 36 }}>
        {unreadable ? (
          unreadableIcon
        ) : atTop ? (
          <PersonOutlineIcon color="action" />
        ) : entry.pictures ? (
          <PhotoLibraryIcon sx={{ color: "info.light" }} />
        ) : (
          <FolderIcon sx={{ color: "warning.light" }} />
        )}
      </ListItemIcon>
      <ListItemText
        primary={entry.label ?? entry.name}
        secondary={
          unreadable
            ? [t("adminSettings.storageBrowser.cantReadFolder"), entry.error_code].join(" · ")
            : [
                t("adminSettings.storageBrowser.fileCount", { count: entry.files }),
                ...topGroups(entry.kinds).map(([group, bytes]) =>
                  t("adminSettings.storageBrowser.groupSize", {
                    group: t(`adminSettings.storageBrowser.groups.${group}`),
                    size: formatFileSize(bytes),
                  }),
                ),
              ].join(" · ")
        }
        primaryTypographyProps={{ sx: { wordBreak: "break-all" } }}
        secondaryTypographyProps={unreadable ? warningLine : undefined}
      />
      {!unreadable && (
        <SizeColumn bar={<ShareBar parts={groupParts(entry.kinds, groupStyles(theme))} fill={share} />}>
          {formatFileSize(entry.bytes)} · {percent}
        </SizeColumn>
      )}
    </>
  );
  // With nothing listed below a folder the disk couldn't list, there's nothing to open.
  return unreadable && !entry.files ? (
    <ListItem sx={appearing}>{content}</ListItem>
  ) : (
    <ListItemButton onClick={onOpen} sx={appearing}>
      {content}
    </ListItemButton>
  );
}

function FileRow({
  file,
  inResults = false,
  busy = false,
  onOpen,
  onMenu,
}: {
  file: StorageFile;
  /** A search's: its model and owner say where it is. */
  inResults?: boolean;
  busy?: boolean;
  onOpen?: () => void;
  onMenu?: (anchor: MenuAnchor) => void;
}) {
  const { t } = useTranslation("app");
  const Icon = KIND_ICONS[file.kind];
  const unreadable = file.location === "unreadable";
  const missing = file.location === "missing";
  const origin =
    file.origin === "import" && file.site
      ? t("adminSettings.storageBrowser.origin.import", { site: siteName(file.site) })
      : file.origin === "added"
        ? t("adminSettings.storageBrowser.origin.added")
        : null;
  const line = [
    ...(unreadable ? [t("adminSettings.storageBrowser.cantRead"), file.error_code] : []),
    missing
      ? t("adminSettings.storageBrowser.missingFromStorage")
      : t(`adminSettings.storageBrowser.kind.${file.kind}`),
    origin,
    ...(inResults
      ? [file.print_name, file.owner_name]
      : [t("adminSettings.storageBrowser.ofModel", { name: file.print_name })]),
  ]
    .filter(Boolean)
    .join(" · ");
  const more = t("adminSettings.storageBrowser.more", { name: file.name });
  const content = (
    <>
      <ListItemIcon sx={{ minWidth: 36 }}>
        {unreadable || missing ? unreadableIcon : <Icon color="action" />}
      </ListItemIcon>
      <ListItemText
        primary={file.name}
        secondary={line}
        primaryTypographyProps={{ sx: { wordBreak: "break-all" } }}
        secondaryTypographyProps={unreadable || missing ? warningLine : undefined}
      />
      {file.location === "source" && (
        <Chip
          size="small"
          label={t("adminSettings.storageBrowser.location.source")}
          title={t("adminSettings.storageBrowser.locationHint.source")}
          sx={{ ml: 1, flexShrink: 0 }}
        />
      )}
      <SizeColumn>{formatFileSize(file.size)}</SizeColumn>
    </>
  );
  return (
    <ListItem
      disablePadding
      sx={appearing}
      onContextMenu={
        onMenu
          ? (event) => {
              event.preventDefault();
              onMenu({ top: event.clientY, left: event.clientX });
            }
          : undefined
      }
      secondaryAction={
        busy ? (
          <CircularProgress size={18} aria-label={t("adminSettings.storageBrowser.working")} />
        ) : onMenu ? (
          <Tooltip title={more}>
            <IconButton edge="end" aria-label={more} onClick={(event) => onMenu({ element: event.currentTarget })}>
              <MoreVertIcon />
            </IconButton>
          </Tooltip>
        ) : undefined
      }
    >
      {onOpen ? (
        <ListItemButton onClick={onOpen} sx={{ pr: onMenu ? 7 : 2 }}>
          {content}
        </ListItemButton>
      ) : (
        <Box sx={{ display: "flex", alignItems: "center", width: 1, px: 2, py: 0.75, pr: onMenu ? 7 : 2 }}>
          {content}
        </Box>
      )}
    </ListItem>
  );
}
