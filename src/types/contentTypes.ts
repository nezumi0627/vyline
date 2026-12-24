const CONTENT_TYPE_ALIASES: Record<string, string> = {
  "0": "NONE",
  "1": "IMAGE",
  "2": "VIDEO",
  "3": "AUDIO",
  "6": "CALL",
  "7": "STICKER",
  "13": "CONTACT",
  "14": "FILE",
  "15": "LOCATION",
  "16": "POSTNOTIFICATION",
  "17": "RICH",
  "18": "CHATEVENT",
  "22": "FLEX",
  UNSEND: "UNSENT",
};

export function normalizeContentType(value: string | number | null | undefined): string {
  if (value == null) return "NONE";
  const raw = String(value);
  return CONTENT_TYPE_ALIASES[raw.toUpperCase()] ?? raw;
}
