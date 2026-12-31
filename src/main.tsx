import { createRoot } from "react-dom/client";
import "@fontsource-variable/archivo/wdth.css";
import "@fontsource/ibm-plex-mono/latin-400.css";
import "@fontsource/ibm-plex-mono/latin-500.css";
import App from "./App.tsx";
import { ErrorBoundary } from "@/components/shared/ErrorBoundary";
import { reloadForNewVersion } from "@/lib/chunk-reload";
import { markStaging } from "@/lib/staging";
import "./index.css";
import "@/lib/install-prompt";

// A tab opened before an update asks for files that no longer exist: fetch the new version.
window.addEventListener("vite:preloadError", (event) => {
  if (reloadForNewVersion()) event.preventDefault();
});

if (markStaging()) {
  createRoot(document.getElementById("root")!).render(
    <ErrorBoundary>
      <App />
    </ErrorBoundary>,
  );
}
