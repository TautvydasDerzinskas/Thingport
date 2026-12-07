import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate, useParams } from "react-router-dom";
import Box from "@mui/material/Box";
import Divider from "@mui/material/Divider";
import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";
import Avatar from "@mui/material/Avatar";
import Button from "@mui/material/Button";
import Chip from "@mui/material/Chip";
import IconButton from "@mui/material/IconButton";
import Tooltip from "@mui/material/Tooltip";
import { alpha } from "@mui/material/styles";
import ModelFiltersButton from "../../components/ModelFilters/ModelFiltersButton";
import FiltersEmptyNote from "../../components/ModelFilters/FiltersEmptyNote";
import { useLibrarySources, useModelFilters } from "../../hooks/useModelFilters";
import CheckCircleIcon from "@mui/icons-material/CheckCircle";
import PersonIcon from "@mui/icons-material/Person";
import EditOutlinedIcon from "@mui/icons-material/EditOutlined";
import PhotoCameraOutlinedIcon from "@mui/icons-material/PhotoCameraOutlined";
import { UnauthorizedError } from "../../api/client";
import { AuthorNotFoundError, authorsApi, type Author } from "../../api/authors";
import { type Print, printsApi } from "../../api/prints";
import { type PreviewMode } from "../../api/settings";
import type { AuthUser } from "../../api/auth";
import { type ResolvedTheme } from "../../constants/settingsOptions";
import { usePageHeader } from "../../components/Layout/PageHeaderContext";
import { useInfiniteScroll } from "../../hooks/useInfiniteScroll";
import { useRememberedList } from "../../hooks/useRememberedList";
import { useConfirm } from "../../components/ConfirmProvider";
import { useToast } from "../../components/ToastProvider";
import { importProviderInfo, printProviderInfo, providerChipSx } from "../../constants/importProviders";
import { authorProfileUrl, otherAuthorLinks } from "../../utils/authorLinks";
import { SELF_AUTHOR_ID } from "../../constants/selfAuthor";
import ModelCard from "../ModelsPage/ModelCard";
import { CardSkeletons } from "../../components/media/CardSkeleton";
import { cardGridSx } from "../../components/media/cardGrid";
import ModelSelectionToolbar from "../../components/modelSelection/ModelSelectionToolbar";
import { replacePrints, useModelSelection } from "../../hooks/useModelSelection";
import { useFinishedVersion } from "../../components/importQueue/ImportQueueContext";
import { keepLoaded, useBackgroundReload } from "../../hooks/useBackgroundReload";
import { profileApi } from "../../api/profile";
import ProfileLayout, { ProfileLayoutSkeleton } from "../../components/profile/ProfileLayout";
import { useSocialStatus } from "../../hooks/useSocialStatus";
import MyAchievements from "../../components/achievements/MyAchievements";
import { usePrintSort } from "../../hooks/usePrintSort";
import SortTabs from "../ModelsPage/SortTabs";
import EditProfileDialog from "./EditProfileDialog";
import EditAuthorDialog from "./EditAuthorDialog";
import { withAuthor } from "./authorPatch";
import HandleChip from "../../components/profile/HandleChip";
import ModelsVisibilityToggle from "./ModelsVisibilityToggle";
import AvatarDialog from "../../components/profile/AvatarDialog";
import EditableAvatar from "../../components/profile/EditableAvatar";
import AuthorActionsMenu from "./AuthorActionsMenu";
import { claimKnown, claimSeenRow, latestAuthor, newestEmbedded, withNewerEmbedded } from "./latestAuthor";
import { keptLicenseRetries, recordLicenseOutcome, subscribeLicenseRetries } from "./licenseRetry";

const PAGE_SIZE = 24;
// What the page shows beside the grid, put back with it on the way back.
type AuthorAlongside = { author: Author | null; myLinks: Author[] };

type Props = {
  theme: ResolvedTheme;
  previewMode: PreviewMode;
  onUnauthorized?: () => void;
  /** The signed-in user: their own page on /authors/self, and whether they may edit an author. */
  viewer?: AuthUser | null;
  onUserUpdated?: (user: AuthUser) => void;
};

/** An author's page: profile column beside a grid of their imported models. Doubles as the
 *  viewer's own "My models" page when `authorId === SELF_AUTHOR_ID`. */
