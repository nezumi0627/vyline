/**
 * lineService/contacts/update.ts — プロフィール・連絡先: プロフィール更新・rename・削除。
 *
 * lineService/contacts.ts から挙動を変えずに切り出したもの。
 */

import type { LineProfile } from "@vyline/types";
import { vylinePutProfile } from "../../../storage/vylineCache.js";
import type { ProfileUpdateInput, ContactRenameInput } from "@vyline-dev/protocol";
import { wrapSession } from "@vyline-dev/protocol";
import { assertChatUnlocked, log, myMidCache, requireClient, withTimeout } from "../runtime.js";
import { chatsCache, invalidateMessageBoxesCache } from "../chatCache.js";
import { backgroundObjToUrl } from "./shared.js";
import { ProtectedContactDeleteError, myProfileCache } from "./cache.js";
import { fetchProfile } from "./myProfile.js";

export async function updateMyProfile(
  accountId: string,
  input: ProfileUpdateInput,
): Promise<LineProfile> {
  const client = requireClient(accountId);
  const session = wrapSession(client);

  // musicProfile は ANDROIDSECONDARY 等で "music profile update not allowed"
  // → 書き込みは行わずログのみ（取得・表示は fetchProfile 側）
  const { musicProfile, ...attrs } = input;
  if (musicProfile !== undefined) {
    log.info({ accountId }, "musicProfile write skipped (server rejects on this device type)");
  }

  const attrInput: ProfileUpdateInput = { ...attrs };
  if (Object.keys(attrInput).length > 0) {
    await session.profile.update(attrInput);
  }

  myMidCache.delete(accountId);
  myProfileCache.delete(accountId);
  log.info({ accountId, keys: Object.keys(input) }, "my profile updated");

  // getProfile がキュー渋滞で固まるのを避ける
  try {
    return await withTimeout(fetchProfile(accountId), 6_000, "fetchProfile.afterUpdate");
  } catch {
    return {
      mid: "",
      userid: "",
      displayName: input.displayName ?? "",
      phoneticName: input.phoneticName ?? "",
      pictureStatus: "",
      thumbnailUrl: "",
      statusMessage: input.statusMessage ?? "",
      picturePath: "",
      musicProfile: musicProfile ?? "",
      videoProfile: "",
      profileId: "",
    };
  }
}

/** 自分のアバター画像を OBS アップロード + ProfileAttribute.PICTURE 更新 */
export async function updateMyProfileImage(
  accountId: string,
  bytes: Uint8Array,
  mime = "image/jpeg",
): Promise<{ objId: string; objHash: string; profile: LineProfile }> {
  const client = requireClient(accountId);
  const session = wrapSession(client);
  const blob = new Blob([Uint8Array.from(bytes)], { type: mime });
  const uploaded = await session.profile.uploadAvatar(blob);
  myMidCache.delete(accountId);
  const profile = await fetchProfile(accountId);
  log.info({ accountId, objId: uploaded.objId }, "my profile image updated");
  return { ...uploaded, profile };
}

/** 自分のプロフィール背景 */
export async function updateMyProfileBackground(
  accountId: string,
  bytes: Uint8Array,
  mime = "image/jpeg",
): Promise<{ objId: string; objHash: string; backgroundUrl: string }> {
  const client = requireClient(accountId);
  const session = wrapSession(client);
  const blob = new Blob([Uint8Array.from(bytes)], { type: mime });
  const uploaded = await session.profile.uploadBackground(blob);
  log.info({ accountId, objId: uploaded.objId }, "my profile background updated");
  const backgroundUrl = backgroundObjToUrl(uploaded.objId) ?? "";
  // プロフィールキャッシュにも反映（起動直後に取れるように）
  const mid = client.base.profile?.mid;
  if (mid) {
    const mem = myProfileCache.entry(accountId);
    const profile = mem?.value;
    if (profile) {
      const next = { ...profile, backgroundUrl };
      myProfileCache.set(accountId, next);
      void vylinePutProfile(accountId, {
        mid,
        displayName: profile.displayName,
        statusMessage: profile.statusMessage,
        musicProfile: profile.musicProfile,
        phoneticName: profile.phoneticName,
        backgroundUrl,
      }).catch(() => undefined);
    }
  }
  return { ...uploaded, backgroundUrl };
}

/** 友だち表示名 override（null で解除） */
export async function renameContact(accountId: string, input: ContactRenameInput): Promise<void> {
  await assertChatUnlocked(accountId, input.mid);
  const client = requireClient(accountId);
  await wrapSession(client).contacts.rename(input);
  log.info({ accountId, mid: input.mid }, "contact renamed");
  void vylinePutProfile(accountId, {
    mid: input.mid,
    displayName: input.displayNameOverride ?? input.mid,
  });
}

/** 友だちを削除 — LINE: updateContactSetting(CONTACT_SETTING_DELETE) */
export async function deleteContactMid(accountId: string, mid: string): Promise<void> {
  if (!/^u[0-9a-f]{32}$/i.test(mid)) throw new Error("user MID required");
  if (mid.toLowerCase() === "u085311ecd9e3e3d74ae4c9f5437cbcb5") {
    throw new ProtectedContactDeleteError();
  }
  const client = requireClient(accountId);
  await wrapSession(client).contacts.delete(mid);
  invalidateMessageBoxesCache(accountId);
  chatsCache.delete(accountId);
  log.info({ accountId, mid }, "contact deleted from friend list");
}
