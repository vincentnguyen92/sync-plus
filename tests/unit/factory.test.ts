import { describe, it, expect } from "vitest";
import { buildDriveClient } from "../../src/drive/factory";

describe("buildDriveClient", () => {
  it("constructs a DriveClient from creds + refresh token", () => {
    const client = buildDriveClient(
      {
        client_id: "x",
        client_secret: "y",
        redirect_uris: ["http://localhost"],
      },
      "fake-refresh-token"
    );
    // DriveClient is a class; we don't make any network calls here.
    expect(client).toBeDefined();
    expect(typeof (client as any).uploadFile).toBe("function");
  });
});
