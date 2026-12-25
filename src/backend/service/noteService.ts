/**
 * service/noteService.ts — LINE ノート（VOOM/Timeline）操作の BFF ロジック
 *
 * プロトコル: packages/protocol/stack/base/timeline/mod.ts (client.base.timeline)
 * homeId はユーザーホームなら u<mid>、グループノートなら g<id>。
 */

import type { VylineClient } from "@vyline-dev/protocol";
import { childLogger } from "../logger.js";

const log = childLogger("note");

export const NOTE_CHANNEL_ID = "1341209850";

type NoteContentInput = {
  text?: string;
  sharedPostId?: string;
  stickerIds?: string[];
  stickerPackageIds?: string[];
  mediaObjectIds?: string[];
  mediaObjectTypes?: string[];
  textSizeMode?: "AUTO" | "NORMAL";
  backgroundColor?: string;
  textAnimation?: "NONE" | "SLIDE" | "ZOOM" | "BUZZ" | "BOUNCE" | "BLINK";
  contents?: Record<string, unknown>;
  postInfo?: Record<string, unknown>;
};

async function ensureNoteProfile(client: VylineClient): Promise<void> {
  if (client.base.profile?.mid) return;
  const talk = client.base.talk as
    { getProfile?: () => Promise<typeof client.base.profile> } | undefined;
  if (typeof talk?.getProfile !== "function") return;
  const profile = await talk.getProfile();
  if (profile?.mid) client.base.profile = profile;
}

function isAlreadyReissued(value: unknown): boolean {
  return Boolean(
    value &&
    typeof value === "object" &&
    (value as { channelTokenReissued?: unknown }).channelTokenReissued === true,
  );
}

function isNoteChannelAuthError(error: unknown): boolean {
  if (!(error instanceof Error) || isAlreadyReissued(error)) return false;
  return /\bHTTP 401\b|\bcode=(?:401|101002)\b/.test(error.message);
}

function isNoteChannelAuthPayload(value: unknown): boolean {
  if (!value || typeof value !== "object" || isAlreadyReissued(value)) return false;
  const code = Number((value as { code?: unknown }).code);
  return code === 401 || code === 101002;
}

async function reissueNoteChannelToken(client: VylineClient): Promise<boolean> {
  const tokens = (
    client.base as {
      channelTokens?: { reissue?: (channelId: string, approve?: boolean) => Promise<string> };
    }
  ).channelTokens;
  if (typeof tokens?.reissue !== "function") return false;
  await tokens.reissue(NOTE_CHANNEL_ID, true);
  return true;
}

async function withNoteChannelRetry<T>(client: VylineClient, run: () => Promise<T>): Promise<T> {
  await ensureNoteProfile(client);
  let first: T;
  try {
    first = await run();
  } catch (error) {
    if (!isNoteChannelAuthError(error)) throw error;
    if (!(await reissueNoteChannelToken(client))) throw error;
    return await run();
  }
  if (!isNoteChannelAuthPayload(first)) return first;
  if (!(await reissueNoteChannelToken(client))) return first;
  return await run();
}

export async function listNotes(
  accountId: string,
  client: VylineClient,
  homeId: string,
): Promise<unknown> {
  return await withNoteChannelRetry(client, () =>
    client.base.timeline.listPost({ homeId, sourceType: "GROUPHOME" }),
  );
}

export async function getGroupHomeUpdates(
  client: VylineClient,
  revision: number,
): Promise<unknown> {
  return await withNoteChannelRetry(client, () =>
    client.base.timeline.getGroupHomeUpdates(revision),
  );
}

export async function createNote(
  accountId: string,
  client: VylineClient,
  homeId: string,
  input: NoteContentInput,
): Promise<unknown> {
  const res = await withNoteChannelRetry(client, () =>
    client.base.timeline.createPost({
      homeId,
      ...input,
      readPermissionType: "ALL",
      sourceType: "GROUPHOME",
    }),
  );
  log.info({ accountId, homeId }, "note created");
  return res;
}

export async function getNote(
  accountId: string,
  client: VylineClient,
  homeId: string,
  postId: string,
): Promise<unknown> {
  return await withNoteChannelRetry(client, () => client.base.timeline.getPost({ homeId, postId }));
}

