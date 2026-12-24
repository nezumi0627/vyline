/**
 * generate-struct.ts — stack/base/thrift/readwrite/struct.ts の自動生成器
 *
 * `@vyline-dev/protocol/line-types` の `./thrift` エントリが持つ thrift メタデータ
 * (fid / wire type / 参照型名) から struct.ts を生成する。
 *
 *   bun run struct:generate  … struct.ts を再生成
 *   bun run struct:check     … struct.ts が最新メタデータと一致するかだけ確認
 *
 * 生成規則:
 *   - export する関数集合はメタデータの全 `*_args` (と手書き版がexportしていた
 *     2 つの `*_result`) から参照を辿った推移閉包。RPC から到達できない struct は
 *     変換されることがないので生成しない。
 *   - スカラーフィールドは `[<type>, <fid>, param.<name>]`。
 *   - struct 参照は `[12, fid, Struct(param.x)]`、enum 参照は
 *     `[8, fid, Enum(param.x)]` (enum は string 名なら enums 表から番号に解決)。
 *   - list/set は `[15|14, fid, [elemType, payload]]`、map は
 *     `[13, fid, [keyType, valueType, payload]]`。struct/enum 要素の
 *     コレクションは要素ごとに変換関数を噛ませる。
 *   - メタデータ上で参照型名が未定義のフィールド (`_any`, `Ob1_S1` など
 *     LINE 側で型が判明していないもの) は emit しない。手書き版も同じフィールドを
 *     書いていなかったので、この規則で挙動が完全一致する。
 *
 * 手書き版から引き継いだ特例 (CUSTOM_STRUCTS / ReactionType):
 *   - editMessage_args / getMessageEditNotice_args: 参照先の型が
 *     `@vyline-dev/protocol/line-types` の型定義に存在しないため、手書き版が inline 型と
 *     固定フィールドで実装していた。メタデータだけからは再現できないので
 *     本体をこのファイル内に保持する。
 *   - ReactionType: 手書き版は値が存在するフィールドだけを push する条件付き
 *     emit で、undefined を含む tuple を返さない。reaction.test.ts がその
 *     配列形状を固定しているため、同じ形で生成する。
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { enums } from "@vyline-dev/protocol/line-types";
import { Thrift } from "@vyline-dev/protocol/line-types/thrift";

type Field = {
  fid: number;
  name: string;
  type?: number;
  struct?: string;
  list?: number | string;
  set?: number | string;
  map?: number | string;
  key?: number;
};

const entries = Thrift as unknown as Record<string, Field[] | Record<string, string>>;
const isStructEntry = (name: string): boolean => Array.isArray(entries[name]);
const isEnumEntry = (name: string): boolean => name in entries && !Array.isArray(entries[name]);

// 手書き版が inline 型 + 固定フィールドで実装していた特例。
// メタデータの参照先型 (EditMessageRequest / GetMessageEditNoticeRequest) は
// line-types の型定義に存在しないため、変換関数本体をここに保持する。
const CUSTOM_STRUCTS: Record<string, string> = {
  editMessage_args: `export function editMessage_args(
  param: {
    seq: number;
    from: string;
    to: string;
    toType?: number;
    messageId: string;
    text: string;
  } = { seq: 0, from: "", to: "", messageId: "", text: "" },
): NestedArray {
  return [
    [
      12,
      1,
      [
        [8, 1, param.seq],
        [
          12,
          2,
          [
            [11, 1, param.from],
            [11, 2, param.to],
            [8, 3, param.toType ?? 4],
            [11, 4, param.messageId],
            [11, 10, param.text],
            [8, 15, 0],
          ],
        ],
      ],
    ],
  ];
}`,
  getMessageEditNotice_args: `export function getMessageEditNotice_args(
  param: { chatMid: string } = { chatMid: "" },
): NestedArray {
  return [[12, 1, [[11, 1, param.chatMid]]]];
}`,
};

// 型定義が存在しないので生成できない struct。CUSTOM_STRUCTS の参照先で、
// それ以外からは参照されない。
const UNGENERATEABLE = new Set(["EditMessageRequest", "GetMessageEditNoticeRequest"]);

// 手書き版は TermsAgreement を長さ 2 の sparse array `[ , , ]` で返していた。
// struct フィールドの値として渡されたとき writeThrift は長さ 0 の配列なら
// フィールド自体を省略するが、長さが 0 でなければ「空 struct」を wire に書く。
// つまり手書き版は termsAgreement を空 struct として送信し、素直な生成版は
// 省略する。wire 互換を保つため、手書き版と同じ形で生成する。
const HOLEY_EMPTY: Record<string, string> = {
  TermsAgreement: "[, ,]",
};

// 手書き版が export していた _result。read 側は rename parser が処理するので
// これら以外の _result は変換関数を持たない。
const EXTRA_ROOTS = ["acceptChatInvitationByTicket_result", "createCombinationSticker_result"];

// export 集合: 全 *_args + EXTRA_ROOTS から参照を辿る推移閉包。
const exportSet = new Set<string>();
const queue = [...Object.keys(entries).filter((n) => n.endsWith("_args")), ...EXTRA_ROOTS];
while (queue.length) {
  const name = queue.pop()!;
  if (exportSet.has(name) || !(name in entries) || UNGENERATEABLE.has(name)) continue;
  exportSet.add(name);
  const entry = entries[name];
  if (!Array.isArray(entry)) continue;
  for (const f of entry) {
    for (const k of ["struct", "list", "set", "map"] as const) {
      if (typeof f[k] === "string") queue.push(f[k] as string);
    }
  }
}

// enum 変換は実行時に LINETypes.enums.<name> を引くので、enums 表にキーが
// ない enum は生成できない (生成すると実行時に undefined 解決になる)。
for (const name of exportSet) {
  if (isEnumEntry(name) && !(name in enums)) {
    throw new Error(`enum ${name} has no key in LINETypes.enums`);
  }
}

// メタデータ上で参照型が未定義のフィールドは emit しない (手書き版と同じ)。
// emit する tuple 文字列を返し、skip なら null。
function emitField(f: Field): string | null {
  if (f.type !== undefined) {
    return `[${f.type}, ${f.fid}, param.${f.name}]`;
  }
  if (typeof f.struct === "string") {
    if (isEnumEntry(f.struct)) return `[8, ${f.fid}, ${f.struct}(param.${f.name})]`;
    if (isStructEntry(f.struct)) return `[12, ${f.fid}, ${f.struct}(param.${f.name})]`;
    return null;
  }
  if (f.list !== undefined || f.set !== undefined) {
    const ctype = f.list !== undefined ? 15 : 14;
    const elem = f.list ?? f.set;
    if (typeof elem === "number") return `[${ctype}, ${f.fid}, [${elem}, param.${f.name}]]`;
    if (isEnumEntry(elem) || isStructEntry(elem)) {
      const et = isEnumEntry(elem) ? 8 : 12;
      return `[${ctype}, ${f.fid}, [${et}, param.${f.name} && param.${f.name}.map((e) => ${elem}(e))]]`;
    }
    return null;
  }
  if (f.map !== undefined) {
    if (f.key === undefined) throw new Error(`map field without key type: fid ${f.fid}`);
    if (typeof f.map === "number") return `[13, ${f.fid}, [${f.key}, ${f.map}, param.${f.name}]]`;
    if (isStructEntry(f.map))
      return `[13, ${f.fid}, [${f.key}, 12, map(${f.map}, param.${f.name})]]`;
    throw new Error(`unsupported map value type: ${f.map} (fid ${f.fid})`);
  }
  // 型情報なし: emit しない
  return null;
}

function emitStructFn(name: string, fields: Field[]): string {
  const tuples = fields.map(emitField).filter((t): t is string => t !== null);
  const body =
    tuples.length === 0
      ? `return typeof param === "undefined" ? [] : ${HOLEY_EMPTY[name] ?? "[]"};`
      : `return typeof param === "undefined"\n    ? []\n    : [\n${tuples
          .map((t) => `        ${t},`)
          .join("\n")}\n      ];`;
  return `export function ${name}(
  param?: PartialDeep<LINETypes.${name}> | undefined,
): NestedArray {
  ${body}
}`;
}

function emitEnumFn(name: string): string {
  return `export function ${name}(
  param: LINETypes.${name} | undefined,
): (LINETypes.${name} & number) | undefined {
  return typeof param === "string" ? LINETypes.enums.${name}[param] : param;
}`;
}

// 手書き版は値が存在するフィールドだけを返す (undefined の tuple を含めない)。
// reaction.test.ts がこの配列形状を固定している。
function emitReactionType(): string {
  return `export function ReactionType(param?: PartialDeep<LINETypes.ReactionType>): NestedArray {
  if (!param) return [];
  const fields: NestedArray = [];
  if (param.predefinedReactionType != null) fields.push([8, 1, MessageReactionType(param.predefinedReactionType)]);
  if (param.paidReactionType) fields.push([12, 2, PaidReactionType(param.paidReactionType)]);
  return fields;
}`;
}

const HEADER = `/**
 * struct.ts — LINETypes → thrift NestedArray 変換テーブル (自動生成)
 *
 * このファイルは scripts/generate-struct.ts が \`@vyline-dev/protocol/line-types\` の
 * \`./thrift\` メタデータ (fid / wire type / 参照型名) から生成する。
 * 手で編集しないこと。line-types 側のメタデータを更新したら
 * \`bun run struct:generate\` で再生成する (\`bun run struct:check\` は
 * 差分がないかだけ確認する)。フィールド名の同期は型システムも強制する:
 * 各関数は \`PartialDeep<LINETypes.X>\` を受け取るので line-types 側で
 * フィールドが改名・削除されると typecheck が落ちる。
 *
 * 関数は 3 系統:
 *   - \`SomeStruct(param)\` … struct 変換。\`[ftype, fid, value]\` の配列を返す。
 *     param が undefined なら [] を返し、呼び出し側でフィールド省略になる。
 *   - \`someMethod_args(param)\` … RPC メソッドの引数 struct 変換。
 *   - \`SomeEnum(param)\` … enum 変換。string 名なら enums 表から番号に解決する。
 *
 * ftype は thrift type id: 2=BOOL 3=BYTE 4=DOUBLE 6=I16 8=I32 10=I64
 * 11=STRING 12=STRUCT 13=MAP 14=SET 15=LIST。MAP は [keyType, valueType,
 * payload]、LIST/SET は [elemType, payload] のタプルを value に持つ。
 *
 * メタデータ上で参照型名が未定義のフィールドは emit しない (LINE 側で型が
 * 判明していないフィールド; 手書き版も書いていなかった)。生成規則と特例
 * (editMessage_args など) の理由は generate-struct.ts のヘッダを参照。
 */
