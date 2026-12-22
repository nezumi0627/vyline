export interface AuthTokenCredential {
    accessToken: string;
    refreshToken?: string;
    expire?: number;
}
export type AuthTokenInput = string | AuthTokenCredential;
/** Keep the request client and persistence listeners on the same access token. */
export declare function applyNextAccessToken(client: {
    authToken?: string;
    emit: (event: "update:authtoken", token: string) => unknown;
}, token: string): void;
export declare function parseAuthTokenInput(input: AuthTokenInput): AuthTokenCredential;
export declare function resolveLineAccessToken(token: string): string;
export declare function shouldUseLegyEncryptedAccess(token: string | undefined): boolean;
export declare function isJwt(value: string): boolean;
export declare function isPrimaryAccessToken(value: string): boolean;
export declare function createPrimaryAccessToken(authKey: string, now?: number): string;
