import type { DecorationsData } from "./types.js";
export declare function stickerUrl(stickerId: string, animated: boolean): string;
export declare function sticonUrl(productId: string, sticonId: string): string;
export declare function getTextDecorations(text: string | undefined, metadata?: Record<string, string>): DecorationsData[];