export default function AuthorPage({ theme, previewMode, onUnauthorized, viewer, onUserUpdated }: Props) {
  const { authorId } = useParams<{ authorId: string }>();
  const navigate = useNavigate();
  const { t } = useTranslation(["models", "common"]);
  const confirmDialog = useConfirm();
  const showToast = useToast();
  const isSelf = authorId === SELF_AUTHOR_ID;
  const filters = useModelFilters();
  const { generative, hiddenProviders, licenseAllows, licensed, printed } = filters;
  const sources = useLibrarySources(null);
  const finishedVersion = useFinishedVersion();
  const isBackgroundReload = useBackgroundReload(finishedVersion);
  // A page on its way when the list reloads belongs to the old list, and is dropped.
  const listRun = useRef(0);
  // Counts reads of the author started. Which copy shows is settled by its own version (latestAuthor), in whatever order
  // they come; this only says whose failure speaks for the page: the latest one started, as a later one may yet come.
  const authorReads = useRef(0);
  // The read that found the author gone: reads sent before it captured them as they were.
  const goneAtRead = useRef(0);
  // Set as a save's or claim's answer goes on screen, to the reads started by then: a read started after it confirms
  // what's shown, or fails and offers a Retry, as someone else may have changed the author since. Null once confirmed.
  const unconfirmedSince = useRef<number | null>(null);
  // Which copy's claim state is shown: a read's number, or for a claim's answer, the reads started by then and a half,
  // as it's later than all of them. A claim doesn't change the author's version, so it's ordered by this.
  const linkageSeen = useRef(0);
  // The author on screen, for a save that comes back after the page has moved on to another.
  const shownAuthorId = useRef(authorId);
  // False once the page is gone, as when a renewed session puts up a new one: its reads' failures are no longer its.
  const mounted = useRef(true);
  // The reads started before the page came to its author this time. One of those that comes back now is dropped: the
  // copy on screen may be another author's then, with nothing from this visit to weigh it against.
  const readsBeforeVisit = useRef(0);
  // The newest copy of the page's author the model lists carried: one that came before the author's own read is laid
  // over that read's copy when it comes, as the read may have been answered before the write the list's copy has.
  const embeddedAuthor = useRef<Author | null>(null);
  const { items, setItems, hasMore, setHasMore, loading, setLoading, returning, restored } = useRememberedList<
    Print,
    AuthorAlongside
  >({ loadingAtFirst: true, alongside: (): AuthorAlongside => ({ author, myLinks }) });
  const [retainedAuthor, setAuthor] = useState<Author | null>(restored?.author ?? null);
  const author = retainedAuthor?.id === authorId ? retainedAuthor : null;
  // Its read failed: "not found" shows, unless an author is already on screen.
  const [failedAuthorId, setFailedAuthorId] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [offset, setOffset] = useState(items.length);
  const selection = useModelSelection(items);
  // The cards show the author the page does, whichever answer came last: a list read before a save carries the old.
  const shownItems = useMemo(() => (author ? withAuthor(items, author) : items), [items, author]);
  // Authors the viewer has claimed: self-mode provider chips, and whether "It's me!" shows.
  const [myLinks, setMyLinks] = useState<Author[]>(restored?.myLinks ?? []);
  // "It's me!" waits for them: an author of a provider the viewer already claimed one of can't be claimed. Which
  // author's visit read them: one read for another author may have come before a claim made there was saved.
  const [myLinksReadFor, setMyLinksReadFor] = useState(restored ? authorId : undefined);
  // When the author's row the page last read from their own endpoints (a read, a save, a claim) was made: whether
  // they're claimed is known for that row only.
  const [claimReadRow, setClaimReadRow] = useState<string>();
  const [linking, setLinking] = useState(false);
  const [editing, setEditing] = useState(false);
  // Which opening of the editor is up, if any: a save closes the one that sent it, not one opened since.
  const [editingAuthor, setEditingAuthor] = useState<number | null>(null);
  const authorEditors = useRef(0);
  // The authors whose LICENSE.txt a save left to rewrite: the editor, opened again, offers their Retry until one goes
  // through. Kept for the session with the copy of the author each outcome came with, so an older save's answer can't
  // clear a newer one, and shared by every opening of the page.
  const licenseRetries = useSyncExternalStore(subscribeLicenseRetries, keptLicenseRetries);
  const [changingAvatar, setChangingAvatar] = useState(false);
  const [changingVisibility, setChangingVisibility] = useState(false);
  // Whether their models can be public at all: there's no Explore to show them on while social features are off.
  const social = useSocialStatus();
  const socialOn = social?.enabled === true;
  // Handles mean something once this instance connects with others.
  const handleHost = social?.federation ? social.instance_host : null;
  const { sortMode, direction, setSortMode, setDirection } = usePrintSort({ replace: true });
  const displayName = isSelf
    ? viewer?.display_name || t("models:card.unknownAuthor")
    : author?.name || author?.handle || t("models:card.unknownAuthor");
  const isAdmin = viewer?.role === "ADMIN";

  usePageHeader({
    title: isSelf
      ? t("models:author.myModelsPageTitle")
      : author
        ? t("models:author.pageTitleWithName", { name: displayName })
        : undefined,
    subtitle: !isSelf && author ? t("models:author.subtitle") : undefined,
    actions:
      !isSelf && author && isAdmin ? (
        <AuthorActionsMenu onEdit={() => setEditingAuthor(++authorEditors.current)} />
      ) : undefined,
  });

  const handleError = (err: unknown, message?: string) => {
    if (err instanceof UnauthorizedError) {
      onUnauthorized?.();
      return true;
    }
    console.error(err);
    if (message) showToast({ message, severity: "error" });
    return false;
  };

  const offerRefreshRetry = (id: string) =>
    showToast({
      message: t("models:author.refreshFailed"),
      severity: "error",
      action: { label: t("common:retry"), onClick: () => refreshAuthor(id) },
      autoHideMs: 10000,
    });

  // A copy of the author, from a read, a save or a claim: shown if it's the page's author and no older than what is.
  // Whether they're claimed is taken from it only if no copy that saw that later is shown: `order` says when it did.
  // A save's answer passes null: it can't say whether a claim made while it was on its way came before it.
  const showAuthor = (incoming: Author, order: number | null) => {
    if (incoming.id !== shownAuthorId.current) return;
    const linkageNewer = order !== null && order >= linkageSeen.current;
    setClaimReadRow((row) => claimSeenRow(row, incoming, linkageNewer));
    if (linkageNewer) linkageSeen.current = order;
    // Whether they're claimed stays the read's: a model's copy never says.
    // The model lists' copy is one kept from before: laid over only if it says it was written later.
    setAuthor((current) =>
      withNewerEmbedded(latestAuthor(current, incoming, linkageNewer), [{ author: embeddedAuthor.current }], false),
    );
  };

  const authorReadDone = (read: number, fresh: Author) => {
    // Not a read sent before one that found them gone: a later one shows them made again.
    if (read <= readsBeforeVisit.current || read < goneAtRead.current || fresh.id !== shownAuthorId.current) return;
    showAuthor(fresh, read);
    if (unconfirmedSince.current !== null && read > unconfirmedSince.current) unconfirmedSince.current = null;
  };

  // Whether the failure is the page's: not when a later read is on its way, or the page has left the author or gone.
  // Asked before a 401 is passed on: one from a page a renewed session replaced would ask to renew it again.
  const authorReadFailed = (read: number, id: string, err: unknown) => {
    if (!mounted.current || read !== authorReads.current || id !== shownAuthorId.current) return false;
    // Gone, as when their last model was deleted: the page says so, and an editor open on them closes. Any other
    // failure keeps what's shown, and the editor's draft.
    if (err instanceof AuthorNotFoundError) {
      goneAtRead.current = read;
      setAuthor(null);
      setEditingAuthor(null);
      setFailedAuthorId(id);
      return true;
    }
    if (handleError(err)) return false;
    if (unconfirmedSince.current !== null && read > unconfirmedSince.current) offerRefreshRetry(id);
    return true;
  };

  // After a save or claim: its answer is shown, and the server's copy, read after it, is what stays. Not for an author
  // the page has left.
  const refreshAuthor = (id: string) => {
    if (id !== shownAuthorId.current) return;
    unconfirmedSince.current = authorReads.current;
    const read = ++authorReads.current;
    authorsApi.get(id).then(
      (fresh) => authorReadDone(read, fresh),
      (err: unknown) => {
        authorReadFailed(read, id, err);
      },
    );
  };

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    shownAuthorId.current = authorId;
    // Before the list's effect below starts this visit's read.
    readsBeforeVisit.current = authorReads.current;
    unconfirmedSince.current = null;
    setClaimReadRow(undefined);
    // Its draft and Save are the author it was opened for.
    setEditingAuthor(null);
  }, [authorId]);

  useEffect(() => {
    if (!authorId) return;
    let cancelled = false;
    listRun.current += 1;
    setLoadingMore(false);
    // Back to this list puts it back as it was left, then checks it quietly, like a reload nobody asked for.
    const kept = returning();
    if (kept !== null) setOffset(kept);
    const background = isBackgroundReload() || kept !== null;
    const limit = background ? keepLoaded(PAGE_SIZE, kept ?? offset) : PAGE_SIZE;
    if (!background) {
      setLoading(true);
      setFailedAuthorId(null);
    }
    // The author, their models and the viewer's claimed authors are read side by side, and each goes on screen as it
    // comes: a list that fails doesn't take the author, or an editor open on them, with it.
    if (!isSelf) {
      const read = ++authorReads.current;
      authorsApi.get(authorId).then(
        (fresh) => authorReadDone(read, fresh),
        (err: unknown) => {
          if (authorReadFailed(read, authorId, err)) setFailedAuthorId(authorId);
        },
      );
    }
    printsApi
      .list({
        author_id: isSelf ? SELF_AUTHOR_ID : authorId,
        generative: generative || undefined,
        hide_providers: hiddenProviders,
        license_allows: licenseAllows,
        licensed: licensed || undefined,
        printed,
        order_by: sortMode,
        order_direction: direction,
        limit,
        offset: 0,
      })
      .then((result) => {
        if (cancelled) return;
        if (!isSelf) embeddedAuthor.current = newestEmbedded(embeddedAuthor.current, authorId, result.items);
        setAuthor((current) => withNewerEmbedded(current, result.items));
        setItems(result.items);
        setOffset(result.items.length);
        setHasMore(result.hasMore);
      })
      .catch((err: unknown) => {
        if (cancelled || handleError(err) || background) return;
        // The list asked for isn't the one shown before it.
        setItems([]);
        setHasMore(false);
        showToast({ message: t("models:errors.loadFailed"), severity: "error" });
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    authorsApi
      .myLinks()
      .then((linked) => {
        if (cancelled) return;
        setMyLinks(linked);
        setMyLinksReadFor(authorId);
      })
      .catch((err: unknown) => {
        if (!cancelled) handleError(err);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    authorId,
    isSelf,
    generative,
    hiddenProviders,
    licenseAllows,
    licensed,
    printed,
    sortMode,
    direction,
    finishedVersion,
  ]);

  const loadMore = async () => {
    if (loading || loadingMore || !hasMore || !authorId) return;
    const run = listRun.current;
    setLoadingMore(true);
    try {
      const result = await printsApi.list({
        author_id: isSelf ? SELF_AUTHOR_ID : authorId,
        generative: generative || undefined,
        hide_providers: hiddenProviders,
        license_allows: licenseAllows,
        licensed: licensed || undefined,
        printed,
        order_by: sortMode,
        order_direction: direction,
        limit: PAGE_SIZE,
        offset,
      });
      if (run !== listRun.current) return;
      if (!isSelf) embeddedAuthor.current = newestEmbedded(embeddedAuthor.current, authorId, result.items);
      setAuthor((current) => withNewerEmbedded(current, result.items));
      setItems((prev) => [...prev, ...result.items]);
      setOffset(offset + result.items.length);
      setHasMore(result.hasMore);
    } catch (err) {
      if (run === listRun.current) handleError(err, t("models:errors.loadFailed"));
    } finally {
      if (run === listRun.current) setLoadingMore(false);
    }
  };

  const loadMoreSentinelRef = useInfiniteScroll(loadMore, hasMore, loading || loadingMore);

  // A model's answer (a favourite, an edit) carries its author as the server holds them: a later copy than the page's
  // is taken, as a list's is, rather than hidden under the page's on the cards.
  const takeItems = (updated: Print[]) => {
    // Sent for an author the page has since left: the copy kept for the one it shows now stays.
    if (authorId !== shownAuthorId.current) return;
    if (!isSelf && authorId) embeddedAuthor.current = newestEmbedded(embeddedAuthor.current, authorId, updated);
    setAuthor((current) => withNewerEmbedded(current, updated));
  };
  const replaceItem = (updated: Print) => {
    takeItems([updated]);
    setItems((prev) => prev.map((i) => (i.id === updated.id ? updated : i)));
  };

  const linkedToMe = Boolean(author && myLinks.some((a) => a.id === author.id));
  const viewerHasProviderLinked = Boolean(author && myLinks.some((a) => a.provider === author.provider));
  // A model's copy brought their row made again (deleted, then imported anew): whether it's claimed is read before
  // "It's me!" shows.
  const claimUnknown = !isSelf && Boolean(author) && !claimKnown(author!, claimReadRow);
  // Again for each row: one made again while the read of the one before was on its way is read too.
  useEffect(() => {
    if (claimUnknown && author) refreshAuthor(author.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [claimUnknown, author?.created_at]);
  const canClaim =
    !isSelf &&
    myLinksReadFor === authorId &&
    Boolean(author) &&
    !author!.is_linked &&
    !claimUnknown &&
    !viewerHasProviderLinked;

  const handleClaim = async () => {
    if (!author) return;
    const confirmed = await confirmDialog({
      title: t("models:author.linkConfirmTitle"),
      message: t("models:author.linkConfirmMessage", { name: displayName }),
      confirmLabel: t("models:author.linkConfirmLabel"),
    });
    if (!confirmed) return;
    setLinking(true);
    try {
      const result = await authorsApi.link(author.id);
      showAuthor(result.author, authorReads.current + 0.5);
      refreshAuthor(result.author.id);
      setMyLinks((prev) => [...prev, result.author]);
      onUserUpdated?.(result.user);
      showToast({ message: t("models:author.linkSuccess", { name: displayName }) });
    } catch (err) {
      if (err instanceof UnauthorizedError) {
        onUnauthorized?.();
        return;
      }
      showToast({ message: err instanceof Error ? err.message : t("models:author.linkFailed"), severity: "error" });
    } finally {
      setLinking(false);
    }
  };

  // Going public asks first: everyone on the instance can then download and copy them. Going private doesn't need to.
  const toggleModelsPublic = async () => {
    if (!viewer) return;
    const next = !viewer.models_public;
    if (next) {
      const confirmed = await confirmDialog({
        title: t("models:author.visibility.confirmTitle"),
        message: t("models:author.visibility.confirmMessage"),
        confirmLabel: t("models:author.visibility.confirmLabel"),
      });
      if (!confirmed) return;
    }
    setChangingVisibility(true);
    try {
      onUserUpdated?.(await profileApi.update({ models_public: next }));
      showToast({ message: t(next ? "models:author.visibility.nowPublic" : "models:author.visibility.nowPrivate") });
    } catch (err) {
      handleError(err, err instanceof Error ? err.message : t("models:author.editProfile.saveFailed"));
    } finally {
      setChangingVisibility(false);
    }
  };

  if (!isSelf && !author && failedAuthorId !== authorId) {
    return <ProfileLayoutSkeleton />;
  }

  if (!isSelf && !author) {
    return (
      <Stack alignItems="center" spacing={1} sx={{ py: 8, color: "text.secondary" }}>
        <Typography variant="body2">{t("models:author.notFound")}</Typography>
      </Stack>
    );
  }

  const providerInfo = isSelf ? null : importProviderInfo(author?.provider);
  const profileUrl = isSelf || !author ? null : authorProfileUrl(author);
  const otherLinks = author ? otherAuthorLinks(author.links, profileUrl) : undefined;
  const bioText = isSelf ? viewer?.bio || null : author?.bio || author?.bio_translated;
  const avatarUrl = isSelf ? viewer?.avatar_url : (author?.avatar_url ?? undefined);

  const chips = isSelf
    ? myLinks.length > 0 && (
        <Stack direction="row" flexWrap="wrap" useFlexGap spacing={1} sx={{ mt: 1.5 }}>
          {myLinks.map((linked) => {
            const info = printProviderInfo(linked.provider);
            return (
              <Chip
                key={linked.id}
                label={info.label}
                size="small"
                clickable
                onClick={() => navigate(`/authors/${linked.id}`)}
                sx={{ ...providerChipSx(info), fontWeight: 600 }}
              />
            );
          })}
        </Stack>
      )
    : (providerInfo || linkedToMe || canClaim) && (
        <Stack direction="row" flexWrap="wrap" alignItems="center" spacing={1} sx={{ mt: 1.5 }}>
          {providerInfo && profileUrl && (
            <Box
              component="a"
              href={profileUrl}
              target="_blank"
              rel="noopener noreferrer"
              title={t("models:author.viewOnProvider", { provider: providerInfo.label })}
              sx={{
                display: "inline-block",
                px: 1.25,
                py: 0.5,
                borderRadius: 1,
                fontSize: 12,
                fontWeight: 600,
                lineHeight: 1.6,
                textDecoration: "none",
                ...providerChipSx(providerInfo),
              }}
            >
              {providerInfo.label}
            </Box>
          )}
          {linkedToMe && (
            <Stack direction="row" alignItems="center" spacing={0.5} sx={{ color: "success.main" }}>
              <CheckCircleIcon sx={{ fontSize: 16 }} />
              <Typography variant="caption" fontWeight={600} color="inherit">
                {t("models:author.linkedBadge")}
              </Typography>
            </Stack>
          )}
          {canClaim && (
            <Button size="small" variant="outlined" disabled={linking} onClick={handleClaim}>
              {t("models:author.itsMe")}
            </Button>
          )}
        </Stack>
      );

  return (
    <>
      <ProfileLayout
        cover={isSelf ? viewer : { background_url: author?.background_url }}
        coverAction={
          isSelf &&
          viewer && (
            <Tooltip title={t("models:author.editProfile.changeCover")}>
              <IconButton
                aria-label={t("models:author.editProfile.changeCover")}
                onClick={() => setEditing(true)}
                sx={(muiTheme) => ({
                  position: "absolute",
                  top: 12,
                  right: 12,
                  bgcolor: alpha(muiTheme.palette.common.black, 0.45),
                  color: muiTheme.palette.common.white,
                  "&:hover": { bgcolor: alpha(muiTheme.palette.common.black, 0.65) },
                })}
              >
                <PhotoCameraOutlinedIcon fontSize="small" />
              </IconButton>
            </Tooltip>
          )
        }
        avatar={
          isSelf && viewer ? (
            <EditableAvatar
              src={avatarUrl}
              name={displayName}
              size={112}
              label={t("models:avatar.change")}
              onClick={() => setChangingAvatar(true)}
            />
          ) : (
            <Avatar src={avatarUrl} sx={{ width: 112, height: 112, fontSize: 40 }}>
              <PersonIcon fontSize="large" />
            </Avatar>
          )
        }
        name={displayName}
        subtitle={
          isSelf && viewer && handleHost ? (
            <HandleChip
              user={viewer}
              host={handleHost}
              onSaved={(user) => onUserUpdated?.(user)}
              onUnauthorized={onUnauthorized}
            />
          ) : !isSelf && author?.handle ? (
            `@${author.handle}`
          ) : undefined
        }
        actions={
          <>
            {chips}
            {isSelf && viewer && (
              <Stack direction="row" alignItems="center" spacing={1} sx={{ mt: 2 }}>
                {socialOn && (
                  <ModelsVisibilityToggle
                    isPublic={Boolean(viewer.models_public)}
                    busy={changingVisibility}
                    onToggle={toggleModelsPublic}
                  />
                )}
                <Button
                  size="small"
                  variant="outlined"
                  startIcon={<EditOutlinedIcon />}
                  onClick={() => setEditing(true)}
                >
                  {t("models:author.editProfile.button")}
                </Button>
              </Stack>
            )}
          </>
        }
        bio={bioText}
        // A user's bio is shown as the other users see it on Explore.
        bioMarkdown={isSelf}
        links={isSelf ? viewer?.links : otherLinks}
        achievements={isSelf && social?.achievements ? <MyAchievements /> : undefined}
      >
        <Box sx={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 2, mb: 2 }}>
          <Typography variant="h6" fontWeight={700} sx={{ color: (muiTheme) => muiTheme.thingport.headingText }}>
            {t("models:pageTitle")}
          </Typography>
          <ModelSelectionToolbar
            selection={selection}
            total={items.length}
            hasMore={hasMore}
            onDeleted={(ids) => setItems((prev) => prev.filter((i) => !ids.includes(i.id)))}
            onUpdated={(updated) => {
              takeItems(updated);
              setItems((prev) => replacePrints(prev, updated));
            }}
            onUnauthorized={onUnauthorized}
          />
          <Box sx={{ ml: "auto", display: "flex", alignItems: "center", gap: 1.5 }}>
            <SortTabs value={sortMode} onChange={setSortMode} direction={direction} onDirectionChange={setDirection} />
            <Divider orientation="vertical" flexItem sx={{ my: 0.5 }} />
            <ModelFiltersButton filters={filters} sources={sources} />
          </Box>
        </Box>
        {loading ? (
          <Box sx={cardGridSx(5)}>
            <CardSkeletons count={12} />
          </Box>
        ) : items.length ? (
          <Stack spacing={2}>
            <Box sx={cardGridSx(5)}>
              {shownItems.map((item) => (
                <ModelCard
                  key={item.id}
                  item={item}
                  theme={theme}
                  previewMode={previewMode}
                  onDeleted={(deletedId) => setItems((prev) => prev.filter((i) => i.id !== deletedId))}
                  onFavoriteChange={replaceItem}
                  onUpdated={replaceItem}
                  onUnauthorized={onUnauthorized}
                  viewer={viewer}
                  selectMode={selection.active}
                  selected={selection.isSelected(item.id)}
                  onToggleSelect={(range) => selection.toggle(item.id, range)}
                />
              ))}
              {loadingMore && <CardSkeletons count={5} />}
            </Box>
            {hasMore && <Box ref={loadMoreSentinelRef} sx={{ height: 1 }} />}
          </Stack>
        ) : (
          <Stack direction="row" alignItems="center" spacing={1} sx={{ color: "text.secondary" }}>
            {filters.active ? (
              <FiltersEmptyNote filters={filters} />
            ) : (
              <Typography variant="body2">{t("models:author.noModels")}</Typography>
            )}
          </Stack>
        )}
      </ProfileLayout>
      {changingAvatar && viewer && (
        <AvatarDialog
          user={viewer}
          onClose={() => setChangingAvatar(false)}
          onSaved={(saved) => {
            onUserUpdated?.(saved);
            setChangingAvatar(false);
            showToast({ message: t("models:avatar.saved") });
          }}
          onUnauthorized={onUnauthorized}
        />
      )}
      {editing && viewer && (
        <EditProfileDialog
          user={viewer}
          linkedAuthors={myLinks}
          onClose={() => setEditing(false)}
          onSaved={(saved) => {
            onUserUpdated?.(saved);
            setEditing(false);
            showToast({ message: t("models:author.editProfile.saved") });
          }}
          onUpdated={onUserUpdated}
          onUnauthorized={onUnauthorized}
        />
      )}
      {editingAuthor !== null && author && (
        <EditAuthorDialog
          author={author}
          licenseRetryLeft={licenseRetries.get(author.id)?.left ?? false}
          onClose={() => setEditingAuthor(null)}
          onSaved={(saved, keepOpen, saveRetryLeft, licenseLeft, request) => {
            // Only a save that rewrote LICENSE.txt, or tried to, says whether one is left: a bio-only one doesn't. What's
            // left after it is what the page keeps, as a later save's failure may have come back first.
            let retryLeft = saveRetryLeft;
            if (licenseLeft !== null) {
              const next = recordLicenseOutcome(saved, licenseLeft, request);
              retryLeft = next.get(saved.id)?.left ?? false;
            }
            // A LICENSE.txt left to rewrite keeps the dialog open, with its warning and Retry. A Retry that went through
            // is saved even when edits made since keep the dialog open.
            if (!retryLeft) showToast({ message: t("models:author.editAuthor.saved") });
            // Saved after the page moved on to another author: that one's editor and read stand.
            if (saved.id !== shownAuthorId.current) return;
            if (!keepOpen && !retryLeft) setEditingAuthor((open) => (open === editingAuthor ? null : open));
            // Shown at once, unless a copy written after it is already on screen. Another save, or an import, may have
            // crossed this one: the server's copy, read after it, is what stays.
            showAuthor(saved, null);
            refreshAuthor(saved.id);
          }}
          onUnauthorized={onUnauthorized}
        />
      )}
    </>
  );
}
