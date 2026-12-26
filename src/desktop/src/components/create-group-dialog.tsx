import { tr as uiText } from "@/i18n";
import { useEffect, useMemo, useState } from "react";
import { api } from "@/api/client";
import { useStore, displayName, shouldMaskStreamerAvatars } from "@/lib/store";
import { Avatar } from "@/components/vy-ui";
import { IconCheck, IconClose, IconUsers } from "@/components/icons";

export function CreateGroupDialog({ onClose }: { onClose: () => void }) {
  const accountId = useStore((s) => s.accountId);
  const chats = useStore((s) => s.chats);
  const streamerSettings = useStore((s) => s.settings);
  const streamerMode = streamerSettings.streamerMode;
  const openChat = useStore((s) => s.openChat);
  const refreshChats = useStore((s) => s.refreshChats);

  const friends = useMemo(() => chats.filter((c) => c.type === "friend" && !c.hidden), [chats]);

  const [name, setName] = useState("");
  const [mode, setMode] = useState<"group" | "room">("group");
  const [pictureFile, setPictureFile] = useState<File | null>(null);
  const picturePreview = useMemo(
    () => (pictureFile ? URL.createObjectURL(pictureFile) : ""),
    [pictureFile],
  );
  useEffect(
    () => () => {
      if (picturePreview) URL.revokeObjectURL(picturePreview);
    },
    [picturePreview],
  );
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [banned, setBanned] = useState(false);
  const [unlocking, setUnlocking] = useState(false);

  useEffect(() => {
    if (!accountId) return;
    void api.line.getFeatureLocks(accountId).then((res) => {
      if (res.ok && res.locks?.createGroupBanned) setBanned(true);
    });
  }, [accountId]);

  const handleUnlock = async () => {
    if (!accountId || unlocking) return;
    if (
      !window.confirm(
        uiText(
          "グループ作成の禁止を解除しますか？\n（ABUSE_BLOCK のリスクがあるため自己責任でお願いします）",
        ),
      )
    )
      return;
    setUnlocking(true);
    try {
      const res = await api.line.releaseCreateGroupBan(accountId);
      if (res.ok && !res.locks?.createGroupBanned) {
        setBanned(false);
        setMsg("グループ作成の禁止を解除しました");
      } else {
        setMsg("解除に失敗しました");
      }
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setUnlocking(false);
    }
  };

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return friends;
    return friends.filter((f) => displayName(f, streamerMode).toLowerCase().includes(q));
  }, [friends, query, streamerMode]);

  const toggle = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const create = async () => {
    if (!accountId || banned || busy) return;
    const mids = [...selected];
    if (mids.length === 0) {
      setMsg("メンバーを1人以上選んでください");
      return;
    }
    setBusy(true);
    setMsg(null);
    try {
      const res = await api.line.createGroup(accountId, name.trim() || "グループ", mids, mode);
      if (!res.ok || !res.chat) {
        if (res.createGroupBanned || res.code === "CREATE_GROUP_BANNED") {
          setBanned(true);
          setMsg("グループ作成は永久に無効化されています（ABUSE_BLOCK / BAN 防止）");
        } else {
          setMsg(res.error ?? "作成に失敗しました");
        }
        return;
      }
      if (pictureFile) {
        try {
          await api.line.updateChatPicture(
            accountId,
            res.chat.chatMid,
            await pictureFile.arrayBuffer(),
            pictureFile.type,
          );
        } catch (error) {
          useStore
            .getState()
            .showNotice(
              `グループは作成しましたが、画像を設定できませんでした: ${error instanceof Error ? error.message : "更新失敗"}`,
            );
        }
      }
      await refreshChats();
      openChat(res.chat.chatMid);
      onClose();
    } catch (err) {
      const text = err instanceof Error ? err.message : String(err);
      if (text.includes("CREATE_GROUP_BANNED") || text.includes("ABUSE_BLOCK")) {
        setBanned(true);
        setMsg("グループ作成は永久に無効化されています（ABUSE_BLOCK / BAN 防止）");
      } else {
        setMsg(text);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="vy-fade-in fixed inset-0 z-[70] flex items-end justify-center bg-black/50 p-4 sm:items-center"
      role="dialog"
      aria-modal="true"
      aria-label={uiText("グループを作成")}
      onClick={onClose}
    >
      <div
        className="vy-scale-in flex max-h-[min(640px,90dvh)] w-full max-w-md flex-col overflow-hidden rounded-2xl border border-[var(--vy-border)] bg-[var(--vy-surface)] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-[var(--vy-border)] px-4 py-3">
          <div className="flex items-center gap-2">
            <IconUsers size={18} style={{ color: "var(--vy-accent)" }} />
            <h2 className="text-sm font-semibold">{uiText("グループを作成")}</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={uiText("閉じる")}
            className="flex h-11 w-11 items-center justify-center rounded-full text-[var(--vy-text-dim)] hover:bg-[var(--vy-surface-2)]"
          >
            <IconClose size={16} />
          </button>
        </div>

        {banned ? (
          <div className="space-y-2 p-5">
            <p className="text-sm font-medium text-[var(--vy-danger)]">
              {uiText("グループ作成は利用できません")}{" "}
            </p>
            <p className="text-xs leading-relaxed text-[var(--vy-text-dim)]">
              {uiText(
                "LINE から ABUSE_BLOCK が返ったため、アカウント BAN を避ける目的でグループ作成を無効化しています。",
              )}{" "}
            </p>
            <div className="flex gap-2 pt-2">
              <button
                type="button"
                onClick={onClose}
                className="flex-1 rounded-xl py-2.5 text-sm font-semibold text-[var(--vy-accent-contrast)]"
                style={{ background: "var(--vy-accent)" }}
              >
                {uiText("閉じる")}{" "}
              </button>
              <button
                type="button"
                disabled={unlocking}
                onClick={() => void handleUnlock()}
                className="flex-1 rounded-xl border border-[var(--vy-danger)] py-2.5 text-sm font-medium text-[var(--vy-danger)] transition-colors hover:bg-[color-mix(in_oklab,var(--vy-danger)_12%,transparent)] disabled:opacity-50"
              >
                {unlocking ? "解除中…" : "解除する (自己責任)"}
              </button>
            </div>
            {msg && <p className="text-xs text-[var(--vy-text-dim)]">{msg}</p>}
          </div>
        ) : (
          <>
            <div className="space-y-3 border-b border-[var(--vy-border)] px-4 py-3">
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={uiText("グループ名（任意）")}
                className="w-full rounded-xl border border-[var(--vy-border)] bg-[var(--vy-surface-2)] px-3 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-[var(--vy-accent)]"
              />
              <fieldset className="space-y-2">
                <legend className="text-xs font-semibold text-[var(--vy-text-dim)]">
                  {uiText("参加方法")}{" "}
                </legend>
                <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-[var(--vy-border)] bg-[var(--vy-surface-2)] p-3 text-sm">
                  <input
                    type="radio"
                    name="group-create-mode"
                    checked={mode === "group"}
                    onChange={() => setMode("group")}
                    className="mt-0.5 accent-[var(--vy-accent)]"
                  />
                  <span>
                    <span className="block font-medium">{uiText("グループ招待")}</span>
                    <span className="mt-0.5 block text-xs leading-relaxed text-[var(--vy-text-dim)]">
                      {uiText("招待を送り、相手が参加するとメンバーになります。")}{" "}
                    </span>
                  </span>
                </label>
                <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-[var(--vy-border)] bg-[var(--vy-surface-2)] p-3 text-sm">
                  <input
                    type="radio"
                    name="group-create-mode"
                    checked={mode === "room"}
                    onChange={() => setMode("room")}
                    className="mt-0.5 accent-[var(--vy-accent)]"
                  />
                  <span>
                    <span className="block font-medium">
                      {uiText("招待なしで追加（複数人トーク）")}
                    </span>
                    <span className="mt-0.5 block text-xs leading-relaxed text-[var(--vy-text-dim)]">
                      {uiText(
                        "選んだ友だちを参加済みメンバーとして作成します。グループ招待とは別のトーク形式です。",
                      )}{" "}
                    </span>
                  </span>
                </label>
              </fieldset>
              <label className="flex cursor-pointer items-center gap-3 rounded-xl border border-[var(--vy-border)] bg-[var(--vy-surface-2)] px-3 py-2.5 text-sm">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-full bg-[var(--vy-surface)] text-lg">
                  {pictureFile ? (
                    <img
                      src={picturePreview}
                      alt={uiText("")}
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    "＋"
                  )}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block font-medium">{uiText("グループアイコン")}</span>
                  <span className="block truncate text-xs text-[var(--vy-text-dim)]">
                    {pictureFile?.name ?? "画像を選択（5MB以下）"}
                  </span>
                </span>
                <input
                  type="file"
                  accept="image/*"
                  className="sr-only"
                  onChange={(event) => {
                    const file = event.currentTarget.files?.[0] ?? null;
                    if (file && (!file.type.startsWith("image/") || file.size > 5 * 1024 * 1024)) {
                      setMsg("画像は5MB以下の画像ファイルを選択してください");
                      event.currentTarget.value = "";
                      return;
                    }
                    setPictureFile(file);
                  }}
                />
              </label>
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={uiText("友だちを検索")}
                className="w-full rounded-xl border border-[var(--vy-border)] bg-[var(--vy-surface-2)] px-3 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-[var(--vy-accent)]"
              />
              <p className="text-[11px] text-[var(--vy-text-dim)]">
                {uiText("選択中")} {selected.size} {uiText("人")}
              </p>
            </div>

            <div className="vy-scroll min-h-0 flex-1 overflow-y-auto">
              {filtered.length === 0 ? (
                <p className="px-4 py-8 text-center text-xs text-[var(--vy-text-dim)]">
                  {uiText("追加できる友だちがありません")}{" "}
                </p>
              ) : (
                filtered.map((f) => {
                  const on = selected.has(f.id);
                  return (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => toggle(f.id)}
                      className="flex w-full items-center gap-3 px-4 py-2.5 text-left transition-colors hover:bg-[var(--vy-surface-2)]"
                    >
                      <Avatar
                        glyph={shouldMaskStreamerAvatars(streamerMode) ? "•" : f.avatar}
                        color={f.color}
                        size={40}
                        imageUrl={shouldMaskStreamerAvatars(streamerMode) ? undefined : f.avatarUrl}
                      />
                      <span className="min-w-0 flex-1 truncate text-sm font-medium">
                        {displayName(f, streamerMode)}
                      </span>
                      <span
                        className="flex h-5 w-5 items-center justify-center rounded-full border text-[11px]"
                        style={
                          on
                            ? {
                                background: "var(--vy-accent)",
                                borderColor: "var(--vy-accent)",
                                color: "var(--vy-accent-contrast)",
                              }
                            : { borderColor: "var(--vy-border)" }
                        }
                      >
                        {on ? <IconCheck size={12} /> : null}
                      </span>
                    </button>
                  );
                })
              )}
            </div>

            <div className="border-t border-[var(--vy-border)] p-4">
              {msg && <p className="mb-2 text-xs text-[var(--vy-danger)]">{msg}</p>}
              <button
                type="button"
                disabled={busy || selected.size === 0}
                onClick={() => void create()}
                className="w-full rounded-xl py-2.5 text-sm font-semibold text-[var(--vy-accent-contrast)] disabled:opacity-40"
                style={{ background: "var(--vy-accent)" }}
              >
                {busy ? "作成中…" : mode === "room" ? "複数人トークを作成" : "グループを作成"}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
