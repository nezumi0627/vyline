import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const DPAPI_INPUT_ENV = "VYLINE_DPAPI_INPUT";

/**
 * OS secure storage (best effort, per platform).
 *
 * - Windows: DPAPI (CurrentUser) via PowerShell. The protected value is an
 *   opaque blob that can be stored in a file; only the same Windows user
 *   profile can unprotect it.
 * - macOS: Keychain via the `security` CLI. The protected value is a
 *   `keychain:<service>:<account>` handle, not a blob: the secret itself
 *   lives in the Keychain and `unprotectSecret` reads it back. The secret
 *   is passed to `security` as an argv value (the CLI offers no stdin
 *   input); only the same macOS user can read the item afterwards.
 * - Linux: Secret Service (gnome-keyring / KWallet) via the `secret-tool`
 *   CLI. Same handle scheme as macOS; the secret is passed via stdin.
 *   Headless systems and Docker containers usually have no Secret Service
 *   daemon, in which case this is unavailable and callers must fall back
 *   (see storageKey.ts).
 *
 * `protectSecret`/`unprotectSecret` throw when no OS secure storage is
 * available on the current machine. Callers must decide the fallback:
 * never silently store the plaintext value instead.
 */

export interface SecureStoreOptions {
  /** Keychain / Secret Service service name. Defaults to "vyline". */
  service?: string;
  /** Item account. Defaults to "default". Callers storing per-account
   * secrets should pass the account id so items do not collide. */
  account?: string;
}

const DEFAULT_SERVICE = "vyline";
const DEFAULT_ACCOUNT = "default";

function serviceOf(options?: SecureStoreOptions): string {
  return options?.service ?? DEFAULT_SERVICE;
}

function accountOf(options?: SecureStoreOptions): string {
  return options?.account ?? DEFAULT_ACCOUNT;
}

function keyringHandle(options?: SecureStoreOptions): string {
  return `keychain:${serviceOf(options)}:${accountOf(options)}`;
}

function parseKeyringHandle(value: string): SecureStoreOptions | null {
  const match = /^keychain:([^:]+):(.+)$/.exec(value);
  if (!match) return null;
  const service = match[1];
  const account = match[2];
  if (service === undefined || account === undefined) return null;
  return { service, account };
}

async function commandExists(command: string): Promise<boolean> {
  try {
    await execFileAsync("which", [command]);
    return true;
  } catch {
    return false;
  }
}

let availabilityCache: boolean | undefined;

/** Best-effort probe: is any OS secure storage usable on this machine? */
export async function isOsSecureStorageAvailable(): Promise<boolean> {
  if (availabilityCache !== undefined) return availabilityCache;
  let available: boolean;
  if (process.platform === "win32") {
    available = true;
  } else if (process.platform === "darwin") {
    available = await commandExists("security");
  } else {
    available = await commandExists("secret-tool");
  }
  availabilityCache = available;
  return available;
}

async function runDpapi(script: string, input: string): Promise<string> {
  const { stdout } = await execFileAsync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", script],
    {
      windowsHide: true,
      // With -Command, trailing CLI values become PowerShell source rather than $args.
      // Pass the value through the child-only environment instead, keeping it out of
      // the command line and avoiding script injection from persisted data.
      env: { ...process.env, [DPAPI_INPUT_ENV]: input },
    },
  );
  return stdout.trim();
}

async function protectWithDpapi(value: string): Promise<string> {
  const script =
    "Add-Type -AssemblyName System.Security; $b=[Convert]::FromBase64String($env:VYLINE_DPAPI_INPUT); [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser))";
  return runDpapi(script, Buffer.from(value).toString("base64"));
}

async function unprotectWithDpapi(value: string): Promise<string> {
  const script =
    "Add-Type -AssemblyName System.Security; $b=[Convert]::FromBase64String($env:VYLINE_DPAPI_INPUT); [Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser))";
  return runDpapi(script, value);
}

