import React from "react";
import CssBaseline from "@mui/material/CssBaseline";
import { ThemeProvider } from "@mui/material/styles";
import { ToastProvider } from "../../components/ToastProvider";
import { useAccentColor } from "../../hooks/useAccentColor";
import { useResolvedTheme } from "../../hooks/useResolvedTheme";
import { buildTheme } from "../../theme";
import { paintPageRoot, readCachedTheme } from "../../utils/themeCache";
import SharedModelPage from "./SharedModelPage";

/** `/s/<token>`: what a share link opens. All of the app there is for whoever has it: no menu, no search, no sign-in and
 *  nothing that leads to the rest of the instance. */
export default function SharedApp() {
  // This browser's own theme if it has used the app, else what the system is set to.
  const resolved = useResolvedTheme(readCachedTheme() ?? "system");
  const accent = useAccentColor();
  const theme = React.useMemo(() => buildTheme(resolved, accent), [resolved, accent]);
  React.useLayoutEffect(() => paintPageRoot(theme.thingport.pageBackground), [theme]);

  React.useEffect(() => {
    // Not for search engines, and the address, which is the key, isn't passed on to the sites it links to.
    const tags = [
      ["robots", "noindex, nofollow"],
      ["referrer", "no-referrer"],
    ].map(([name, content]) => {
      const meta = document.createElement("meta");
      meta.name = name;
      meta.content = content;
      document.head.append(meta);
      return meta;
    });
    return () => tags.forEach((meta) => meta.remove());
  }, []);

  return (
    <ThemeProvider theme={theme}>
      <CssBaseline />
      <ToastProvider>
        <SharedModelPage token={window.location.pathname.split("/")[2] ?? ""} />
      </ToastProvider>
    </ThemeProvider>
  );
}
