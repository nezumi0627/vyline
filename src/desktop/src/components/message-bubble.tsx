import { getIntlLocale, tr as uiText } from "@/i18n";
import { memo, useEffect, useRef, useState } from "react";
import {
  type Chat,
  type Message,
  formatTime,
  memberDisplayName,
  memberGlyph,
  shouldMaskStreamerAvatars,
  useStore,
} from "@/lib/store";
import { api } from "@/api/client";
import { cn } from "@/lib/utils";
import { Avatar } from "@/components/vy-ui";
import { type MenuItem, MessageContextMenu } from "@/components/message-context-menu";
import { MediaLightbox } from "@/components/media-lightbox";
import { FlexMessageView } from "@/components/flex-message";
import { FlexActions } from "@/components/flex-actions";
import { RichMessageView } from "@/components/rich-message";
import { CallEventMessage } from "@/components/call-event-message";
import { EditMessageDialog } from "@/components/edit-message-dialog";
import {
  IconCheck,
  IconChevron,
  IconClose,
  IconCopy,
  IconDownload,
  IconEdit,
  IconFile,
  IconHeart,
  IconMap,
  IconPin,
  IconReply,
  IconSticker,
  IconTrash,
} from "@/components/icons";
import { copyText, downloadUrl } from "@/utils/clipboard";
import { hideBrokenMedia } from "@/utils/lineMedia";
import {
  AudioBubble,
  SpoilerMedia,
  VideoPlayer,
  isStickerImageSrc,
  stickerAnimationUrl,
} from "./message-bubble/media.js";
import { LinkPreviewCard, MessageLinkPreviews } from "./message-bubble/links.js";
import { Highlighted, ReplyQuote, replySnippet } from "./message-bubble/text.js";
import { ReactionBadges, ReactionGlyph } from "./message-bubble/reactions.js";

export type PostNotificationTarget = {
  kind: "note" | "album";
  homeId: string;
  postId?: string;
  albumId?: string;
};

export async function deleteRevokedMessageFromDevice(
  accountId: string | null,
  chatId: string,
  messageId: string,
) {
  if (
    !accountId ||
    useStore.getState().accountId !== accountId ||
    !window.confirm(
      uiText(
        "このメッセージをこの端末のローカルDBから完全に削除します。削除後は復元できません。相手の端末には影響しません。削除しますか？",
      ),
    )
  )
    return;
  try {
    const result = await api.line.deleteRevokedMessage(accountId, chatId, messageId);
    if (!result.ok) throw new Error("削除に失敗しました");
    useStore.setState((state) =>
      state.accountId !== accountId
        ? {}
        : {
            messages: state.messages.filter(
              (item) => item.chatId !== chatId || item.id !== messageId,
            ),
          },
    );
  } catch {
    window.alert(uiText("この端末からの削除に失敗しました。もう一度お試しください。"));
  }
}

