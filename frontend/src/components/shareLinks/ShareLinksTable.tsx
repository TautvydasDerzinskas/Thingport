import React from "react";
import { useTranslation } from "react-i18next";
import { Link as RouterLink } from "react-router-dom";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import IconButton from "@mui/material/IconButton";
import Link from "@mui/material/Link";
import Stack from "@mui/material/Stack";
import Table from "@mui/material/Table";
import TableBody from "@mui/material/TableBody";
import TableCell from "@mui/material/TableCell";
import TableHead from "@mui/material/TableHead";
import TableRow from "@mui/material/TableRow";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import CheckIcon from "@mui/icons-material/Check";
import ContentCopyIcon from "@mui/icons-material/ContentCopy";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutline";
import TuneIcon from "@mui/icons-material/Tune";
import ViewInArIcon from "@mui/icons-material/ViewInAr";
import { UnauthorizedError } from "../../api/client";
import { printsApi } from "../../api/prints";
import { shareLinkAddress, shareLinksApi, type ShareLink } from "../../api/shareLinks";
import { refreshSocialStatus } from "../../hooks/useSocialStatus";
import { copyText } from "../../utils/clipboard";
import { latestRequests } from "../../utils/latestRequests";
import { useConfirm } from "../ConfirmProvider";
import { ListRowSkeletons } from "../ListSkeleton";
import { useToast } from "../ToastProvider";
import UserAvatar from "../UserAvatar";
import { expiryText } from "./expiryText";
import ShareLinkDialog from "./ShareLinkDialog";

const THUMB = { width: 44, height: 34 };
/** Phones: what these columns say goes in a line under the title. */
const wide = { display: { xs: "none", sm: "table-cell" } } as const;

type Props = {
  /** "all" is every user's, for an admin, who can delete them but not change them. */
  scope: "own" | "all";
  /** Before leaving for a model's page. */
  onNavigate?: () => void;
  onUnauthorized?: () => void;
};

