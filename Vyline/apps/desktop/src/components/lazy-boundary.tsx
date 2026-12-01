import { tr as uiText } from "@/i18n";
import { Component, type ErrorInfo, type ReactNode } from "react";

type LazyBoundaryProps = { children: ReactNode; onClose?: () => void };

/**
 * React.lazy の chunk 取得失敗をこの場所に閉じ込める境界。
 * 失敗時にアプリ全体のエラー画面へ切り替わるのではなく、チャットを使い続けられる。
 */
export class LazyBoundary extends Component<LazyBoundaryProps, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("Vyline lazy chunk failed", error, info.componentStack);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div
        role="alert"
        className="vy-fade-in fixed inset-0 z-[80] flex items-center justify-center bg-black/50 p-4"
      >
        <div className="flex max-w-sm flex-col items-center gap-3 rounded-xl border border-[var(--vy-border)] bg-[var(--vy-surface)] p-5 text-center shadow-xl">
          <p className="text-sm text-[var(--vy-text)]">
            {uiText("画面の読み込みに失敗しました。ネットワークを確認してもう一度お試しください。")}
          </p>
          <button
            type="button"
            className="rounded-md bg-[var(--vy-accent)] px-4 py-2 text-sm font-semibold text-[var(--vy-accent-contrast)]"
            onClick={() => {
              this.setState({ failed: false });
              this.props.onClose?.();
            }}
          >
            {uiText("閉じる")}
          </button>
        </div>
      </div>
    );
  }
}
