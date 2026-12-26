import { tr as uiText, useUiLanguage } from "@/i18n";
import { lazy, memo, Suspense, useMemo, useState, useCallback, useRef, useEffect } from "react";
import {
  useStore,
  displayName,
  memberDisplayName,
  shouldMaskStreamerAvatars,
  sortChats,
  CHAT_SORT_LABELS,
  type Chat,
  type ChatSort,
} from "@/lib/store";
import { callPreviewLabel } from "../lib/callPreview.js";
import { chatListPreviewText } from "../lib/streamerDisplay.js";
import { formatChatListTime } from "../lib/chatDayLabels.js";
import { cn } from "@/lib/utils";
import { Avatar } from "@/components/vy-ui";
import { OfficialBadge } from "@/components/official-badge";
import { PremiumBadge } from "@/components/premium-badge";
import { MessageContextMenu, type MenuItem } from "@/components/message-context-menu";
import { LazyBoundary } from "@/components/lazy-boundary";
import { api } from "@/api/client";
import { betaFeatureIdForSetting, hasBetaFeatureConsent } from "@/lib/betaConsent";
import { useAuthStore } from "@/stores/authStore";
import {
  IconSearch,
  IconSettings,
  IconChat,
  IconPin,
  IconEyeOff,
  IconEye,
  IconBell,
  IconBellOff,
  IconSort,
  IconCheck,
  IconClose,
  IconPlus,
  IconBlock,
  IconCopy,
  IconMemo,
  IconLogout,
  IconChevron,
  IconUpdate,
} from "@/components/icons";
import type { MidSearchProfile } from "@/components/mid-search-profile";
import {
  checkForUpdates,
  getUpdateChannel,
  shouldShowUpdateNotification,
  type UpdateInfo,
} from "@/lib/updater";
import { requestSettingsSection } from "@/lib/settingsSection";

const CreateGroupDialog = lazy(() =>
  import("@/components/create-group-dialog").then((module) => ({
    default: module.CreateGroupDialog,
  })),
);
const MidSearchProfileDrawer = lazy(() =>
  import("@/components/mid-search-profile").then((module) => ({
    default: module.MidSearchProfileDrawer,
  })),
);

type Tab = "all" | "friend" | "group" | "hidden" | "official" | "openchat";

/** ブロックしてはいけない MID（公式 LINE アカウント等） */
const BLOCK_PROTECTED_MIDS = new Set(["u085311ecd9e3e3d74ae4c9f5437cbcb5"]);

const TABS: { key: Tab; label: string }[] = [
  { key: "all", label: "全体" },
  { key: "friend", label: "友だち" },
  { key: "group", label: "グループ" },
  { key: "official", label: "公式" },
  { key: "hidden", label: "非表示" },
  { key: "openchat", label: "OpenChat" },
];

const SORTS: ChatSort[] = ["recent", "unread", "custom"];

function buildPreviewMap(
  messages: ReturnType<typeof useStore.getState>["messages"],
  chats: Chat[],
  prev: Map<string, { text: string; time: number } | null>,
): Map<string, { text: string; time: number } | null> {
  const previewForMessage = (m: (typeof messages)[number]): string => {
    if (m.messageState.startsWith("revoked")) {
      if (m.revokedSnapshot)
        return uiText("取り消し済み: {{preview}}", {
          preview: previewForMessage(m.revokedSnapshot),
        });
      const last = m.history
        ? [...m.history].reverse().find((h) => h.state === "normal" || h.state === "edited")
        : undefined;
      return last?.text
        ? uiText("取り消し済み: {{preview}}", { preview: last.text })
        : uiText("取り消し済みのメッセージ");
    }
    if (m.kind === "sticker") return m.altText || `[${uiText("スタンプ")}]`;
    if (m.kind === "image") return `[${uiText("画像")}]`;
    if (m.kind === "video") return `[${uiText("動画")}]`;
    if (m.kind === "audio") return `[${uiText("音声メッセージ")}]`;
    if (m.kind === "file") return `[${m.file?.name || uiText("ファイル")}]`;
    if (m.kind === "flex" || m.kind === "rich")
      return (
        m.altText || m.text || (m.kind === "flex" ? "[Flex]" : `[${uiText("リッチメッセージ")}]`)
      );
    if (m.kind === "call") return uiText(callPreviewLabel(m.callMeta));
    if (m.kind === "emoji") return `[${uiText("絵文字")}]`;
    if (m.kind === "location") return `[${uiText("位置情報")}]`;
    if (m.kind === "contact") return `[${uiText("連絡先")}]`;
    if (m.kind === "system") return m.text ?? "";
    return m.text ?? "";
  };

  const lastByChat = new Map<string, (typeof messages)[number]>();
  for (const m of messages) {
    lastByChat.set(m.chatId, m);
  }
  const out = new Map<string, { text: string; time: number } | null>();
  for (const chat of chats) {
    const last = lastByChat.get(chat.id);
    // 前回と同内容なら前回のオブジェクトを使い ChatRow の memo を有効に保つ
    const prevEntry = prev?.get(chat.id);
    const stable = (text: string, time: number) =>
      prevEntry && prevEntry.text === text && prevEntry.time === time ? prevEntry : { text, time };
    const apiTime = chat.lastMessageTime ?? 0;
    if (!last) {
      // プレビュー文字が無くても最終メッセージ時刻があれば日時は出す
      out.set(
        chat.id,
        chat.lastMessagePreview || apiTime > 0
          ? stable(chat.lastMessagePreview ?? "", apiTime)
          : null,
      );
      continue;
    }
    let text = previewForMessage(last) || chat.lastMessagePreview || "";
    if (last.authorId === "me" && text) text = uiText("あなた: {{preview}}", { preview: text });
    out.set(chat.id, stable(text, Math.max(last.createdAt, apiTime)));
  }
  return out;
}

function moveId(order: string[], fromId: string, toId: string): string[] {
  if (fromId === toId) return order;
  const next = [...order];
  const from = next.indexOf(fromId);
  const to = next.indexOf(toId);
  if (from < 0 || to < 0) return order;
  next.splice(from, 1);
  next.splice(to, 0, fromId);
  return next;
}

