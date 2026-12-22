import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { JSCallback, dlopen, ptr } from "bun:ffi";
import { findUpdate, startUpdate, translator } from "./windows-update.js";

const WM_CLOSE = 0x0010;
const WM_ENDSESSION = 0x0016;
const WM_LBUTTONUP = 0x0202;
const WM_RBUTTONUP = 0x0205;
const NIN_BALLOONUSERCLICK = 0x0405;
const WM_TRAY = 0x8001;
const NIM_ADD = 0;
const NIM_MODIFY = 1;
const NIM_DELETE = 2;
const NIF_MESSAGE = 1;
const NIF_ICON = 2;
const NIF_TIP = 4;
const NIF_INFO = 0x10;
const MF_SEPARATOR = 0x800;
const TPM_RETURNCMD = 0x100;
const PM_REMOVE = 1;
const UPDATE_CHECK_MS = 24 * 60 * 60_000;

const wide = (text: string) => Buffer.from(`${text}\0`, "utf16le");

interface TrayOptions {
  url: string;
  version: string;
  notice: "updated" | "failed" | null;
  open: () => void;
  openUrl: (url: string) => void;
  /** backend を止める。呼んだ直後にこのプロセスも終わる。 */
  stop: () => void;
}

/** 通知領域のアイコン。GUI の道具を足さず、Win32 API を bun:ffi で直に呼ぶ。 */
export function startTray({ url, version, notice, open, openUrl, stop }: TrayOptions): void {
  const user32 = dlopen("user32.dll", {
    RegisterClassExW: { args: ["ptr"], returns: "u16" },
    RegisterWindowMessageW: { args: ["ptr"], returns: "u32" },
    CreateWindowExW: {
      args: ["u32", "ptr", "ptr", "u32", "i32", "i32", "i32", "i32", "u64", "u64", "u64", "u64"],
      returns: "u64",
    },
    DefWindowProcW: { args: ["u64", "u32", "u64", "i64"], returns: "i64" },
    PeekMessageW: { args: ["ptr", "u64", "u32", "u32", "u32"], returns: "i32" },
    DispatchMessageW: { args: ["ptr"], returns: "i64" },
    PostMessageW: { args: ["u64", "u32", "u64", "i64"], returns: "i32" },
    SetForegroundWindow: { args: ["u64"], returns: "i32" },
    GetCursorPos: { args: ["ptr"], returns: "i32" },
    CreatePopupMenu: { args: [], returns: "u64" },
    AppendMenuW: { args: ["u64", "u32", "u64", "ptr"], returns: "i32" },
    TrackPopupMenu: {
      args: ["u64", "u32", "i32", "i32", "i32", "u64", "ptr"],
      returns: "i32",
    },
    DestroyMenu: { args: ["u64"], returns: "i32" },
  }).symbols;
  const shell32 = dlopen("shell32.dll", {
    Shell_NotifyIconW: { args: ["u32", "ptr"], returns: "i32" },
    ExtractIconExW: { args: ["ptr", "i32", "ptr", "ptr", "u32"], returns: "u32" },
  }).symbols;

  const t = translator(Intl.DateTimeFormat().resolvedOptions().locale);
  const installed = existsSync(join(dirname(process.execPath), "unins000.exe"));
  let available: string | null = null;
  let busy = false;

  const taskbarCreated = user32.RegisterWindowMessageW(ptr(wide("TaskbarCreated")));
  const windowProc = new JSCallback(
    (window: bigint, message: number, wParam: bigint, lParam: bigint): bigint => {
      if (message === WM_TRAY) {
        const event = Number(lParam) & 0xffff;
        if (event === WM_LBUTTONUP || event === NIN_BALLOONUSERCLICK) open();
        else if (event === WM_RBUTTONUP) showMenu();
        return 0n;
      }
      if (message === taskbarCreated) notifyIcon(NIM_ADD);
      // サインアウトと、インストーラー (Restart Manager) からの終了の合図。
      if (message === WM_CLOSE || (message === WM_ENDSESSION && wParam !== 0n)) quit();
      return BigInt(user32.DefWindowProcW(window, message, wParam, lParam));
    },
    { args: ["u64", "u32", "u64", "i64"], returns: "i64" },
  );
  const className = wide("VylineTray");
  const windowClass = Buffer.alloc(80);
  windowClass.writeUInt32LE(80, 0);
  windowClass.writeBigUInt64LE(BigInt(windowProc.ptr!), 8);
  windowClass.writeBigUInt64LE(BigInt(ptr(className)), 64);
  user32.RegisterClassExW(ptr(windowClass));
  const window = user32.CreateWindowExW(
    0,
    ptr(className),
    ptr(wide("Vyline")),
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
  );
  if (!window) throw new Error("tray window could not be created");

  const icons = Buffer.alloc(8);
  shell32.ExtractIconExW(ptr(wide(process.execPath)), 0, null, ptr(icons), 1);

  function notifyIcon(action: number, balloon = ""): boolean {
    const data = Buffer.alloc(976); // NOTIFYICONDATAW (x64)
    data.writeUInt32LE(data.length, 0);
    data.writeBigUInt64LE(BigInt(window), 8);
    data.writeUInt32LE(1, 16);
    data.writeUInt32LE(NIF_MESSAGE | NIF_ICON | NIF_TIP | (balloon ? NIF_INFO : 0), 20);
    data.writeUInt32LE(WM_TRAY, 24);
    icons.copy(data, 32);
    data.write("Vyline", 40, "utf16le");
    data.write(balloon.slice(0, 255), 304, "utf16le");
    data.write("Vyline", 820, "utf16le");
    return shell32.Shell_NotifyIconW(action, ptr(data)) !== 0;
  }

  function quit(): never {
    stop();
    process.exit(0); // アイコンは下の exit で消える
  }

  async function check(manual: boolean) {
    const previous = available;
    try {
      available = await findUpdate(version);
    } catch {
      if (manual) notifyIcon(NIM_MODIFY, t("更新確認に失敗しました。"));
      return;
    }
    if (available && (manual || available !== previous)) {
      notifyIcon(
        NIM_MODIFY,
        t("Vyline {{version}} を利用できます。トレイアイコンの右クリックから更新できます。", {
          version: available,
        }),
      );
    } else if (manual) notifyIcon(NIM_MODIFY, t("最新版を使用しています。"));
  }

  async function update(target: string) {
    // portable 版は置き換えられないので、配布ページを開くだけにする。
    if (!installed) {
      openUrl(`https://github.com/nezumi0627/Vyline/releases/tag/v${target}`);
      return;
    }
    if (busy) return;
    busy = true;
    notifyIcon(
      NIM_MODIFY,
      t("Vyline {{version}} に更新しています。終わると自動で起動し直します。", { version: target }),
    );
    try {
      await startUpdate(url, target);
    } catch {
      notifyIcon(NIM_MODIFY, t("更新を完了できませんでした。前の版をそのまま使えます。"));
    } finally {
      busy = false;
    }
  }

  function showMenu() {
    const menu = user32.CreatePopupMenu();
    const target = available;
    const items: Array<[string, () => void] | null> = [
      [t("Vyline を開く"), open],
      target
        ? [t("Vyline {{version}} に更新", { version: target }), () => void update(target)]
        : [t("更新を確認"), () => void check(true)],
      null,
      [t("Vyline を終了"), quit],
    ];
    items.forEach((item, index) => {
      if (item) user32.AppendMenuW(menu, 0, index + 1, ptr(wide(item[0])));
      else user32.AppendMenuW(menu, MF_SEPARATOR, 0, null);
    });
    const point = Buffer.alloc(8);
    user32.GetCursorPos(ptr(point));
    // 前面にしないと、外側をクリックしてもメニューが閉じない (Win32 の決まり)。
    user32.SetForegroundWindow(window);
    const choice = user32.TrackPopupMenu(
      menu,
      TPM_RETURNCMD,
      point.readInt32LE(0),
      point.readInt32LE(4),
      0,
      window,
      null,
    );
    user32.PostMessageW(window, 0, 0, 0);
    user32.DestroyMenu(menu);
    items[choice - 1]?.[1]();
  }

  notifyIcon(NIM_ADD);
  process.on("exit", () => void notifyIcon(NIM_DELETE));
  if (notice === "updated")
    notifyIcon(NIM_MODIFY, t("Vyline {{version}} に更新しました。", { version }));
  if (notice === "failed")
    notifyIcon(NIM_MODIFY, t("更新を完了できませんでした。前の版をそのまま使えます。"));

  const message = Buffer.alloc(48);
  setInterval(() => {
    while (user32.PeekMessageW(ptr(message), 0, 0, 0, PM_REMOVE))
      user32.DispatchMessageW(ptr(message));
  }, 100);
  void check(false);
  setInterval(() => void check(false), UPDATE_CHECK_MS);
}
