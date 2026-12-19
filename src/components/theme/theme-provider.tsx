import { ThemeProvider as NextThemesProvider } from "next-themes";
import type { ReactNode } from "react";

/** Storage key + FOUC script in index.html must stay in sync. */
export const THEME_STORAGE_KEY = "netport-theme";

/**
 * Applies Lake & Signal dark tokens via the Tailwind `dark` class on `<html>`.
 * Preference: light | dark | system (OS prefers-color-scheme).
 */
export function ThemeProvider({ children }: { children: ReactNode }) {
  return (
    <NextThemesProvider
      attribute="class"
      defaultTheme="system"
      enableSystem
      storageKey={THEME_STORAGE_KEY}
      disableTransitionOnChange
    >
      {children}
    </NextThemesProvider>
  );
}
