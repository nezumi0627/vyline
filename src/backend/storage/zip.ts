import { crc32, inflateRawSync } from "node:zlib";

/**
 * ZIP の目次と、1 件ずつの展開。
 * Bun.Archive には、展開する前に名前と大きさを調べる方法と、1 件ずつ流して読む方法が無い。
 */
interface ZipEntry {
  /** 検査用の、ZIP に書かれたままの名前 (`../` や `\` を含みうる)。 */
  name: string;
  crc: number;
  size: number;
  compressedSize: number;
  method: number;
  encrypted: boolean;
  offset: number;
}

const WINDOW_BYTES = 1024 * 1024;

const invalid = (cause?: unknown) => new Error("invalid zip archive", { cause });
const u64 = (view: DataView, at: number) => Number(view.getBigUint64(at, true));

/** 先読みしながら、指定した範囲を返す。 */
function windowReader(zip: Blob): (at: number, length: number) => Promise<DataView> {
  let bytes = new Uint8Array();
  let start = 0;
  return async (at, length) => {
    if (at < 0 || at + length > zip.size) throw invalid();
    if (at < start || at + length > start + bytes.length) {
      bytes = await zip.slice(at, at + Math.max(length, WINDOW_BYTES)).bytes();
      start = at;
      if (bytes.length < length) throw invalid();
    }
    return new DataView(bytes.buffer, bytes.byteOffset + at - start, length);
  };
}

/** 目次を先頭から 1 件ずつ返す。目次全体はメモリに載せないので、件数の上限は呼び出し側で数える。 */
export async function* zipEntries(zip: Blob): AsyncGenerator<ZipEntry> {
  const read = windowReader(zip);
  const tailStart = Math.max(0, zip.size - 22 - 0xffff);
  const tail = await read(tailStart, zip.size - tailStart);
  let at = tail.byteLength - 22;
  // コメントがファイルの終わりまで続くものだけを、目次の終わりとみなす。
  while (
    at >= 0 &&
    (tail.getUint32(at, true) !== 0x06054b50 ||
      at + 22 + tail.getUint16(at + 20, true) !== tail.byteLength)
  )
    at--;
  if (at < 0) throw invalid();

  let end = tailStart + at;
  let count = tail.getUint16(at + 10, true);
  let bytes = tail.getUint32(at + 12, true);
  let offset = tail.getUint32(at + 16, true);
  if (count === 0xffff || bytes === 0xffffffff || offset === 0xffffffff) {
    const locator = await read(end - 20, 20);
    if (locator.getUint32(0, true) !== 0x07064b50) throw invalid();
    end = u64(locator, 8);
    const zip64 = await read(end, 56);
    if (zip64.getUint32(0, true) !== 0x06064b50) throw invalid();
    count = u64(zip64, 32);
    bytes = u64(zip64, 40);
    offset = u64(zip64, 48);
  }

  let position = end - bytes;
  // 先頭に余分なデータが付いた ZIP では、書かれた位置がその分ずれる。
  const shift = position - offset;
  for (let n = 0; n < count; n++) {
    const fixed = await read(position, 46);
    if (fixed.getUint32(0, true) !== 0x02014b50) throw invalid();
    const nameEnd = 46 + fixed.getUint16(28, true);
    const extraEnd = nameEnd + fixed.getUint16(30, true);
    const length = extraEnd + fixed.getUint16(32, true);
    const entry = await read(position, length);
    const [size, compressedSize, local] = zip64Values(entry, nameEnd, extraEnd);
    yield {
      name: new TextDecoder().decode(
        new DataView(entry.buffer, entry.byteOffset + 46, nameEnd - 46),
      ),
      crc: entry.getUint32(16, true),
      size: size!,
      compressedSize: compressedSize!,
      method: entry.getUint16(10, true),
      encrypted: (entry.getUint16(8, true) & 1) === 1,
      offset: local! + shift,
    };
    position += length;
  }
  if (position !== end) throw invalid();
}

/** 展開後の大きさ・圧縮後の大きさ・位置。32 ビットに入らないものは ZIP64 の欄から読む。 */
function zip64Values(entry: DataView, extraStart: number, extraEnd: number): number[] {
  const values = [24, 20, 42].map((field) => entry.getUint32(field, true));
  for (let at = extraStart; values.includes(0xffffffff);) {
    if (at + 4 > extraEnd) throw invalid();
    const fieldEnd = at + 4 + entry.getUint16(at + 2, true);
    if (fieldEnd > extraEnd) throw invalid();
    if (entry.getUint16(at, true) === 1) {
      let next = at + 4;
      return values.map((value) => {
        if (value !== 0xffffffff) return value;
        if (next + 8 > fieldEnd) throw invalid();
        next += 8;
        return u64(entry, next - 8);
      });
    }
    at = fieldEnd;
  }
  return values;
}

/** 1 件ずつ流しながら展開する関数を返す。目次に書かれた大きさや CRC と違うものはエラーにする。 */
export function zipEntryReader(zip: Blob): (entry: ZipEntry) => AsyncGenerator<Uint8Array> {
  const read = windowReader(zip);
  return async function* ({ offset, method, encrypted, crc, size, compressedSize }) {
    const header = await read(offset, 30);
    if (header.getUint32(0, true) !== 0x04034b50) throw invalid();
    if (encrypted || (method !== 0 && method !== 8)) throw invalid();
    const start = offset + 30 + header.getUint16(26, true) + header.getUint16(28, true);
    const end = start + compressedSize;
    if (end > zip.size) throw invalid();
    let bytes = 0;
    let sum = 0;
    try {
      if (size <= WINDOW_BYTES && compressedSize <= WINDOW_BYTES) {
        // 小さなファイルは、流すための準備のほうが長くかかる。
        const { buffer, byteOffset } = await read(start, compressedSize);
        const raw = new Uint8Array(buffer, byteOffset, compressedSize);
        const data = method === 0 ? raw : inflateRawSync(raw, { maxOutputLength: size || 1 });
        bytes = data.length;
        sum = crc32(data);
        if (bytes === size) yield data;
      } else {
        const raw = zip.slice(start, end).stream();
        const inflate = new DecompressionStream("deflate-raw");
        for await (const chunk of method === 0 ? raw : raw.pipeThrough(inflate)) {
          bytes += chunk.byteLength;
          if (bytes > size) break;
          sum = crc32(chunk, sum);
          yield chunk;
        }
      }
    } catch (cause) {
      throw invalid(cause);
    }
    if (bytes !== size || sum !== crc) throw invalid();
  };
}
