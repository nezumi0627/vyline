import { tr as uiText, useUiLanguage } from "@/i18n";
import {
  lazy,
  memo,
  Suspense,
  useEffect,
  useMemo,
  useRef,
  useState,
  useCallback,
  type UIEvent,
} from "react";
import { useStore, displayName, shouldMaskStreamerAvatars, type Message } from "@/lib/store";
import { cn } from "@/lib/utils";
import { useCall } from "@/hooks/useCall";
import { api } from "@/api/client";
import { useVirtualList, type VirtualRow } from "@/hooks/useVirtualList";
import { createChatMessageSelector } from "@/lib/chatMessageSelector";
import { buildChatMessageRowIndex, missingMessagePageRequestKey } from "@/lib/chatMessageRowIndex";
import { resolveInitialChatScrollPosition } from "@/lib/initialChatScroll";
import {
  countReceivedMessages,
  findFirstUnreadReceivedMessage,
  findUnreadAnchorByCount,
} from "@/lib/readReceiptSelection";
import { createChatDayLabels } from "@/lib/chatDayLabels";
import { advanceUnreadBacklogPages } from "@/lib/unreadBacklogPages";
import { canDirectCall, directCallHint } from "@/utils/callAllowlist";
import { MessageBubble } from "@/components/message-bubble";
import { MessageInput } from "@/components/message-input";
import { ChatBar, shouldShowChatBar } from "@/components/chat-bar";
import type { ChatBar as ChatBarData } from "@/api/line/chats";
import { ProfileDrawer } from "@/components/profile-drawer";
import { MemberProfilePopover } from "@/components/member-profile";
const CallOverlay = lazy(async () => ({
  default: (await import("@/components/call-overlay")).CallOverlay,
}));
import { MessageContextMenu, type MenuItem } from "@/components/message-context-menu";
import { Avatar } from "@/components/vy-ui";
import { OfficialBadge } from "@/components/official-badge";
import {
  IconArrowLeft,
  IconPhone,
  IconVideo,
  IconSearch,
  IconMore,
  IconClose,
  IconChevron,
  IconBell,
  IconBellOff,
  IconPalette,
  IconArrowDown,
  IconArrowUp,
  IconTriangleUp,
  IconMemo,
  IconPin,
  IconChat,
  IconShield,
} from "@/components/icons";
import { AgentIActionDialog } from "@/components/agent-i-action-dialog";
import { PeerKeyChangeDialog } from "@/components/peer-key-change-dialog";
import { shortKeyFingerprint } from "@/utils/keyFingerprint";

type MsgRow =
  | { key: string; kind: "day"; label: string }
  | { key: string; kind: "unread" }
  | {
      key: string;
      kind: "msg";
      message: Message;
      mediaGroup?: Message[];
      index: number;
      sameAuthorAsPrev: boolean;
      sameAuthorAsNext: boolean;
      isMatch: boolean;
      isActive: boolean;
      flash: boolean;
      searching: boolean;
      highlight?: string;
      highlightRegex?: boolean;
    };

/** 開くときに未読の先頭を探して読み足す、古い履歴のページ数の上限。 */
const MAX_UNREAD_BACKLOG_PAGES = 20;
/** この距離（px）以内で最下部を見ていれば、新着に追従する。 */
const NEAR_BOTTOM_PX = 120;

function canGroupImageMessage(message: Message): boolean {
  return message.kind === "image" && Boolean(message.imageSrc) && !message.replyToId;
}

function shouldGroupAdjacentImages(
  left: Message,
  right: Message,
  day: string,
  nextDay: string,
): boolean {
  return (
    canGroupImageMessage(left) &&
    canGroupImageMessage(right) &&
    left.authorId === right.authorId &&
    left.chatId === right.chatId &&
    day === nextDay &&
    Math.abs(right.createdAt - left.createdAt) <= 30_000
  );
}

function compareMessagesOldestFirst(left: Message, right: Message): number {
  const byTime = left.createdAt - right.createdAt;
  if (byTime) return byTime;
  try {
    const leftId = BigInt(left.id);
    const rightId = BigInt(right.id);
    return leftId === rightId ? 0 : leftId < rightId ? -1 : 1;
  } catch {
    return left.id.localeCompare(right.id);
  }
}

