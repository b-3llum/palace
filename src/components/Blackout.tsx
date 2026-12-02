import { useEffect } from "react";
import type { JSX } from "react";

export function Blackout(): JSX.Element {
  useEffect(() => {
    const prevBody = document.body.style.background;
    const prevHtml = document.documentElement.style.background;
    document.body.style.background = "#000000";
    document.documentElement.style.background = "#000000";
    return () => {
      document.body.style.background = prevBody;
      document.documentElement.style.background = prevHtml;
    };
  }, []);
  return (
    <div
      style={{ position: "fixed", inset: 0, background: "#000000", cursor: "none" }}
    />
  );
}
