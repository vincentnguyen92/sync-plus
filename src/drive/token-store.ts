import keytar from "keytar";
import {
  KEYCHAIN_SERVICE,
  KEYCHAIN_ACCOUNT_REFRESH_TOKEN,
} from "../config";

export interface TokenStore {
  getRefreshToken(): Promise<string | null>;
  setRefreshToken(token: string): Promise<void>;
  clear(): Promise<void>;
}

export const keychainTokenStore: TokenStore = {
  getRefreshToken: () =>
    keytar.getPassword(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT_REFRESH_TOKEN),
  setRefreshToken: (token) =>
    keytar.setPassword(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT_REFRESH_TOKEN, token),
  clear: async () => {
    await keytar.deletePassword(
      KEYCHAIN_SERVICE,
      KEYCHAIN_ACCOUNT_REFRESH_TOKEN
    );
  },
};
