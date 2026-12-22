import React from "react";
import { useTranslation } from "react-i18next";
import { ThemeProvider } from "@mui/material/styles";
import CssBaseline from "@mui/material/CssBaseline";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import CircularProgress from "@mui/material/CircularProgress";
import {
  BrowserRouter,
  Navigate,
  Route,
  Routes,
  useLocation,
  useNavigate,
  useNavigationType,
  useParams,
  useSearchParams,
} from "react-router-dom";
import Snackbar from "@mui/material/Snackbar";
import Alert from "@mui/material/Alert";
import AppLayout from "./components/Layout/AppLayout";
import { useImportQueue } from "./components/importQueue/ImportQueueContext";
import { QUEUE_PARAM, queueLinkPath } from "./components/importQueue/queueView";
import DashboardPage, { HOMEPAGE_PATH } from "./pages/DashboardPage";
import HomepageView from "./pages/DashboardPage/HomepageView";
import ModelsPage from "./pages/ModelsPage";
import ModelDetailPage from "./pages/ModelDetailPage";
import CollectionsPage from "./pages/CollectionsPage";
import CollectionDetailPage from "./pages/CollectionDetailPage";
import TagsPage from "./pages/TagsPage";
import TagDetailPage from "./pages/TagDetailPage";
import SearchResultsPage from "./pages/SearchResultsPage";
import AuthorPage from "./pages/AuthorPage";
import AuthPage from "./pages/AuthPage";
import VerifyEmailPage from "./pages/VerifyEmailPage";
import OidcCallbackPage from "./pages/OidcCallbackPage";
import ConnectGrabPage from "./pages/ConnectGrabPage";
import { rememberReturnPath } from "./utils/returnPath";
import { IMPORT_PATH } from "./utils/bookmarklet";
import ResetPasswordPage from "./pages/ResetPasswordPage";
import ProfilePage from "./pages/ProfilePage";
import ChangeEmailPage from "./pages/ProfilePage/ChangeEmailPage";
import ChangePasswordPage from "./pages/ProfilePage/ChangePasswordPage";
import DownloadPage from "./pages/DownloadPage";
import AdminPage from "./pages/AdminPage";
import ProvidersPage from "./pages/AdminSettingsPage/ProvidersPage";
import StorageSettingsPage from "./pages/AdminSettingsPage/StoragePage";
import AuthSettingsPage from "./pages/AdminSettingsPage/AuthPage";
import DashboardAdminPage from "./pages/DashboardAdminPage";
import ToolsAdminPage from "./pages/ToolsAdminPage";
import ToolsPage from "./pages/ToolsPage";
import { useStudioEnabled } from "./hooks/useStudioEnabled";
import StudioModelImport, { StudioSplash } from "./pages/StudioPage/StudioModelImport";
import type { StudioArrival } from "./pages/StudioPage/openModel";
import UsersPage from "./pages/UsersPage";
import SocialAdminPage from "./pages/SocialAdminPage";
import LogsPage from "./pages/LogsPage";
import NotificationsPage from "./pages/NotificationsPage";
import ConnectionsPage from "./pages/ConnectionsPage";
import CaptchaPage from "./pages/CaptchaPage";
import BackupsPage from "./pages/BackupsPage";
import MigratePage from "./pages/MigratePage";
import ExplorePage from "./pages/ExplorePage";
import ExploreUserPage from "./pages/ExplorePage/ExploreUserPage";
import ElsewhereCollectionPage from "./pages/ExplorePage/elsewhere/ElsewhereCollectionPage";
import ElsewhereModelPage from "./pages/ExplorePage/elsewhere/ElsewhereModelPage";
import ElsewherePersonPage from "./pages/ExplorePage/elsewhere/ElsewherePersonPage";
import ChatsPage from "./pages/ChatsPage";
import RenderingPage from "./pages/RenderingPage";
import AiPage from "./pages/AiPage";
import { healthApi, type HealthInfo } from "./api/health";
import { authApi, type AuthUser } from "./api/auth";
import { settingsApi, type PreviewMode } from "./api/settings";
import { UnauthorizedError } from "./api/client";
import { profileApi } from "./api/profile";
import {
  clearToken,
  clearUser,
  onStoredSessionChange,
  readToken,
  readUser,
  storeToken,
  storeUser,
  tokenLifetime,
} from "./utils/auth";
import { useResolvedTheme } from "./hooks/useResolvedTheme";
import { confirmSavedTheme, paintPageRoot, readCachedTheme } from "./utils/themeCache";
import { setCachedAccentColor, setCachedRenderColor, useAccentColor } from "./hooks/useAccentColor";
import { resetCardPreview } from "./hooks/useCardPreview";
import { resetPrintProfilesView } from "./hooks/usePrintProfilesView";
import { resetStudioSettings } from "./hooks/useStudioSettings";
import { resetHoverSlideshowEnabled } from "./hooks/useHoverSlideshowEnabled";
import { resetCustomWidgets } from "./hooks/useCustomWidgets";
import { resetTools } from "./hooks/useTools";
import { resetToolsView } from "./hooks/useToolsView";
import { resetBookmarks } from "./hooks/useBookmarks";
import { resetUserPrinters } from "./hooks/useUserPrinters";
import { DEFAULT_ACCENT, type ResolvedTheme, type ThemeSelection } from "./constants/settingsOptions";
import { buildTheme } from "./theme";
import ScrollReset from "./components/Layout/ScrollReset";

