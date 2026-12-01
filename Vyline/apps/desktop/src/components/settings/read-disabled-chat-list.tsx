import { tr as uiText } from "@/i18n";
import { useStore } from "@/lib/store";
import { Avatar } from "@/components/vy-ui";
import { Card } from "@/components/settings/shared";

export function ReadDisabledChatList() {
  const chats = useStore((s) => s.chats);
  const readDisabledMids = useStore((s) => s.readDisabledMids);
  const toggleChatReadDisabled = useStore((s) => s.toggleChatReadDisabled);
  const disabledChats = chats.filter((chat) => readDisabledMids[chat.id]);

  return (
    <div className="mt-4">
      <Card>
        <div className="py-3.5">
          <p className="text-sm font-medium">{uiText("既読オフにしているチャット")}</p>
          <p className="mt-0.5 text-xs text-[var(--vy-text-dim)]">
            {uiText("個別に既読を無効化したチャットを確認できます。")}{" "}
          </p>
          {disabledChats.length === 0 ? (
            <p className="mt-3 text-xs text-[var(--vy-text-dim)]">
              {uiText("設定されているチャットはありません")}{" "}
            </p>
          ) : (
            <ul className="mt-2 space-y-1">
              {disabledChats.map((chat) => (
                <li
                  key={chat.id}
                  className="flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-[var(--vy-surface-2)]"
                >
                  <Avatar
                    glyph={chat.name.charAt(0) || "?"}
                    color="var(--vy-accent)"
                    size={30}
                    imageUrl={chat.avatarUrl}
                  />
                  <span className="min-w-0 flex-1 truncate text-xs font-medium">{chat.name}</span>
                  <button
                    type="button"
                    onClick={() => toggleChatReadDisabled(chat.id)}
                    className="shrink-0 rounded-lg border border-[var(--vy-border)] px-2 py-1 text-[0.65rem] text-[var(--vy-text-dim)] hover:text-[var(--vy-text)]"
                  >
                    {uiText("既読を有効化")}{" "}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </Card>
    </div>
  );
}
