import { createServer } from "node:http";
import { AddressInfo } from "node:net";
import { TokenStore } from "./token-store";

export interface OAuthDeps {
  tokenStore: TokenStore;
  buildConsentUrl: (port: number) => string;
  openBrowser: (url: string) => void;
  exchangeCodeForRefreshToken: (code: string) => Promise<string>;
  signal?: AbortSignal;
}

export function runOAuthFlow(deps: OAuthDeps): Promise<string> {
  return new Promise((resolve, reject) => {
    const server = createServer(async (req, res) => {
      try {
        const url = new URL(req.url ?? "/", "http://localhost");
        const code = url.searchParams.get("code");
        if (!code) {
          res.writeHead(400);
          res.end("missing code");
          return;
        }
        res.writeHead(200, { "Content-Type": "text/html" });
        res.end("<h1>SyncTool authorized.</h1><p>You can close this tab.</p>");
        const refresh = await deps.exchangeCodeForRefreshToken(code);
        await deps.tokenStore.setRefreshToken(refresh);
        server.close();
        resolve(refresh);
      } catch (err) {
        server.close();
        reject(err);
      }
    });
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as AddressInfo).port;
      deps.openBrowser(deps.buildConsentUrl(port));
    });
    if (deps.signal) {
      const onAbort = () => {
        server.close();
        reject(new Error("Sign in cancelled"));
      };
      if (deps.signal.aborted) onAbort();
      else deps.signal.addEventListener("abort", onAbort, { once: true });
    }
  });
}
