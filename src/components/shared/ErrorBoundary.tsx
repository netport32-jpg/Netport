import { Component, type ReactNode } from "react";
import { isChunkError, reloadForNewVersion } from "@/lib/chunk-reload";

/**
 * Last line of defence: without it one broken page leaves the whole app blank. Plain markup on
 * purpose, so it still shows when a component or the router is what failed.
 */
export class ErrorBoundary extends Component<{ children: ReactNode }, { error: unknown }> {
  state: { error: unknown } = { error: null };

  static getDerivedStateFromError(error: unknown) {
    return { error: error ?? new Error("Unknown error") };
  }

  componentDidCatch(error: unknown) {
    if (isChunkError(error)) reloadForNewVersion();
  }

  render() {
    if (!this.state.error) return this.props.children;
    const chunk = isChunkError(this.state.error);
    return (
      <main className="grid min-h-screen place-items-center bg-background p-6 text-foreground">
        <div role="alert" className="max-w-sm text-center">
          <h1 className="text-xl font-semibold">{chunk ? "This page didn't load" : "Something went wrong"}</h1>
          <p className="mt-2 text-muted-foreground">
            {chunk ? "Check your connection, then reload to get the latest version." : "Reload the page. Your payments and account are not affected."}
          </p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="mt-5 min-h-11 rounded-md bg-primary px-5 font-medium text-primary-foreground"
          >
            Reload
          </button>
        </div>
      </main>
    );
  }
}
