import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import "./index.css";
import App from "./App";
import { FocusOverlay } from "./components/FocusOverlay";

/** Focus overlays are created with url `/focus-overlay` and label `focus-overlay-{n}`. */
function isOverlayWindow(): boolean {
  if (window.location.pathname.replace(/\/+$/, "") === "/focus-overlay") return true;
  try {
    return getCurrentWebviewWindow().label.startsWith("focus-overlay-");
  } catch {
    return false; // not running inside Tauri (e.g. plain `vite` in a browser)
  }
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>{isOverlayWindow() ? <FocusOverlay /> : <App />}</StrictMode>,
);