function SidebarBase() {
  const language = useUiLanguage();
  const chats = useStore((s) => s.chats);
  const messages = useStore((s) => s.messages);
  const [createGroupOpen, setCreateGroupOpen] = useState(false);
  const [availableUpdate, setAvailableUpdate] = useState<UpdateInfo | null>(null);
  const activeChatId = useStore((s) => s.activeChatId);
  const openChat = useStore((s) => s.openChat);
  const setScreen = useStore((s) => s.setScreen);
  const streamerSettings = useStore((s) => s.settings);
  const updateChannel = getUpdateChannel(streamerSettings.receiveBetaUpdates ?? false);
  const updateNotificationsEnabled = streamerSettings.updateNotificationsEnabled ?? true;
  const streamerMode = streamerSettings.streamerMode;
  const sort = useStore((s) => s.settings.chatSort);
  const updateSetting = useStore((s) => s.updateSetting);
  const customOrder = useStore((s) => s.customOrder);
  const setCustomOrder = useStore((s) => s.setCustomOrder);
  const self = useStore((s) => s.self);

  useEffect(() => {
    let cancelled = false;
    if (!updateNotificationsEnabled) {
      setAvailableUpdate(null);
      return () => {
        cancelled = true;
      };
    }
    const refresh = () => {
      void checkForUpdates({ channel: updateChannel }).then((info) => {
        if (!cancelled)
          setAvailableUpdate(
            shouldShowUpdateNotification(updateNotificationsEnabled, info) ? info : null,
          );
      });
    };
    refresh();
    const timer = window.setInterval(refresh, 30 * 60_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [updateChannel, updateNotificationsEnabled]);

  const togglePin = useStore((s) => s.togglePin);
  const toggleHide = useStore((s) => s.toggleHide);
  const toggleMute = useStore((s) => s.toggleMute);
  const markChatRead = useStore((s) => s.markChatRead);
  const markAllChatsRead = useStore((s) => s.markAllChatsRead);
  const toggleChatReadDisabled = useStore((s) => s.toggleChatReadDisabled);
  const readDisabledMids = useStore((s) => s.readDisabledMids);

  const accountId = useStore((s) => s.accountId);
  const demoMode = useStore((s) => s.demoMode);
  const refreshChats = useStore((s) => s.refreshChats);
  const [tab, setTab] = useState<Tab>("all");
  const [squareEnabled, setSquareEnabled] = useState(false);
  const [squareRooms, setSquareRooms] = useState<
    Array<{ id: string; name?: string; parentSquareId?: string | null }>
  >([]);
  const [squareNames, setSquareNames] = useState<Record<string, string>>({});
  const [squareSearchResults, setSquareSearchResults] = useState<
    Array<{ mid: string; name: string; desc?: string }>
  >([]);
  const [squareNotice, setSquareNotice] = useState("");
  const [squareCreateOpen, setSquareCreateOpen] = useState(false);
  const [squareCreateName, setSquareCreateName] = useState("");
  const [squareCreateDescription, setSquareCreateDescription] = useState("");
  const [squareCreateBusy, setSquareCreateBusy] = useState(false);
  const [query, setQuery] = useState("");
  const midQuery = /^u[0-9a-f]{32}$/i.test(query.trim()) ? query.trim() : "";
  const [midProfile, setMidProfile] = useState<MidSearchProfile | null>(null);
  const [midProfileOpen, setMidProfileOpen] = useState(false);
  const [midLoading, setMidLoading] = useState(false);
  const [midAddBusy, setMidAddBusy] = useState(false);
  const [midNotice, setMidNotice] = useState("");
  const [sortOpen, setSortOpen] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number; chat: Chat } | null>(null);
  const [blockedSet, setBlockedSet] = useState<Set<string>>(new Set());
  const [blockBusy, setBlockBusy] = useState(false);
  const [dragId, setDragId] = useState<string | null>(null);
  /** ドラッグ中の一時順序（ストアは drop 時のみ更新してチラつきを防ぐ） */
  const [liveOrder, setLiveOrder] = useState<string[] | null>(null);
  const dragIdRef = useRef<string | null>(null);
  const liveOrderRef = useRef<string[] | null>(null);

  useEffect(() => {
    if (!midQuery || !accountId || midQuery === self.mid) {
      setMidProfileOpen(false);
      setMidProfile(null);
      setMidLoading(false);
      return;
    }
    let cancelled = false;
    setMidProfileOpen(false);
    setMidProfile(null);
    setMidNotice("");
    setMidLoading(true);
    const timer = window.setTimeout(() => {
      void api.line
        .contactProfile(accountId, midQuery)
        .then((response) => {
          if (cancelled) return;
          setMidProfile(
            response.ok && response.profile
              ? {
                  mid: midQuery,
                  displayName: response.profile.displayName,
                  thumbnailUrl: response.profile.thumbnailUrl,
                  statusMessage: response.profile.statusMessage,
                  backgroundUrl: response.profile.backgroundUrl,
                }
              : null,
          );
        })
        .catch(() => {
          if (!cancelled) setMidProfile(null);
        })
        .finally(() => {
          if (!cancelled) setMidLoading(false);
        });
    }, 350);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [midQuery, accountId, self.mid]);

  const previewMapRef = useRef<Map<string, { text: string; time: number } | null>>(new Map());
  const previewMap = useMemo(
    () => buildPreviewMap(messages, chats, previewMapRef.current),
    [messages, chats, language],
  );
  useEffect(() => {
    previewMapRef.current = previewMap;
  }, [previewMap]);

  const filtered = useMemo(() => {
    let list = chats;
    if (tab === "friend") list = chats.filter((c) => c.type === "friend" && !c.hidden && !c.left);
    else if (tab === "group")
      list = chats.filter((c) => c.type === "group" && !c.hidden && !c.left);
    else if (tab === "hidden") list = chats.filter((c) => c.hidden);
    else if (tab === "official") list = chats.filter((c) => c.isOfficial && !c.hidden && !c.left);
    else
      list = chats.filter(
        (c) => !c.hidden && (!c.left || (c.members != null && c.members.length > 0)),
      );

    if (tab === "openchat") list = [];
    if (query.trim() && tab !== "openchat") {
      const q = query.toLowerCase();
      list = list.filter(
        (c) => displayName(c, false).toLowerCase().includes(q) || c.id.toLowerCase().includes(q),
      );
    }
    // custom は messages 非依存にして再レンダーを減らす
    if (sort === "custom") {
      return sortChats(list, "custom", [], liveOrder ?? customOrder);
    }
    return sortChats(list, sort, messages, customOrder);
  }, [chats, tab, query, messages, sort, customOrder, liveOrder]);

  const refreshSquareRooms = useCallback(async () => {
    if (!accountId) return;
    try {
      const result = await api.line.squareOverview(accountId);
      if (!result.ok) throw new Error();
      setSquareRooms(result.rooms);
      setSquareNames(Object.fromEntries(result.squares.map((square) => [square.mid, square.name])));
      setSquareNotice(
        "stale" in result ? uiText("接続できないため保存済み一覧を表示しています") : "",
      );
    } catch {
      setSquareNotice(uiText("OpenChat一覧を取得できません。接続状態を確認してください"));
    }
  }, [accountId]);

  const createSquareRoom = useCallback(async () => {
    if (!accountId || !squareCreateName.trim() || squareCreateBusy) return;
    setSquareCreateBusy(true);
    setSquareNotice("");
    try {
      const result = await api.line.squareCreate(
        accountId,
        squareCreateName,
        squareCreateDescription,
      );
      if (!result.ok) throw new Error();
      setSquareRooms((rooms) => [
        ...rooms.filter((room) => room.id !== result.room.id),
        result.room,
      ]);
      setSquareNames((names) => ({ ...names, [result.square.mid]: result.square.name }));
      setSquareCreateOpen(false);
      setSquareCreateName("");
      setSquareCreateDescription("");
      window.dispatchEvent(
        new CustomEvent("vyline:square-room", {
          detail: {
            id: result.room.id,
            name: result.room.name,
            squareName: result.square.name,
          },
        }),
      );
    } catch {
      setSquareNotice(uiText("OpenChatを作成できませんでした。通信状態を確認してください"));
    } finally {
      setSquareCreateBusy(false);
    }
  }, [accountId, squareCreateBusy, squareCreateDescription, squareCreateName]);

  useEffect(() => {
    let cancelled = false;
    setSquareEnabled(false);
    setSquareRooms([]);
    setSquareNames({});
    setSquareNotice("");
    if (!accountId)
      return () => {
        cancelled = true;
      };
    const syncStatus = async () => {
      try {
        const status = await api.line.squareStatus(accountId);
        if (
          status.enabled &&
          !demoMode &&
          !hasBetaFeatureConsent(betaFeatureIdForSetting("betaOpenChatSquare"), "2")
        ) {
          await api.line.squareDisable(accountId);
          if (!cancelled) {
            setSquareEnabled(false);
            setSquareNotice(
              uiText(
                "OpenChatの説明が更新されたためOFFにしました。内容を確認して再度有効にしてください。",
              ),
            );
          }
          return;
        }
        if (!cancelled) setSquareEnabled(status.enabled);
        if (status.enabled && !cancelled) await refreshSquareRooms();
      } catch {
        if (!cancelled) setSquareNotice(uiText("OpenChat設定を読み込めません"));
      }
    };
    void syncStatus();
    const timer = window.setInterval(() => {
      if (!cancelled && document.visibilityState === "visible") void syncStatus();
    }, 5 * 60_000);
    const changed = () => {
      if (!cancelled) void syncStatus();
    };
    const visibilityChanged = () => {
      if (!cancelled && document.visibilityState === "visible") void syncStatus();
    };
    window.addEventListener("vyline:square-changed", changed);
    document.addEventListener("visibilitychange", visibilityChanged);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener("vyline:square-changed", changed);
      document.removeEventListener("visibilitychange", visibilityChanged);
    };
  }, [accountId, demoMode, refreshSquareRooms]);

  useEffect(() => {
    if (!squareEnabled && tab === "openchat") setTab("all");
  }, [squareEnabled, tab]);

  const visibleSquareRooms = useMemo(() => {
    const normalized = query.trim().toLocaleLowerCase();
    return normalized
      ? squareRooms.filter((room) =>
          `${room.name ?? ""} ${room.id} ${squareNames[room.parentSquareId ?? ""] ?? ""}`
            .toLocaleLowerCase()
            .includes(normalized),
        )
      : squareRooms;
  }, [query, squareRooms, squareNames]);

  useEffect(() => {
    let cancelled = false;
    const searchFailed = uiText(
      "OpenChat検索を実行できませんでした。少し待ってから再試行してください",
    );
    setSquareSearchResults([]);
    setSquareNotice((notice) => (notice === searchFailed ? "" : notice));
    if (!accountId || !squareEnabled || tab !== "openchat" || query.trim().length < 2)
      return () => {
        cancelled = true;
      };
    const timer = window.setTimeout(() => {
      void api.line
        .squareSearch(accountId, query.trim())
        .then((result) => {
          if (!result.ok) throw new Error();
          if (!cancelled) setSquareSearchResults(result.squares);
        })
        .catch(() => {
          if (!cancelled) setSquareNotice(searchFailed);
        });
    }, 1_100);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [accountId, query, squareEnabled, tab]);

  // --- チャット一覧の固定高ウィンドウリング（全件描画による DOM/listener 膨張を防ぐ） ---
  const listRef = useRef<HTMLDivElement>(null);
  const [rowH, setRowH] = useState(70); // ChatRow 概算: avatar48 + py-2.5×2 + mb-0.5
  const [win, setWin] = useState({ start: 0, end: 24 });
  const [hasMeasured, setHasMeasured] = useState(false);
  const recomputeWin = useCallback(() => {
    const el = listRef.current;
    if (!el) return;
    const start = Math.max(0, Math.floor(el.scrollTop / rowH) - 10);
    const end = Math.min(filtered.length, Math.ceil((el.scrollTop + el.clientHeight) / rowH) + 10);
    setWin((p) => (p.start === start && p.end === end ? p : { start, end }));
  }, [filtered.length, rowH]);

  // 実測行高で補正（フォントメトリ差分の累積ドリフト防止）
  useEffect(() => {
    const row = listRef.current?.querySelector<HTMLElement>("[data-vy-chat-row]");
    const h = row?.offsetHeight ?? 0;
    if (h > 0) {
      if (Math.abs(h - rowH) > 1) setRowH(h);
      if (!hasMeasured) setHasMeasured(true);
    }
  }, [win.start, rowH, hasMeasured]);

  useEffect(() => {
    recomputeWin();
  }, [recomputeWin]);

  // ウィンドウ範囲（filtered 縮小時の空描画防止にクランプ）
  const winStart = Math.min(win.start, filtered.length);
  const winEnd = Math.max(winStart, Math.min(win.end, filtered.length));

  useEffect(() => {
    liveOrderRef.current = liveOrder;
  }, [liveOrder]);

  const onDragStart = useCallback(
    (chatId: string) => {
      dragIdRef.current = chatId;
      setDragId(chatId);
      const order =
        (liveOrderRef.current?.length ? liveOrderRef.current : null) ??
        (customOrder.length ? customOrder : chats.map((c) => c.id));
      setLiveOrder([...order]);
    },
    [chats, customOrder],
  );

  const onDragOverRow = useCallback(
    (targetId: string) => {
      const fromId = dragIdRef.current;
      if (!fromId || fromId === targetId) return;
      setLiveOrder((prev) => {
        const base = prev ?? customOrder;
        const next = moveId(base, fromId, targetId);
        liveOrderRef.current = next;
        return next;
      });
    },
    [customOrder],
  );

  const finishDrag = useCallback(() => {
    const order = liveOrderRef.current;
    if (order?.length) setCustomOrder(order);
    dragIdRef.current = null;
    liveOrderRef.current = null;
    setDragId(null);
    setLiveOrder(null);
  }, [setCustomOrder]);

  // ブロック状態のキャッシュ（メニュー表示・確認用）
  useEffect(() => {
    if (!accountId) return;
    let cancelled = false;
    void api.line
      .blockedContacts(accountId, streamerSettings.betaBlockedListSqliteSync)
      .then((res) => {
        if (cancelled || !res.ok || !res.mids) return;
        setBlockedSet(new Set(res.mids));
        useStore.setState({ blockedMids: res.mids });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [accountId, streamerSettings.betaBlockedListSqliteSync]);

  function openRowMenu(e: React.MouseEvent, chat: Chat) {
    e.preventDefault();
    e.stopPropagation();
    const x = "clientX" in e && typeof e.clientX === "number" ? e.clientX : 0;
    const y = "clientY" in e && typeof e.clientY === "number" ? e.clientY : 0;
    setMenu({ x: x || 12, y: y || 12, chat });
  }

  const closeMenu = useCallback(() => setMenu(null), []);

  const isBlocked = menu ? blockedSet.has(menu.chat.id) : false;

  const menuItems: MenuItem[] = menu
    ? [
        {
          label: uiText(menu.chat.pinned ? "ピン留めを解除" : "ピン留め"),
          icon: <IconPin size={16} />,
          onClick: () => togglePin(menu.chat.id),
        },
        ...(menu.chat.unread > 0
          ? [
              {
                label: uiText("既読にする"),
                icon: <IconCheck size={16} />,
                onClick: () => markChatRead(menu.chat.id, { force: true }),
              },
            ]
          : []),
        {
          label: uiText(readDisabledMids[menu.chat.id] ? "既読を有効にする" : "既読を無効化"),
          icon: readDisabledMids[menu.chat.id] ? <IconEye size={16} /> : <IconEyeOff size={16} />,
          onClick: () => toggleChatReadDisabled(menu.chat.id),
        },
        {
          label: uiText(menu.chat.muted ? "ミュートを解除" : "通知をミュート"),
          icon: menu.chat.muted ? <IconBell size={16} /> : <IconBellOff size={16} />,
          onClick: () => toggleMute(menu.chat.id),
        },
        {
          label: uiText(menu.chat.hidden ? "非表示を解除" : "非表示にする"),
          icon: menu.chat.hidden ? <IconEye size={16} /> : <IconEyeOff size={16} />,
          onClick: () => toggleHide(menu.chat.id),
        },
        {
          label: uiText(menu.chat.type === "group" ? "GID をコピー" : "MID をコピー"),
          icon: <IconCopy size={16} />,
          onClick: () => {
            void navigator.clipboard.writeText(menu.chat.id);
          },
        },
        ...(menu.chat.type === "friend" &&
        !menu.chat.isSelf &&
        !BLOCK_PROTECTED_MIDS.has(menu.chat.id)
          ? [
              {
                label: uiText(isBlocked ? "ブロックを解除" : "ブロック"),
                icon: <IconBlock size={16} />,
                danger: !isBlocked,
                onClick: () => {
                  if (!accountId || blockBusy) return;
                  const mid = menu.chat.id;
                  const name = displayName(menu.chat, streamerMode);
                  if (
                    !isBlocked &&
                    !window.confirm(uiText("「{{name}}」をブロックしますか？", { name }))
                  )
                    return;
                  setBlockBusy(true);
                  const req = isBlocked
                    ? api.line.unblockContact(
                        accountId,
                        mid,
                        streamerSettings.betaBlockedListSqliteSync,
                      )
                    : api.line.blockContact(
                        accountId,
                        mid,
                        streamerSettings.betaBlockedListSqliteSync,
                      );
                  void req
                    .then((res) => {
                      if (!res.ok) {
                        window.alert(res.error ?? uiText("ブロック操作に失敗しました"));
                        return;
                      }
                      setBlockedSet((s) => {
                        const n = new Set(s);
                        if (isBlocked) n.delete(mid);
                        else n.add(mid);
                        return n;
                      });
                      useStore.setState((st) => ({
                        blockedMids: isBlocked
                          ? st.blockedMids.filter((m) => m !== mid)
                          : st.blockedMids.includes(mid)
                            ? st.blockedMids
                            : [...st.blockedMids, mid],
                      }));
                      if (!isBlocked) {
                        useStore.setState((st) => ({
                          chats: st.chats.filter((c) => c.id !== mid),
                          activeChatId: st.activeChatId === mid ? null : st.activeChatId,
                        }));
                      }
                    })
                    .catch((err) => {
                      window.alert(err instanceof Error ? err.message : String(err));
                    })
                    .finally(() => setBlockBusy(false));
                },
              },
            ]
          : []),
      ]
    : [];

  return (
    <aside className="vy-sidebar flex h-full w-full flex-col bg-[var(--vy-sidebar)] md:border-r md:border-[var(--vy-border)]">
      <div className="vy-sidebar-profile relative grid grid-cols-[1fr_auto_1fr] items-center px-4 py-3">
        <button
          type="button"
          onClick={() => {
            requestSettingsSection("profile");
            setScreen("settings");
          }}
          className="justify-self-start rounded-full outline-none focus-visible:ring-2 focus-visible:ring-[var(--vy-accent)]"
          aria-label={uiText("プロフィール設定")}
        >
          <Avatar
            glyph={self.avatar}
            color="var(--vy-accent)"
            size={42}
            imageUrl={self.avatarUrl}
          />
        </button>
        <span className="pointer-events-none truncate text-sm font-medium text-[var(--vy-text)]">
          <span className="inline-flex items-center gap-1.5">
            <img src="/icon-64.png" alt={uiText("")} className="h-5 w-5 object-contain" />
            {uiText("Vyline")}{" "}
          </span>
        </span>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {availableUpdate && (
            <button
              type="button"
              onClick={() => setScreen("updater")}
              aria-label={uiText("Vyline {{version}} に更新できます", {
                version: availableUpdate.latestVersion,
              })}
              title={uiText("Vyline {{version}} の更新があります", {
                version: availableUpdate.latestVersion,
              })}
              className="relative flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[var(--vy-accent)] transition-colors hover:bg-[var(--vy-surface-2)] focus-visible:ring-2 focus-visible:ring-[var(--vy-accent)] focus-visible:outline-none"
            >
              <IconUpdate size={19} />
              <span className="absolute right-1 top-1 h-2 w-2 rounded-full bg-[var(--vy-danger)]" />
            </button>
          )}
          <button
            type="button"
            onClick={() => setScreen("chat")}
            aria-label={uiText("チャット")}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[var(--vy-text-dim)] transition-colors hover:bg-[var(--vy-surface-2)] hover:text-[var(--vy-text)] focus-visible:ring-2 focus-visible:ring-[var(--vy-accent)] focus-visible:outline-none"
          >
            <IconChat size={19} />
          </button>
          <button
            type="button"
            onClick={() => setScreen("settings")}
            aria-label={uiText("設定")}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[var(--vy-text-dim)] transition-colors hover:bg-[var(--vy-surface-2)] hover:text-[var(--vy-text)] focus-visible:ring-2 focus-visible:ring-[var(--vy-accent)] focus-visible:outline-none"
          >
            <IconSettings size={19} />
          </button>
        </div>
      </div>

      <div className="vy-sidebar-tools flex items-center gap-2 px-4 pb-3">
        <div className="flex h-11 flex-1 items-center gap-2 rounded-xl bg-[var(--vy-surface-2)] px-3">
          <IconSearch size={17} className="text-[var(--vy-text-dim)]" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={uiText("検索")}
            aria-label={uiText("チャットを検索")}
            className="w-full bg-transparent text-sm outline-none placeholder:text-[var(--vy-text-dim)]"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery("")}
              aria-label={uiText("検索をクリア")}
              className="text-[var(--vy-text-dim)] transition-colors hover:text-[var(--vy-text)]"
            >
              <IconClose size={14} />
            </button>
          )}
        </div>
        <div className="relative">
          <button
            type="button"
            onClick={() => setSortOpen((v) => !v)}
            aria-label={uiText("並び順")}
            aria-expanded={sortOpen}
            className={cn(
              "flex h-9 w-9 items-center justify-center rounded-xl transition-colors focus-visible:ring-2 focus-visible:ring-[var(--vy-accent)] focus-visible:outline-none",
              sortOpen
                ? "text-[var(--vy-accent)]"
                : "text-[var(--vy-text-dim)] hover:bg-[var(--vy-surface-2)] hover:text-[var(--vy-text)]",
            )}
          >
            <IconSort size={18} />
          </button>
          {sortOpen && (
            <>
              <div className="fixed inset-0 z-40" onClick={() => setSortOpen(false)} aria-hidden />
              <div className="vy-scale-in absolute right-0 top-11 z-50 w-40 overflow-hidden rounded-xl border border-[var(--vy-border)] bg-[var(--vy-surface-2)] py-1 shadow-2xl">
                <p className="px-3 py-1.5 text-[11px] font-medium text-[var(--vy-text-dim)]">
                  {uiText("並び順")}{" "}
                </p>
                {SORTS.map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => {
                      updateSetting("chatSort", s);
                      setSortOpen(false);
                    }}
                    className="flex w-full items-center justify-between px-3 py-2 text-left text-sm transition-colors hover:bg-[color-mix(in_oklab,var(--vy-text)_10%,transparent)]"
                  >
                    {uiText(CHAT_SORT_LABELS[s])}
                    {sort === s && <IconCheck size={15} style={{ color: "var(--vy-accent)" }} />}
                  </button>
                ))}
                <div className="my-1 border-t border-[var(--vy-border)]" />
                <button
                  type="button"
                  onClick={() => {
                    void markAllChatsRead();
                    setSortOpen(false);
                  }}
                  className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm transition-colors hover:bg-[color-mix(in_oklab,var(--vy-text)_10%,transparent)]"
                >
                  <IconCheck size={15} />
                  {uiText("すべて既読にする")}{" "}
                </button>
              </div>
            </>
          )}
        </div>
      </div>

      {midQuery && midQuery !== self.mid && (
        <div className="mx-3 mb-2 rounded-xl border border-[var(--vy-border)] bg-[var(--vy-surface)] p-3">
          {midLoading && (
            <p className="text-xs text-[var(--vy-text-dim)]">
              {uiText("MIDからプロフィールを検索中…")}
            </p>
          )}
          {midProfile && (
            <button
              type="button"
              onClick={() => setMidProfileOpen(true)}
              aria-label={uiText("{{name}}のプロフィールを表示", {
                name: memberDisplayName(midProfile.displayName, streamerMode),
              })}
              className="flex w-full items-center gap-3 rounded-lg text-left outline-none transition-colors hover:bg-[var(--vy-surface-2)] focus-visible:ring-2 focus-visible:ring-[var(--vy-accent)]"
            >
              <Avatar
                glyph={
                  shouldMaskStreamerAvatars(streamerMode)
                    ? "•"
                    : midProfile.displayName?.slice(0, 1) || "?"
                }
                imageUrl={
                  shouldMaskStreamerAvatars(streamerMode) ? undefined : midProfile.thumbnailUrl
                }
                color="var(--vy-accent)"
                size={42}
              />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-semibold">
                  {memberDisplayName(midProfile.displayName, streamerMode)}
                </span>
                <span className="block truncate font-mono text-[11px] text-[var(--vy-text-dim)]">
                  {midProfile.mid}
                </span>
              </span>
              <span className="shrink-0 rounded-lg border border-[var(--vy-border)] px-2.5 py-1.5 text-xs">
                {uiText("プロフィール")}{" "}
              </span>
            </button>
          )}
          {midNotice && (
            <p role="status" className="mt-2 text-xs text-[var(--vy-text-dim)]">
              {midNotice}
            </p>
          )}
          {!midLoading && !midProfile && !midNotice && (
            <p className="text-xs text-[var(--vy-text-dim)]">
              {uiText("プロフィールを取得できませんでした")}
            </p>
          )}
        </div>
      )}

      <div className="vy-sidebar-tabs flex gap-1 overflow-x-auto px-3 pb-2" role="tablist">
        {TABS.filter((item) => item.key !== "openchat" || squareEnabled).map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={tab === t.key}
            onClick={() => setTab(t.key)}
            className={cn(
              "shrink-0 rounded-lg px-3 py-2.5 text-xs font-medium transition-colors focus-visible:ring-2 focus-visible:ring-[var(--vy-accent)] focus-visible:outline-none",
              tab === t.key
                ? "text-[var(--vy-accent-contrast)]"
                : "text-[var(--vy-text-dim)] hover:bg-[var(--vy-surface-2)] hover:text-[var(--vy-text)]",
            )}
            style={tab === t.key ? { background: "var(--vy-accent)" } : undefined}
          >
            {uiText(t.label)}
          </button>
        ))}
      </div>

      {tab === "group" && (
        <div className="vy-sidebar-create-group px-3 pb-2">
          <button
            type="button"
            onClick={() => setCreateGroupOpen(true)}
            className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-dashed border-[var(--vy-border)] px-3 py-2 text-xs font-medium text-[var(--vy-accent)] transition-colors hover:bg-[var(--vy-surface-2)]"
          >
            <IconPlus size={14} />
            {uiText("グループを作成")}{" "}
          </button>
        </div>
      )}

      {sort === "custom" && (
        <p className="vy-sidebar-sort-hint px-4 pb-1.5 text-[11px] text-[var(--vy-text-dim)]">
          {uiText("ドラッグして並び替え")}{" "}
        </p>
      )}

      {/* ブラウザのスクロール固定を切る。ピン留めで行が先頭へ移ると、固定の基準に選ばれた行を
          追って一覧ごと上へスクロールしてしまう（メッセージ一覧も同じ理由で切っている） */}
      <div
        ref={listRef}
        onScroll={recomputeWin}
        className="vy-scroll [overflow-anchor:none] flex-1 overflow-y-auto px-2 pb-3"
        style={{ overflowAnchor: "none" }}
      >
        {tab === "openchat" ? (
          <>
            <section className="mb-3 rounded-xl border border-[var(--vy-border)] bg-[var(--vy-surface)] p-3">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-xs font-semibold">{uiText("OpenChatを作成")}</p>
                  <p className="mt-1 text-[11px] leading-relaxed text-[var(--vy-text-dim)]">
                    {uiText("検索には表示せず、参加コード制で作成します")}
                  </p>
                  <p className="mt-1 text-[11px] leading-relaxed text-[var(--vy-text-dim)]">
                    {uiText(
                      "副端末での公式対応とVylineのAPI対応は別です。機能ごとの検証状況はOpenChatガイドを確認してください",
                    )}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setSquareCreateOpen((open) => !open)}
                  aria-expanded={squareCreateOpen}
                  className="shrink-0 rounded-lg border border-[var(--vy-border)] px-2.5 py-1.5 text-xs font-medium text-[var(--vy-accent)] hover:bg-[var(--vy-surface-2)]"
                >
                  {squareCreateOpen ? uiText("閉じる") : uiText("作成")}
                </button>
              </div>
              {squareCreateOpen && (
                <form
                  className="mt-3 space-y-2"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void createSquareRoom();
                  }}
                >
                  <label className="block text-[11px] font-medium">
                    {uiText("OpenChat名")}
                    <input
                      value={squareCreateName}
                      onChange={(event) => setSquareCreateName(event.target.value)}
                      maxLength={100}
                      required
                      autoComplete="off"
                      className="mt-1 w-full rounded-lg border border-[var(--vy-border)] bg-[var(--vy-surface-2)] px-3 py-2 text-xs outline-none focus:border-[var(--vy-accent)]"
                    />
                  </label>
                  <label className="block text-[11px] font-medium">
                    {uiText("説明（任意）")}
                    <textarea
                      value={squareCreateDescription}
                      onChange={(event) => setSquareCreateDescription(event.target.value)}
                      maxLength={1000}
                      rows={2}
                      className="mt-1 w-full resize-y rounded-lg border border-[var(--vy-border)] bg-[var(--vy-surface-2)] px-3 py-2 text-xs outline-none focus:border-[var(--vy-accent)]"
                    />
                  </label>
                  <button
                    type="submit"
                    disabled={squareCreateBusy || !squareCreateName.trim()}
                    className="w-full rounded-lg px-3 py-2 text-xs font-semibold text-[var(--vy-accent-contrast)] disabled:opacity-50"
                    style={{ background: "var(--vy-accent)" }}
                  >
                    {squareCreateBusy ? uiText("作成中…") : uiText("非公開の参加コード制で作成")}
                  </button>
                </form>
              )}
            </section>
            {squareSearchResults.length > 0 && (
              <section className="mb-3 border-b border-[var(--vy-border)] pb-2">
                <p className="px-2 py-1.5 text-[11px] font-semibold text-[var(--vy-text-dim)]">
                  {uiText("OpenChat検索結果")}
                </p>
                {squareSearchResults.map((square) => (
                  <div
                    key={square.mid}
                    className="mb-1 rounded-xl border border-[var(--vy-border)] bg-[var(--vy-surface)] px-3 py-2.5"
                  >
                    <p className="truncate text-sm font-semibold">{square.name}</p>
                    <p className="mt-1 line-clamp-2 text-xs text-[var(--vy-text-dim)]">
                      {square.desc || uiText("説明はありません")}
                    </p>
                    <p className="mt-1 text-[11px] text-[var(--vy-text-dim)]">
                      {squareNames[square.mid]
                        ? uiText("参加中")
                        : uiText("検索結果。参加操作は未対応です")}
                    </p>
                  </div>
                ))}
              </section>
            )}
            {squareNotice && visibleSquareRooms.length > 0 && (
              <p role="status" className="mb-3 px-2 text-xs text-[var(--vy-text-dim)]">
                {squareNotice}
              </p>
            )}
            {visibleSquareRooms.length === 0 ? (
              <div className="flex flex-col items-center gap-2 px-6 py-12 text-center">
                <span className="flex h-12 w-12 items-center justify-center rounded-full bg-indigo-500/10 text-indigo-300">
                  ◈
                </span>
                <p className="text-sm text-[var(--vy-text-dim)]">
                  {squareNotice ||
                    (query
                      ? uiText("一致するOpenChatがありません")
                      : uiText("参加中のOpenChatがありません"))}
                </p>
                <button
                  type="button"
                  className="text-xs text-[var(--vy-accent)]"
                  onClick={() => void refreshSquareRooms()}
                >
                  {uiText("再読み込み")}
                </button>
              </div>
            ) : (
              visibleSquareRooms.map((room) => (
                <button
                  key={room.id}
                  type="button"
                  data-vy-chat-row
                  onClick={() =>
                    window.dispatchEvent(
                      new CustomEvent("vyline:square-room", {
                        detail: {
                          id: room.id,
                          name: room.name,
                          squareName: squareNames[room.parentSquareId ?? ""],
                        },
                      }),
                    )
                  }
                  className="vy-sidebar-row relative mb-1 flex w-full items-center gap-3 rounded-lg px-2.5 py-2.5 text-left transition-colors hover:bg-[var(--vy-surface-2)]"
                >
                  <Avatar glyph="" icon={<IconChat size={22} />} color="#635bff" size={48} />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5">
                      <span className="truncate text-sm font-semibold">
                        {room.name || uiText("名前未設定のルーム")}
                      </span>
                      <span className="shrink-0 rounded bg-indigo-500/15 px-1 py-0.5 text-[11px] font-bold text-indigo-300">
                        OC
                      </span>
                    </span>
                    <span className="block truncate text-xs text-[var(--vy-text-dim)]">
                      {squareNames[room.parentSquareId ?? ""] || uiText("オープンチャット")}
                    </span>
                  </span>
                </button>
              ))
            )}
          </>
        ) : filtered.length === 0 ? (
          <div className="flex flex-col items-center gap-2 px-6 py-16 text-center">
            <span className="flex h-12 w-12 items-center justify-center rounded-full bg-[var(--vy-surface-2)] text-[var(--vy-text-dim)]">
              <IconSearch size={22} />
            </span>
            <p className="text-sm text-[var(--vy-text-dim)]">
              {uiText(query ? "一致するチャットがありません" : "ここにはチャットがありません")}
            </p>
          </div>
        ) : (
          <>
            {hasMeasured && winStart > 0 && <div style={{ height: winStart * rowH }} aria-hidden />}
            {filtered.slice(winStart, winEnd).map((chat) => (
              <ChatRow
                key={chat.id}
                chat={chat}
                active={chat.id === activeChatId}
                draggable={sort === "custom"}
                dragging={dragId === chat.id}
                blocked={blockedSet.has(chat.id)}
                onClick={() => {
                  window.dispatchEvent(new Event("vyline:square-close"));
                  openChat(chat.id);
                }}
                onContextMenu={(e) => openRowMenu(e, chat)}
                onDragStart={() => onDragStart(chat.id)}
                onDragEnd={finishDrag}
                onDragOver={(e) => {
                  if (sort !== "custom" || !dragIdRef.current) return;
                  e.preventDefault();
                  e.dataTransfer.dropEffect = "move";
                  onDragOverRow(chat.id);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  finishDrag();
                }}
                streamerMode={streamerMode}
                preview={previewMap.get(chat.id) ?? null}
              />
            ))}
            {hasMeasured && filtered.length - winEnd > 0 && (
              <div style={{ height: (filtered.length - winEnd) * rowH }} aria-hidden />
            )}
          </>
        )}
      </div>

      {menu && menuItems.length > 0 && (
        <MessageContextMenu x={menu.x} y={menu.y} items={menuItems} onClose={closeMenu} />
      )}
      {createGroupOpen && (
        <LazyBoundary onClose={() => setCreateGroupOpen(false)}>
          <Suspense fallback={null}>
            <CreateGroupDialog onClose={() => setCreateGroupOpen(false)} />
          </Suspense>
        </LazyBoundary>
      )}
      {midProfileOpen && midProfile && (
        <LazyBoundary onClose={() => setMidProfileOpen(false)}>
          <Suspense fallback={null}>
            <MidSearchProfileDrawer
              profile={midProfile}
              isFriend={chats.some((chat) => chat.id === midProfile.mid)}
              busy={midAddBusy}
              notice={midNotice}
              onClose={() => setMidProfileOpen(false)}
              onTalk={() => {
                openChat(midProfile.mid);
                setMidProfileOpen(false);
              }}
              onAddFriend={() => {
                if (!accountId || midAddBusy) return;
                setMidAddBusy(true);
                setMidNotice("");
                void api.line
                  .addFriendByMid(accountId, midProfile.mid)
                  .then(async (response) => {
                    if (!response.ok) throw new Error(response.error ?? "追加できませんでした");
                    setMidNotice("友だち追加を依頼しました");
                    await refreshChats();
                  })
                  .catch((error) =>
                    setMidNotice(
                      error instanceof Error ? error.message : "友だち追加に失敗しました",
                    ),
                  )
                  .finally(() => setMidAddBusy(false));
              }}
            />
          </Suspense>
        </LazyBoundary>
      )}

      {/* account switcher: mobile is intentionally list-first and distraction-free */}
      <div className="vy-sidebar-account-switcher">
        <AccountSwitcher />
      </div>
    </aside>
  );
}