// Heavy (three.js, its gizmos, zod), so only fetched by someone who opens it.
const StudioPage = React.lazy(() => import("./pages/StudioPage"));

/** A model's page made new for each model, so nothing of one (its state, or an answer still on its way) shows on the
 *  next. */
function ModelRoute(props: React.ComponentProps<typeof ModelDetailPage>) {
  const { printId } = useParams();
  return <ModelDetailPage key={printId} {...props} />;
}

/** A partner's model's page, likewise made new for each model. */
function ElsewhereModelRoute(props: React.ComponentProps<typeof ElsewhereModelPage>) {
  const { modelId } = useParams();
  return <ElsewhereModelPage key={modelId} {...props} />;
}

/** /studio when the backend has Studio; home when it's older than Studio, once that's known. */
function StudioRoute({ isAdmin, onUnauthorized }: { isAdmin: boolean; onUnauthorized: () => void }) {
  const { t } = useTranslation("app");
  const enabled = useStudioEnabled();
  const location = useLocation();
  const navigationType = useNavigationType();
  const openModel = (location.state as StudioArrival | null)?.openModel;
  if (enabled === false) return <Navigate to="/" replace />;
  // Only a fresh click imports a file. Reloading or revisiting its history entry opens Studio normally.
  if (enabled && navigationType === "PUSH" && openModel) {
    return <StudioModelImport key={location.key} request={openModel} onUnauthorized={onUnauthorized} />;
  }
  const loading = <StudioSplash label={t("studio.importModel.loadingStudio")} />;
  if (enabled === null) return loading;
  return (
    <React.Suspense fallback={loading}>
      <StudioPage isAdmin={isAdmin} onUnauthorized={onUnauthorized} />
    </React.Suspense>
  );
}

// Renewed this far into its life, or this long before it runs out, whichever is sooner.
const REFRESH_AT_FRACTION = 0.8;
const REFRESH_LEAD_MS = 5 * 60 * 1000;
// A renewal that failed for want of a network is tried again this often.
const REFRESH_RETRY_MS = 60 * 1000;
// setTimeout fires at once past ~24.8 days, so a long session's wait is taken a day at a time.
const MAX_TIMER_MS = 24 * 60 * 60 * 1000;
// A request refused right after a silent renewal isn't about the token: that one signs out.
const RECOVERY_GRACE_MS = 60 * 1000;

/** When a token is due for renewal. Unreadable ones are renewed now. */
function refreshDueAt(token: string): number {
  const life = tokenLifetime(token);
  if (!life) return 0;
  const span = life.expiresAt - life.issuedAt;
  return Math.min(life.issuedAt + span * REFRESH_AT_FRACTION, life.expiresAt - Math.min(REFRESH_LEAD_MS, span / 2));
}

type RenewOutcome = "renewed" | "signed-out" | "unreachable";

type AppShellProps = {
  isAdmin: boolean;
  user: AuthUser | null;
  apiUp: boolean | null;
  previewMode: PreviewMode;
  setPreviewMode: (mode: PreviewMode) => void;
  themeSelection: ThemeSelection;
  onThemeChange: (theme: ThemeSelection) => Promise<boolean>;
  resolvedTheme: ResolvedTheme;
  muiTheme: ReturnType<typeof buildTheme>;
  onUnauthorized: () => void;
  onLogout: () => Promise<void>;
  onUserUpdated: (user: AuthUser) => void;
};

function ImportQueueLink() {
  const [params] = useSearchParams();
  // Stays until the session is known to be alive: signing back in, single sign-on too, returns to this address.
  const { loading } = useImportQueue();
  return loading ? null : <Navigate to={queueLinkPath(params.get(QUEUE_PARAM))} replace />;
}

