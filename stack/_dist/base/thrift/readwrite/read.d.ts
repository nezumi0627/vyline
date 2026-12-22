import { Buffer } from "node:buffer";
import type { ParsedThrift } from "./declares.ts";
import { type TBinaryProtocol, TCompactProtocol } from "./protocol.js";
export declare function readThrift(data: Uint8Array | Buffer, Protocol?: typeof TCompactProtocol | typeof TBinaryProtocol): ParsedThrift;
export declare function readThriftStruct(data: Uint8Array | Buffer, Protocol?: typeof TCompactProtocol | typeof TBinaryProtocol): any;
