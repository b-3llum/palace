import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import "./index.css";
import App from "./App";
import { Blackout } from "./components/Blackout";

/** Secondary-monitor overlays are created with url `/blackout` and label `blackout-{n}`. */
function isBlackoutWindow(): boolean {
  if (window.location.pathname.replace(/\/+$/, "") === "/blackout") return true;
  try {
    return getCurrentWebviewWindow().label.startsWith("blackout-");
  } catch {
    return false; // not running inside Tauri (e.g. plain `vite` in a browser)
  }
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>{isBlackoutWindow() ? <Blackout /> : <App />}</StrictMode>,
);
