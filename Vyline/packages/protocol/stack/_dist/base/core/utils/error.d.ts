import type { LooseType } from "@vyline-dev/loose-types";
export declare class InternalError extends Error {
    readonly type: string;
    readonly message: string;
    readonly data: Record<string, LooseType>;
    constructor(type: string, message: string, data?: Record<string, LooseType>);
}
