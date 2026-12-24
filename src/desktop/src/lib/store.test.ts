import { describe, expect, it } from "bun:test";
import { accountDraftKey, resolveChatToOpen, useStore } from "./store.js";

describe("useStore account initialization", () => {
  it("defaults to Stable updates with update notifications enabled", () => {
    const settings = useStore.getState().settings;
    expect(settings.receiveBetaUpdates).toBe(false);
    expect(settings.updateNotificationsEnabled).toBe(true);
  });

  it("reopens What's New from settings without changing the seen version", () => {
    useStore.setState({
      screen: "settings",
      showManualWhatsNew: false,
      seenUpdateVersion: "1.0.0",
    });

    useStore.getState().openManualWhatsNew();
    expect(useStore.getState().showManualWhatsNew).toBe(true);
    expect(useStore.getState().seenUpdateVersion).toBe("1.0.0");
    expect(useStore.persist.getOptions().partialize?.(useStore.getState())).toMatchObject({
      showManualWhatsNew: true,
      seenUpdateVersion: "1.0.0",
    });

    useStore.getState().closeManualWhatsNew();
    expect(useStore.getState().showManualWhatsNew).toBe(false);
    expect(useStore.getState().screen).toBe("settings");
    expect(useStore.getState().seenUpdateVersion).toBe("1.0.0");
  });

  it("does not persist the last active chat for the next startup", () => {
    const storage = new Map<string, string>();
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => storage.set(key, value),
      },
    });
    useStore.setState({ accountId: "account-1", demoMode: true, activeChatId: null });

    useStore.getState()._activateChat("chat-last-opened", { history: false });

    expect(storage.has("vyline:last-opened-chat:account-1")).toBe(false);
  });

  it("does not restore a previously opened chat when selecting an account", () => {
    const storage = new Map<string, string>([
      ["vyline:last-opened-chat:account-1", "chat-last-opened"],
    ]);
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => storage.set(key, value),
      },
    });
    useStore.setState({ accountId: null, activeChatId: null });

    useStore.getState().setAccountId("account-1");

    expect(useStore.getState().activeChatId).toBeNull();
  });

  it("opens only an explicit active chat that still exists", () => {
    const storage = new Map<string, string>([
      ["vyline:last-opened-chat:account-1", "chat-last-opened"],
    ]);
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => storage.set(key, value),
      },
    });

    expect(
      resolveChatToOpen("account-1", null, ["chat-newest-message", "chat-last-opened"]),
    ).toBeNull();
    expect(
      resolveChatToOpen("account-1", "chat-last-opened", [
        "chat-newest-message",
        "chat-last-opened",
      ]),
    ).toBe("chat-last-opened");
  });

  it("does not restore the active chat while resetting account data", () => {
    useStore.setState({
      accountId: null,
      activeChatId: "chat-last-opened",
    });

    useStore.getState().setAccountId("account-1");
    useStore.getState().resetAccountData();

    expect(useStore.getState().activeChatId).toBeNull();
  });

  it("clears per-chat read-disabled settings when resetting account data", () => {
    useStore.setState({
      accountId: "account-1",
      readDisabledMids: { "chat-read-disabled": true },
    });

    useStore.getState().resetAccountData();

    expect(useStore.getState().readDisabledMids).toEqual({});
  });

  it("clears the last opened chat when switching accounts", () => {
    useStore.setState({
      accountId: "account-1",
      activeChatId: "chat-account-1",
    });

    useStore.getState().setAccountId("account-2");

    expect(useStore.getState().activeChatId).toBeNull();
  });

  it("does not persist decrypted message bodies in the IndexedDB snapshot", () => {
    // E2EE レビュー未確認事項 (c): 復号済みメッセージ本文が IndexedDB の
    // zustand スナップショットに含まれないことの回帰テスト。
    const secret = "decrypted-plaintext-must-not-persist-12345";
    useStore.setState({
      chats: [],
      messages: [
        {
          id: "msg-1",
          chatId: "chat-1",
          authorId: "u123",
          kind: "text" as const,
          text: secret,
          createdAt: Date.now(),
          status: "sent" as const,
          read: false,
          messageState: "normal" as const,
        },
      ],
    });

    const snapshot = useStore.persist.getOptions().partialize?.(useStore.getState());

    expect(snapshot).not.toHaveProperty("messages");
    expect(JSON.stringify(snapshot)).not.toContain(secret);
  });

  it("clears per-account UI state when switching accounts", () => {
    useStore.setState({
      accountId: "account-1",
      activeChatId: "chat-account-1",
      profileDrawerOpen: true,
      replyToId: "msg-account-1",
      highlightMessageId: "msg-account-1",
      customOrder: ["chat-account-1", "chat-other"],
      notice: "account one notice",
    });

    useStore.getState().setAccountId("account-2");

    const st = useStore.getState();
    expect(st.profileDrawerOpen).toBe(false);
    expect(st.replyToId).toBeNull();
    expect(st.highlightMessageId).toBeNull();
    expect(st.customOrder).toEqual([]);
    expect(st.notice).toBeNull();
  });

  it("keeps drafts isolated by account", () => {
    useStore.setState({ accountId: "account-1", drafts: {} });
    useStore.getState().setDraft("shared-chat", "account one draft");
    useStore.getState().setAccountId("account-2");
    useStore.getState().setDraft("shared-chat", "account two draft");

    expect(useStore.getState().drafts[accountDraftKey("account-1", "shared-chat")]).toBe(
      "account one draft",
    );
    expect(useStore.getState().drafts[accountDraftKey("account-2", "shared-chat")]).toBe(
      "account two draft",
    );
  });
});
