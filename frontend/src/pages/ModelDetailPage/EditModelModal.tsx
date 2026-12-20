import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import CircularProgress from "@mui/material/CircularProgress";
import FormControl from "@mui/material/FormControl";
import InputLabel from "@mui/material/InputLabel";
import MenuItem from "@mui/material/MenuItem";
import Select from "@mui/material/Select";
import Stack from "@mui/material/Stack";
import TextField from "@mui/material/TextField";
import Typography from "@mui/material/Typography";
import ArticleOutlinedIcon from "@mui/icons-material/ArticleOutlined";
import FolderCopyOutlinedIcon from "@mui/icons-material/FolderCopyOutlined";
import PhotoLibraryOutlinedIcon from "@mui/icons-material/PhotoLibraryOutlined";
import RestartAltIcon from "@mui/icons-material/RestartAlt";
import { type LicenseFamily, type LicenseOption, type Print, printsApi } from "../../api/prints";
import { printProviderInfo } from "../../constants/importProviders";
import LicenseMarks from "../../components/license/LicenseMarks";
import { categoriesApi, type Category } from "../../api/categories";
import type { AuthUser } from "../../api/auth";
import { UnauthorizedError } from "../../api/client";
import { useConfirm } from "../../components/ConfirmProvider";
import SectionedDialog, { type DialogSection } from "../../components/SectionedDialog";
import { useToast, useToastHost } from "../../components/ToastProvider";
import TagInput from "../../components/TagInput";
import DescriptionEditor from "./DescriptionEditor";
import EditModelFiles from "./editModel/EditModelFiles";
import EditModelPictures from "./editModel/EditModelPictures";
import { saveInTurn } from "./editModel/saveInTurn";
import { supportingItems } from "../../components/supportingFiles/supportingItems";
import { translateCategoryDisplay } from "../../utils/translateCategoryDisplay";
import { buildCategoryTree, flattenCategoryTree } from "../../utils/categoryTree";

const LICENSE_GROUPS: LicenseFamily[] = ["cc", "open", "reserved"];

export type EditSection = "details" | "files" | "pictures";
type Section = EditSection;

type Props = {
  print: Print;
  onClose: () => void;
  onUnauthorized?: () => void;
  onUpdated: (print: Print) => void;
  /** Shown as the author of a direct upload, which has none. Label only. */
  viewer?: AuthUser | null;
  /** The section it opens at; the details by default. */
  initialSection?: Section;
};

/** A section's note that what's changed in it is saved as it's made, unlike the details. */
function SavesAsYouGo() {
  const { t } = useTranslation("models");
  return (
    <Typography
      variant="caption"
      sx={{
        display: "inline-flex",
        alignItems: "center",
        gap: 0.5,
        mb: 1.5,
        px: 1,
        py: 0.25,
        borderRadius: 999,
        color: "primary.main",
        bgcolor: "action.hover",
        fontWeight: 600,
        "&::before": { content: '""', width: 6, height: 6, borderRadius: "50%", bgcolor: "primary.main" },
      }}
    >
      {t("models:edit.savesAsYouGo")}
    </Typography>
  );
}

/** Edit model, by section: the details wait for Update and Cancel drops them; files and pictures are saved as they're
 *  changed. */
