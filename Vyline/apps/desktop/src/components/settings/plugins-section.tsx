import { tr as uiText } from "@/i18n";
import { useCallback, useEffect, useRef, useState } from "react";
import { captureBackendFetch } from "@/api/client";
import { Toggle } from "@/components/vy-ui";
import { Row, Card, Section } from "@/components/settings/shared";

type InstalledPlugin = {
  id: string;
  name: string;
  version: string;
  description: string | null;
  author: { name: string; url?: string } | null;
  createdAt: string | null;
  license: string | null;
  permissions: string[];
  sha256: string;
  installedAt: number;
  enabled: boolean;
  active: boolean;
};

export function PluginsSection() {
  const [plugins, setPlugins] = useState<InstalledPlugin[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      const fetcher = captureBackendFetch();
      const res = await fetcher("/plugins");
      const json = (await res.json()) as { plugins?: InstalledPlugin[] };
      setPlugins(json.plugins ?? []);
    } catch {
      setMsg(uiText("プラグイン一覧を取得できませんでした"));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const install = async (file: File) => {
    setBusy("install");
    setMsg(null);
    try {
      const fetcher = captureBackendFetch();
      const res = await fetcher("/plugins/install", {
        method: "POST",
        body: file,
        headers: { "Content-Type": "application/zip" },
      });
      const json = (await res.json()) as { error?: string; activationError?: string | null };
      if (!res.ok) throw new Error(json.error ?? uiText("失敗"));
      setMsg(
        json.activationError
          ? uiText("インストールしましたが有効化に失敗しました")
          : uiText("プラグインをインストールしました"),
      );
      await load();
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const toggleEnabled = async (plugin: InstalledPlugin) => {
    setBusy(plugin.id);
    setMsg(null);
    try {
      const fetcher = captureBackendFetch();
      const res = await fetcher(
        `/plugins/${encodeURIComponent(plugin.id)}/${plugin.enabled ? "disable" : "enable"}`,
        { method: "POST" },
      );
      if (!res.ok) {
        const json = (await res.json()) as { error?: string };
        throw new Error(json.error ?? uiText("失敗"));
      }
      await load();
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const remove = async (plugin: InstalledPlugin) => {
    if (!window.confirm(uiText("プラグインを削除しますか？"))) return;
    setBusy(plugin.id);
    setMsg(null);
    try {
      const fetcher = captureBackendFetch();
      const res = await fetcher(`/plugins/${encodeURIComponent(plugin.id)}`, { method: "DELETE" });
      if (!res.ok) {
        const json = (await res.json()) as { error?: string };
        throw new Error(json.error ?? uiText("失敗"));
      }
      await load();
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Section
      title={uiText("プラグイン")}
      desc={uiText(
        "プラグインは Vyline と同じプロセスで動作します。信頼できるものだけをインストールしてください",
      )}
    >
      <Card>
        <Row
          title={uiText("プラグインをインストール")}
          desc={uiText("manifest.json を含む zip ファイルを選択します")}
        >
          <button
            type="button"
            disabled={busy === "install"}
            onClick={() => fileRef.current?.click()}
            className="rounded-lg bg-[var(--vy-accent)] px-3 py-1.5 text-xs font-semibold text-[var(--vy-accent-contrast)] disabled:opacity-50"
          >
            {busy === "install" ? uiText("処理中…") : uiText("zip を選択")}
          </button>
          <input
            ref={fileRef}
            type="file"
            accept=".zip,application/zip"
            className="hidden"
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) void install(file);
            }}
          />
        </Row>
      </Card>
      <div className="mt-4">
        <Card>
          {loading ? (
            <Row title={uiText("読み込み中…")}>
              <span />
            </Row>
          ) : plugins.length === 0 ? (
            <Row title={uiText("インストール済みのプラグインはありません")}>
              <span />
            </Row>
          ) : (
            plugins.map((plugin) => {
              const meta = [
                plugin.author ? `${uiText("作者")}: ${plugin.author.name}` : null,
                plugin.createdAt ? `${uiText("作成日")}: ${plugin.createdAt}` : null,
                `sha256: ${plugin.sha256.slice(0, 12)}…`,
                plugin.permissions.length > 0 ? plugin.permissions.join(", ") : null,
              ]
                .filter(Boolean)
                .join(" ・ ");
              return (
                <Row
                  key={plugin.id}
                  title={`${plugin.name} (${plugin.version})`}
                  desc={plugin.description ? `${plugin.description} — ${meta}` : meta}
                >
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={busy === plugin.id}
                      onClick={() => void remove(plugin)}
                      className="rounded-lg px-2 py-1 text-xs text-red-400 hover:bg-red-400/10 disabled:opacity-50"
                    >
                      {uiText("削除")}
                    </button>
                    <Toggle
                      checked={plugin.enabled}
                      onChange={() => void toggleEnabled(plugin)}
                      label={plugin.name}
                      disabled={busy === plugin.id}
                    />
                  </div>
                </Row>
              );
            })
          )}
        </Card>
      </div>
      {msg && <p className="mt-3 text-xs text-[var(--vy-text-dim)]">{msg}</p>}
    </Section>
  );
}