/** Split out so App can stay outside <BrowserRouter>. */
function AppShell({
  isAdmin,
  user,
  apiUp,
  previewMode,
  setPreviewMode,
  themeSelection,
  onThemeChange,
  resolvedTheme,
  muiTheme,
  onUnauthorized,
  onLogout,
  onUserUpdated,
}: AppShellProps) {
  const navigate = useNavigate();
  const location = useLocation();
  // Seeded from the URL so a direct load of /models?category=<id> doesn't flash "All" first.
  const [categoryId, setCategoryId] = React.useState<string | null>(() => {
    if (typeof window === "undefined" || !window.location.pathname.startsWith("/models")) return null;
    return new URLSearchParams(window.location.search).get("category");
  });
  const [nonce, setNonce] = React.useState(0);
  const [categoryVersion, setCategoryVersion] = React.useState(0);
  const [bookmarksVersion, setBookmarksVersion] = React.useState(0);

  const handleCategoriesChanged = React.useCallback(() => {
    setCategoryVersion((v) => v + 1);
  }, []);

  const handleBookmarksChanged = React.useCallback(() => {
    setBookmarksVersion((v) => v + 1);
  }, []);

  const handlePrintsChanged = React.useCallback(() => {
    setNonce((n) => n + 1);
  }, []);

  // The homepage view: the dashboard alone, without the app's side menu and top bar.
  if (location.pathname === HOMEPAGE_PATH)
    return (
      <HomepageView
        muiTheme={muiTheme}
        isAdmin={isAdmin}
        onUnauthorized={onUnauthorized}
        themeSelection={themeSelection}
        onThemeChange={onThemeChange}
        onLogout={onLogout}
      />
    );

  return (
    <AppLayout
      muiTheme={muiTheme}
      themeSelection={themeSelection}
      apiUp={apiUp}
      categoryId={categoryId}
      onSelectCategory={setCategoryId}
      onPrintsChanged={handlePrintsChanged}
      bookmarksVersion={bookmarksVersion}
      onUnauthorized={onUnauthorized}
      isAdmin={isAdmin}
      onOpenProfile={() => navigate("/profile")}
      onLogout={onLogout}
      user={user}
      onThemeChange={onThemeChange}
    >
      <Routes>
        <Route path="/" element={<DashboardPage onUnauthorized={onUnauthorized} isAdmin={isAdmin} />} />
        <Route
          path="/models"
          element={
            <ModelsPage
              categoryId={categoryId}
              onSelectCategory={setCategoryId}
              categoriesVersion={categoryVersion}
              onCategoriesChanged={handleCategoriesChanged}
              printsVersion={nonce}
              onUnauthorized={onUnauthorized}
              theme={resolvedTheme}
              previewMode={previewMode}
              viewer={user}
            />
          }
        />
        <Route
          path="/models/collections"
          element={
            <CollectionsPage
              theme={resolvedTheme}
              previewMode={previewMode}
              onUnauthorized={onUnauthorized}
              onBookmarksChanged={handleBookmarksChanged}
            />
          }
        />
        <Route
          path="/models/collections/:collectionId"
          element={
            <CollectionDetailPage
              theme={resolvedTheme}
              previewMode={previewMode}
              onUnauthorized={onUnauthorized}
              onBookmarksChanged={handleBookmarksChanged}
              viewer={user}
            />
          }
        />
        <Route
          path="/models/tags"
          element={<TagsPage onUnauthorized={onUnauthorized} onBookmarksChanged={handleBookmarksChanged} />}
        />
        <Route
          path="/models/tags/:tagName"
          element={
            <TagDetailPage
              theme={resolvedTheme}
              previewMode={previewMode}
              onUnauthorized={onUnauthorized}
              onBookmarksChanged={handleBookmarksChanged}
              viewer={user}
            />
          }
        />
        <Route
          path="/search-results"
          element={
            <SearchResultsPage
              theme={resolvedTheme}
              previewMode={previewMode}
              onUnauthorized={onUnauthorized}
              viewer={user}
            />
          }
        />
        <Route
          path="/models/:printId"
          element={
            <ModelRoute
              theme={resolvedTheme}
              onSelectCategory={setCategoryId}
              onUnauthorized={onUnauthorized}
              viewer={user}
            />
          }
        />
        {/* Other users' public collections and models, while an admin has social features on. Their own pages, under
            Explore rather than the user's library, though the same views draw them. */}
        <Route
          path="/explore"
          element={
            <ExplorePage
              theme={resolvedTheme}
              previewMode={previewMode}
              onUnauthorized={onUnauthorized}
              viewer={user}
            />
          }
        />
        <Route
          path="/explore/users/:userId"
          element={
            <ExploreUserPage
              theme={resolvedTheme}
              previewMode={previewMode}
              onUnauthorized={onUnauthorized}
              viewer={user}
            />
          }
        />
        {/* What partner instances' people share, read-only: from what this instance keeps of it. */}
        <Route
          path="/explore/elsewhere/people/:personId"
          element={<ElsewherePersonPage onUnauthorized={onUnauthorized} />}
        />
        <Route
          path="/explore/elsewhere/models/:modelId"
          element={<ElsewhereModelRoute onUnauthorized={onUnauthorized} />}
        />
        <Route
          path="/explore/elsewhere/collections/:collectionId"
          element={<ElsewhereCollectionPage onUnauthorized={onUnauthorized} />}
        />
        <Route
          path="/explore/collections/:collectionId"
          element={
            <CollectionDetailPage
              theme={resolvedTheme}
              previewMode={previewMode}
              onUnauthorized={onUnauthorized}
              onBookmarksChanged={handleBookmarksChanged}
              viewer={user}
            />
          }
        />
        {/* Direct messages and rooms, while an admin has chats on under social features. */}
        <Route path="/chats" element={<ChatsPage onUnauthorized={onUnauthorized} />} />
        <Route path="/chats/:chatId" element={<ChatsPage onUnauthorized={onUnauthorized} />} />
        <Route
          path="/explore/models/:printId"
          element={
            <ModelRoute
              theme={resolvedTheme}
              onSelectCategory={setCategoryId}
              onUnauthorized={onUnauthorized}
              viewer={user}
            />
          }
        />
        <Route
          path="/authors/:authorId"
          element={
            <AuthorPage
              theme={resolvedTheme}
              previewMode={previewMode}
              onUnauthorized={onUnauthorized}
              viewer={user}
              onUserUpdated={onUserUpdated}
            />
          }
        />
        <Route
          path="/profile"
          element={<ProfilePage user={user} onUserUpdated={onUserUpdated} onUnauthorized={onUnauthorized} />}
        />
        <Route
          path="/profile/email"
          element={<ChangeEmailPage user={user} onUserUpdated={onUserUpdated} onUnauthorized={onUnauthorized} />}
        />
        <Route path="/profile/password" element={<ChangePasswordPage onUnauthorized={onUnauthorized} />} />
        <Route path="/connect-grab" element={<ConnectGrabPage user={user} onUnauthorized={onUnauthorized} />} />
        <Route path="/downloads" element={<DownloadPage />} />
        <Route path="/tools" element={<ToolsPage isAdmin={isAdmin} onUnauthorized={onUnauthorized} />} />
        <Route path="/studio" element={<StudioRoute isAdmin={isAdmin} onUnauthorized={onUnauthorized} />} />
        {/* The bookmarklet's link: AddMenu opens the import dialog with it and moves on to the home page. */}
        <Route path={IMPORT_PATH} element={null} />
        <Route path="/notifications" element={<NotificationsPage onUnauthorized={onUnauthorized} />} />
        <Route
          path="/admin"
          element={isAdmin ? <AdminPage onUnauthorized={onUnauthorized} /> : <Navigate to="/" replace />}
        />
        <Route
          path="/admin-providers"
          element={isAdmin ? <ProvidersPage onUnauthorized={onUnauthorized} /> : <Navigate to="/" replace />}
        />
        <Route
          path="/admin-storage"
          element={isAdmin ? <StorageSettingsPage onUnauthorized={onUnauthorized} /> : <Navigate to="/" replace />}
        />
        <Route
          path="/admin-auth"
          element={isAdmin ? <AuthSettingsPage onUnauthorized={onUnauthorized} /> : <Navigate to="/" replace />}
        />
        {/* Settings was split into the three above; old links and bookmarks land on the first. */}
        <Route path="/admin-settings" element={<Navigate to="/admin-providers" replace />} />
        <Route
          path="/admin-rendering"
          element={
            isAdmin ? (
              <RenderingPage onUnauthorized={onUnauthorized} onPreviewModeChanged={setPreviewMode} />
            ) : (
              <Navigate to="/" replace />
            )
          }
        />
        <Route
          path="/admin-dashboard"
          element={isAdmin ? <DashboardAdminPage onUnauthorized={onUnauthorized} /> : <Navigate to="/" replace />}
        />
        <Route
          path="/admin-tools"
          element={isAdmin ? <ToolsAdminPage onUnauthorized={onUnauthorized} /> : <Navigate to="/" replace />}
        />
        <Route
          path="/admin-ai"
          element={isAdmin ? <AiPage onUnauthorized={onUnauthorized} /> : <Navigate to="/" replace />}
        />
        <Route
          path="/admin-users"
          element={isAdmin ? <UsersPage onUnauthorized={onUnauthorized} /> : <Navigate to="/" replace />}
        />
        <Route
          path="/admin-social"
          element={isAdmin ? <SocialAdminPage onUnauthorized={onUnauthorized} /> : <Navigate to="/" replace />}
        />
        <Route
          path="/admin-logs"
          element={isAdmin ? <LogsPage onUnauthorized={onUnauthorized} /> : <Navigate to="/" replace />}
        />
        <Route
          path="/admin-connections"
          element={isAdmin ? <ConnectionsPage onUnauthorized={onUnauthorized} /> : <Navigate to="/" replace />}
        />
        {/* The queue's page became a dialog; stored notifications, Thingport Grab and bookmarks still come here. */}
        <Route path="/admin-queue" element={<ImportQueueLink />} />
        <Route path="/import-queue" element={<ImportQueueLink />} />
        <Route
          path="/admin-captcha"
          element={isAdmin ? <CaptchaPage onUnauthorized={onUnauthorized} /> : <Navigate to="/" replace />}
        />
        <Route
          path="/admin-backups"
          element={isAdmin ? <BackupsPage onUnauthorized={onUnauthorized} /> : <Navigate to="/" replace />}
        />
        <Route
          path="/admin-migrate"
          element={isAdmin ? <MigratePage onUnauthorized={onUnauthorized} /> : <Navigate to="/" replace />}
        />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </AppLayout>
  );
}