export default function EditModelModal({ print, onClose, onUnauthorized, onUpdated, viewer, initialSection }: Props) {
  const { t, i18n } = useTranslation(["models", "common"]);
  const confirmDialog = useConfirm();
  const showToast = useToast();
  const toastHost = useToastHost(true);
  const [section, setSection] = useState<Section>(initialSection ?? "details");

  const [title, setTitle] = useState(print.title || print.name);
  const [categoryId, setCategoryId] = useState<string | null>(print.category_id ?? null);
  const [notes, setNotes] = useState(print.notes ?? "");
  const [tags, setTags] = useState<string[]>(print.tags);
  const hasImportedAuthor = Boolean(print.author || print.creator || print.source_provider);
  const showViewerAsAuthor = !hasImportedAuthor && Boolean(viewer);
  const [authorResetPending, setAuthorResetPending] = useState(false);
  const [categories, setCategories] = useState<Category[] | null>(null);
  // "source": what its source lists; "": none, for a model with no source; otherwise a licence id the owner picks.
  const initialLicense =
    print.license?.source === "user" ? (print.license.id ?? "") : print.source_provider ? "source" : "";
  const [license, setLicense] = useState(initialLicense);
  const [licenses, setLicenses] = useState<LicenseOption[] | null>(null);
  const [dirty, setDirty] = useState(false);
  // Pictures on their way keep it open: closed, one that failed would be lost without a word.
  const [uploading, setUploading] = useState(false);
  const uploadingNow = useRef(false);
  const onUploadingChange = useCallback((now: boolean) => {
    uploadingNow.current = now;
    setUploading(now);
  }, []);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    categoriesApi
      .list()
      .then(setCategories)
      .catch(() => setCategories([]));
    printsApi
      .listLicenses()
      .then(setLicenses)
      .catch(() => setLicenses([]));
  }, []);

  // Each edit counted, so a save that kept the dialog open clears only what it sent.
  const edits = useRef(0);
  const markDirty = () => {
    edits.current += 1;
    setDirty(true);
  };

  // Each kind is ordered on its own, as in its box on the models page; categories come first.
  const [flatCategories, flatFolders] = useMemo(
    () =>
      (["category", "folder"] as const).map((kind) =>
        flattenCategoryTree(buildCategoryTree((categories ?? []).filter((c) => c.kind === kind))),
      ),
    [categories],
  );
  const categoryName = (c: Category) => translateCategoryDisplay(c, i18n).name;
  // The pickable licences under a heading for each kind.
  const licenseMenu = useMemo(() => {
    const entries: ({ kind: "group"; family: LicenseFamily } | { kind: "option"; option: LicenseOption })[] = [];
    for (const family of LICENSE_GROUPS) {
      const group = (licenses ?? []).filter((option) => option.family === family);
      if (!group.length) continue;
      entries.push({ kind: "group", family });
      for (const option of group) entries.push({ kind: "option", option });
    }
    return entries;
  }, [licenses]);

  const requestClose = async () => {
    if (saving || uploadingNow.current) return;
    if (dirty) {
      const confirmed = await confirmDialog({
        message: t("models:edit.confirmDiscard"),
        confirmLabel: t("models:edit.discardConfirmLabel"),
        destructive: true,
      });
      if (!confirmed) return;
    }
    onClose();
  };

  const handleUpdate = async () => {
    setSaving(true);
    setError(null);
    const sent = edits.current;
    try {
      const { latest, error: failure } = await saveInTurn([
        () =>
          printsApi.updateMeta(print.id, {
            title,
            notes,
            ...(license !== initialLicense ? { license: license || null } : {}),
          }),
        () => printsApi.updateCategory(print.id, categoryId),
        () => printsApi.setTags(print.id, tags),
        ...(authorResetPending ? [() => printsApi.resetAuthor(print.id)] : []),
      ]);
      // What saved is shown though a later step failed, so discarding the rest doesn't leave the page behind.
      if (latest) onUpdated(latest);
      if (failure) throw failure;
      showToast({ message: t("models:edit.updateSuccess") });
      if (!uploadingNow.current) onClose();
      else if (edits.current === sent) {
        // Kept open for the pictures: the details are saved, so nothing waits for Update or asks to be discarded.
        setDirty(false);
        setAuthorResetPending(false);
      }
    } catch (err) {
      if (err instanceof UnauthorizedError) {
        onUnauthorized?.();
        return;
      }
      setError(err instanceof Error && err.message ? err.message : t("models:edit.updateFailed"));
      setSection("details");
    } finally {
      setSaving(false);
    }
  };

  const fileCount = print.plates.length + supportingItems(print).length;
  const sections: DialogSection<Section>[] = [
    { id: "details", label: t("models:edit.detailsSection"), icon: <ArticleOutlinedIcon fontSize="small" /> },
    {
      id: "files",
      label: t("models:edit.filesSection"),
      icon: <FolderCopyOutlinedIcon fontSize="small" />,
      count: fileCount,
    },
    {
      id: "pictures",
      label: t("models:edit.picturesSection"),
      icon: <PhotoLibraryOutlinedIcon fontSize="small" />,
      count: print.preview_images.length,
    },
  ];

  return (
    <SectionedDialog
      open
      onClose={requestClose}
      title={t("models:edit.title")}
      sections={sections}
      section={section}
      onSectionChange={setSection}
      size="large"
      navLabel={t("models:edit.title")}
      paperRef={toastHost}
      footer={
        <>
          {uploading ? (
            <Typography variant="caption" color="text.secondary" sx={{ mr: "auto" }}>
              {t("models:edit.picturesUploading")}
            </Typography>
          ) : (
            dirty &&
            section !== "details" && (
              <Typography variant="caption" color="text.secondary" sx={{ mr: "auto" }}>
                {t("models:edit.detailsWaiting")}
              </Typography>
            )
          )}
          <Button onClick={requestClose} disabled={saving || uploading}>
            {dirty ? t("common:cancel") : t("models:edit.done")}
          </Button>
          <Button
            variant="contained"
            disableElevation
            onClick={handleUpdate}
            disabled={saving || !dirty}
            startIcon={saving ? <CircularProgress size={14} color="inherit" /> : undefined}
          >
            {t("models:edit.update")}
          </Button>
        </>
      }
    >
      {section === "details" && (
        <Stack spacing={3} sx={{ pt: 0.5 }}>
          {error && <Alert severity="error">{error}</Alert>}
          <TextField
            label={t("models:edit.titleLabel")}
            value={title}
            onChange={(e) => {
              setTitle(e.target.value);
              markDirty();
            }}
            disabled={saving}
            fullWidth
            // oxlint-disable-next-line jsx-a11y/no-autofocus
            autoFocus
          />

          <FormControl fullWidth disabled={saving || !categories}>
            <InputLabel id="edit-model-category-label">{t("models:edit.categoryOrFolder")}</InputLabel>
            <Select
              labelId="edit-model-category-label"
              label={t("models:edit.categoryOrFolder")}
              value={categoryId ?? ""}
              onChange={(e) => {
                setCategoryId(e.target.value || null);
                markDirty();
              }}
            >
              <MenuItem value="">{t("models:edit.noCategory")}</MenuItem>
              {flatCategories.map(({ category, depth }) =>
                depth === 0 ? (
                  // Top-level categories are headings. A disabled MenuItem, not ListSubheader: MUI's Select
                  // still handles clicks on the latter and gets stuck open.
                  <MenuItem key={category.id} disabled divider sx={{ fontWeight: 700, opacity: "1 !important" }}>
                    {categoryName(category)}
                  </MenuItem>
                ) : (
                  <MenuItem key={category.id} value={category.id} sx={{ pl: 1 + depth * 2 }}>
                    {categoryName(category)}
                  </MenuItem>
                ),
              )}
              {flatFolders.length > 0 && (
                <MenuItem disabled divider sx={{ fontWeight: 700, opacity: "1 !important" }}>
                  {t("models:folders.title")}
                </MenuItem>
              )}
              {/* Unlike a top-level category, a top-level folder holds models itself (uploads land there). */}
              {flatFolders.map(({ category, depth }) => (
                <MenuItem key={category.id} value={category.id} sx={{ pl: 2 + depth * 2 }}>
                  {categoryName(category) || t("models:categories.untitled")}
                </MenuItem>
              ))}
            </Select>
          </FormControl>

          <FormControl fullWidth disabled={saving || !licenses}>
            <InputLabel id="edit-model-license-label">{t("models:license.title")}</InputLabel>
            <Select
              labelId="edit-model-license-label"
              label={t("models:license.title")}
              value={licenses ? license : ""}
              onChange={(e) => {
                setLicense(e.target.value);
                markDirty();
              }}
            >
              {print.source_provider ? (
                <MenuItem value="source">
                  {t("models:license.fromSource", { site: printProviderInfo(print.source_provider).label })}
                  {print.license?.source === "provider" && (
                    <Typography component="span" variant="body2" color="text.secondary" sx={{ ml: 1 }}>
                      {print.license.short}
                    </Typography>
                  )}
                </MenuItem>
              ) : (
                <MenuItem value="">{t("models:license.none")}</MenuItem>
              )}
              {licenseMenu.map((entry) =>
                entry.kind === "group" ? (
                  // A disabled MenuItem rather than ListSubheader, as for the categories above.
                  <MenuItem
                    key={`group-${entry.family}`}
                    disabled
                    divider
                    sx={{ fontWeight: 700, opacity: "1 !important" }}
                  >
                    {t(`models:license.groups.${entry.family}`)}
                  </MenuItem>
                ) : (
                  <MenuItem key={entry.option.id} value={entry.option.id} sx={{ pl: 3, gap: 1 }}>
                    <LicenseMarks marks={entry.option.marks} family={entry.option.family} size={14} />
                    {entry.option.short}
                  </MenuItem>
                ),
              )}
            </Select>
          </FormControl>

          <Box>
            <Typography variant="caption" color="text.secondary" sx={{ display: "block", mb: 0.5 }}>
              {t("models:detail.author")}
            </Typography>
            <Stack direction="row" alignItems="center" justifyContent="space-between">
              <Typography variant="body2">
                {authorResetPending
                  ? t("models:edit.authorWillBeYou")
                  : print.author?.name ||
                    print.author?.handle ||
                    print.creator ||
                    (showViewerAsAuthor ? viewer!.display_name : null) ||
                    t("models:card.unknownAuthor")}
              </Typography>
              {hasImportedAuthor &&
                (authorResetPending ? (
                  <Button size="small" disabled={saving} onClick={() => setAuthorResetPending(false)}>
                    {t("models:edit.undoResetAuthor")}
                  </Button>
                ) : (
                  <Button
                    size="small"
                    disabled={saving}
                    startIcon={<RestartAltIcon fontSize="small" />}
                    onClick={() => {
                      setAuthorResetPending(true);
                      markDirty();
                    }}
                  >
                    {t("models:edit.resetAuthor")}
                  </Button>
                ))}
            </Stack>
          </Box>

          <DescriptionEditor
            value={notes}
            onChange={(next) => {
              setNotes(next);
              markDirty();
            }}
            disabled={saving}
          />

          <Box>
            <Typography variant="body2" color="text.secondary" sx={{ mb: 0.5 }}>
              {t("models:detail.tags")}
            </Typography>
            <TagInput
              value={tags}
              onChange={(v) => {
                setTags(v);
                markDirty();
              }}
            />
          </Box>
        </Stack>
      )}
      {section === "files" && (
        <>
          <SavesAsYouGo />
          <EditModelFiles print={print} onUpdated={onUpdated} onUnauthorized={onUnauthorized} />
        </>
      )}
      {section === "pictures" && <SavesAsYouGo />}
      {/* Kept while another section shows, so a picture on its way, or one to try again, stays with it. */}
      <Box sx={{ display: section === "pictures" ? "block" : "none" }}>
        <EditModelPictures
          print={print}
          onUpdated={onUpdated}
          onUnauthorized={onUnauthorized}
          title={title}
          onUploadingChange={onUploadingChange}
        />
      </Box>
    </SectionedDialog>
  );
}
