import { debugRegisterTenant } from "fiber-lsp-sdk";
import type { RegisterLspTenantParams, RegisterLspTenantResult, TenantRegistration } from "fiber-lsp-sdk";

/**
 * Registration the way the engine does it: the guest's wallet signs a proof, the engine
 * adds the operator credential and asks the LSP for a tenant token.
 * The operator token never leaves the engine.
 */
export function registrationThrough(options: {
  rpcUrl: string;
  operatorToken: string;
  /** Called with every result, so the engine can keep the tenant's access token. */
  onRegistered?: (result: RegisterLspTenantResult) => void;
}): TenantRegistration {
  return {
    async register(params: RegisterLspTenantParams) {
      const result = await debugRegisterTenant({
        rpcUrl: options.rpcUrl,
        token: options.operatorToken.trim(),
        params,
      });
      options.onRegistered?.(result);
      return result;
    },
  };
}