import * as LINETypes from "@vyline-dev/protocol/line-types";
import { type NestedArray } from "../mod.js";
function map<V extends NestedArray | number | undefined>(
  call: (v: any) => V,
  value: Record<string, any>,
): Record<string, V> {
  const tMap: Record<string, V> = {};
  for (const key in value) {
    const e = value[key];
    tMap[key] = call(e);
  }
  return tMap;
}
export type PartialDeep<T> = {
  [P in keyof T]?: T[P] extends Array<infer U>
    ? Array<PartialDeep<U>>
    : T[P] extends ReadonlyArray<infer UU>
      ? ReadonlyArray<PartialDeep<UU>>
      : PartialDeep<T[P]>;
};
`;

const parts: string[] = [HEADER];
for (const name of Object.keys(entries)) {
  if (!exportSet.has(name)) continue;
  if (name in CUSTOM_STRUCTS) {
    parts.push(CUSTOM_STRUCTS[name]);
  } else if (name === "ReactionType") {
    parts.push(emitReactionType());
  } else if (isEnumEntry(name)) {
    parts.push(emitEnumFn(name));
  } else {
    parts.push(emitStructFn(name, entries[name] as Field[]));
  }
}
const generated = `${parts.join("\n")}\n`;

const TARGET = fileURLToPath(new URL("../stack/base/thrift/readwrite/struct.ts", import.meta.url));

const checkMode = process.argv.includes("--check");

// 生成物は人が読むので、bun fmt で整形してから書き出す/比較する。
const formatted = execFileSync("bun", ["fmt", "--stdin-filepath=struct.ts"], {
  cwd: fileURLToPath(new URL("..", import.meta.url)),
  input: generated,
  encoding: "utf8",
  maxBuffer: Number.POSITIVE_INFINITY,
});

if (checkMode) {
  const current = readFileSync(TARGET, "utf8");
  if (current === formatted) {
    console.log("struct.ts is in sync with @vyline-dev/protocol/line-types/thrift metadata");
  } else {
    console.error(
      "struct.ts is out of sync with @vyline-dev/protocol/line-types/thrift metadata; run `bun run struct:generate`",
    );
    process.exit(1);
  }
} else {
  writeFileSync(TARGET, formatted);
  const fnCount = exportSet.size;
  console.log(`generated ${TARGET} (${fnCount} functions)`);
}