function ChatAreaBase() {
  const locale = useUiLanguage();
  const activeChatId = useStore((s) => s.activeChatId);
  const chats = useStore((s) => s.chats);
  const chatMessagesSelector = useMemo(() => {
    const select = createChatMessageSelector(compareMessagesOldestFirst);
    return (state: ReturnType<typeof useStore.getState>) =>
      select(state.messages, state.activeChatId);
  }, []);
  const chatMessages = useStore(chatMessagesSelector);
  const setScreen = useStore((s) => s.setScreen);
  const closeChat = useStore((s) => s.closeChat);
  const profileOpen = useStore((s) => s.profileDrawerOpen);
  const setProfileDrawer = useStore((s) => s.setProfileDrawer);
  const streamerSettings = useStore((s) => s.settings);
  const streamerMode = streamerSettings.streamerMode;
  const agentEnabled = useStore((s) => s.settings.aiEnabled);
  const theme = useStore((s) => s.theme);
  const toggleMute = useStore((s) => s.toggleMute);
  const memberProfile = useStore((s) => s.memberProfile);
  const highlightMessageId = useStore((s) => s.highlightMessageId);
  const initialChatScrollMessageId = useStore((s) => s.initialChatScrollMessageId);
  const initialChatScrollPending = useStore((s) => s.initialChatScrollPending);
  const initialChatScrollUnreadCount = useStore((s) => s.initialChatScrollUnreadCount);
  const accountId = useStore((s) => s.accountId);
  const peerKeyChangeNotice = useStore((s) => s.peerKeyChangeNotice);
  const setPeerKeyChangeNotice = useStore((s) => s.setPeerKeyChangeNotice);
  const scrollToMessage = useStore((s) => s.scrollToMessage);
  const announcements = useStore((s) => s.announcements);
  const removeAnnouncement = useStore((s) => s.removeAnnouncement);

  const { call, startCall, endCall, setMuted } = useCall(accountId);
  const [callHint, setCallHint] = useState<string | null>(null);
  const [search, setSearch] = useState<{ open: boolean; q: string; index: number }>({
    open: false,
    q: "",
    index: 0,
  });
  const [regexSearch, setRegexSearch] = useState(false);
  const [searchResultIds, setSearchResultIds] = useState<string[]>([]);
  const [searchNotice, setSearchNotice] = useState("");
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [panel, setPanel] = useState<{ x: number; y: number } | null>(null);
  const [groupCallOnline, setGroupCallOnline] = useState(false);
  const [agentPrompt, setAgentPrompt] = useState<string | null>(null);
  const [olderState, setOlderState] = useState({ hasMore: true, loading: false });
  // 公式アカウントのチャットバー（リッチメニュー）。公式アカウント以外では null のまま。
  const [chatBar, setChatBar] = useState<ChatBarData | null>(null);

  const chat = chats.find((c) => c.id === activeChatId) ?? null;
  const membersById = useMemo(
    () => new Map((chat?.members ?? []).map((member) => [member.id, member])),
    [chat?.members],
  );

  const canCall = !!chat && !chat.isSelf && canDirectCall(chat.id);

  // グループ通話状態（通話中バッジ）— 15s ポーリング
  useEffect(() => {
    if (!accountId || !chat || chat.type !== "group") {
      setGroupCallOnline(false);
      return;
    }
    let cancelled = false;
    const check = async () => {
      if (cancelled) return;
      try {
        const res = await api.line.groupCallStatus(accountId, chat.id);
        if (!cancelled && res.ok) setGroupCallOnline(Boolean(res.online));
      } catch {
        if (!cancelled) setGroupCallOnline(false);
      }
    };
    void check();
    const timer = window.setInterval(check, 15_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [accountId, chat?.id, chat?.type]);

  useEffect(() => {
    setCallHint(null);
  }, [activeChatId]);

  // 公式アカウントのチャットバー（リッチメニュー）。トークを開いたときに取得する。
  // richMenuRevision の変化での再取得は、chatbar の返り値に revision が含まれないため
  // ここでは行わない（トークを開き直したときに再取得する）。revision を返り値に
  // 含めるのはバックエンド側の追加対応になる。
  useEffect(() => {
    if (!accountId || !activeChatId || !chat?.isOfficial) {
      setChatBar(null);
      return;
    }
    let cancelled = false;
    void api.line
      .getChatBar(accountId, activeChatId)
      .then((res) => {
        if (cancelled || useStore.getState().activeChatId !== activeChatId) return;
        if (!res.ok) return;
        setChatBar(res.chatBar);
      })
      .catch(() => {
        if (!cancelled) setChatBar(null);
      });
    return () => {
      cancelled = true;
    };
  }, [accountId, activeChatId, chat?.isOfficial]);

  // 受信側で検出した相手公開鍵の変更 (H2)。1:1 トークを開いたときに
  // ピン状態を取得し、未確認の変更があればバナーを出す。
  useEffect(() => {
    if (!accountId || !activeChatId || !activeChatId.startsWith("u")) {
      setPeerKeyChangeNotice(null);
      return;
    }
    let cancelled = false;
    void api.line
      .getPeerKeyStatus(accountId, activeChatId)
      .then((res) => {
        if (cancelled || useStore.getState().activeChatId !== activeChatId) return;
        if (!res.ok) return;
        const change = res.lastChange;
        if (change && !change.acknowledged) {
          setPeerKeyChangeNotice({
            accountId,
            chatMid: activeChatId,
            mid: change.mid,
            oldKeyId: change.oldKeyId,
            newKeyId: change.newKeyId,
            oldFingerprint: change.oldFingerprint,
            newFingerprint: change.newFingerprint,
            detectedAt: change.detectedAt,
          });
        } else {
          setPeerKeyChangeNotice(null);
        }
      })
      .catch(() => {
        /* ピン状態の取得失敗はバナー表示の妨げにしない */
      });
    return () => {
      cancelled = true;
    };
  }, [accountId, activeChatId, setPeerKeyChangeNotice]);

  useEffect(() => {
    if (!callHint) return;
    const t = window.setTimeout(() => setCallHint(null), 3_000);
    return () => window.clearTimeout(t);
  }, [callHint]);

  const handleStartCall = useCallback(
    async (kind: "voice" | "video") => {
      if (!chat || !accountId) return;
      if (!canCall) {
        setCallHint(uiText(directCallHint()));
        return;
      }
      setCallHint(null);
      await startCall(chat.id, kind);
    },
    [accountId, canCall, chat, startCall],
  );

  const handleEndCall = useCallback(async () => {
    await endCall();
    setCallHint(null);
  }, [endCall]);

  const messageById = useMemo(
    () => new Map(chatMessages.map((message) => [message.id, message])),
    [chatMessages],
  );

  const matches = searchResultIds;
  const matchIds = useMemo(() => new Set(matches), [matches]);

  const activeMatchId = matches.length ? matches[search.index % matches.length] : null;

  useEffect(() => {
    if (!search.open || !accountId || !activeChatId || !search.q.trim()) {
      setSearchResultIds([]);
      setSearchNotice("");
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void api.line
        .searchMessages(accountId, activeChatId, search.q, regexSearch)
        .then((result) => {
          if (cancelled || useStore.getState().activeChatId !== activeChatId) return;
          if (!result.ok) {
            setSearchResultIds([]);
            setSearchNotice("検索に失敗しました");
            return;
          }
          setSearchResultIds(result.messages.map((message) => message.id));
          setSearchNotice(
            result.truncated
              ? regexSearch
                ? "新しいメッセージ最大1,000件を検索しています。結果は上位100件です。"
                : "結果は上位100件です。必要なら検索語を絞ってください。"
              : "",
          );
          useStore
            .getState()
            .mergeIncomingMessages(activeChatId, result.messages, { silent: true });
          setSearch((current) => ({
            ...current,
            index: Math.min(current.index, Math.max(0, result.messages.length - 1)),
          }));
        })
        .catch((error: unknown) => {
          if (cancelled) return;
          setSearchResultIds([]);
          setSearchNotice(error instanceof Error ? error.message : "検索に失敗しました");
        });
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [accountId, activeChatId, regexSearch, search.open, search.q]);

  useEffect(() => {
    const onFind = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "f" || !activeChatId)
        return;
      event.preventDefault();
      setSearch((current) => ({ ...current, open: true }));
      requestAnimationFrame(() => {
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      });
    };
    window.addEventListener("keydown", onFind);
    return () => window.removeEventListener("keydown", onFind);
  }, [activeChatId]);

  const rows = useMemo<VirtualRow<MsgRow>[]>(() => {
    const out: VirtualRow<MsgRow>[] = [];
    const dayLabels = createChatDayLabels(chatMessages, new Date(), locale);
    const unreadAnchorId = initialChatScrollPending ? null : initialChatScrollMessageId;
    let lastDay = "";
    const searching = search.open && search.q.trim().length > 0;
    const q = search.q.trim();
    for (let i = 0; i < chatMessages.length; i++) {
      const m = chatMessages[i]!;
      const dl = dayLabels[i]!;
      if (dl !== lastDay) {
        lastDay = dl;
        out.push({ key: `day-${m.id}`, item: { key: `day-${m.id}`, kind: "day", label: dl } });
      }
      const prev = chatMessages[i - 1];
      const mediaGroup = canGroupImageMessage(m) ? [m] : undefined;
      if (mediaGroup) {
        while (
          i + 1 < chatMessages.length &&
          shouldGroupAdjacentImages(
            mediaGroup[mediaGroup.length - 1]!,
            chatMessages[i + 1]!,
            dl,
            dayLabels[i + 1]!,
          )
        ) {
          mediaGroup.push(chatMessages[i + 1]!);
          i++;
        }
      }
      const lastInRow = mediaGroup?.[mediaGroup.length - 1] ?? m;
      const next = chatMessages[i + 1];
      const sameAuthorAsNext =
        next && next.authorId === lastInRow.authorId && dayLabels[i + 1] === dl;
      const sameAuthorAsPrev = prev && prev.authorId === m.authorId && dayLabels[i - 1] === lastDay;
      const groupIds = mediaGroup?.map((item) => item.id) ?? [m.id];
      if (unreadAnchorId && groupIds.includes(unreadAnchorId)) {
        out.push({
          key: `unread-${unreadAnchorId}`,
          item: { key: `unread-${unreadAnchorId}`, kind: "unread" },
        });
      }
      out.push({
        key: `msg-${m.id}`,
        item: {
          key: `msg-${m.id}`,
          kind: "msg",
          message: m,
          mediaGroup: mediaGroup && mediaGroup.length > 1 ? mediaGroup : undefined,
          index: i,
          sameAuthorAsPrev: Boolean(sameAuthorAsPrev),
          sameAuthorAsNext: Boolean(sameAuthorAsNext),
          isMatch: groupIds.some((id) => matchIds.has(id)),
          isActive: groupIds.includes(activeMatchId ?? ""),
          flash: groupIds.includes(highlightMessageId ?? ""),
          searching,
          highlight: searching && !regexSearch ? q : undefined,
          highlightRegex: searching && regexSearch,
        },
      });
    }
    return out;
  }, [
    chatMessages,
    matchIds,
    search.open,
    search.q,
    activeMatchId,
    highlightMessageId,
    initialChatScrollMessageId,
    initialChatScrollPending,
    locale,
  ]);
  const messageRowKeyById = useMemo(() => buildChatMessageRowIndex(rows), [rows]);

  const estimateMsgHeight = useCallback((row: MsgRow): number => {
    if (row.kind === "day") return 40;
    if (row.kind === "unread") return 36;
    if (row.mediaGroup && row.mediaGroup.length > 1) {
      return row.mediaGroup.length <= 2 ? 210 : 300;
    }
    const m = row.message!;
    if (m.kind === "sticker") return 160;
    if (m.kind === "image" || m.kind === "video") return 320;
    if (m.kind === "flex" || m.kind === "rich") return 300;
    if (m.kind === "emoji") return 90;
    if (m.kind === "call") return 60;
    return 60 + (m.text?.length ?? 0) * 0.35;
  }, []);
  const {
    containerRef,
    onScroll,
    visibleRows,
    topSpacer,
    bottomSpacer,
    rowRef,
    scrollToKey,
    scrollToBottom,
  } = useVirtualList<MsgRow>({ rows, estimateHeight: estimateMsgHeight });

  // 先頭に居続けているときは、ページ追加後も次のローカル履歴を連続して取得する。
  useEffect(() => {
    const onOlderLoaded = (event: Event) => {
      const chatMid = (event as CustomEvent<{ chatMid?: string }>).detail?.chatMid;
      if (chatMid !== activeChatId) return;
      const container = containerRef.current;
      if (!container || container.scrollTop > 160) return;
      window.requestAnimationFrame(() => {
        window.dispatchEvent(
          new CustomEvent("vyline:load-older-messages", { detail: { chatMid: activeChatId } }),
        );
      });
    };
    window.addEventListener("vyline:older-messages-loaded", onOlderLoaded);
    return () => window.removeEventListener("vyline:older-messages-loaded", onOlderLoaded);
  }, [activeChatId, containerRef]);

  // 新着を受けたときに最下部へ追従するかどうか（受信前の位置で判定する）。
  const nearBottomRef = useRef(true);
  const handleMessageScroll = useCallback(
    (event: UIEvent<HTMLDivElement>) => {
      onScroll(event);
      const el = event.currentTarget;
      nearBottomRef.current = el.scrollHeight - el.clientHeight - el.scrollTop < NEAR_BOTTOM_PX;
      if (event.currentTarget.scrollTop <= 160 && activeChatId) {
        window.dispatchEvent(
          new CustomEvent("vyline:load-older-messages", { detail: { chatMid: activeChatId } }),
        );
      }
    },
    [activeChatId, onScroll],
  );

  const requestOlderMessages = useCallback(() => {
    if (!activeChatId || olderState.loading || !olderState.hasMore) return;
    window.dispatchEvent(
      new CustomEvent("vyline:load-older-messages", { detail: { chatMid: activeChatId } }),
    );
  }, [activeChatId, olderState]);

  useEffect(() => {
    setOlderState({ hasMore: true, loading: false });
    const onOlderState = (event: Event) => {
      const detail = (
        event as CustomEvent<{
          chatMid?: string;
          hasMore?: boolean;
          loading?: boolean;
        }>
      ).detail;
      if (detail?.chatMid !== activeChatId) return;
      setOlderState({ hasMore: detail.hasMore ?? false, loading: detail.loading ?? false });
    };
    window.addEventListener("vyline:older-messages-state", onOlderState);
    return () => window.removeEventListener("vyline:older-messages-state", onOlderState);
  }, [activeChatId]);

  const openedChatRef = useRef<string | null>(null);
  const backlogPagesRef = useRef<{ chatId: string | null; count: number }>({
    chatId: null,
    count: 0,
  });
  const replyJumpFrame = useRef<number | null>(null);
  const jumpRequestKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (activeChatId) return;
    openedChatRef.current = null;
    jumpRequestKeyRef.current = null;
    backlogPagesRef.current = { chatId: null, count: 0 };
  }, [activeChatId]);

  // Large unread backlogs can exceed the first fetched page. Fetch older pages
  // until the oldest unread message is in memory before choosing the opening position.
  useEffect(() => {
    if (!activeChatId || !initialChatScrollPending || initialChatScrollUnreadCount <= 0) return;
    const receivedCount = countReceivedMessages(chatMessages, activeChatId);
    if (receivedCount >= initialChatScrollUnreadCount) return;
    if (olderState.loading) return;
    if (chatMessages.length === 0) return;
    if (!olderState.hasMore) {
      // 履歴を最後まで読んでも未読の数に足りないときは、数が履歴と合っていない
      // （通話の記録など、未読の数に入るが受信として数えないものがある）。
      // 数から決めると一番古い受信まで戻ってしまうので、最下部で開く。
      const target = null;
      useStore.setState({
        initialChatScrollMessageId: target,
        initialChatScrollUnreadCount: 0,
        initialChatScrollPending: false,
      });
      return;
    }
    const requestKey = `unread:${activeChatId}:${chatMessages[0]?.id ?? "empty"}:${receivedCount}`;
    if (jumpRequestKeyRef.current === requestKey) return;
    const page = advanceUnreadBacklogPages(
      backlogPagesRef.current,
      activeChatId,
      MAX_UNREAD_BACKLOG_PAGES,
    );
    backlogPagesRef.current = page.state;
    if (!page.shouldLoad) {
      // 未読の数が履歴と合わないトークで、最初まで読みに行き続けないようにする
      useStore.setState({
        initialChatScrollMessageId: null,
        initialChatScrollUnreadCount: 0,
        initialChatScrollPending: false,
      });
      return;
    }
    jumpRequestKeyRef.current = requestKey;
    window.dispatchEvent(
      new CustomEvent("vyline:load-older-messages", {
        detail: { chatMid: activeChatId },
      }),
    );
  }, [
    activeChatId,
    chatMessages,
    initialChatScrollPending,
    initialChatScrollUnreadCount,
    olderState,
  ]);

  useEffect(() => {
    if (!activeChatId) return;
    const onOlderFailure = (event: Event) => {
      const detail = (event as CustomEvent<{ chatMid?: string }>).detail;
      if (detail?.chatMid !== activeChatId) return;
      const state = useStore.getState();
      if (!state.initialChatScrollPending || state.initialChatScrollUnreadCount <= 0) return;
      const target =
        findUnreadAnchorByCount(chatMessages, activeChatId, state.initialChatScrollUnreadCount)
          ?.id ??
        findFirstUnreadReceivedMessage(chatMessages, activeChatId)?.id ??
        state.initialChatScrollMessageId;
      useStore.setState({
        initialChatScrollMessageId: target,
        initialChatScrollUnreadCount: 0,
        initialChatScrollPending: false,
      });
      state.showNotice("未読位置までの履歴を取得できませんでした");
    };
    window.addEventListener("vyline:older-messages-failed", onOlderFailure);
    return () => window.removeEventListener("vyline:older-messages-failed", onOlderFailure);
  }, [activeChatId, chatMessages]);

  // 返信・未読の対象が現在のページより古ければ、必要なページだけ追加取得する。
  useEffect(() => {
    if (!activeChatId || initialChatScrollPending) return;
    const targetId =
      highlightMessageId ??
      (openedChatRef.current !== activeChatId ? initialChatScrollMessageId : null);
    if (!targetId || messageRowKeyById.has(targetId) || olderState.loading) return;
    if (!olderState.hasMore) {
      useStore
        .getState()
        .showNotice(
          highlightMessageId === targetId
            ? "対象メッセージが読み込み済みの履歴にありません"
            : "未読メッセージの位置を特定できませんでした",
        );
      if (highlightMessageId === targetId) {
        useStore.setState({ highlightMessageId: null });
      } else {
        openedChatRef.current = activeChatId;
        useStore.setState({ initialChatScrollMessageId: null });
        scrollToBottom("auto");
      }
      return;
    }
    const requestKey = missingMessagePageRequestKey(
      activeChatId,
      targetId,
      chatMessages[0]?.id,
      false,
      olderState.hasMore,
      olderState.loading,
      jumpRequestKeyRef.current,
    );
    if (!requestKey) return;
    jumpRequestKeyRef.current = requestKey;
    window.dispatchEvent(
      new CustomEvent("vyline:load-older-messages", {
        detail: { chatMid: activeChatId, targetMessageId: targetId },
      }),
    );
  }, [
    activeChatId,
    chatMessages,
    highlightMessageId,
    initialChatScrollMessageId,
    initialChatScrollPending,
    messageRowKeyById,
    olderState,
    scrollToBottom,
  ]);

  // 開いた瞬間だけ位置を決める。未読があればその先頭、なければ末尾に置き、
  // 以後の受信・画像の高さ確定・ページ追加では利用者のスクロール位置を動かさない。
  useEffect(() => {
    if (!activeChatId || initialChatScrollPending || openedChatRef.current === activeChatId) return;
    const key = initialChatScrollMessageId
      ? messageRowKeyById.get(initialChatScrollMessageId)
      : undefined;
    const position = resolveInitialChatScrollPosition(
      initialChatScrollMessageId,
      key,
      olderState.hasMore,
    );
    if (position === "waiting" || position === "missing") return;
    let settleFrame = 0;
    const frame = requestAnimationFrame(() => {
      // Wait for the virtual list to recalculate its spacers after chat data and
      // the active pane have committed. Otherwise scrollHeight can still be
      // the previous chat's partial window, leaving all-read chats mid-history.
      settleFrame = requestAnimationFrame(() => {
        if (useStore.getState().activeChatId !== activeChatId) return;
        if (position === "target" && key) scrollToKey(key, { behavior: "auto", center: true });
        else scrollToBottom("auto");
        openedChatRef.current = activeChatId;
      });
    });
    return () => {
      cancelAnimationFrame(frame);
      if (settleFrame) cancelAnimationFrame(settleFrame);
    };
  }, [
    activeChatId,
    initialChatScrollMessageId,
    initialChatScrollPending,
    messageRowKeyById,
    olderState.hasMore,
    scrollToBottom,
    scrollToKey,
  ]);

  // 開いた後に末尾へ新着が増えたとき、最下部付近を見ていれば追従する。
  // 自分の送信（送信中の仮メッセージ）は位置に関係なく末尾へ移す。古い履歴の追加では末尾が変わらないので動かない。
  const lastMessage = chatMessages[chatMessages.length - 1];
  const lastMessageId = lastMessage?.id;
  const lastMessageIsOwnPending =
    lastMessage?.authorId === "me" && Boolean(lastMessage.id.startsWith("pending_"));
  const followRef = useRef<{ chatId: string | null; lastId?: string }>({ chatId: null });
  useEffect(() => {
    const prev = followRef.current;
    followRef.current = { chatId: activeChatId, lastId: lastMessageId };
    if (!activeChatId || prev.chatId !== activeChatId) return;
    if (!prev.lastId || !lastMessageId || prev.lastId === lastMessageId) return;
    if (openedChatRef.current !== activeChatId) return;
    if (lastMessageIsOwnPending || nearBottomRef.current) scrollToBottom("auto");
  }, [activeChatId, lastMessageId, lastMessageIsOwnPending, scrollToBottom]);

  // 返信ジャンプ（store.scrollToMessage → highlightMessageId）
  useEffect(() => {
    if (!highlightMessageId) return;
    const key = messageRowKeyById.get(highlightMessageId);
    if (!key) return;
    const targetId = highlightMessageId;
    replyJumpFrame.current = requestAnimationFrame(() => {
      replyJumpFrame.current = null;
      scrollToKey(key, { center: true });
    });
    const clearTimer = window.setTimeout(() => {
      if (useStore.getState().highlightMessageId === targetId) {
        useStore.setState({ highlightMessageId: null });
      }
    }, 2200);
    return () => {
      window.clearTimeout(clearTimer);
      if (replyJumpFrame.current !== null) cancelAnimationFrame(replyJumpFrame.current);
      replyJumpFrame.current = null;
    };
  }, [highlightMessageId, messageRowKeyById, scrollToKey]);

  // 検索ヒットへジャンプ
  useEffect(() => {
    if (!matches.length) return;
    const id = matches[search.index % matches.length];
    const key = messageRowKeyById.get(id);
    if (key) scrollToKey(key, { center: true });
  }, [search.index, matches, messageRowKeyById, scrollToKey]);

  const name = chat ? displayName(chat, streamerMode) : "";
  const todayText = useMemo(() => {
    if (!agentEnabled || !chat) return "";
    const today = new Date().toDateString();
    return chatMessages
      .filter((m) => new Date(m.createdAt).toDateString() === today && m.text?.trim())
      .slice(-120)
      .map((m) => `${m.authorId === "me" ? "自分" : name}: ${m.text!.trim().slice(0, 800)}`)
      .join("\n");
  }, [agentEnabled, chat, chatMessages, name]);

  if (!chat) {
    return (
      <div
        className="hidden flex-1 items-center justify-center bg-[var(--vy-chat-bg)] md:flex"
        data-pattern="0"
      >
        <div className="flex flex-col items-center gap-3 text-center">
          <IconChat size={32} className="text-[var(--vy-text-dim)]" />
          <div>
            <p className="text-base font-medium text-[var(--vy-text)]">
              {uiText("チャットを選択してください")}{" "}
            </p>
            <p className="mt-2 text-sm text-[var(--vy-text-dim)]">
              {uiText("左のリストからトークを開くか、新しい会話を始めましょう")}{" "}
            </p>
          </div>
        </div>
      </div>
    );
  }

  const panelItems: MenuItem[] = [
    {
      label: uiText("メッセージを検索"),
      icon: <IconSearch size={16} />,
      onClick: () => setSearch((s) => ({ ...s, open: true })),
    },
    ...(agentEnabled
      ? [
          {
            label: uiText("今日の会話をAIで要約"),
            icon: <IconMemo size={16} />,
            onClick: () =>
              setAgentPrompt(
                todayText
                  ? `次の今日の会話を日本語で5行以内に要約してください。重要な話題、決定、TODOを含めてください。\n\n${todayText}`
                  : "今日の会話に要約できるテキストメッセージはありません。",
              ),
          },
        ]
      : []),
    {
      label: uiText("一番下へスクロール"),
      icon: <IconArrowDown size={16} />,
      onClick: () => scrollToBottom("smooth"),
    },
    {
      label: uiText(chat.muted ? "ミュートを解除" : "通知をミュート"),
      icon: chat.muted ? <IconBell size={16} /> : <IconBellOff size={16} />,
      onClick: () => toggleMute(chat.id),
    },
    {
      label: uiText("VyTheme を開く"),
      icon: <IconPalette size={16} />,
      onClick: () => setScreen("settings"),
    },
    {
      label: uiText("プロフィールを表示"),
      icon: <IconMore size={16} />,
      onClick: () => setProfileDrawer(true),
    },
  ];

  return (
    <div className="flex h-full min-w-0 flex-1">
      <div className="flex min-w-0 flex-1 flex-col">
        {/* header */}
        <header className="vy-chat-header flex min-h-16 items-center gap-2 border-b border-[var(--vy-border)] bg-[var(--vy-surface)] px-4 py-2.5 md:gap-3 md:pl-12 md:pr-4">
          <button
            type="button"
            onClick={() => closeChat()}
            aria-label={uiText("チャット一覧に戻る")}
            className="vy-mobile-back flex h-11 w-11 items-center justify-center rounded-full text-[var(--vy-text-dim)] transition-colors hover:bg-[var(--vy-surface-2)] hover:text-[var(--vy-text)] focus-visible:ring-2 focus-visible:ring-[var(--vy-accent)] focus-visible:outline-none md:hidden"
          >
            <IconArrowLeft size={20} />
          </button>
          <button
            type="button"
            onClick={() => setProfileDrawer(true)}
            className="flex min-w-0 flex-1 items-center gap-3 rounded-lg py-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-[var(--vy-accent)]"
          >
            <Avatar
              glyph={shouldMaskStreamerAvatars(streamerMode) ? "•" : chat.avatar}
              color={chat.color}
              size={40}
              imageUrl={shouldMaskStreamerAvatars(streamerMode) ? undefined : chat.avatarUrl}
              icon={!streamerMode && chat.isSelf ? <IconMemo size={22} /> : undefined}
            />
            <span className="min-w-0">
              <span className="flex items-center gap-1.5">
                <span className="vy-chat-header-title truncate font-semibold">{name}</span>
                {chat.isOfficial && <OfficialBadge />}
                {chat.muted && (
                  <IconBellOff size={13} className="shrink-0 text-[var(--vy-text-dim)]" />
                )}
                {groupCallOnline && (
                  <span className="flex shrink-0 items-center gap-1 rounded-full bg-[color-mix(in_oklab,var(--vy-accent)_18%,transparent)] px-2 py-0.5 text-[11px] font-semibold text-[var(--vy-accent)]">
                    <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--vy-accent)]" />
                    {uiText("通話中")}{" "}
                  </span>
                )}
              </span>
              <span className="block truncate text-xs" style={{ color: "var(--vy-text-dim)" }}>
                {chat.status}
              </span>
            </span>
          </button>
          <HeaderButton
            label={canCall ? uiText("音声通話") : uiText(directCallHint())}
            onClick={() => void handleStartCall("voice")}
          >
            <IconPhone size={19} />
          </HeaderButton>
          <HeaderButton
            label={canCall ? uiText("ビデオ通話") : uiText(directCallHint())}
            onClick={() => void handleStartCall("video")}
            className="vy-header-video-call"
          >
            <IconVideo size={19} />
          </HeaderButton>
          <HeaderButton
            label={uiText("検索")}
            active={search.open}
            onClick={() => setSearch((s) => ({ ...s, open: !s.open, q: s.open ? "" : s.q }))}
          >
            <IconSearch size={19} />
          </HeaderButton>
          <HeaderButton label={uiText("メニュー")} onClick={() => setProfileDrawer(!profileOpen)}>
            <IconMore size={19} />
          </HeaderButton>
        </header>

        {/* in-chat search bar */}
        {search.open && (
          <div className="vy-fade-in flex items-center gap-2 border-b border-[var(--vy-border)] bg-[var(--vy-surface)] px-3 py-2 md:px-4">
            <div className="flex flex-1 items-center gap-2 rounded-xl bg-[var(--vy-surface-2)] px-3 py-2">
              <IconSearch size={16} className="text-[var(--vy-text-dim)]" />
              <input
                ref={searchInputRef}
                value={search.q}
                onChange={(e) => setSearch((s) => ({ ...s, q: e.target.value, index: 0 }))}
                placeholder={regexSearch ? uiText("正規表現で検索") : uiText("このトーク内を検索")}
                aria-label={uiText("トーク内を検索")}
                className="w-full bg-transparent text-sm outline-none placeholder:text-[var(--vy-text-dim)]"
              />
              <span className="shrink-0 text-xs tabular-nums text-[var(--vy-text-dim)]">
                {search.q.trim()
                  ? `${matches.length ? (search.index % matches.length) + 1 : 0}/${matches.length}`
                  : ""}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setRegexSearch((enabled) => !enabled)}
              aria-pressed={regexSearch}
              aria-label={uiText("正規表現検索を切り替え")}
              title={regexSearch ? uiText("正規表現 ON") : uiText("正規表現 OFF")}
              className={cn(
                "h-9 rounded-lg border px-2 font-mono text-xs",
                regexSearch
                  ? "border-[var(--vy-accent)] text-[var(--vy-accent)]"
                  : "border-[var(--vy-border)] text-[var(--vy-text-dim)]",
              )}
            >
              {uiText(".*")}{" "}
            </button>
            <button
              type="button"
              disabled={!matches.length}
              onClick={() =>
                setSearch((s) => ({ ...s, index: (s.index - 1 + matches.length) % matches.length }))
              }
              aria-label={uiText("前の一致")}
              className="flex h-11 w-11 items-center justify-center rounded-lg text-[var(--vy-text-dim)] transition-colors hover:bg-[var(--vy-surface-2)] hover:text-[var(--vy-text)] disabled:opacity-30"
            >
              <IconChevron size={16} className="-rotate-90" />
            </button>
            <button
              type="button"
              disabled={!matches.length}
              onClick={() => setSearch((s) => ({ ...s, index: (s.index + 1) % matches.length }))}
              aria-label={uiText("次の一致")}
              className="flex h-11 w-11 items-center justify-center rounded-lg text-[var(--vy-text-dim)] transition-colors hover:bg-[var(--vy-surface-2)] hover:text-[var(--vy-text)] disabled:opacity-30"
            >
              <IconChevron size={16} className="rotate-90" />
            </button>
            <button
              type="button"
              onClick={() => setSearch({ open: false, q: "", index: 0 })}
              aria-label={uiText("検索を閉じる")}
              className="flex h-11 w-11 items-center justify-center rounded-lg text-[var(--vy-text-dim)] transition-colors hover:bg-[var(--vy-surface-2)] hover:text-[var(--vy-text)]"
            >
              <IconClose size={16} />
            </button>
          </div>
        )}
        {search.open && searchNotice && (
          <div role="status" className="px-4 py-1 text-xs text-[var(--vy-text-dim)]">
            {searchNotice}
          </div>
        )}

        {/* pinned announcement banner */}
        {(() => {
          const list = activeChatId ? (announcements[activeChatId] ?? []) : [];
          if (!list.length) return null;
          return (
            <div className="mx-auto w-full max-w-3xl px-1">
              <div
                className="mb-3 rounded-xl border border-[var(--vy-border)] bg-[color-mix(in_oklab,var(--vy-accent)_10%,var(--vy-surface))] text-xs text-[var(--vy-text)]"
                data-pattern={theme.pattern}
              >
                <div className="flex items-center gap-2 px-3 py-2">
                  <IconPin size={14} className="shrink-0 text-[var(--vy-accent)]" />
                  <span className="font-semibold">{uiText("アナウンス")}</span>
                  <span className="text-[var(--vy-text-dim)]">
                    {uiText("(")}
                    {list.length}
                    {uiText("件)")}
                  </span>
                </div>
                <div className="max-h-40 overflow-y-auto border-t border-[var(--vy-border)]">
                  {list.map((a) => (
                    <div
                      key={a.announcementSeq}
                      className="flex items-center gap-2 px-3 py-2 last:border-b-0 hover:bg-[var(--vy-surface-2)]"
                    >
                      <button
                        type="button"
                        onClick={() => {
                          const m = a.link.match(/[?&]messageId=([^&]+)/);
                          const messageId = m ? decodeURIComponent(m[1]) : null;
                          if (messageId) {
                            scrollToMessage(messageId);
                          }
                        }}
                        className="min-w-0 flex-1 truncate text-left underline-offset-2 hover:underline"
                        title={a.text}
                      >
                        {a.text}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          if (a.announcementSeq && activeChatId && accountId) {
                            void api.line.announce
                              .remove(accountId, activeChatId, a.announcementSeq)
                              .then((res) => {
                                if (res.ok && activeChatId) {
                                  removeAnnouncement(activeChatId, a.announcementSeq);
                                }
                              });
                          }
                        }}
                        className="shrink-0 rounded-lg p-1 transition-colors hover:bg-[var(--vy-surface)]"
                        aria-label={uiText("アナウンスを解除")}
                      >
                        <IconClose size={14} />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          );
        })()}

        {/* peer key change notice (H2): 受信側で検出した相手公開鍵の変更 */}
        {peerKeyChangeNotice && peerKeyChangeNotice.chatMid === activeChatId && (
          <div className="mx-auto w-full max-w-3xl px-1">
            <div className="mb-3 rounded-xl border border-[#f59e0b]/40 bg-[color-mix(in_oklab,#f59e0b_10%,var(--vy-surface))] px-3 py-2 text-xs text-[var(--vy-text)]">
              <div className="flex items-start gap-2">
                <IconShield size={14} className="mt-0.5 shrink-0 text-[#f59e0b]" />
                <div className="min-w-0 flex-1">
                  <div className="font-semibold">{uiText("相手の暗号化鍵が変わりました")}</div>
                  <div className="mt-0.5 text-[var(--vy-text-dim)]">
                    {uiText(
                      "以前の鍵 {{old}} → 新しい鍵 {{new}}。相手の再インストールでも変わりますが、気になる場合は相手と直接照合番号を比べてください。",
                      {
                        old: shortKeyFingerprint(peerKeyChangeNotice.oldFingerprint),
                        new: shortKeyFingerprint(peerKeyChangeNotice.newFingerprint),
                      },
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    if (!accountId) return;
                    const notice = peerKeyChangeNotice;
                    void api.line
                      .acceptPeerKeyChange(accountId, notice.mid)
                      .then((res) => {
                        if (res.ok) setPeerKeyChangeNotice(null);
                      })
                      .catch(() => {
                        /* 確認の失敗はバナーを残す */
                      });
                  }}
                  className="shrink-0 rounded-full border border-[var(--vy-border)] px-3 py-1 text-xs font-semibold hover:bg-[var(--vy-surface-muted)]"
                >
                  {uiText("確認しました")}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* messages */}
        <div
          ref={containerRef}
          onScroll={handleMessageScroll}
          onContextMenu={(e) => {
            e.preventDefault();
            setPanel({ x: e.clientX, y: e.clientY });
          }}
          className="vy-scroll vy-chat-surface vy-chat-messages [overflow-anchor:none] flex-1 overflow-y-auto px-3 py-4 md:px-6"
          style={{ overflowAnchor: "none" }}
          data-pattern={theme.pattern}
          data-image={theme.chatImage ? "" : undefined}
        >
          <div
            className="mx-auto flex w-full max-w-3xl flex-col"
            // 未読の先頭を探して古い履歴を読み足している間は、ページが足されるたびに表示が跳ねるので隠す
            style={
              initialChatScrollPending && initialChatScrollUnreadCount > 0
                ? { visibility: "hidden" }
                : undefined
            }
          >
            <div className="mb-4 flex justify-center">
              {olderState.hasMore ? (
                <button
                  type="button"
                  onClick={requestOlderMessages}
                  disabled={olderState.loading}
                  className="rounded-xl bg-[color-mix(in_oklab,var(--vy-text)_10%,transparent)] px-4 py-2 text-center text-xs leading-relaxed text-[var(--vy-text)] transition-colors disabled:cursor-wait disabled:opacity-70 disabled:cursor-wait disabled:opacity-70"
                >
                  {olderState.loading ? (
                    uiText("過去のメッセージを読み込み中…")
                  ) : (
                    <>
                      <IconArrowUp size={12} className="inline-block align-[-2px]" />{" "}
                      {uiText("過去のメッセージを読み込む")}
                    </>
                  )}
                </button>
              ) : (
                <span className="rounded-xl bg-[color-mix(in_oklab,var(--vy-text)_10%,transparent)] px-4 py-2 text-center text-xs leading-relaxed text-[var(--vy-text)]">
                  {chat.type === "group" ? (
                    <>
                      <IconTriangleUp size={12} className="inline-block align-[-2px]" />{" "}
                      {uiText("ここがトークの一番上です")}
                    </>
                  ) : (
                    <>
                      <IconTriangleUp size={12} className="inline-block align-[-2px]" />{" "}
                      {uiText("ここから会話が始まります")}
                    </>
                  )}
                </span>
              )}
            </div>
            {topSpacer > 0 && <div style={{ height: topSpacer }} aria-hidden />}
            {visibleRows.map(({ key, item }) =>
              item.kind === "day" ? (
                <div key={key} ref={rowRef(key)} className="my-3 flex justify-center">
                  <span className="rounded-full bg-[color-mix(in_oklab,var(--vy-text)_12%,transparent)] px-3 py-1 text-[11px] font-medium text-[var(--vy-text)] backdrop-blur">
                    {item.label}
                  </span>
                </div>
              ) : item.kind === "unread" ? (
                <div
                  key={key}
                  ref={rowRef(key)}
                  role="separator"
                  aria-label={uiText("ここから未読")}
                  className="my-2 flex items-center gap-3 px-1 py-1 text-xs font-semibold text-[var(--vy-accent)]"
                >
                  <span className="h-px flex-1 bg-[color-mix(in_oklab,var(--vy-accent)_55%,transparent)]" />
                  <span>{uiText("ここから未読")}</span>
                  <span className="h-px flex-1 bg-[color-mix(in_oklab,var(--vy-accent)_55%,transparent)]" />
                </div>
              ) : (
                <div
                  key={key}
                  id={key}
                  ref={rowRef(key)}
                  className={cnRow(
                    item.searching,
                    item.isMatch,
                    item.isActive,
                    item.sameAuthorAsPrev,
                    item.flash,
                  )}
                >
                  <MessageBubble
                    message={item.message}
                    replied={
                      item.message.replyToId ? messageById.get(item.message.replyToId) : undefined
                    }
                    membersById={membersById}
                    mediaGroup={item.mediaGroup}
                    chat={chat}
                    showAvatar={!item.sameAuthorAsNext}
                    showName={!item.sameAuthorAsPrev}
                    highlight={item.searching ? (item.highlight as string) : undefined}
                    highlightRegex={item.searching ? item.highlightRegex : false}
                  />
                </div>
              ),
            )}
            {bottomSpacer > 0 && <div style={{ height: bottomSpacer }} aria-hidden />}
          </div>
        </div>

        {/* input */}
        {callHint && (
          <p className="border-t border-[var(--vy-border)] bg-[var(--vy-surface)] px-4 py-2 text-xs text-[var(--vy-text-dim)]">
            {callHint}
          </p>
        )}
        {chat && shouldShowChatBar(chat.isOfficial, chatBar) && chatBar && (
          <ChatBar
            barItems={chatBar.barItems}
            onOpenUrl={(url) => window.open(url, "_blank", "noopener,noreferrer")}
            onSendMessage={(text) => {
              if (!accountId || !activeChatId) return;
              void useStore.getState().sendMessage(activeChatId, text, { keepDraft: true });
            }}
          />
        )}
        <MessageInput chatId={chat.id} />
      </div>

      {profileOpen && <ProfileDrawer chat={chat} />}
      {memberProfile && memberProfile.chatId === chat.id && <MemberProfilePopover chat={chat} />}
      {panel && (
        <MessageContextMenu
          x={panel.x}
          y={panel.y}
          items={panelItems}
          onClose={() => setPanel(null)}
        />
      )}
      {agentPrompt && (
        <AgentIActionDialog
          title={uiText("今日の会話の要約")}
          prompt={agentPrompt}
          onClose={() => setAgentPrompt(null)}
        />
      )}
      <PeerKeyChangeDialog />
      {call && (
        <Suspense fallback={null}>
          <CallOverlay
            kind={call.kind}
            name={name}
            glyph={shouldMaskStreamerAvatars(streamerMode) ? "•" : chat.avatar}
            color={chat.color}
            imageUrl={shouldMaskStreamerAvatars(streamerMode) ? undefined : chat.avatarUrl}
            state={call.state}
            error={call.error}
            onClose={() => void handleEndCall()}
            onMutedChange={setMuted}
          />
        </Suspense>
      )}
    </div>
  );
}