export default function App() {
  const { t } = useTranslation("app");
  const [token, setToken] = React.useState<string | null>(() => readToken());
  const [user, setUser] = React.useState<AuthUser | null>(() => readUser());
  // A token that's missing or has run out may still have a session behind it (a cookie only the server reads):
  // that's asked first, so a browser's homepage doesn't flash the sign-in form while it signs back in.
  // Not on the single sign-on callback, which is signing in afresh.
  const [restoring, setRestoring] = React.useState(() => {
    if (window.location.pathname === "/oidc-callback") return false;
    const stored = readToken();
    return !stored || (tokenLifetime(stored)?.expiresAt ?? 0) <= Date.now();
  });
  // Signing in or out swaps the sign-in screen and the app outside the router, so ScrollReset doesn't see it: each
  // opens at the top rather than where the other was scrolled to.
  const signedIn = Boolean(token);
  const wasSignedIn = React.useRef(signedIn);
  React.useLayoutEffect(() => {
    if (wasSignedIn.current === signedIn) return;
    wasSignedIn.current = signedIn;
    window.scrollTo(0, 0);
  }, [signedIn]);
  // Bumped when a refused request was rescued by renewing the token, so the pages load again with it.
  const [sessionKey, setSessionKey] = React.useState(0);
  const [health, setHealth] = React.useState<HealthInfo | null>(null);
  const [healthLoading, setHealthLoading] = React.useState(true);
  const healthRequestId = React.useRef(0);
  const [showExpiredToast, setShowExpiredToast] = React.useState(false);
  // A ref so concurrent 401s see the guard synchronously and only one alert shows.
  const sessionExpiredRef = React.useRef(false);
  const [previewMode, setPreviewMode] = React.useState<PreviewMode>("automatic");
  // Server-persisted so it follows the account across devices.
  // Starts from this browser's copy so the first paint is in the theme the server is about to confirm.
  const [themeSelection, setThemeSelection] = React.useState<ThemeSelection>(() => readCachedTheme() ?? "light");
  const confirmedTheme = React.useRef<ThemeSelection>(themeSelection);
  // Theme picks are numbered: the latest, the latest whose save has finished either way, and the latest saved.
  const latestThemeSave = React.useRef(0);
  const settledThemeSave = React.useRef(0);
  const succeededThemeSave = React.useRef(0);
  // Whose the latest pick is: another account's, still being saved, doesn't keep this one's theme off screen.
  const latestThemeSaveAccount = React.useRef<string | undefined>(undefined);
  const resolvedTheme = useResolvedTheme(themeSelection);
  const accent = useAccentColor();
  const muiTheme = React.useMemo(() => buildTheme(resolvedTheme, accent), [resolvedTheme, accent]);
  React.useLayoutEffect(() => paintPageRoot(muiTheme.thingport.pageBackground), [muiTheme.thingport.pageBackground]);
  // index.html's theme-color tags follow the OS; this makes the title bar follow the theme
  // actually shown, which can be a manual light/dark choice.
  React.useEffect(() => {
    document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]').forEach((meta) => {
      meta.content = muiTheme.palette.background.default;
    });
  }, [muiTheme]);
  const isAdmin = user?.role === "ADMIN";
  const loadHealth = React.useCallback(() => {
    const requestId = ++healthRequestId.current;
    setHealth(null);
    setHealthLoading(true);
    healthApi.get().then((currentHealth) => {
      if (requestId !== healthRequestId.current) return;
      setHealth(currentHealth);
      setHealthLoading(false);
    });
  }, []);
  React.useEffect(() => {
    if (signedIn) return;
    loadHealth();
    return () => {
      healthRequestId.current += 1;
    };
  }, [signedIn, loadHealth]);
  React.useEffect(() => {
    if (!token) return;
    (async () => {
      try {
        setPreviewMode((await settingsApi.getPreviews()).mode);
      } catch {}
    })();
  }, [token]);
  // Counts the user's own changes, so a read that started before one doesn't undo it when it lands.
  const userRevision = React.useRef(0);
  // The user kept from signing in can be older than a change made elsewhere, or than what this version shows of them
  // (their avatar): read afresh once a session starts.
  React.useEffect(() => {
    if (!token) return;
    let active = true;
    const revision = userRevision.current;
    profileApi.me().then(
      (fresh) => {
        if (!active || revision !== userRevision.current) return;
        storeUser(fresh);
        setUser(fresh);
      },
      () => undefined,
    );
    return () => {
      active = false;
    };
  }, [token]);
  React.useEffect(() => {
    // The accent is the account's, so another account signing in on this tab doesn't inherit it.
    if (!token) {
      setCachedAccentColor(DEFAULT_ACCENT);
      setCachedRenderColor(null);
      return;
    }
    let active = true;
    // Aborted when the session changes: its answer would be dropped anyway.
    const read = new AbortController();
    const savedBefore = succeededThemeSave.current;
    (async () => {
      try {
        const saved = await settingsApi.getTheme(read.signal);
        // An answer for a token that's since changed belongs to someone else's session.
        if (!active) return;
        // Null means never set: the theme and the accent are the defaults. A save that went through meanwhile is newer
        // than this answer; otherwise it's what a failed pick goes back to, shown unless this account's pick is still
        // being saved.
        if (succeededThemeSave.current === savedBefore) {
          confirmedTheme.current = confirmSavedTheme(saved.theme);
          const picking =
            settledThemeSave.current !== latestThemeSave.current && latestThemeSaveAccount.current === readUser()?.id;
          if (!picking) setThemeSelection(confirmedTheme.current);
        }
        setCachedAccentColor(saved.accent ?? DEFAULT_ACCENT);
        setCachedRenderColor(saved.renderColor);
      } catch {}
    })();
    return () => {
      active = false;
      read.abort();
    };
  }, [token]);
  const apiUp = health?.ok ?? null;
  const authRequired = health?.auth_required ?? true;

  // The token's lifetime is read from the token itself.
  const handleLogin = (tok: string, _expiresIn: number, loggedInUser: AuthUser) => {
    resetCardPreview();
    resetPrintProfilesView();
    resetStudioSettings();
    resetHoverSlideshowEnabled();
    resetCustomWidgets();
    resetTools();
    resetUserPrinters();
    storeToken(tok);
    resetToolsView();
    resetBookmarks();
    storeUser(loggedInUser);
    setToken(tok);
    setUser(loggedInUser);
    sessionExpiredRef.current = false;
  };

  // One renewal at a time, however many timers, tabs' wake-ups and refused requests ask for it at once.
  const renewing = React.useRef<Promise<RenewOutcome> | null>(null);
  const renew = React.useCallback((): Promise<RenewOutcome> => {
    renewing.current ??= (async (): Promise<RenewOutcome> => {
      try {
        const res = await authApi.refresh();
        storeToken(res.token);
        storeUser(res.user);
        setToken(res.token);
        setUser(res.user);
        return "renewed";
      } catch (err) {
        return err instanceof UnauthorizedError ? "signed-out" : "unreachable";
      } finally {
        renewing.current = null;
      }
    })();
    return renewing.current;
  }, []);

  const expireSession = React.useCallback(() => {
    resetCustomWidgets();
    resetTools();
    clearToken();
    resetToolsView();
    resetBookmarks();
    setToken(null);
    setShowExpiredToast(true);
  }, []);

  const lastRecovery = React.useRef(0);
  // A request came back 401: usually a token that ran out while the computer slept, which the session renews.
  const handleUnauthorized = React.useCallback(() => {
    if (sessionExpiredRef.current) return;
    sessionExpiredRef.current = true;
    void renew().then((outcome) => {
      if (outcome === "renewed" && Date.now() - lastRecovery.current > RECOVERY_GRACE_MS) {
        lastRecovery.current = Date.now();
        sessionExpiredRef.current = false;
        setSessionKey((key) => key + 1);
      } else if (outcome === "unreachable") {
        // The server answered the request but not the renewal: nothing to say the session is over.
        sessionExpiredRef.current = false;
      } else {
        expireSession();
      }
    });
  }, [renew, expireSession]);

  React.useEffect(() => {
    if (!restoring) return;
    const started = readToken();
    void renew().then((outcome) => {
      // Unless another tab signed in meanwhile.
      if (outcome === "signed-out" && readToken() === started) {
        clearToken();
        setToken(null);
      }
      setRestoring(false);
    });
  }, [restoring, renew]);

  // Another tab's sign-in, renewal or sign-out is this tab's too: they share the stored token. Another account's
  // starts the shell again without this one's printers; a renewal of the same account changes nothing else.
  const userId = React.useRef(user?.id ?? null);
  React.useEffect(() => {
    userId.current = user?.id ?? null;
  }, [user]);
  React.useEffect(
    () =>
      onStoredSessionChange(() => {
        const stored = readUser();
        if ((stored?.id ?? null) !== userId.current) {
          resetUserPrinters();
          resetToolsView();
          resetBookmarks();
          setSessionKey((key) => key + 1);
        }
        setToken(readToken());
        setUser(stored);
      }),
    [],
  );

  // Saves run one at a time so a failure rolls back to the last saved theme, never a pending pick.
  const themeSaves = React.useRef<Promise<unknown>>(Promise.resolve());
  /** Resolves false when the save failed and the theme went back. */
  const handleThemeChange = React.useCallback(
    (selected: ThemeSelection): Promise<boolean> => {
      const save = ++latestThemeSave.current;
      // A pick belongs to the account that made it: once that account has signed out, or another has signed in, it's
      // neither sent nor confirmed, and a refusal of it signs no one out.
      const account = readUser()?.id;
      latestThemeSaveAccount.current = account;
      const stillSignedIn = () => Boolean(readToken()) && readUser()?.id === account;
      setThemeSelection(selected);
      const goBack = () => {
        settledThemeSave.current = save;
        if (save === latestThemeSave.current) setThemeSelection(confirmedTheme.current);
        return false;
      };
      const result = themeSaves.current.then(async () => {
        if (!stillSignedIn()) return goBack();
        try {
          await settingsApi.updateTheme({ theme: selected });
        } catch (err) {
          goBack();
          if (err instanceof UnauthorizedError && stillSignedIn()) handleUnauthorized();
          return false;
        }
        if (!stillSignedIn()) return goBack();
        settledThemeSave.current = succeededThemeSave.current = save;
        confirmedTheme.current = confirmSavedTheme(selected);
        // Back on screen if something replaced it meanwhile, such as another account's theme between two sign-ins.
        if (save === latestThemeSave.current) setThemeSelection(selected);
        return true;
      });
      themeSaves.current = result;
      return result;
    },
    [handleUnauthorized],
  );

  // Rejects, leaving the user signed in, when the server didn't confirm the session ended.
  const handleLogout = async () => {
    await authApi.logout();
    resetCustomWidgets();
    resetTools();
    resetUserPrinters();
    clearToken();
    resetToolsView();
    resetBookmarks();
    clearUser();
    setToken(null);
    setUser(null);
  };

  // PATCH /profile doesn't reissue a token, so only the local user object changes.
  const handleUserUpdated = (updatedUser: AuthUser) => {
    userRevision.current += 1;
    storeUser(updatedUser);
    setUser(updatedUser);
  };

  // Renewed on time from the token's own expiry, and checked again whenever the page comes back: timers don't run
  // while a computer sleeps, and a homepage tab is opened fresh each time rather than left running.
  React.useEffect(() => {
    if (!token || restoring) return;
    const dueAt = refreshDueAt(token);
    let timer: number | undefined;
    let active = true;
    const check = async () => {
      window.clearTimeout(timer);
      const wait = dueAt - Date.now();
      if (wait > 0) {
        timer = window.setTimeout(check, Math.min(wait, MAX_TIMER_MS));
        return;
      }
      const outcome = await renew();
      if (!active) return;
      window.clearTimeout(timer);
      if (outcome === "unreachable") timer = window.setTimeout(check, REFRESH_RETRY_MS);
      else if (outcome === "signed-out") expireSession();
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") void check();
    };
    void check();
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    window.addEventListener("online", onVisible);
    return () => {
      active = false;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
      window.removeEventListener("online", onVisible);
    };
  }, [token, restoring, renew, expireSession]);

  // Shared by both branches so the toast survives the swap to AuthPage.
  const sessionExpiredToast = (
    <Snackbar
      open={showExpiredToast}
      autoHideDuration={5000}
      onClose={() => setShowExpiredToast(false)}
      anchorOrigin={{ vertical: "bottom", horizontal: "center" }}
    >
      <Alert onClose={() => setShowExpiredToast(false)} severity="error" variant="filled" sx={{ width: "100%" }}>
        {t("shell.sessionExpired")}
      </Alert>
    </Snackbar>
  );

  // Finishes a single sign-on even with a session already here, e.g. from another tab.
  const isOidcCallbackPath = typeof window !== "undefined" && window.location.pathname === "/oidc-callback";
  if (restoring) {
    return (
      <ThemeProvider theme={muiTheme}>
        <CssBaseline />
        <Box sx={{ background: (theme) => theme.thingport.pageBackground, minHeight: "100vh" }} />
      </ThemeProvider>
    );
  }
  if ((authRequired && !token) || isOidcCallbackPath) {
    // Outside the router, so these pre-login links are matched against window.location.
    const isVerifyEmailPath = typeof window !== "undefined" && window.location.pathname === "/verify-email";
    // Thingport Grab's approval page or a bookmarklet import, reached signed out: single sign-on comes back here.
    rememberReturnPath();
    const isResetPasswordPath = typeof window !== "undefined" && window.location.pathname === "/reset-password";
    const inviteParams =
      typeof window !== "undefined" && window.location.pathname === "/register"
        ? new URLSearchParams(window.location.search)
        : null;
    const invite = inviteParams?.get("invite")
      ? { token: inviteParams.get("invite")!, email: inviteParams.get("email") ?? "" }
      : null;
    const healthUnavailable = !isOidcCallbackPath && !isVerifyEmailPath && !isResetPasswordPath && health === null;
    return (
      <ThemeProvider theme={muiTheme}>
        <CssBaseline />
        <Box
          sx={{
            background: (theme) => theme.thingport.pageBackground,
            minHeight: "100vh",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            p: 2,
          }}
        >
          {isOidcCallbackPath ? (
            <OidcCallbackPage onSuccess={handleLogin} />
          ) : isVerifyEmailPath ? (
            <VerifyEmailPage onSuccess={handleLogin} />
          ) : isResetPasswordPath ? (
            <ResetPasswordPage onSuccess={handleLogin} />
          ) : healthUnavailable ? (
            healthLoading ? (
              <CircularProgress aria-label={t("common:loading")} />
            ) : (
              <Alert
                severity="error"
                action={
                  <Button color="inherit" size="small" onClick={loadHealth}>
                    {t("common:retry")}
                  </Button>
                }
              >
                {t("auth.apiOffline")}
              </Alert>
            )
          ) : (
            <AuthPage
              onSuccess={handleLogin}
              apiUp={apiUp}
              allowRegistrations={health?.allow_registrations ?? true}
              emailPasswordEnabled={health?.email_password_enabled ?? true}
              passwordResetEnabled={health?.password_reset_enabled ?? false}
              invite={invite}
              oidcProviders={health?.oidc_providers}
            />
          )}
        </Box>
        {sessionExpiredToast}
      </ThemeProvider>
    );
  }

  return (
    <>
      <BrowserRouter>
        <ScrollReset />
        <AppShell
          key={sessionKey}
          isAdmin={isAdmin}
          user={user}
          apiUp={apiUp}
          previewMode={previewMode}
          setPreviewMode={setPreviewMode}
          themeSelection={themeSelection}
          onThemeChange={handleThemeChange}
          resolvedTheme={resolvedTheme}
          muiTheme={muiTheme}
          onUnauthorized={handleUnauthorized}
          onLogout={handleLogout}
          onUserUpdated={handleUserUpdated}
        />
      </BrowserRouter>
      <ThemeProvider theme={muiTheme}>{sessionExpiredToast}</ThemeProvider>
    </>
  );
}
