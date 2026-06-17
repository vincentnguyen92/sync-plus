import { google } from "googleapis";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DriveClient } from "./client";
import { TokenStore, keychainTokenStore } from "./token-store";
import { runOAuthFlow } from "./oauth";
import { DRIVE_OAUTH_SCOPES } from "../config";

export interface OAuthCredentials {
  installed: { client_id: string; client_secret: string; redirect_uris: string[] };
}

export function loadOAuthCredentials(): OAuthCredentials {
  const path = join(process.cwd(), "credentials.json");
  return JSON.parse(readFileSync(path, "utf8")) as OAuthCredentials;
}

export interface ConsentFlowDeps {
  creds: OAuthCredentials["installed"];
  tokenStore: TokenStore;
  openBrowser: (url: string) => void;
  signal?: AbortSignal;
}

export async function runConsentFlow(deps: ConsentFlowDeps): Promise<string> {
  let listeningPort = 0;
  return runOAuthFlow({
    tokenStore: deps.tokenStore,
    buildConsentUrl: (port) => {
      listeningPort = port;
      const oauth2 = new google.auth.OAuth2(
        deps.creds.client_id,
        deps.creds.client_secret,
        `http://localhost:${port}`
      );
      return oauth2.generateAuthUrl({
        access_type: "offline",
        prompt: "consent",
        scope: DRIVE_OAUTH_SCOPES,
      });
    },
    openBrowser: deps.openBrowser,
    exchangeCodeForRefreshToken: async (code) => {
      const oauth2 = new google.auth.OAuth2(
        deps.creds.client_id,
        deps.creds.client_secret,
        `http://localhost:${listeningPort}`
      );
      const { tokens } = await oauth2.getToken(code);
      if (!tokens.refresh_token) {
        throw new Error(
          "Google did not return a refresh_token. Revoke the app at https://myaccount.google.com/permissions and retry."
        );
      }
      return tokens.refresh_token;
    },
    signal: deps.signal,
  });
}

export function buildDriveClient(
  creds: OAuthCredentials["installed"],
  refreshToken: string
): DriveClient {
  const oauth2 = new google.auth.OAuth2(creds.client_id, creds.client_secret);
  oauth2.setCredentials({ refresh_token: refreshToken });
  const drive = google.drive({ version: "v3", auth: oauth2 });
  return new DriveClient(drive);
}

export async function createDriveClient(opts?: {
  tokenStore?: TokenStore;
  openBrowser?: (url: string) => void;
}): Promise<DriveClient> {
  const tokenStore = opts?.tokenStore ?? keychainTokenStore;
  const creds = loadOAuthCredentials().installed;
  let refresh = await tokenStore.getRefreshToken();
  if (!refresh) {
    refresh = await runConsentFlow({
      creds,
      tokenStore,
      openBrowser: opts?.openBrowser ?? defaultOpenBrowser,
    });
  }
  return buildDriveClient(creds, refresh);
}

function defaultOpenBrowser(url: string): void {
  const { exec } = require("node:child_process") as typeof import("node:child_process");
  exec(`open "${url}"`);
}