export const MessageBubble = memo(
  function MessageBubble({
    message,
    replied,
    membersById,
    chat,
    showAvatar,
    showName,
    highlight,
    highlightRegex,
    mediaGroup,
  }: {
    message: Message;
    replied?: Message;
    membersById: ReadonlyMap<string, NonNullable<Chat["members"]>[number]>;
    chat: Chat;
    showAvatar: boolean;
    showName: boolean;
    highlight?: string;
    highlightRegex?: boolean;
    mediaGroup?: Message[];
  }) {
    const isMe = message.authorId === "me";
    const accountId = useStore((s) => s.accountId);
    const settings = useStore((s) => s.settings);
    const streamerMode = settings.streamerMode;
    const maskUrls = streamerMode && settings.streamerMaskUrls;
    const revokeMessage = useStore((s) => s.revokeMessage);
    const restoreRevokedMessage = useStore((s) => s.restoreRevokedMessage);
    const fetchMessageHistory = useStore((s) => s.fetchMessageHistory);
    const editMessage = useStore((s) => s.editMessage);
    const retryMessage = useStore((s) => s.retryMessage);
    const refreshMessages = useStore((s) => s.refreshMessages);
    const markRead = useStore((s) => s.markRead);
    const setReplyTo = useStore((s) => s.setReplyTo);
    const scrollToMessage = useStore((s) => s.scrollToMessage);
    const openMemberProfile = useStore((s) => s.openMemberProfile);
    const self = useStore((s) => s.self);
    const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
    const [editing, setEditing] = useState(false);
    const [showOriginal, setShowOriginal] = useState(false);
    const [showReaders, setShowReaders] = useState(false);
    const [showHistory, setShowHistory] = useState(false);
    const [history, setHistory] = useState<NonNullable<Message["history"]>>([]);
    const [historyLoading, setHistoryLoading] = useState(false);
    const [lightbox, setLightbox] = useState(false);
    const [revokedFallbackText, setRevokedFallbackText] = useState<string | null>(null);
    const [lightboxMedia, setLightboxMedia] = useState<Message | null>(null);
    const longPressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const longPressFired = useRef(false);
    const isRevoked = message.messageState.startsWith("revoked");
    const displayMessage = isRevoked && message.revokedSnapshot ? message.revokedSnapshot : message;
    const revokedHistoryText =
      message.history && message.history.length > 0
        ? ([...message.history]
            .reverse()
            .find((h) => h.state === "normal" || h.state === "edited")
            ?.text?.trim() ?? null)
        : null;
    const revokedBodyText =
      revokedFallbackText ?? revokedHistoryText ?? displayMessage.text?.trim() ?? null;
    const revokedDisplayMessage =
      displayMessage.kind === "text" ||
      displayMessage.kind === "emoji" ||
      displayMessage.kind === "system"
        ? {
            ...displayMessage,
            text: revokedBodyText || "（内容なし）",
          }
        : displayMessage;

    useEffect(() => {
      let cancelled = false;
      if (!isRevoked) {
        setRevokedFallbackText(null);
        return () => {
          cancelled = true;
        };
      }
      const snapshotText = message.revokedSnapshot?.text?.trim();
      if (snapshotText) {
        setRevokedFallbackText(null);
        return () => {
          cancelled = true;
        };
      }
      void (async () => {
        try {
          const history = await fetchMessageHistory(message.chatId, message.id);
          const last = [...(history ?? [])]
            .reverse()
            .find((h) => h.state === "normal" || h.state === "edited");
          if (!cancelled) setRevokedFallbackText(last?.text ?? null);
        } catch {
          if (!cancelled) setRevokedFallbackText(null);
        }
      })();
      return () => {
        cancelled = true;
      };
    }, [
      fetchMessageHistory,
      message.chatId,
      message.id,
      message.messageState,
      isRevoked,
      message.revokedSnapshot?.text,
    ]);

    const author = membersById.get(message.authorId);
    const framelessMedia =
      (message.kind === "image" || message.kind === "video") && Boolean(message.imageSrc);
    const mediaItems = mediaGroup?.filter((item) => item.kind === "image" && item.imageSrc) ?? [];
    const repliedAuthor =
      replied?.authorId === "me"
        ? self.name
        : memberDisplayName(
            membersById.get(replied?.authorId ?? "")?.name ?? "メンバー",
            streamerMode,
          );

    function openMenu(e: React.MouseEvent) {
      e.preventDefault();
      e.stopPropagation();
      setMenu({ x: e.clientX, y: e.clientY });
    }

    function onTouchStart(e: React.TouchEvent) {
      if (isRevoked) return;
      const t = e.touches[0];
      longPressFired.current = false;
      longPressTimer.current = setTimeout(() => {
        longPressFired.current = true;
        if (navigator.vibrate) navigator.vibrate(12);
        setMenu({ x: t.clientX, y: t.clientY });
      }, 480);
    }
    function cancelLongPress() {
      if (longPressTimer.current) clearTimeout(longPressTimer.current);
      longPressTimer.current = null;
    }
    const pressHandlers = {
      onContextMenu: openMenu,
      onTouchStart,
      onTouchEnd: cancelLongPress,
      onTouchMove: cancelLongPress,
    };

    const react = (type: number, mine: boolean) => {
      const accountId = useStore.getState().accountId;
      if (!accountId || message.id.startsWith("pending_")) return;
      // 公式アカウント（BOT）はリアクション不可
      if (chat.isOfficial) {
        window.alert(uiText("公式アカウントにはリアクションできません"));
        return;
      }
      // Desktop: 古いメッセージはリアクション不可
      const ageMs = Date.now() - message.createdAt;
      if (ageMs > 14 * 24 * 60 * 60 * 1000) {
        window.alert(uiText("このメッセージは古すぎてリアクションできません"));
        return;
      }
      const name = (
        { 2: "NICE", 3: "LOVE", 4: "FUN", 5: "AMAZING", 6: "SAD", 7: "OMG" } as Record<
          number,
          string
        >
      )[type];
      if (!name) return;
      // 楽観更新を先に即時反映（1クリックでバッジ表示。失敗時は次回同期で正規化）
      const store = useStore.getState();
      const myMid = store.self?.mid ?? "";
      store.setMessageReaction(message.id, mine ? "UNDO" : name, myMid);
      // 削除も同じタイプを送ってサーバ側でトグル（"UNDO" はサーバが ILLEGAL_ARGUMENT で拒否する）
      void api.line
        .react(accountId, message.id, name as "NICE" | "LOVE" | "FUN" | "AMAZING" | "SAD" | "OMG")
        .then((res) => {
          if (!res.ok) {
            window.alert(res.error ?? uiText("リアクションに失敗しました"));
          }
        })
        .catch(() => undefined);
    };

    const handleAnnounce = () => {
      const accountId = useStore.getState().accountId;
      if (!accountId) return;
      const text = message.text ?? message.altText ?? "";
      if (!text) return;
      const chatId = chat.id;
      void api.line.announce
        .create(accountId, chatId, text, message.id)
        .then((res) => {
          if (res.ok) {
            useStore.getState().addAnnouncement(chatId, {
              announcementSeq: res.data.announcementSeq,
              type: "MESSAGE",
              text,
              link: `line://nv/chatMsg?chatId=${chatId}&messageId=${message.id}`,
              creatorMid: useStore.getState().self?.mid ?? "",
              createdTime: Date.now(),
            });
          } else {
            window.alert(uiText("アナウンスに失敗しました"));
          }
        })
        .catch(() => undefined);
    };

    const menuItems: MenuItem[] = [
      { label: "リプライ", icon: <IconReply size={16} />, onClick: () => setReplyTo(message.id) },
      ...(!chat.isOfficial
        ? [
            {
              label: "リアクション",
              icon: <IconHeart size={16} />,
              children: [
                ...(message.reactions?.some((r) => r.fromMid === self?.mid)
                  ? [
                      {
                        label: "リアクションを取り消す",
                        icon: <IconClose size={16} />,
                        onClick: () =>
                          react(
                            message.reactions?.find((r) => r.fromMid === self?.mid)?.type ?? 0,
                            true,
                          ),
                      },
                    ]
                  : []),
                {
                  label: "いいね",
                  icon: <ReactionGlyph type={2} />,
                  onClick: () => react(2, false),
                },
                {
                  label: "愛してる",
                  icon: <ReactionGlyph type={3} />,
                  onClick: () => react(3, false),
                },
                {
                  label: "面白い",
                  icon: <ReactionGlyph type={4} />,
                  onClick: () => react(4, false),
                },
                {
                  label: "すごい",
                  icon: <ReactionGlyph type={5} />,
                  onClick: () => react(5, false),
                },
                {
                  label: "悲しい",
                  icon: <ReactionGlyph type={6} />,
                  onClick: () => react(6, false),
                },
                {
                  label: "びっくり",
                  icon: <ReactionGlyph type={7} />,
                  onClick: () => react(7, false),
                },
              ],
            },
          ]
        : []),
      ...(message.text || message.altText
        ? [
            {
              label: "コピー",
              icon: <IconCopy size={16} />,
              onClick: () => void copyText(message.text ?? message.altText ?? ""),
            },
          ]
        : []),
      ...(message.kind === "sticker" && isStickerImageSrc(message.sticker)
        ? [
            {
              label: "ダウンロード",
              icon: <IconDownload size={16} />,
              ...(message.stickerAnimated
                ? {
                    children: [
                      {
                        label: "アニメーション画像",
                        icon: <IconDownload size={16} />,
                        onClick: () =>
                          downloadUrl(
                            stickerAnimationUrl(message.sticker!),
                            `sticker_${message.id}.png`,
                          ),
                      },
                      {
                        label: "通常画像",
                        icon: <IconDownload size={16} />,
                        onClick: () => downloadUrl(message.sticker!, `sticker_${message.id}.png`),
                      },
                    ],
                  }
                : {
                    onClick: () => downloadUrl(message.sticker!, `sticker_${message.id}.png`),
                  }),
            },
          ]
        : []),
      ...((message.kind === "image" || message.kind === "video") && message.imageSrc
        ? [
            {
              label: message.kind === "video" ? "動画をダウンロード" : "画像をダウンロード",
              icon: <IconDownload size={16} />,
              onClick: () =>
                downloadUrl(
                  message.imageSrc!.replace(/preview=1/, "preview=0"),
                  `vyline_${message.id}.${message.kind === "video" ? "mp4" : "jpg"}`,
                ),
            },
          ]
        : []),
      ...(!isMe && !message.read
        ? [
            {
              label: "既読にする",
              icon: <IconCheck size={16} />,
              onClick: () => markRead(message.id),
            },
          ]
        : []),
      ...(isMe &&
      !isRevoked &&
      message.kind === "text" &&
      message.status !== "sending" &&
      !message.id.startsWith("pending_")
        ? [
            {
              label: "編集",
              icon: <IconEdit size={16} />,
              onClick: () => setEditing(true),
            },
          ]
        : []),
      ...(isRevoked
        ? [
            {
              label: "この端末から完全に削除",
              icon: <IconTrash size={16} />,
              danger: true,
              onClick: () =>
                void deleteRevokedMessageFromDevice(accountId, message.chatId, message.id),
            },
          ]
        : []),
      ...(message.edited && message.originalText
        ? [
            {
              label: showOriginal ? "編集後のメッセージを表示" : "編集前のメッセージを表示",
              icon: <IconEdit size={16} />,
              onClick: () => setShowOriginal((v) => !v),
            },
          ]
        : []),
      ...(message.history && message.history.length > 0
        ? [
            {
              label: "履歴を表示",
              icon: <IconChevron size={16} />,
              onClick: async () => {
                setHistoryLoading(true);
                setShowHistory(true);
                const h = await useStore.getState().fetchMessageHistory(message.chatId, message.id);
                setHistory(h ?? []);
                setHistoryLoading(false);
              },
            },
          ]
        : []),
      ...(isMe &&
      isRevoked &&
      message.authorId === "me" &&
      (message.revokedSnapshot || (message.history && message.history.length > 0))
        ? [
            {
              label: "取り消し表示を解除",
              icon: <IconCheck size={16} />,
              onClick: () => restoreRevokedMessage(message.chatId, message.id),
            },
          ]
        : []),
      ...(isMe &&
      !isRevoked &&
      (message.status === "sent" || message.status === "read") &&
      !message.id.startsWith("pending_")
        ? [
            {
              label: "送信を取り消し",
              icon: <IconTrash size={16} />,
              onClick: () => revokeMessage(message.id),
              danger: true,
            },
          ]
        : []),
      ...(chat.type === "group" && !isRevoked && (message.text || message.altText)
        ? [
            {
              label: "アナウンスを追加",
              icon: <IconPin size={16} />,
              onClick: handleAnnounce,
            },
          ]
        : []),
    ];

    const isMessageEdited = message.edited || Boolean(message.originalText);

    const readReceipt = (() => {
      if (!isMe || isRevoked) return null;
      if (message.status === "sending")
        return <span className="opacity-60">{uiText("送信中…")}</span>;
      if (message.status === "restricted")
        return <span className="text-[var(--vy-danger)]">{uiText("送信制限 · 再送停止")}</span>;
      if (message.status === "rejected")
        return <span className="text-[var(--vy-danger)]">{uiText("送信拒否 · 内容を確認")}</span>;
      if (message.status === "failed")
        return (
          <button
            type="button"
            className="cursor-pointer underline decoration-dotted underline-offset-2 text-[var(--vy-danger)]"
            onClick={(e) => {
              e.stopPropagation();
              void retryMessage(message.id);
            }}
          >
            <span title={message.deliveryError}>
              {uiText("送信失敗 · 再送")}
              {message.deliveryError ? ` · ${message.deliveryError}` : ""}
            </span>{" "}
          </button>
        );
      if (message.status === "uncertain")
        return (
          <button
            type="button"
            className="cursor-pointer underline decoration-dotted underline-offset-2 text-[var(--vy-danger)]"
            title={uiText(
              "通信が切れる直前に送信された可能性があります。履歴を確認してから再送してください。",
            )}
            onClick={async (e) => {
              e.stopPropagation();
              await refreshMessages(message.chatId, { force: true });
              const pending = useStore
                .getState()
                .messages.find((item) => item.id === message.id && item.status === "uncertain");
              if (!pending?.retry) return;
              if (
                window.confirm(
                  uiText(
                    "履歴で送信を確認できませんでした。送信済みの可能性は残っています。再送すると相手に同じ内容が重複して届く場合があります。それでも再送しますか？",
                  ),
                )
              ) {
                await retryMessage(message.id);
              }
            }}
          >
            <span title={message.deliveryError}>
              {uiText("送信結果不明 · 履歴を確認")}
              {message.deliveryError ? ` · ${message.deliveryError}` : ""}
            </span>{" "}
          </button>
        );
      if (!message.read) return <span className="opacity-60">{uiText("送信済み")}</span>;
      if (chat.type === "group") {
        const count = message.readBy?.length ?? 0;
        return (
          <span className="flex items-center gap-1">
            <span style={{ color: count > 0 ? "var(--vy-accent)" : undefined }}>
              {count > 0
                ? uiText("既読 {{total}}", { total: count.toLocaleString(getIntlLocale()) })
                : uiText("送信済み")}
            </span>
          </span>
        );
      }
      return <span style={{ color: "var(--vy-accent)" }}>{uiText("既読")}</span>;
    })();

    const readers =
      chat.type === "group" && message.readBy
        ? message.readBy.map((id) => ({
            id,
            name: memberDisplayName(membersById.get(id)?.name ?? id, streamerMode),
          }))
        : [];

    const canReaderList =
      isMe &&
      chat.type === "group" &&
      settings.showReaderList &&
      readers.length > 0 &&
      message.read;

    if (message.kind === "call" && !isRevoked) {
      return <CallEventMessage meta={message.callMeta} isMe={isMe} />;
    }

    if (message.kind === "system" && !isRevoked) {
      return (
        <div className="my-1 flex w-full justify-center px-1">
          <span className="rounded-full bg-[color-mix(in_oklab,var(--vy-text)_10%,transparent)] px-3 py-1 text-center text-[11px] text-[var(--vy-text)]">
            {message.text || "システムメッセージ"}
          </span>
        </div>
      );
    }

    const metaLine = !isRevoked && (
      <div
        className={cn(
          "mt-1 flex items-center gap-1.5 px-1 text-[11px] text-[var(--vy-text-dim)]",
          isMe ? "flex-row-reverse" : "flex-row",
        )}
      >
        <span>{formatTime(message.createdAt)}</span>
        {readReceipt}
        {isMe && message.e2ee === false && (
          <span title="暗号化なし（平文）で送信されました">{uiText("暗号化なし")}</span>
        )}
        {isMessageEdited && (
          <span
            className="flex items-center gap-0.5 text-[11px] opacity-80"
            title={
              message.originalText
                ? `クリックで${showOriginal ? "編集後" : "編集前"}を表示`
                : "編集済み"
            }
          >
            <span className="opacity-50">{uiText("·")}</span>
            {message.originalText ? (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setShowOriginal((v) => !v);
                }}
                className="hover:text-[var(--vy-text)] hover:underline focus-visible:outline-none"
              >
                {showOriginal ? "編集前を表示中" : "編集済み"}
              </button>
            ) : (
              <span>{uiText("編集済み")}</span>
            )}
          </span>
        )}
        {canReaderList && (
          <button
            type="button"
            onClick={() => setShowReaders((v) => !v)}
            className="flex items-center gap-0.5 transition-colors hover:text-[var(--vy-text)]"
            aria-expanded={showReaders}
          >
            {uiText("既読者")}{" "}
            <IconChevron
              size={12}
              className={cn("transition-transform", showReaders && "rotate-90")}
            />
          </button>
        )}
      </div>
    );

    const readerList = showReaders && readers.length > 0 && (
      <div className="vy-fade-in mt-1 flex flex-wrap gap-1.5 px-1">
        {readers.map((r) => {
          const mem = membersById.get(r.id);
          return (
            <button
              key={r.id}
              type="button"
              onClick={() => openMemberProfile(chat.id, r.id)}
              className="flex items-center gap-1 rounded-full bg-[var(--vy-surface-2)] px-2 py-0.5 text-[11px] text-[var(--vy-text)] transition-colors hover:bg-[color-mix(in_oklab,var(--vy-accent)_20%,var(--vy-surface-2))] focus-visible:ring-2 focus-visible:ring-[var(--vy-accent)] focus-visible:outline-none"
            >
              <Avatar
                glyph={memberGlyph(mem?.avatar ?? "•", streamerMode)}
                color={mem?.color ?? "#888"}
                size={16}
                imageUrl={shouldMaskStreamerAvatars(streamerMode) ? undefined : mem?.avatarUrl}
              />
              {r.name}
            </button>
          );
        })}
      </div>
    );

    const replyQuote = replied && (
      <ReplyQuote
        author={repliedAuthor}
        snippet={replySnippet(replied)}
        onJump={() => scrollToMessage(replied.id)}
      />
    );

    const renderBubbleContent = (target: Message) => {
      const frameless =
        (target.kind === "image" || target.kind === "video") && Boolean(target.imageSrc);
      if (target.kind === "call") {
        return <CallEventMessage meta={target.callMeta} isMe={target.authorId === "me"} />;
      }

      if (target.kind === "system") {
        return (
          <div className="my-1 flex w-full justify-center px-1">
            <span className="rounded-full bg-[color-mix(in_oklab,var(--vy-text)_10%,transparent)] px-3 py-1 text-center text-[11px] text-[var(--vy-text)]">
              {target.text || "システムメッセージ"}
            </span>
          </div>
        );
      }

      if (target.kind === "sticker") {
        return (
          <div
            className={cn(
              "vy-pop-in cursor-default",
              target.stickerSticky && "relative flex w-full justify-center py-2",
            )}
            aria-label={uiText("スタンプ")}
          >
            {target.stickerSticky && (
              <span className="absolute -top-1 left-1 rounded-full bg-[color-mix(in_oklab,var(--vy-text)_15%,transparent)] px-1.5 py-0.5 text-[11px] text-[var(--vy-text)]">
                {uiText("くっつき")}{" "}
              </span>
            )}
            {isStickerImageSrc(target.sticker) ? (
              <img
                src={target.stickerAnimated ? stickerAnimationUrl(target.sticker) : target.sticker}
                alt={uiText("スタンプ")}
                onError={hideBrokenMedia}
                className={cn("h-32 w-32 object-contain", target.stickerSticky && "drop-shadow-md")}
                draggable={false}
              />
            ) : target.sticker ? (
              <span className="text-7xl leading-none">{target.sticker}</span>
            ) : (
              <IconSticker size={72} />
            )}
          </div>
        );
      }

      if (target.kind === "emoji") {
        return (
          <div
            className="vy-pop-in cursor-default text-6xl leading-none"
            aria-label={uiText("絵文字")}
          >
            {target.sticons?.length ? (
              <Highlighted
                text={target.text ?? ""}
                sticons={target.sticons}
                mentions={target.mentions}
                membersById={membersById}
                chatId={chat.id}
              />
            ) : (
              target.text
            )}
          </div>
        );
      }

      if (target.kind === "flex") {
        return target.flexJson ? (
          <FlexMessageView container={target.flexJson} altText={target.altText || target.text} />
        ) : (
          <div className="rounded-xl bg-white px-3 py-2 text-sm text-neutral-700 shadow-sm">
            {target.altText || "Flexメッセージ"}
          </div>
        );
      }

      if (target.kind === "rich") {
        return (
          <RichMessageView
            imageUrl={target.richImageUrl}
            markup={target.richMarkup}
            altText={target.altText || target.text}
          />
        );
      }

      if (target.kind === "location") {
        return (
          <div className="vy-msg-enter max-w-[280px] overflow-hidden rounded-msg shadow-sm">
            {target.location?.latitude != null && target.location?.longitude != null ? (
              <a
                href={`https://www.google.com/maps/search/?api=1&query=${target.location.latitude},${target.location.longitude}`}
                target="_blank"
                rel="noreferrer"
                className="block h-32 w-full bg-cover bg-center"
                style={{
                  backgroundImage: `url(https://maps.googleapis.com/maps/api/staticmap?center=${target.location.latitude},${target.location.longitude}&zoom=15&size=280x128&markers=color:red%7C${target.location.latitude},${target.location.longitude}&key=)`,
                }}
                aria-label={uiText("地図を開く")}
              />
            ) : null}
            <div className="bg-[var(--vy-msg-in)] px-3 py-2 text-[var(--vy-msg-in-text)]">
              <p className="flex items-center gap-1.5 text-sm font-semibold">
                <IconPin size={15} /> {target.location?.title || "位置情報"}
              </p>
              {target.location?.address && (
                <p className="mt-0.5 text-xs text-[var(--vy-text-dim)]">
                  {target.location.address}
                </p>
              )}
              {target.location?.latitude != null && target.location?.longitude != null && (
                <a
                  href={`https://www.google.com/maps/search/?api=1&query=${target.location.latitude},${target.location.longitude}`}
                  target="_blank"
                  rel="noreferrer"
                  className="mt-1 inline-block text-xs font-medium"
                  style={{ color: "var(--vy-accent)" }}
                >
                  {uiText("地図を開く")}{" "}
                </a>
              )}
            </div>
          </div>
        );
      }

      if (target.kind === "contact") {
        return (
          <div className="vy-msg-enter w-[240px] overflow-hidden rounded-msg shadow-sm">
            <div className="flex items-center gap-3 bg-[var(--vy-msg-in)] px-3 py-3 text-[var(--vy-msg-in-text)]">
              {target.contact?.thumbnailUrl ? (
                <img
                  src={target.contact.thumbnailUrl}
                  alt={uiText("")}
                  onError={hideBrokenMedia}
                  className="h-11 w-11 rounded-full object-cover"
                />
              ) : (
                <span className="flex h-11 w-11 items-center justify-center rounded-full bg-[var(--vy-accent)] text-lg font-bold text-white">
                  {(target.contact?.name || "?").charAt(0).toUpperCase()}
                </span>
              )}
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold">{target.contact?.name || "連絡先"}</p>
                <p className="text-[11px] text-[var(--vy-text-dim)]">
                  {uiText("連絡先が共有されました")}
                </p>
              </div>
            </div>
          </div>
        );
      }

      return (
        <div
          className={cn(
            "vy-msg-enter relative select-none rounded-msg text-[length:inherit] leading-relaxed",
            !frameless && "vy-bubble-pad shadow-sm",
            isRevoked && !frameless && "border border-dotted",
          )}
          style={{
            background: frameless ? undefined : isMe ? "var(--vy-msg-out)" : "var(--vy-msg-in)",
            color: isMe ? "var(--vy-msg-out-text)" : "var(--vy-msg-in-text)",
            borderColor: isRevoked
              ? isMe
                ? "color-mix(in oklab, var(--vy-accent) 55%, transparent)"
                : "var(--vy-border)"
              : undefined,
            borderTopRightRadius: !frameless && isMe && settings.bubbleTail ? 6 : undefined,
            borderTopLeftRadius: !!frameless && isMe && settings.bubbleTail ? 6 : undefined,
          }}
        >
          {replyQuote}
          {(target.kind === "image" || target.kind === "video") &&
            target.imageSrc &&
            (streamerMode ? (
              <SpoilerMedia
                src={target.imageSrc}
                alt={target.kind === "video" ? "動画サムネイル" : "送信された画像"}
                video={target.kind === "video"}
              />
            ) : target.kind === "video" ? (
              <VideoPlayer src={target.imageSrc.replace(/preview=1/, "preview=0")} />
            ) : (
              <button
                type="button"
                className="group relative block overflow-hidden rounded-xl text-left"
                onClick={(e) => {
                  e.stopPropagation();
                  setLightbox(true);
                }}
                aria-label={uiText("画像を拡大")}
              >
                <img
                  src={target.imageSrc}
                  alt={uiText("送信された画像")}
                  onError={hideBrokenMedia}
                  className="max-h-[360px] max-w-[240px] object-contain transition-opacity group-hover:opacity-95"
                />
              </button>
            ))}
          {target.kind === "audio" && target.audioSrc && (
            <AudioBubble src={target.audioSrc} seconds={target.audioSeconds} />
          )}
          {target.kind === "text" && (
            <div>
              {showOriginal && target.originalText && (
                <div className="mb-1 flex items-center justify-between border-b border-current/15 pb-1 text-[11px] opacity-70">
                  <span>{uiText("編集前のメッセージ")}</span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setShowOriginal(false);
                    }}
                    className="underline hover:opacity-100"
                  >
                    {uiText("戻す")}{" "}
                  </button>
                </div>
              )}
              <p className="vy-msg-text whitespace-pre-wrap break-words">
                <Highlighted
                  text={
                    showOriginal && target.originalText ? target.originalText : (target.text ?? "")
                  }
                  query={highlight}
                  regex={highlightRegex}
                  sticons={target.sticons}
                  mentions={target.mentions}
                  membersById={membersById}
                  chatId={chat.id}
                />
              </p>
            </div>
          )}
          {target.linkPreview && !maskUrls && (
            <LinkPreviewCard preview={target.linkPreview} accountId={accountId} />
          )}
          {target.kind === "text" && (
            <MessageLinkPreviews
              text={showOriginal && target.originalText ? target.originalText : (target.text ?? "")}
              accountId={accountId}
              disabled={maskUrls}
              excludeUrl={target.linkPreview?.url}
            />
          )}
        </div>
      );
    };

    return (
      <div className={cn("flex w-full gap-2 px-1", isMe ? "flex-row-reverse" : "flex-row")}>
        {!isMe && chat.type === "group" && (
          <div className="w-8 shrink-0 self-end">
            {showAvatar && author && (
              <button
                type="button"
                onClick={() => openMemberProfile(chat.id, author.id)}
                aria-label={`${memberDisplayName(author.name, streamerMode)} のプロフィール`}
                className="rounded-full outline-none focus-visible:ring-2 focus-visible:ring-[var(--vy-accent)]"
              >
                <Avatar
                  glyph={memberGlyph(author.avatar, streamerMode)}
                  color={author.color}
                  size={32}
                  imageUrl={shouldMaskStreamerAvatars(streamerMode) ? undefined : author.avatarUrl}
                />
              </button>
            )}
          </div>
        )}

        <div
          className={cn(
            "flex min-w-0 flex-col",
            message.kind === "flex" || message.kind === "rich"
              ? "max-w-[min(100%,360px)]"
              : "max-w-[min(74%,560px)]",
            isMe ? "items-end" : "items-start",
          )}
        >
          {showName && !isMe && chat.type === "group" && author && (
            <button
              type="button"
              onClick={() => openMemberProfile(chat.id, author.id)}
              className="mb-1 px-1 text-[13px] font-semibold outline-none focus-visible:ring-2 focus-visible:ring-[var(--vy-accent)]"
              style={{ color: streamerMode ? "var(--vy-text-dim)" : author.color }}
            >
              {memberDisplayName(author.name, streamerMode)}
            </button>
          )}

          {isRevoked ? (
            <div {...pressHandlers} className="max-w-[min(74%,560px)]">
              {renderBubbleContent(revokedDisplayMessage)}
              <div className="mt-1 flex items-center gap-1.5 px-1 text-[11px] text-[var(--vy-text-dim)]">
                <IconTrash className="h-3.5 w-3.5 shrink-0 opacity-80" />
                <span>{formatTime(message.createdAt)}</span>
                <span className="opacity-70">
                  {isRevoked && message.authorId === "me"
                    ? "あなたが送信を取り消しました"
                    : "送信が取り消されました"}
                </span>
              </div>
            </div>
          ) : message.kind === "sticker" ? (
            <button
              type="button"
              {...pressHandlers}
              className={cn(
                "vy-pop-in cursor-default",
                message.stickerSticky && "relative flex w-full justify-center py-2",
              )}
              aria-label={uiText("スタンプ")}
            >
              {replyQuote}
              {message.stickerSticky && (
                <span className="absolute -top-1 left-1 rounded-full bg-[color-mix(in_oklab,var(--vy-text)_15%,transparent)] px-1.5 py-0.5 text-[11px] text-[var(--vy-text)]">
                  {uiText("くっつき")}{" "}
                </span>
              )}
              {isStickerImageSrc(message.sticker) ? (
                <img
                  src={
                    message.sticker
                      ? message.stickerAnimated
                        ? stickerAnimationUrl(message.sticker)
                        : message.sticker
                      : ""
                  }
                  alt={uiText("スタンプ")}
                  onError={hideBrokenMedia}
                  className={cn(
                    "h-32 w-32 object-contain",
                    message.stickerSticky && "drop-shadow-md",
                  )}
                  draggable={false}
                />
              ) : message.sticker ? (
                <span className="text-7xl leading-none">{message.sticker}</span>
              ) : (
                <IconSticker size={72} />
              )}
            </button>
          ) : message.kind === "emoji" ? (
            <button
              type="button"
              {...pressHandlers}
              className="vy-pop-in cursor-default text-6xl leading-none"
              aria-label={uiText("絵文字")}
            >
              {replyQuote}
              {message.sticons?.length ? (
                <Highlighted
                  text={message.text ?? ""}
                  sticons={message.sticons}
                  mentions={message.mentions}
                  membersById={membersById}
                  chatId={chat.id}
                />
              ) : (
                message.text
              )}
            </button>
          ) : message.kind === "flex" ? (
            <div {...pressHandlers} className="vy-msg-enter max-w-[min(100%,340px)]">
              {replyQuote}
              {message.flexJson ? (
                <FlexMessageView
                  container={message.flexJson}
                  altText={message.altText || message.text}
                />
              ) : (
                <div className="rounded-xl bg-white px-3 py-2 text-sm text-neutral-700 shadow-sm">
                  {message.altText || "Flexメッセージ"}
                </div>
              )}
              <FlexActions flexJson={message.flexJson} chatId={chat.id} />
            </div>
          ) : message.kind === "rich" ? (
            <div {...pressHandlers} className="vy-msg-enter">
              {replyQuote}
              <RichMessageView
                imageUrl={message.richImageUrl}
                markup={message.richMarkup}
                altText={message.altText || message.text}
              />
            </div>
          ) : message.kind === "location" ? (
            <div
              {...pressHandlers}
              className="vy-msg-enter max-w-[280px] overflow-hidden rounded-msg shadow-sm"
            >
              {replyQuote}
              {message.location?.latitude != null && message.location?.longitude != null ? (
                <a
                  href={`https://www.google.com/maps/search/?api=1&query=${message.location.latitude},${message.location.longitude}`}
                  target="_blank"
                  rel="noreferrer"
                  className="flex h-20 w-full items-center justify-center bg-[var(--vy-accent)]/10 text-2xl"
                  aria-label={uiText("地図を開く")}
                >
                  <IconMap size={24} />
                </a>
              ) : null}
              <div className="bg-[var(--vy-msg-in)] px-3 py-2 text-[var(--vy-msg-in-text)]">
                <p className="flex items-center gap-1.5 text-sm font-semibold">
                  <IconPin size={15} /> {message.location?.title || "位置情報"}
                </p>
                {message.location?.address && (
                  <p className="mt-0.5 text-xs text-[var(--vy-text-dim)]">
                    {message.location.address}
                  </p>
                )}
                {message.location?.latitude != null && message.location?.longitude != null && (
                  <a
                    href={`https://www.google.com/maps/search/?api=1&query=${message.location.latitude},${message.location.longitude}`}
                    target="_blank"
                    rel="noreferrer"
                    className="mt-1 inline-block text-xs font-medium"
                    style={{ color: "var(--vy-accent)" }}
                  >
                    {uiText("地図を開く")}{" "}
                  </a>
                )}
              </div>
            </div>
          ) : message.kind === "file" ? (
            <div
              {...pressHandlers}
              className="vy-msg-enter w-[260px] overflow-hidden rounded-msg shadow-sm"
            >
              {replyQuote}
              <div className="flex items-center gap-3 bg-[var(--vy-msg-in)] px-3 py-3 text-[var(--vy-msg-in-text)]">
                <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-[var(--vy-accent)]/15 text-xl">
                  <IconFile size={22} />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold">
                    {message.file?.name || "ファイル"}
                  </p>
                  {message.file?.size != null && (
                    <p className="text-[11px] text-[var(--vy-text-dim)]">
                      {message.file.size > 1024 * 1024
                        ? `${(message.file.size / 1024 / 1024).toFixed(1)} MB`
                        : `${Math.max(1, Math.round(message.file.size / 1024))} KB`}
                    </p>
                  )}
                </div>
                {useStore.getState().accountId && (
                  <a
                    href={`/api/line/${encodeURIComponent(useStore.getState().accountId!)}/media/${encodeURIComponent(message.chatId)}/${encodeURIComponent(message.id)}?preview=0`}
                    download={message.file?.name || true}
                    onClick={(e) => e.stopPropagation()}
                    aria-label={uiText("ダウンロード")}
                    className="shrink-0 rounded-md p-1.5 hover:bg-black/10"
                    style={{ color: "var(--vy-accent)" }}
                  >
                    <IconDownload size={20} />
                  </a>
                )}
              </div>
            </div>
          ) : message.kind === "contact" ? (
            <div
              {...pressHandlers}
              className="vy-msg-enter w-[240px] overflow-hidden rounded-msg shadow-sm"
            >
              {replyQuote}
              <div className="flex items-center gap-3 bg-[var(--vy-msg-in)] px-3 py-3 text-[var(--vy-msg-in-text)]">
                {message.contact?.thumbnailUrl ? (
                  <img
                    src={message.contact.thumbnailUrl}
                    alt={uiText("")}
                    onError={hideBrokenMedia}
                    className="h-11 w-11 rounded-full object-cover"
                  />
                ) : (
                  <span className="flex h-11 w-11 items-center justify-center rounded-full bg-[var(--vy-accent)] text-lg font-bold text-white">
                    {(message.contact?.name || "?").charAt(0).toUpperCase()}
                  </span>
                )}
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold">
                    {message.contact?.name || "連絡先"}
                  </p>
                  <p className="text-[11px] text-[var(--vy-text-dim)]">
                    {uiText("連絡先が共有されました")}
                  </p>
                </div>
              </div>
            </div>
          ) : (
            <div
              {...pressHandlers}
              className={cn(
                "vy-msg-enter relative select-none rounded-msg text-[length:inherit] leading-relaxed",
                !framelessMedia && "vy-bubble-pad shadow-sm",
              )}
              style={{
                background: framelessMedia
                  ? undefined
                  : isMe
                    ? "var(--vy-msg-out)"
                    : "var(--vy-msg-in)",
                color: isMe ? "var(--vy-msg-out-text)" : "var(--vy-msg-in-text)",
                borderTopRightRadius:
                  !framelessMedia && isMe && settings.bubbleTail ? 6 : undefined,
                borderTopLeftRadius:
                  !framelessMedia && !isMe && settings.bubbleTail ? 6 : undefined,
              }}
            >
              {replyQuote}
              {mediaItems.length > 1 && !streamerMode && (
                <div
                  className={cn(
                    "grid overflow-hidden rounded-xl",
                    mediaItems.length === 2 ? "grid-cols-2" : "grid-cols-3",
                  )}
                >
                  {mediaItems.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      className="group relative aspect-square overflow-hidden bg-black/5"
                      onClick={(e) => {
                        e.stopPropagation();
                        setLightboxMedia(item);
                        setLightbox(true);
                      }}
                      aria-label={uiText("画像を拡大")}
                    >
                      <img
                        src={item.imageSrc}
                        alt={uiText("送信された画像")}
                        onError={hideBrokenMedia}
                        className="h-full w-full object-cover transition-opacity group-hover:opacity-95"
                      />
                    </button>
                  ))}
                </div>
              )}
              {mediaItems.length > 1 && streamerMode && (
                <div
                  className={cn(
                    "grid gap-1",
                    mediaItems.length === 2 ? "grid-cols-2" : "grid-cols-3",
                  )}
                >
                  {mediaItems.map((item) =>
                    item.kind === "video" ? (
                      <VideoPlayer
                        key={item.id}
                        src={item.imageSrc!.replace(/preview=1/, "preview=0")}
                      />
                    ) : (
                      <SpoilerMedia
                        key={item.id}
                        src={item.imageSrc!}
                        alt={uiText("送信された画像")}
                      />
                    ),
                  )}
                </div>
              )}
              {mediaItems.length <= 1 &&
                (message.kind === "image" || message.kind === "video") &&
                message.imageSrc &&
                (streamerMode ? (
                  <SpoilerMedia
                    src={message.imageSrc}
                    alt={message.kind === "video" ? "動画サムネイル" : "送信された画像"}
                    video={message.kind === "video"}
                  />
                ) : message.kind === "video" ? (
                  <VideoPlayer src={message.imageSrc.replace(/preview=1/, "preview=0")} />
                ) : (
                  <button
                    type="button"
                    className="group relative block overflow-hidden rounded-xl text-left"
                    onClick={(e) => {
                      e.stopPropagation();
                      setLightboxMedia(message);
                      setLightbox(true);
                    }}
                    aria-label={uiText("画像を拡大")}
                  >
                    <img
                      src={message.imageSrc}
                      alt={uiText("送信された画像")}
                      onError={hideBrokenMedia}
                      className="max-h-[360px] max-w-[240px] object-contain transition-opacity group-hover:opacity-95"
                    />
                  </button>
                ))}
              {mediaItems.length <= 1 && message.kind === "audio" && message.audioSrc && (
                <AudioBubble src={message.audioSrc} seconds={message.audioSeconds} />
              )}
              {mediaItems.length <= 1 && message.kind === "text" && (
                <div>
                  {showOriginal && message.originalText && (
                    <div className="mb-1 flex items-center justify-between border-b border-current/15 pb-1 text-[11px] opacity-70">
                      <span>{uiText("編集前のメッセージ")}</span>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setShowOriginal(false);
                        }}
                        className="underline hover:opacity-100"
                      >
                        {uiText("戻す")}{" "}
                      </button>
                    </div>
                  )}
                  <p className="vy-msg-text whitespace-pre-wrap break-words">
                    <Highlighted
                      text={
                        showOriginal && message.originalText
                          ? message.originalText
                          : (message.text ?? "")
                      }
                      query={highlight}
                      regex={highlightRegex}
                      sticons={message.sticons}
                      mentions={message.mentions}
                      membersById={membersById}
                      chatId={chat.id}
                    />
                  </p>
                </div>
              )}
              {message.linkPreview && !maskUrls && (
                <LinkPreviewCard preview={message.linkPreview} accountId={accountId} />
              )}
              <MessageLinkPreviews
                text={
                  showOriginal && message.originalText ? message.originalText : (message.text ?? "")
                }
                accountId={accountId}
                disabled={maskUrls}
                excludeUrl={message.linkPreview?.url}
              />
            </div>
          )}

          {metaLine}
          {readerList}
          {message.reactions && message.reactions.length > 0 && !isRevoked && (
            <ReactionBadges
              reactions={message.reactions}
              myMid={self?.mid ?? ""}
              onReact={react}
              side={isMe ? "right" : "left"}
            />
          )}
        </div>

        {menu && (
          <MessageContextMenu
            x={menu.x}
            y={menu.y}
            items={menuItems}
            onClose={() => setMenu(null)}
          />
        )}
        {editing && (
          <EditMessageDialog
            initialText={message.text ?? ""}
            onSave={async (newText) => {
              await editMessage(message.id, newText);
            }}
            onClose={() => setEditing(false)}
          />
        )}
        {lightbox && (lightboxMedia?.imageSrc ?? message.imageSrc) && (
          <MediaLightbox
            src={(lightboxMedia?.imageSrc ?? message.imageSrc)!}
            kind={(lightboxMedia?.kind ?? message.kind) === "video" ? "video" : "image"}
            onClose={() => setLightbox(false)}
          />
        )}
        {showHistory && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/50"
            onClick={(e) => {
              if (e.target === e.currentTarget) setShowHistory(false);
            }}
          >
            <div className="max-h-[80vh] w-[360px] overflow-y-auto rounded-xl border border-[var(--vy-border)] bg-[var(--vy-surface)] p-4 shadow-xl">
              <div className="mb-3 flex items-center justify-between">
                <h3 className="text-sm font-semibold">{uiText("メッセージ履歴")}</h3>
                <button
                  type="button"
                  onClick={() => setShowHistory(false)}
                  className="rounded p-1 hover:bg-[var(--vy-surface-2)]"
                >
                  <IconClose size={16} />
                </button>
              </div>
              {historyLoading && (
                <p className="text-xs text-[var(--vy-text-dim)]">{uiText("読み込み中...")}</p>
              )}
              {!historyLoading && history.length === 0 && (
                <p className="text-xs text-[var(--vy-text-dim)]">{uiText("履歴がありません")}</p>
              )}
              {!historyLoading &&
                history.map((entry, i) => (
                  <div
                    key={i}
                    className="mb-2 rounded-lg border border-[var(--vy-border)] bg-[var(--vy-surface-2)] p-2.5"
                  >
                    <div className="mb-1 flex items-center gap-2 text-[11px] text-[var(--vy-text-dim)]">
                      <span className="rounded bg-[color-mix(in_oklab,var(--vy-text)_10%,transparent)] px-1.5 py-0.5">
                        {entry.state === "normal"
                          ? "通常"
                          : entry.state === "edited"
                            ? "編集済み"
                            : entry.state === "revoked-by-other"
                              ? "相手が削除"
                              : "自分が削除"}
                      </span>
                      <span>{new Date(entry.updatedTime).toLocaleString(getIntlLocale())}</span>
                    </div>
                    <p className="whitespace-pre-wrap break-words text-sm">
                      {entry.text ?? (
                        <span className="italic opacity-60">{uiText("（なし）")}</span>
                      )}
                    </p>
                  </div>
                ))}
            </div>
          </div>
        )}
      </div>
    );
  },
  (prev, next) => {
    // 下書き/既読プレビュー更新等で chat オブジェクト自体は変わっても、描画に関わるフィールドが
    // 同じなら再レンダーしない（大量メッセージ表示時の不要な再描画を防ぐ）
    return (
      prev.message === next.message &&
      prev.membersById === next.membersById &&
      prev.showAvatar === next.showAvatar &&
      prev.showName === next.showName &&
      prev.highlight === next.highlight &&
      prev.highlightRegex === next.highlightRegex &&
      prev.chat.type === next.chat.type &&
      prev.chat.isOfficial === next.chat.isOfficial &&
      prev.chat.members === next.chat.members
    );
  },
);