export const Sidebar = memo(SidebarBase);

const ChatRow = memo(function ChatRow({
  chat,
  active,
  draggable,
  dragging,
  blocked,
  onClick,
  onContextMenu,
  onDragStart,
  onDragEnd,
  onDragOver,
  onDrop,
  streamerMode,
  preview,
}: {
  chat: Chat;
  active: boolean;
  draggable: boolean;
  dragging: boolean;
  blocked?: boolean;
  onClick: () => void;
  onContextMenu: (e: React.MouseEvent) => void;
  onDragStart: () => void;
  onDragEnd: () => void;
  onDragOver: (e: React.DragEvent) => void;
  onDrop: (e: React.DragEvent) => void;
  streamerMode: boolean;
  preview: { text: string; time: number } | null;
}) {
  const name = displayName(chat, streamerMode);
  // 配信者モードでは最新メッセージの本文も出さない（プッシュ通知・画面内
  // 通知と同じ扱い）。時刻と未読数は数字だけなのでそのまま出す。
  const previewText = chatListPreviewText(preview, chat.status, streamerMode);
  const hasUrlPreview = /https?:\/\/\S+/i.test(previewText);
  const longPressRef = useRef<{ timer: ReturnType<typeof setTimeout> | null; fired: boolean }>({
    timer: null,
    fired: false,
  });

  const onTouchStart = useCallback(
    (e: React.TouchEvent) => {
      const t = e.touches[0];
      if (!t) return;
      const cx = t.clientX;
      const cy = t.clientY;
      longPressRef.current.fired = false;
      longPressRef.current.timer = setTimeout(() => {
        longPressRef.current.fired = true;
        if (navigator.vibrate) navigator.vibrate(12);
        onContextMenu({
          preventDefault() {},
          stopPropagation() {},
          clientX: cx,
          clientY: cy,
        } as React.MouseEvent);
      }, 480);
    },
    [onContextMenu],
  );

  const onTouchMove = useCallback(() => {
    if (longPressRef.current.timer) clearTimeout(longPressRef.current.timer);
    longPressRef.current.timer = null;
  }, []);

  const onTouchEnd = useCallback(() => {
    if (longPressRef.current.timer) clearTimeout(longPressRef.current.timer);
    longPressRef.current.timer = null;
    if (longPressRef.current.fired) {
      longPressRef.current.fired = false;
    }
  }, []);

  return (
    <div
      data-vy-chat-row
      draggable={draggable}
      onDragStart={(e) => {
        if (!draggable) return;
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", chat.id);
        if (e.currentTarget instanceof HTMLElement) {
          e.dataTransfer.setDragImage(e.currentTarget, 24, 24);
        }
        onDragStart();
      }}
      onDragEnd={onDragEnd}
      onDragOver={onDragOver}
      onDrop={onDrop}
      className={cn("mb-0.5 will-change-transform", dragging && "opacity-40")}
    >
      <button
        type="button"
        onClick={onClick}
        onContextMenu={onContextMenu}
        onTouchStart={onTouchStart}
        onTouchMove={onTouchMove}
        onTouchEnd={onTouchEnd}
        className={cn(
          "vy-sidebar-row relative flex w-full items-center gap-3 rounded-lg px-2.5 py-2.5 text-left transition-colors focus-visible:ring-2 focus-visible:ring-[var(--vy-accent)] focus-visible:outline-none",
          active ? "text-[var(--vy-accent-contrast)]" : "hover:bg-[var(--vy-surface-2)]",
          draggable && "cursor-grab active:cursor-grabbing",
        )}
        style={active ? { background: "var(--vy-accent)" } : undefined}
      >
        <Avatar
          glyph={shouldMaskStreamerAvatars(streamerMode) ? "•" : chat.avatar}
          color={chat.color}
          size={48}
          imageUrl={shouldMaskStreamerAvatars(streamerMode) ? undefined : chat.avatarUrl}
          icon={!streamerMode && chat.isSelf ? <IconMemo size={24} /> : undefined}
        />
        {blocked && (
          <span
            title={uiText("ブロック済み")}
            aria-label={uiText("ブロック済み")}
            className={cn(
              "absolute -bottom-0.5 -right-0.5 flex h-4 w-4 items-center justify-center rounded-full text-white shadow-sm ring-2 ring-[var(--vy-surface)]",
              "bg-[var(--vy-danger)]",
            )}
          >
            <IconBlock size={10} />
          </span>
        )}
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5">
            {chat.pinned && (
              <IconPin size={12} className={active ? "opacity-90" : "text-[var(--vy-text-dim)]"} />
            )}
            {chat.muted && (
              <IconBellOff
                size={12}
                className={active ? "opacity-90" : "text-[var(--vy-text-dim)]"}
              />
            )}
            {chat.hidden && (
              <IconEyeOff
                size={12}
                className={active ? "opacity-90" : "text-[var(--vy-text-dim)]"}
              />
            )}
            <span className="truncate text-[15px] font-semibold">{name}</span>
            {chat.isOfficial && <OfficialBadge />}
            {chat.left && (
              <span
                title={
                  chat.type === "friend" ? uiText("アカウントは削除済みです") : uiText("退出済み")
                }
                className={cn(
                  "shrink-0 rounded px-1 py-0.5 text-[11px] font-medium",
                  active
                    ? "bg-black/20"
                    : "bg-[color-mix(in_oklab,var(--vy-danger)_16%,transparent)] text-[var(--vy-danger)]",
                )}
              >
                {chat.type === "friend" ? uiText("削除済み") : uiText("退出済み")}
              </span>
            )}
            {preview && preview.time > 0 && (
              <span
                className={cn(
                  "ml-auto shrink-0 text-xs",
                  active ? "opacity-80" : "text-[var(--vy-text-dim)]",
                )}
              >
                {formatChatListTime(preview.time)}
              </span>
            )}
          </span>
          <span className="mt-0.5 flex items-center gap-2">
            <span
              className={cn(
                "vy-sidebar-preview truncate",
                active
                  ? "opacity-90"
                  : hasUrlPreview
                    ? "font-medium text-[var(--vy-text)]"
                    : "text-[var(--vy-text-dim)]",
              )}
              title={hasUrlPreview ? previewText : undefined}
            >
              {previewText}
            </span>
            {chat.unread > 0 && (
              <span
                className={cn(
                  "ml-auto flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full px-1.5 text-[11px] font-bold",
                  chat.muted && "opacity-60",
                  active
                    ? "bg-[var(--vy-accent-contrast)] text-[var(--vy-accent)]"
                    : "text-[var(--vy-accent-contrast)]",
                )}
                style={
                  active
                    ? undefined
                    : { background: chat.muted ? "var(--vy-text-dim)" : "var(--vy-accent)" }
                }
              >
                {chat.unread}
              </span>
            )}
          </span>
        </span>
      </button>
    </div>
  );
});

