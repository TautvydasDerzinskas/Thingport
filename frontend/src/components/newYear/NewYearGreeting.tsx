import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate, useSearchParams } from "react-router-dom";
import { newYearApi, type NewYearSummary } from "../../api/newYear";
import { watchLocalDay } from "../../hooks/useTodaysSeason";
import type { AuthUser } from "../../api/auth";
import { useNotifications } from "../Layout/NotificationsContext";
import { announceAchievementsFound } from "../achievements/achievementEvents";
import { useToast } from "../ToastProvider";
import { greetingDue, rememberGreeted } from "./greetingDue";

// Opens the New Year greeting on the user's first visit in January, or at midnight with Thingport open, and again
// from its notification, which carries "?new-year=<year>" (taken off the URL once read, as What's new's is). Mounted
// once, in AppLayout.

const NewYearDialog = lazy(() => import("./NewYearDialog"));

type Showing = { summary: NewYearSummary; first: boolean };

type Props = {
  user: AuthUser;
  /** Whether it has the screen, or is about to. */
  onShowing: (showing: boolean) => void;
};

export default function NewYearGreeting({ user, onShowing }: Props) {
  const { t } = useTranslation("app");
  const toast = useToast();
  const navigate = useNavigate();
  const { refresh } = useNotifications();
  const [searchParams, setSearchParams] = useSearchParams();
  const [showing, setShowing] = useState<Showing | null>(null);
  const asking = useRef(false);
  const userId = user.id;

  const greet = useCallback(async () => {
    if (asking.current || document.visibilityState !== "visible") return;
    const year = greetingDue(userId, new Date(), window.localStorage);
    // Never over something they're in the middle of: it waits for their next return.
    if (!year || document.querySelector('[role="dialog"]')) return;
    asking.current = true;
    onShowing(true);
    let shown = false;
    try {
      const summary = await newYearApi.claim();
      rememberGreeted(userId, year, window.localStorage);
      if (!summary) return;
      shown = true;
      setShowing({ summary, first: true });
      if (summary.badge) announceAchievementsFound();
    } catch {
      // Signed out or unreachable: asked again on the next return.
    } finally {
      asking.current = false;
      if (!shown) onShowing(false);
    }
  }, [onShowing, userId]);

  useEffect(() => {
    void greet();
    return watchLocalDay(() => void greet());
  }, [greet]);

  useEffect(() => {
    const asked = searchParams.get("new-year");
    if (asked === null) return;
    const rest = new URLSearchParams(searchParams);
    rest.delete("new-year");
    setSearchParams(rest, { replace: true });
    newYearApi
      .get(Number(asked))
      .then((summary) => {
        onShowing(true);
        setShowing({ summary, first: false });
      })
      .catch(() => toast({ message: t("newYear.loadFailed"), severity: "error" }));
  }, [onShowing, searchParams, setSearchParams, t, toast]);

  if (!showing) return null;
  const close = () => {
    setShowing(null);
    onShowing(false);
    if (showing.first) void refresh();
  };
  return (
    <Suspense fallback={null}>
      <NewYearDialog
        summary={showing.summary}
        name={user.display_name}
        first={showing.first}
        onOpenModel={(id) => {
          close();
          navigate(`/models/${encodeURIComponent(id)}`);
        }}
        onClose={close}
      />
    </Suspense>
  );
}
