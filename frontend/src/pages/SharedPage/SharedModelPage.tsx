import React from "react";
import { useTranslation } from "react-i18next";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Paper from "@mui/material/Paper";
import Skeleton from "@mui/material/Skeleton";
import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";
import LinkOffIcon from "@mui/icons-material/LinkOff";
import { openSharedModel, ShareLinkGoneError, type SharedModel } from "../../api/shareLinks";
import Wordmark from "../../components/Wordmark";
import SharedModelCard from "./SharedModelCard";

const openedKey = (token: string) => `thingport_share_opened:${token}`;

/** Reloading isn't another opening. Without storage every load counts. */
function wasOpened(token: string): boolean {
  try {
    return window.sessionStorage.getItem(openedKey(token)) !== null;
  } catch {
    return false;
  }
}

function markOpened(token: string) {
  try {
    window.sessionStorage.setItem(openedKey(token), "1");
  } catch {}
}

/** The one model a link opens, on a page with nothing else on it. */
export default function SharedModelPage({ token }: { token: string }) {
  const { t } = useTranslation(["models", "common"]);
  const [shared, setShared] = React.useState<SharedModel | null>(null);
  const [problem, setProblem] = React.useState<"gone" | "failed" | null>(null);
  const [attempt, setAttempt] = React.useState(0);
  // One request for each attempt, though an effect may run twice: it would count two openings.
  const asked = React.useRef<{ attempt: number; request: Promise<SharedModel> } | null>(null);

  React.useEffect(() => {
    let active = true;
    if (asked.current?.attempt !== attempt) {
      asked.current = { attempt, request: openSharedModel(token, wasOpened(token)) };
    }
    asked.current.request.then(
      (found) => {
        if (!active) return;
        markOpened(token);
        setShared(found);
        document.title = `${found.model.title} · Thingport`;
      },
      (err: unknown) => active && setProblem(err instanceof ShareLinkGoneError ? "gone" : "failed"),
    );
    return () => {
      active = false;
    };
  }, [token, attempt]);

  return (
    <Box
      component="main"
      sx={{
        minHeight: "100dvh",
        boxSizing: "border-box",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        gap: { xs: 2, sm: 3 },
        px: { xs: 1.5, sm: 3 },
        py: { xs: 2, sm: 4 },
        bgcolor: (theme) => theme.thingport.pageBackground,
      }}
    >
      <Wordmark size="sm" />
      <Paper variant="outlined" sx={{ width: 1, maxWidth: 620, overflow: "hidden" }}>
        {shared ? (
          <SharedModelCard token={token} shared={shared} />
        ) : problem ? (
          <Stack spacing={1} alignItems="center" sx={{ px: 3, py: 7, textAlign: "center" }} role="alert">
            <LinkOffIcon sx={{ fontSize: 44, color: "text.disabled" }} />
            <Typography variant="h6" component="h1">
              {t(problem === "gone" ? "models:shareLinks.page.gone" : "models:shareLinks.page.loadFailed")}
            </Typography>
            {problem === "gone" ? (
              <Typography variant="body2" color="text.secondary">
                {t("models:shareLinks.page.goneHint")}
              </Typography>
            ) : (
              <Button
                onClick={() => {
                  setProblem(null);
                  setAttempt((count) => count + 1);
                }}
              >
                {t("common:retry")}
              </Button>
            )}
          </Stack>
        ) : (
          <Box aria-busy aria-label={t("common:loading")}>
            <Skeleton variant="rectangular" sx={{ width: 1, height: "auto", aspectRatio: "4 / 3" }} />
            <Stack spacing={1} sx={{ p: { xs: 2, sm: 3 } }}>
              <Skeleton variant="text" sx={{ width: "60%", fontSize: "1.5rem" }} />
              <Skeleton variant="text" sx={{ width: "35%" }} />
              <Skeleton variant="rounded" height={42} />
            </Stack>
          </Box>
        )}
      </Paper>
    </Box>
  );
}