function AccountSwitcher() {
  const accountId = useStore((s) => s.accountId);
  const accounts = useAuthStore((s) => s.accounts);
  const sessions = useAuthStore((s) => s.sessions);
  const openLogin = useAuthStore((s) => s.openLogin);
  const logout = useAuthStore((s) => s.logout);
  const setScreen = useStore((s) => s.setScreen);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const currentSession = sessions.find((s) => s.accountId === accountId);
  const currentName = currentSession?.displayName || accountId || uiText("未ログイン");
  const selfPremium = useStore((s) => s.self.premium?.active ?? false);
  const currentPremium = currentSession?.premium?.active ?? selfPremium;

  const handleSwitch = (id: string) => {
    setOpen(false);
    // 別アカウントへの切替はログイン画面を経由する（戻るで元のチャットへ）
    openLogin("manual", id);
    setScreen("login");
  };

  const handleLogout = async () => {
    if (!accountId) return;
    setBusy(true);
    setError(null);
    try {
      await logout(accountId);
    } catch {
      setError("ログアウトできませんでした");
      return;
    } finally {
      setBusy(false);
    }
    setOpen(false);
    openLogin("manual", null);
    setScreen("login");
  };

  return (
    <div className="border-t border-[var(--vy-border)] px-3 py-2">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center gap-3 rounded-xl px-2 py-2 text-left transition-colors hover:bg-[var(--vy-surface-2)]"
      >
        <Avatar
          glyph={currentName.charAt(0).toUpperCase()}
          color="var(--vy-accent)"
          size={36}
          imageUrl={currentSession?.picturePath}
        />
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-1.5">
            <p className="truncate text-sm font-semibold">{currentName}</p>
            {currentPremium && <PremiumBadge size={14} compact />}
          </div>
          <p className="truncate text-[11px] text-[var(--vy-text-dim)]">{accountId}</p>
        </div>
        <IconChevron
          size={16}
          className={cn("shrink-0 transition-transform", open ? "rotate-180" : "")}
        />
      </button>

      {open && (
        <div className="mt-1 space-y-1 rounded-xl border border-[var(--vy-border)] bg-[var(--vy-surface)] p-1 shadow-lg">
          {accounts
            .filter((id) => id !== accountId)
            .map((id) => {
              const s = sessions.find((s) => s.accountId === id);
              const name = s?.displayName || id;
              const isPremium = s?.premium?.active ?? false;
              return (
                <button
                  key={id}
                  type="button"
                  disabled={busy}
                  onClick={() => void handleSwitch(id)}
                  className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-sm transition-colors hover:bg-[var(--vy-surface-2)] disabled:opacity-50"
                >
                  <Avatar
                    glyph={name.charAt(0).toUpperCase()}
                    color="var(--vy-accent)"
                    size={28}
                    imageUrl={s?.picturePath}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex min-w-0 items-center gap-1">
                      <p className="truncate text-xs font-medium">{name}</p>
                      {isPremium && <PremiumBadge size={12} compact />}
                    </div>
                    <p className="truncate text-[11px] text-[var(--vy-text-dim)]">{id}</p>
                  </div>
                </button>
              );
            })}
          <button
            type="button"
            className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-xs text-[var(--vy-text-dim)] transition-colors hover:bg-[var(--vy-surface-2)] hover:text-[var(--vy-text)]"
            onClick={() => {
              setOpen(false);
              openLogin("manual", null);
              setScreen("login");
            }}
          >
            <span className="flex h-7 w-7 items-center justify-center rounded-full bg-[var(--vy-surface-2)]">
              <IconPlus size={14} />
            </span>
            {uiText("アカウントを追加")}{" "}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleLogout()}
            className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-xs text-[var(--vy-danger)] transition-colors hover:bg-[var(--vy-surface-2)] disabled:opacity-50"
          >
            <span className="flex h-7 w-7 items-center justify-center rounded-full bg-[var(--vy-surface-2)]">
              <IconLogout size={14} />
            </span>
            {uiText("ログアウト")}{" "}
          </button>
          {error && (
            <p role="alert" className="px-2 pb-1 text-xs text-[var(--vy-danger)]">
              {error}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