export const ChatArea = memo(ChatAreaBase);

function cnRow(
  searching: boolean,
  isMatch: boolean,
  isActive: boolean,
  sameAuthorAsPrev: boolean,
  flashHighlight: boolean,
) {
  const base = sameAuthorAsPrev ? "mt-0.5 vy-msg-stack-gap-tight" : "mt-3 vy-msg-stack-gap";
  if (flashHighlight) {
    return `${base} rounded-xl ring-2 ring-[var(--vy-accent)] vy-fade-in transition-all`;
  }
  if (!searching) return base;
  if (isActive) return `${base} rounded-xl ring-2 ring-[var(--vy-accent)] transition-all`;
  if (isMatch) return base;
  return `${base} opacity-40 transition-opacity`;
}

function HeaderButton({
  children,
  label,
  onClick,
  active,
  className,
}: {
  children: React.ReactNode;
  label: string;
  onClick?: () => void;
  active?: boolean;
  className?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      aria-pressed={active}
      className={cn(
        "flex h-11 w-11 shrink-0 items-center justify-center rounded-full transition-colors focus-visible:ring-2 focus-visible:ring-[var(--vy-accent)] focus-visible:outline-none",
        active
          ? "bg-[color-mix(in_oklab,var(--vy-accent)_18%,transparent)] text-[var(--vy-accent)]"
          : "text-[var(--vy-text-dim)] hover:bg-[var(--vy-surface-2)] hover:text-[var(--vy-text)]",
        className,
      )}
    >
      {children}
    </button>
  );
}