export async function deleteNote(
  accountId: string,
  client: VylineClient,
  homeId: string,
  postId: string,
): Promise<unknown> {
  const res = await withNoteChannelRetry(client, () =>
    client.base.timeline.deletePost({ homeId, postId }),
  );
  log.info({ accountId, homeId, postId }, "note deleted");
  return res;
}

export async function shareNoteToChat(
  accountId: string,
  client: VylineClient,
  homeId: string,
  postId: string,
): Promise<unknown> {
  const res = await withNoteChannelRetry(client, () =>
    client.base.timeline.sharePost({ postId, homeId }),
  );
  log.info({ accountId, homeId, postId }, "note shared");
  return res;
}

export async function updateNote(
  client: VylineClient,
  homeId: string,
  postId: string,
  input: NoteContentInput,
): Promise<unknown> {
  return await withNoteChannelRetry(client, () =>
    client.base.timeline.updatePost({ ...input, homeId, postId }),
  );
}

export async function likeNote(
  client: VylineClient,
  homeId: string,
  postId: string,
  likeType?: "1001" | "1002" | "1003" | "1004" | "1005" | "1006",
): Promise<unknown> {
  return await withNoteChannelRetry(client, () =>
    client.base.timeline.likePost({
      contentId: postId,
      homeId,
      ...(likeType ? { likeType } : {}),
    }),
  );
}

export async function unlikeNote(
  client: VylineClient,
  homeId: string,
  postId: string,
): Promise<unknown> {
  return await withNoteChannelRetry(client, () =>
    client.base.timeline.unlikePost({ contentId: postId, homeId }),
  );
}

export async function getNoteLike(
  client: VylineClient,
  homeId: string,
  postId: string,
): Promise<unknown> {
  return await withNoteChannelRetry(client, () =>
    client.base.timeline.getLike({ contentId: postId, homeId }),
  );
}

export async function listNoteLikes(
  client: VylineClient,
  homeId: string,
  postId: string,
): Promise<unknown> {
  return await withNoteChannelRetry(client, () =>
    client.base.timeline.listLikes({ contentId: postId, homeId }),
  );
}

export async function commentNote(
  client: VylineClient,
  homeId: string,
  postId: string,
  commentText: string,
  contentsList?: unknown[],
): Promise<unknown> {
  return await withNoteChannelRetry(client, () =>
    client.base.timeline.createComment({
      contentId: postId,
      homeId,
      commentText,
      ...(contentsList ? { contentsList } : {}),
    }),
  );
}

export async function listNoteComments(
  client: VylineClient,
  homeId: string,
  postId: string,
): Promise<unknown> {
  return await withNoteChannelRetry(client, () =>
    client.base.timeline.listComments({ contentId: postId, homeId }),
  );
}

export async function deleteNoteComment(
  client: VylineClient,
  homeId: string,
  postId: string,
  commentId: string,
): Promise<unknown> {
  return await withNoteChannelRetry(client, () =>
    client.base.timeline.deleteComment({ contentId: postId, commentId, homeId }),
  );
}

export async function likeNoteComment(
  client: VylineClient,
  homeId: string,
  commentId: string,
  likeType?: "1001" | "1002" | "1003" | "1004" | "1005" | "1006",
): Promise<unknown> {
  return await withNoteChannelRetry(client, () =>
    client.base.timeline.likeComment({
      commentId,
      homeId,
      ...(likeType ? { likeType } : {}),
    }),
  );
}

export async function unlikeNoteComment(
  client: VylineClient,
  homeId: string,
  commentId: string,
): Promise<unknown> {
  return await withNoteChannelRetry(client, () =>
    client.base.timeline.unlikeComment({ commentId, homeId }),
  );
}

export async function uploadNoteMedia(
  client: VylineClient,
  type: "image" | "video",
  data: Blob,
): Promise<{ objId: string; objHash: string }> {
  return await withNoteChannelRetry(client, () => client.base.timeline.uploadNoteMedia(type, data));
}

export async function uploadNoteCommentImage(
  client: VylineClient,
  data: Blob,
): Promise<{ objId: string; objHash: string }> {
  return await withNoteChannelRetry(client, () =>
    client.base.timeline.uploadNoteCommentImage(data),
  );
}
