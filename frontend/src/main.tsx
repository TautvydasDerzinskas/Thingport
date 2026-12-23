import React from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import "./i18n";

const el = document.getElementById("root");
if (!el) throw new Error("#root not found");
const root = createRoot(el);

// A share link's page is an app of its own: whoever opens it gets that one model and nothing of the rest, signed in or
// not, so no session is read, and the app's own code isn't fetched.
const load = /^\/s(\/|$)/.test(window.location.pathname) ? () => import("./pages/SharedPage") : () => import("./App");
void load().then(({ default: Page }) =>
  root.render(
    <React.StrictMode>
      <Page />
    </React.StrictMode>,
  ),
);
