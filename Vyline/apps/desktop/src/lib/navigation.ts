import { startTransition, useEffect, useLayoutEffect, useState } from "react";

const listeners = new Set<() => void>();

/** 画面を移る。popstate はチャット履歴 (lib/store.ts) も購読しているので、ここでは発火させない。 */
export function navigate(path: string, options?: { replace?: boolean }): void {
  if (options?.replace) window.history.replaceState(null, "", path);
  else window.history.pushState(null, "", path);
  for (const listener of listeners) listener();
}

/** 今のパス。navigate() と、ブラウザの戻る・進むで変わる。 */
export function usePathname(): string {
  const [pathname, setPathname] = useState(() => window.location.pathname);
  useLayoutEffect(() => {
    // transition にして、遅延読み込みの間は前の画面を残す
    const update = () => startTransition(() => setPathname(window.location.pathname));
    listeners.add(update);
    window.addEventListener("popstate", update);
    return () => {
      listeners.delete(update);
      window.removeEventListener("popstate", update);
    };
  }, []);
  return pathname;
}

/** 描画されたら、履歴を増やさずに to へ移る。 */
export function Redirect({ to }: { to: string }): null {
  useEffect(() => navigate(to, { replace: true }), [to]);
  return null;
}
