import { lazy, Suspense } from "react";
import { BrowserRouter, Routes, Route } from "react-router-dom";
import { VylineApp } from "./pages/VylineApp.js";
import { useTranslation } from "react-i18next";

// VylineApp は起動時に必ずマウントされるルート (/*) なので lazy 化しない。
// lazy にすると描画直前に chunk 取得・評価の直列フェーズが増え、計測で起動が悪化した。
const LoginPage = lazy(() =>
  import("./pages/LoginPage.js").then((module) => ({ default: module.LoginPage })),
);
const SubdevicePage = lazy(() =>
  import("./pages/SubdevicePage.js").then((module) => ({ default: module.SubdevicePage })),
);
const PrDemoPage = lazy(() =>
  import("./pages/PrDemoPage.js").then((module) => ({ default: module.PrDemoPage })),
);
const UiCatalogPage = lazy(() =>
  import("./pages/UiCatalogPage.js").then((module) => ({ default: module.UiCatalogPage })),
);
const SquareDemoPage = lazy(() =>
  import("./pages/SquareDemoPage.js").then((module) => ({ default: module.SquareDemoPage })),
);

export function App() {
  // Subscribe once at the router root so non-hook leaf components also refresh
  // when the locale changes; active chat and draft stores are left untouched.
  useTranslation();
  return (
    <BrowserRouter>
      <Suspense fallback={null}>
        <Routes>
          <Route path="/pr-demo" element={<PrDemoPage />} />
          <Route path="/square-demo" element={<SquareDemoPage />} />
          <Route path="/ui-catalog" element={<UiCatalogPage />} />
          <Route path="/login" element={<LoginPage />} />
          <Route path="/subdevice" element={<SubdevicePage />} />
          <Route path="/*" element={<VylineApp />} />
        </Routes>
      </Suspense>
    </BrowserRouter>
  );
}
