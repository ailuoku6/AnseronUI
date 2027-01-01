import type { Page } from "@anseronui/ui";
import type { PlatformExtensions } from "./extensions.js";
import { BrowserPageStack } from "./page-stack.js";
import { BrowserReferenceHost } from "./reference-host.js";

/** Mount the standalone app with a fresh set of plugin extensions for each page. */
export function mountBrowserApp(container: HTMLElement, pages: readonly Page<any>[],
  makeExtensions: () => PlatformExtensions, initialPage = "home") {
  const stack = new BrowserPageStack(container, async (root, page, router) => {
    const entry = pages.find(item => item.name === page);
    if (!entry) throw new Error(`Unknown page: ${page}`);
    const host = new BrowserReferenceHost(root, entry, undefined, { ...makeExtensions(), router });
    await host.mount(page, root.clientWidth, root.clientHeight);
    return host;
  });
  const resize = () => { void stack.resize(); };
  const back = async (event: KeyboardEvent) => {
    if (event.key !== "Escape" && event.key !== "BrowserBack") return;
    if (await stack.handleBackPress()) event.preventDefault();
  };
  window.addEventListener("resize", resize);
  window.addEventListener("keydown", back);
  stack.router.load(initialPage);
  return {
    stack,
    destroy() {
      window.removeEventListener("resize", resize);
      window.removeEventListener("keydown", back);
      return stack.destroy();
    },
  };
}
