export type ReadIntervalV4 = {
  readerMid: string;
  startMessageId: string;
  endMessageId: string;
};

export type IndexedReadIntervalsV4 = Map<string, { starts: bigint[]; prefixMaxEnds: bigint[] }>;

export function indexReadIntervalsV4(intervals: readonly ReadIntervalV4[]): IndexedReadIntervalsV4 {
  const rows = new Map<string, Array<{ start: bigint; end: bigint }>>();
  for (const interval of intervals) {
    try {
      const readerRows = rows.get(interval.readerMid) ?? [];
      readerRows.push({
        start: BigInt(interval.startMessageId),
        end: BigInt(interval.endMessageId),
      });
      rows.set(interval.readerMid, readerRows);
    } catch {
      // Malformed intervals are ignored consistently on desktop and backend.
    }
  }

  const indexed: IndexedReadIntervalsV4 = new Map();
  for (const [readerMid, readerRows] of rows) {
    readerRows.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
    let maxEnd = -1n;
    const prefixMaxEnds = readerRows.map((row) => {
      if (row.end > maxEnd) maxEnd = row.end;
      return maxEnd;
    });
    indexed.set(readerMid, {
      starts: readerRows.map((row) => row.start),
      prefixMaxEnds,
    });
  }
  return indexed;
}

export function readersAtMessageV4(
  index: IndexedReadIntervalsV4,
  messageId: string | bigint,
): string[] {
  let id: bigint;
  try {
    id = BigInt(messageId);
  } catch {
    return [];
  }

  const readers: string[] = [];
  for (const [readerMid, ranges] of index) {
    let low = 0;
    let high = ranges.starts.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (ranges.starts[middle]! <= id) low = middle + 1;
      else high = middle;
    }
    if (low > 0 && ranges.prefixMaxEnds[low - 1]! >= id) readers.push(readerMid);
  }
  return readers;
}
