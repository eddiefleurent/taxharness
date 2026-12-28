import { act, createElement, StrictMode } from "react";
import type { Root } from "react-dom/client";
import { App } from "../../src/ui/App.js";
import type { AppLazyLoaders } from "../../src/ui/components/LazyBoundary.js";
import { WorkspaceBoundary } from "../../src/ui/LazyBoundaries.js";
import { Workspace } from "../../src/ui/workbench/Workspace.js";
import { actUntil } from "./act-settle.js";

export const preloadedAppLoaders: AppLazyLoaders = {
  workspaceBoundary: async () => ({ default: WorkspaceBoundary }),
  workspace: async () => ({ default: Workspace }),
};

export interface RenderPreloadedAppOptions {
  strictMode?: boolean;
  timeoutMs?: number;
}

export async function renderPreloadedApp(
  root: Root,
  container: { querySelector(selector: string): unknown },
  options: RenderPreloadedAppOptions = {},
): Promise<unknown> {
  const appElement = createElement(App, { lazyLoaders: preloadedAppLoaders });
  const element = options.strictMode ? createElement(StrictMode, null, appElement) : appElement;
  await act(async () => {
    root.render(element);
  });
  return actUntil(() => container.querySelector(".workspace"), options.timeoutMs);
}
