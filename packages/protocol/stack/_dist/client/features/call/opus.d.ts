import type { CodecFactory } from "./audio.js";
/** Returns a CodecFactory backed by opusscript (WASM Opus). */
export declare function opusCodecFactory(): Promise<CodecFactory>;
