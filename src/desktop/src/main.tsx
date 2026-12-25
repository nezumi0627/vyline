import { tr as uiText } from "@/i18n";
import { Component, type ErrorInfo, type ReactNode } from "react";
import { createRoot as createReactRoot, type Root } from "react-dom/client";
import "./index.css";
import { App } from "./App.js";
import { useStore } from "./lib/store.js";
import { useAuthStore } from "./stores/authStore.js";
import { useDraftStore } from "./stores/draftStore.js";
import { useThemeStore } from "./stores/themeStore.js";
import { hydrateDismissedChatState } from "./utils/dismissedChats.js";
import { hydrateHiddenChats } from "./hooks/useHiddenChats.js";
import { hydrateTosConsent } from "./lib/tosConsent.js";
import { hydrateBetaConsent } from "./lib/betaConsent.js";
import { initializeI18n } from "./i18n/index.js";
import { registerServiceWorker } from "./lib/pushClient.js";

// 起動フェーズ計測 (docs/performance.md 参照)。挙動は変えず Performance API に
// マークを残すだけ。結果はコンソールと window.__vylineStartupPerf で確認できる。
const startupMarks: Array<[string, number]> = [];
function markStartupPhase(name: string): void {
  try {
    performance.mark(name);
    startupMarks.push([name, performance.now()]);
  } catch {
    // Performance API が無い環境では計測しない。
  }
}
function reportStartupPerf(): void {
  try {
    const phases: Record<string, number> = {};
    for (let i = 1; i < startupMarks.length; i++) {
      const [prevName, prevAt] = startupMarks[i - 1]!;
      const [name, at] = startupMarks[i]!;
      phases[`${prevName} -> ${name}`] = Math.round(at - prevAt);
    }
    const totalMs =
      startupMarks.length > 1
        ? Math.round(startupMarks[startupMarks.length - 1]![1] - startupMarks[0]![1])
        : 0;
    (window as unknown as { __vylineStartupPerf?: unknown }).__vylineStartupPerf = {
      marks: startupMarks,
      phases,
      totalMs,
    };
    console.info("[vyline] startup perf (ms)", { ...phases, total: totalMs });
  } catch {
    // 計測の失敗で起動を止めない。
  }
}
registerServiceWorker();
markStartupPhase("vyline:boot");

const root = document.getElementById("root");
if (!root) throw new Error("no #root element");

class RootErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("Vyline render failed", error, info.componentStack);
  }

  render() {
    if (this.state.error) {
      return (
        <main
          role="alert"
          className="flex min-h-screen flex-col items-center justify-center gap-3 bg-background p-6 text-foreground"
        >
          <h1 className="text-lg font-semibold">{uiText("Vylineの画面を表示できません")}</h1>
          <p className="text-sm text-muted-foreground">
            {uiText("再読み込みしても解決しない場合は、ログを確認してください。")}{" "}
          </p>
          <button
            type="button"
            className="rounded-md bg-primary px-4 py-2 text-primary-foreground"
            onClick={() => window.location.reload()}
          >
            {uiText("再読み込み")}{" "}
          </button>
        </main>
      );
    }
    return this.props.children;
  }
}

const appRoot: Root = import.meta.hot?.data.appRoot ?? createReactRoot(root);
let disposed = false;
if (import.meta.hot) import.meta.hot.data.appRoot = appRoot;
appRoot.render(
  <div
    role="status"
    aria-live="polite"
    className="flex min-h-screen items-center justify-center bg-background text-foreground"
  >
    {uiText("Vyline を準備しています…")}{" "}
  </div>,
);

const stores = [useAuthStore, useDraftStore, useThemeStore, useStore];
let startupInitializationFailed = false;
import.meta.hot?.dispose(() => {
  disposed = true;
});
void Promise.all(stores.map((store) => Promise.resolve(store.persist.rehydrate())))
  .then(async () => {
    markStartupPhase("vyline:stores-rehydrated");
    await initializeI18n(useStore.getState().settings.uiLanguage);
    markStartupPhase("vyline:i18n-ready");
    await Promise.all([hydrateTosConsent(), hydrateBetaConsent()]);
    await Promise.all([hydrateDismissedChatState(), hydrateHiddenChats()]);
    markStartupPhase("vyline:hydrated");
  })
  .catch(() => {
    startupInitializationFailed = true;
    // Do not log the raw exception: hydration errors may contain local data.
    console.error("Vyline startup initialization failed");
  })
  .then(() => {
    if (disposed) return;
    appRoot.render(
      startupInitializationFailed ? (
        <main
          role="alert"
          className="flex min-h-screen flex-col items-center justify-center gap-3 bg-background p-6 text-foreground"
        >
          <h1 className="text-lg font-semibold">{uiText("Vylineの画面を表示できません")}</h1>
          <p className="max-w-md text-center text-sm text-muted-foreground">
            {uiText("再読み込みしても解決しない場合は、ログを確認してください。")}
          </p>
          <button
            type="button"
            className="rounded-md bg-primary px-4 py-2 text-primary-foreground"
            onClick={() => window.location.reload()}
          >
            {uiText("再読み込み")}{" "}
          </button>
        </main>
      ) : (
        <RootErrorBoundary>
          <App />
        </RootErrorBoundary>
      ),
    );
    // rAF は描画前に発火するため二重に挟み、初回描画後に寄せる。
    // ただし React の遅延ロード完了までは待たない近似値である。
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        markStartupPhase("vyline:first-frame");
        reportStartupPerf();
      });
    });
  });
