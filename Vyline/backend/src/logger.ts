import { hostname } from "node:os";
import { redactError, redactForDiagnostics, sanitizeStringValue } from "./service/redaction.js";

const LEVELS = { trace: 10, debug: 20, info: 30, warn: 40, error: 50 };

interface LogMethod {
  (message: string): void;
  (fields: object, message?: string): void;
}

type Logger = Record<keyof typeof LEVELS, LogMethod>;

const levelName = (process.env.LOG_LEVEL ?? "info").toLowerCase();
const threshold = new Map(
  Object.entries({ ...LEVELS, fatal: 60, silent: Number.POSITIVE_INFINITY }),
).get(levelName);
if (threshold === undefined) throw new Error(`unknown LOG_LEVEL: ${levelName}`);
const minLevel = threshold;

const UNSERIALIZABLE = "[unable to serialize]";

/** undefined を返した項目は出力しない。 */
function toJson(value: unknown): string | undefined {
  if (typeof value === "function") return undefined;
  try {
    return JSON.stringify(value, (_key, v) => (typeof v === "bigint" ? String(v) : v));
  } catch {
    return JSON.stringify(UNSERIALIZABLE);
  }
}

function redact(value: unknown, key?: string): unknown {
  try {
    return value instanceof Error ? redactError(value) : redactForDiagnostics(value, key);
  } catch {
    return UNSERIALIZABLE; // 循環参照など
  }
}

// 出力先が閉じられたり一杯になったりしても、本体は動かし続ける。
process.stdout.on("error", () => undefined);

function write(level: number, bindings: object, first: unknown, second?: unknown): void {
  const [fields, message] = typeof first === "string" ? [{}, first] : [first ?? {}, second];
  let line = `{"level":${level},"time":${Date.now()}`;
  const add = (key: string, value: unknown) => {
    const json = toJson(value);
    if (json !== undefined) line += `,${JSON.stringify(key)}:${json}`;
  };
  for (const [key, value] of Object.entries(bindings)) add(key, value);
  for (const [key, value] of Object.entries(fields instanceof Error ? redactError(fields) : fields))
    add(key, redact(value, key));
  add("msg", typeof message === "string" ? sanitizeStringValue(message) : redact(message));
  process.stdout.write(`${line}}\n`);
}

function createLogger(bindings: object): Logger {
  const method = (level: number): LogMethod =>
    level < minLevel
      ? () => undefined
      : (first: unknown, second?: unknown) => write(level, bindings, first, second);
  return {
    trace: method(LEVELS.trace),
    debug: method(LEVELS.debug),
    info: method(LEVELS.info),
    warn: method(LEVELS.warn),
    error: method(LEVELS.error),
  };
}

const base = { pid: process.pid, hostname: hostname() };

export const logger = createLogger(base);

export function childLogger(subsystem: string): Logger {
  return createLogger({ ...base, subsystem });
}