async function protectWithMacKeychain(
  value: string,
  options?: SecureStoreOptions,
): Promise<string> {
  const service = serviceOf(options);
  const account = accountOf(options);
  await execFileAsync("security", [
    "add-generic-password",
    "-a",
    account,
    "-s",
    service,
    "-w",
    value,
    "-U",
  ]);
  return keyringHandle(options);
}

async function unprotectWithMacKeychain(options?: SecureStoreOptions): Promise<string> {
  const { stdout } = await execFileAsync("security", [
    "find-generic-password",
    "-a",
    accountOf(options),
    "-s",
    serviceOf(options),
    "-w",
  ]);
  return stdout.trim();
}

async function protectWithSecretService(
  value: string,
  options?: SecureStoreOptions,
): Promise<string> {
  await new Promise<void>((resolve, reject) => {
    const child = execFile(
      "secret-tool",
      [
        "store",
        "--label",
        `Vyline ${serviceOf(options)}`,
        "service",
        serviceOf(options),
        "account",
        accountOf(options),
      ],
      (error) => {
        if (error) reject(error);
        else resolve();
      },
    );
    // If the tool exits without reading stdin, the write fails with EPIPE.
    // Without a listener that would crash the process.
    child.stdin?.on("error", reject);
    child.stdin?.end(value);
  });
  return keyringHandle(options);
}

async function unprotectWithSecretService(options?: SecureStoreOptions): Promise<string> {
  const { stdout } = await execFileAsync("secret-tool", [
    "lookup",
    "service",
    serviceOf(options),
    "account",
    accountOf(options),
  ]);
  const secret = stdout.trim();
  if (!secret) throw new Error("OS secure storage item not found");
  return secret;
}

/**
 * Protect a secret with OS secure storage.
 *
 * Windows returns a DPAPI blob (store it in a file). macOS/Linux return a
 * `keychain:<service>:<account>` handle (the secret lives in the OS
 * keyring; store the handle, not the secret). Throws when no OS secure
 * storage is available.
 */
export async function protectSecret(value: string, options?: SecureStoreOptions): Promise<string> {
  if (process.platform === "win32") return protectWithDpapi(value);
  if (process.platform === "darwin") {
    if (!(await commandExists("security")))
      throw new Error("OS secure storage is not available (macOS Keychain CLI not found)");
    return protectWithMacKeychain(value, options);
  }
  if (!(await commandExists("secret-tool")))
    throw new Error("OS secure storage is not available (no Secret Service CLI found)");
  return protectWithSecretService(value, options);
}

/** Reverse of {@link protectSecret}. Accepts a DPAPI blob or a keychain handle. */
export async function unprotectSecret(
  value: string,
  options?: SecureStoreOptions,
): Promise<string> {
  const handle = parseKeyringHandle(value);
  if (handle) {
    if (process.platform === "darwin") return unprotectWithMacKeychain(handle);
    if (process.platform !== "win32") return unprotectWithSecretService(handle);
    throw new Error("keychain handle cannot be unprotected on Windows");
  }
  if (process.platform !== "win32")
    throw new Error("OS secure storage is only available on Windows for DPAPI blobs");
  return unprotectWithDpapi(value);
}

/**
 * Remove the keyring item behind a `keychain:<service>:<account>` handle.
 * A DPAPI blob has no item outside its file, so there is nothing to remove.
 * Throws when the item could not be removed.
 */
export async function deleteSecret(value: string): Promise<void> {
  const handle = parseKeyringHandle(value);
  if (!handle || process.platform === "win32") return;
  const service = serviceOf(handle);
  const account = accountOf(handle);
  const [command, args] =
    process.platform === "darwin"
      ? ["security", ["delete-generic-password", "-a", account, "-s", service]]
      : ["secret-tool", ["clear", "service", service, "account", account]];
  // A locked keyring may wait for a prompt; do not block the deletion on it.
  await execFileAsync(command, args, { timeout: 10_000 });
}
