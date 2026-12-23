import type { RSAKey } from "@vyline-dev/line-types";
export declare function getRSACrypto(message: string, json: RSAKey): {
    keyname: string;
    credentials: string;
    message: string;
};
