import { describe, it, expect, vi } from "vitest";
import { runOAuthFlow } from "../../src/drive/oauth";

describe("runOAuthFlow", () => {
  it("invokes buildConsentUrl with port and exchanges callback code", async () => {
    const fakeStore = { getRefreshToken: vi.fn(), setRefreshToken: vi.fn(), clear: vi.fn() };
    let capturedPort = 0;
    const buildUrl = vi.fn((port: number) => {
      capturedPort = port;
      return `http://consent.example/?port=${port}`;
    });
    const openBrowser = vi.fn((url: string) => {
      const port = new URL(url).searchParams.get("port");
      fetch(`http://localhost:${port}/?code=AUTH_CODE`).catch(() => {});
    });
    const exchange = vi.fn(async () => "REFRESH_ABC");

    const token = await runOAuthFlow({
      tokenStore: fakeStore,
      buildConsentUrl: buildUrl,
      openBrowser,
      exchangeCodeForRefreshToken: exchange,
    });

    expect(capturedPort).toBeGreaterThan(0);
    expect(buildUrl).toHaveBeenCalledWith(capturedPort);
    expect(token).toBe("REFRESH_ABC");
  });
});
