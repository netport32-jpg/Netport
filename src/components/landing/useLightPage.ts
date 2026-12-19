import { useEffect } from "react";

/** NetPort's own website is light only. Puts the visitor's theme back when they move into the app. */
export function useLightPage(title?: string) {
  useEffect(() => {
    const root = document.documentElement;
    const wasDark = root.classList.contains("dark");
    const scheme = root.style.colorScheme;
    root.classList.remove("dark");
    root.style.colorScheme = "light";
    if (title) document.title = title;
    return () => {
      if (wasDark) root.classList.add("dark");
      root.style.colorScheme = scheme;
    };
  }, [title]);
}
