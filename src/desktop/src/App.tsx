import { type ComponentType, lazy, Suspense } from "react";
import { usePathname } from "./lib/navigation.js";
import { VylineApp } from "./pages/VylineApp.js";
import { useUiLanguage } from "./i18n/index.js";

// VylineApp は起動時に必ずマウントされるルート (/*) なので lazy 化しない。
// lazy にすると描画直前に chunk 取得・評価の直列フェーズが増え、計測で起動が悪化した。
const LoginPage = lazy(() =>
  import("./pages/LoginPage.js").then((module) => ({ default: module.LoginPage })),
);
const SubdevicePage = lazy(() =>
  import("./pages/SubdevicePage.js").then((module) => ({ default: module.SubdevicePage })),
);
// デモページ (PR 動画撮影・UI カタログ用) は開発時のみ使う。
// 本番ビルドでは NODE_ENV の条件が false になり、ルートもチャンクも残らない。
const PrDemoPage =
  process.env.NODE_ENV !== "production"
    ? lazy(() => import("./pages/PrDemoPage.js").then((module) => ({ default: module.PrDemoPage })))
    : null;
const UiCatalogPage =
  process.env.NODE_ENV !== "production"
    ? lazy(() =>
        import("./pages/UiCatalogPage.js").then((module) => ({ default: module.UiCatalogPage })),
      )
    : null;
const SquareDemoPage =
  process.env.NODE_ENV !== "production"
    ? lazy(() =>
        import("./pages/SquareDemoPage.js").then((module) => ({
          default: module.SquareDemoPage,
        })),
      )
    : null;

const pages: Record<string, ComponentType> = {
  ...(PrDemoPage ? { "/pr-demo": PrDemoPage } : {}),
  ...(SquareDemoPage ? { "/square-demo": SquareDemoPage } : {}),
  ...(UiCatalogPage ? { "/ui-catalog": UiCatalogPage } : {}),
  "/login": LoginPage,
  "/subdevice": SubdevicePage,
};

export function App() {
  // 大文字小文字と末尾の / は区別しない
  const Page = pages[usePathname().toLowerCase().replace(/\/+$/, "")] ?? VylineApp;
  // Subscribe once at the router root so non-hook leaf components also refresh
  // when the locale changes; active chat and draft stores are left untouched.
  useUiLanguage();
  return (
    <Suspense fallback={null}>
      <Page />
    </Suspense>
  );
}
