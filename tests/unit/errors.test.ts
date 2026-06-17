import { describe, it, expect } from "vitest";
import { isAuthError } from "../../src/drive/errors";

describe("isAuthError", () => {
  it("returns true for googleapis 401 GaxiosError shape", () => {
    expect(isAuthError({ code: 401 })).toBe(true);
    expect(isAuthError({ code: "401" })).toBe(true);  // real GaxiosError shape
    expect(isAuthError({ status: 401 })).toBe(true);
    expect(isAuthError({ response: { status: 401 } })).toBe(true);
  });

  it("returns true for OAuth invalid_grant", () => {
    expect(isAuthError({ message: "invalid_grant: Token has been expired or revoked." })).toBe(true);
    expect(isAuthError({ response: { data: { error: "invalid_grant" } } })).toBe(true);
  });

  it("returns false for other errors", () => {
    expect(isAuthError({ code: 500 })).toBe(false);
    expect(isAuthError(new Error("ENOENT"))).toBe(false);
    expect(isAuthError(null)).toBe(false);
    expect(isAuthError(undefined)).toBe(false);
    expect(isAuthError("string error")).toBe(false);
  });
});