/** Share links in rows: what each opens, what it allows, when it ends and how often it was opened. */
export default function ShareLinksTable({ scope, onNavigate, onUnauthorized }: Props) {
  const { t, i18n } = useTranslation(["models", "common"]);
  const confirm = useConfirm();
  const showToast = useToast();
  const [links, setLinks] = React.useState<ShareLink[] | null>(null);
  const [failed, setFailed] = React.useState(false);
  const [copiedId, setCopiedId] = React.useState<string | null>(null);
  const [deleting, setDeleting] = React.useState<ReadonlySet<string>>(new Set());
  const [changing, setChanging] = React.useState<ShareLink | null>(null);
  const unauthorized = React.useRef(onUnauthorized);
  React.useEffect(() => {
    unauthorized.current = onUnauthorized;
  }, [onUnauthorized]);

  const [reads] = React.useState(latestRequests);

  const load = React.useCallback(() => {
    const current = reads.next();
    setFailed(false);
    (scope === "all" ? shareLinksApi.listAll() : shareLinksApi.list()).then(
      (found) => {
        if (!current()) return;
        setLinks(found);
        // The last one can go with its model, or from another device: the avatar menu then stops listing them.
        if (scope === "own" && !found.length) void refreshSocialStatus();
      },
      (err: unknown) => {
        if (!current()) return;
        if (err instanceof UnauthorizedError) unauthorized.current?.();
        else setFailed(true);
      },
    );
    return () => reads.cancel();
  }, [scope, reads]);

  React.useEffect(load, [load]);

  React.useEffect(() => {
    if (!copiedId) return;
    const timer = window.setTimeout(() => setCopiedId(null), 2000);
    return () => window.clearTimeout(timer);
  }, [copiedId]);

  const copy = async (link: ShareLink) => {
    try {
      await copyText(shareLinkAddress(link));
      setCopiedId(link.id);
    } catch {
      showToast({ message: t("models:shareLinks.copyFailed"), severity: "error" });
    }
  };

  const remove = async (link: ShareLink) => {
    const confirmed = await confirm({
      message: t("models:shareLinks.confirmDelete", { name: link.model.title }),
      destructive: true,
    });
    if (!confirmed) return;
    setDeleting((ids) => new Set([...ids, link.id]));
    try {
      await shareLinksApi.remove(link.id);
      void refreshSocialStatus();
      setLinks((all) => all?.filter((other) => other.id !== link.id) ?? null);
    } catch (err) {
      if (err instanceof UnauthorizedError) unauthorized.current?.();
      else showToast({ message: t("models:shareLinks.deleteFailed"), severity: "error" });
    } finally {
      setDeleting((ids) => new Set([...ids].filter((id) => id !== link.id)));
    }
  };

  if (failed)
    return (
      <Alert
        severity="error"
        action={
          <Button color="inherit" size="small" onClick={load}>
            {t("common:retry")}
          </Button>
        }
      >
        {t("models:shareLinks.loadFailed")}
      </Alert>
    );
  if (!links) return <ListRowSkeletons count={3} trailing />;
  if (!links.length)
    return (
      <Typography variant="body2" color="text.secondary" sx={{ py: 4, textAlign: "center" }}>
        {t("models:shareLinks.empty")}
      </Typography>
    );

  const date = (iso: string) => new Date(iso).toLocaleDateString(i18n.language, { dateStyle: "medium" });
  return (
    <>
      <Table size="small" sx={{ "& td, & th": { px: 1 }, "& tr:last-child td": { borderBottom: 0 } }}>
        <TableHead sx={{ display: { xs: "none", sm: "table-header-group" } }}>
          <TableRow sx={{ "& th": { color: "text.secondary", whiteSpace: "nowrap" } }}>
            <TableCell>{t("models:shareLinks.columns.model")}</TableCell>
            {scope === "all" && <TableCell>{t("models:shareLinks.columns.by")}</TableCell>}
            <TableCell>{t("models:shareLinks.access")}</TableCell>
            <TableCell>{t("models:shareLinks.expires")}</TableCell>
            <TableCell align="right">{t("models:shareLinks.columns.opened")}</TableCell>
            <TableCell>{t("models:shareLinks.columns.created")}</TableCell>
            <TableCell />
          </TableRow>
        </TableHead>
        <TableBody>
          {links.map((link) => {
            const access = t(link.allow_download ? "models:shareLinks.viewDownload" : "models:shareLinks.view");
            const copied = copiedId === link.id;
            return (
              <TableRow
                key={link.id}
                hover
                sx={{
                  opacity: deleting.has(link.id) ? 0.5 : 1,
                  transition: "opacity 150ms",
                  "@media (prefers-reduced-motion: reduce)": { transition: "none" },
                }}
              >
                <TableCell sx={{ width: "100%", maxWidth: 0 }}>
                  <Stack direction="row" spacing={1.25} alignItems="center">
                    <Thumb link={link} />
                    <Box sx={{ minWidth: 0 }}>
                      {scope === "own" ? (
                        <Link
                          component={RouterLink}
                          to={`/models/${link.model.id}`}
                          onClick={onNavigate}
                          color="text.primary"
                          underline="hover"
                          variant="body2"
                          fontWeight={600}
                          noWrap
                          display="block"
                        >
                          {link.model.title}
                        </Link>
                      ) : (
                        // Someone else's model: its link is the only way in, as for anyone.
                        <Link
                          href={shareLinkAddress(link)}
                          target="_blank"
                          rel="noopener noreferrer"
                          title={t("models:shareLinks.open")}
                          color="text.primary"
                          underline="hover"
                          variant="body2"
                          fontWeight={600}
                          noWrap
                          display="block"
                        >
                          {link.model.title}
                        </Link>
                      )}
                      <Typography
                        variant="caption"
                        color="text.secondary"
                        sx={{ display: { xs: "block", sm: "none" } }}
                      >
                        {[
                          link.owner?.display_name,
                          access,
                          expiryText(link, t, i18n.language),
                          `${t("models:shareLinks.columns.opened")}: ${link.opens}`,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </Typography>
                    </Box>
                  </Stack>
                </TableCell>
                {scope === "all" && (
                  <TableCell sx={{ ...wide, whiteSpace: "nowrap" }}>
                    {link.owner && (
                      <Stack direction="row" spacing={1} alignItems="center">
                        <UserAvatar user={link.owner} size={22} />
                        <span>{link.owner.display_name}</span>
                      </Stack>
                    )}
                  </TableCell>
                )}
                <TableCell sx={{ ...wide, whiteSpace: "nowrap" }}>{access}</TableCell>
                <TableCell sx={{ ...wide, whiteSpace: "nowrap", color: link.expired ? "warning.main" : undefined }}>
                  {link.expired
                    ? t("models:shareLinks.expired")
                    : link.expires_at
                      ? date(link.expires_at)
                      : t("models:shareLinks.never")}
                </TableCell>
                <TableCell align="right" sx={wide}>
                  {link.opens}
                </TableCell>
                <TableCell sx={{ ...wide, whiteSpace: "nowrap" }}>{date(link.created_at)}</TableCell>
                <TableCell sx={{ whiteSpace: "nowrap", textAlign: "right" }}>
                  <Tooltip title={t(copied ? "models:shareLinks.copied" : "models:shareLinks.copy")}>
                    <IconButton
                      size="small"
                      aria-label={`${t(copied ? "models:shareLinks.copied" : "models:shareLinks.copy")}: ${link.model.title}`}
                      onClick={() => void copy(link)}
                    >
                      {copied ? <CheckIcon fontSize="small" color="primary" /> : <ContentCopyIcon fontSize="small" />}
                    </IconButton>
                  </Tooltip>
                  {scope === "own" && (
                    <Tooltip title={t("models:shareLinks.change")}>
                      <IconButton
                        size="small"
                        aria-label={`${t("models:shareLinks.change")}: ${link.model.title}`}
                        onClick={() => setChanging(link)}
                      >
                        <TuneIcon fontSize="small" />
                      </IconButton>
                    </Tooltip>
                  )}
                  <Tooltip title={t("models:shareLinks.delete")}>
                    <span>
                      <IconButton
                        size="small"
                        disabled={deleting.has(link.id)}
                        aria-label={`${t("models:shareLinks.delete")}: ${link.model.title}`}
                        onClick={() => void remove(link)}
                      >
                        <DeleteOutlineIcon fontSize="small" />
                      </IconButton>
                    </span>
                  </Tooltip>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      {changing && (
        <ShareLinkDialog
          printId={changing.model.id}
          title={changing.model.title}
          onClose={() => setChanging(null)}
          onChanged={(changed) =>
            setLinks(
              (all) => all?.flatMap((link) => (link.id !== changing.id ? [link] : changed ? [changed] : [])) ?? null,
            )
          }
          onUnauthorized={onUnauthorized}
        />
      )}
    </>
  );
}

function Thumb({ link }: { link: ShareLink }) {
  // An expired link's picture on an admin's list goes with the link.
  const [broken, setBroken] = React.useState(false);
  const url = broken ? null : link.model.thumb_url;
  return (
    <Box
      sx={{
        ...THUMB,
        flexShrink: 0,
        borderRadius: "6px",
        overflow: "hidden",
        bgcolor: "action.hover",
        display: "grid",
        placeItems: "center",
        color: "text.disabled",
      }}
    >
      {url ? (
        <Box
          component="img"
          src={printsApi.fileUrl(url)}
          alt=""
          onError={() => setBroken(true)}
          sx={{ width: "100%", height: "100%", objectFit: "cover" }}
        />
      ) : (
        <ViewInArIcon fontSize="small" />
      )}
    </Box>
  );
}
