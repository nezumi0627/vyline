import { type BaseClient } from "../../core/mod.js";
import type { ProtocolKey } from "../../thrift/mod.js";
import type { BaseService } from "../types.js";
import { LINEStruct } from "../../thrift/mod.js";
import type * as LINETypes from "@vyline-dev/protocol/line-types";
export declare class PrimaryQrCodeMigrationPreparationService implements BaseService {
    client: BaseClient;
    protocolType: ProtocolKey;
    requestPath: string;
    errorName: string;
    constructor(client: BaseClient);
    createSession(...param: Parameters<typeof LINEStruct.createSession_args>): Promise<LINETypes.createSession_result["success"]>;
    sendEncryptedE2EEKey(...param: Parameters<typeof LINEStruct.sendEncryptedE2EEKey_args>): Promise<LINETypes.sendEncryptedE2EEKey_result["success"]>;
}
