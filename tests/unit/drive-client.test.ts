import { describe, it, expect, vi } from "vitest";
import { Readable } from "node:stream";
import { DriveClient } from "../../src/drive/client";

function makeMockDrive(overrides: Partial<any> = {}): any {
  return {
    files: {
      create: vi.fn(),
      get: vi.fn(),
      list: vi.fn(),
      update: vi.fn(),
      ...overrides.files,
    },
    changes: {
      getStartPageToken: vi.fn(),
      list: vi.fn(),
      ...overrides.changes,
    },
  };
}

describe("DriveClient.createFolder", () => {
  it("calls files.create with mimeType folder", async () => {
    const mock = makeMockDrive();
    mock.files.create.mockResolvedValue({ data: { id: "FOLDER_ID" } });
    const c = new DriveClient(mock);
    const id = await c.createFolder("MyFolder", "PARENT_ID");
    expect(id).toBe("FOLDER_ID");
    expect(mock.files.create).toHaveBeenCalledWith({
      requestBody: {
        name: "MyFolder",
        mimeType: "application/vnd.google-apps.folder",
        parents: ["PARENT_ID"],
      },
      fields: "id",
    });
  });
});

describe("DriveClient.uploadFile", () => {
  it("creates a new file when fileId is null", async () => {
    const mock = makeMockDrive();
    mock.files.create.mockResolvedValue({ data: { id: "NEW_ID", modifiedTime: "2026-01-01T00:00:00Z" } });
    const c = new DriveClient(mock);
    const result = await c.uploadFile({
      name: "a.txt",
      parentId: "P",
      fileId: null,
      body: Readable.from("hello"),
      mimeType: "text/plain",
    });
    expect(result.id).toBe("NEW_ID");
    expect(mock.files.create).toHaveBeenCalled();
  });

  it("updates existing file when fileId provided", async () => {
    const mock = makeMockDrive();
    mock.files.update.mockResolvedValue({ data: { id: "OLD_ID", modifiedTime: "2026-01-02T00:00:00Z" } });
    const c = new DriveClient(mock);
    const result = await c.uploadFile({
      name: "a.txt",
      parentId: "P",
      fileId: "OLD_ID",
      body: Readable.from("hi"),
      mimeType: "text/plain",
    });
    expect(result.id).toBe("OLD_ID");
    expect(mock.files.update).toHaveBeenCalledWith(
      expect.objectContaining({ fileId: "OLD_ID" })
    );
  });
});

describe("DriveClient.deleteFile", () => {
  it("trashes by setting trashed=true", async () => {
    const mock = makeMockDrive();
    mock.files.update.mockResolvedValue({ data: {} });
    const c = new DriveClient(mock);
    await c.deleteFile("ID");
    expect(mock.files.update).toHaveBeenCalledWith({
      fileId: "ID",
      requestBody: { trashed: true },
    });
  });
});

describe("DriveClient.downloadFile", () => {
  it("requests alt=media and returns a readable", async () => {
    const mock = makeMockDrive();
    mock.files.get.mockResolvedValue({ data: Readable.from("payload") });
    const c = new DriveClient(mock);
    const stream = await c.downloadFile("ID");
    let buf = "";
    for await (const chunk of stream) buf += chunk;
    expect(buf).toBe("payload");
    expect(mock.files.get).toHaveBeenCalledWith(
      { fileId: "ID", alt: "media" },
      { responseType: "stream" }
    );
  });
});

describe("DriveClient.listFolderRecursive", () => {
  it("walks subfolders and returns files", async () => {
    const mock = makeMockDrive();
    mock.files.list
      .mockResolvedValueOnce({
        data: {
          files: [
            { id: "F1", name: "a.txt", mimeType: "text/plain", parents: ["ROOT"], modifiedTime: "2026-01-01T00:00:00Z", size: "10" },
            { id: "SUB", name: "sub", mimeType: "application/vnd.google-apps.folder", parents: ["ROOT"] },
          ],
          nextPageToken: undefined,
        },
      })
      .mockResolvedValueOnce({
        data: {
          files: [
            { id: "F2", name: "b.txt", mimeType: "text/plain", parents: ["SUB"], modifiedTime: "2026-01-02T00:00:00Z", size: "20" },
          ],
          nextPageToken: undefined,
        },
      });

    const c = new DriveClient(mock);
    const result = await c.listFolderRecursive("ROOT");
    expect(result.files.map((f) => f.path).sort()).toEqual(["a.txt", "sub/b.txt"]);
    expect(result.folders.map((f) => f.path).sort()).toEqual(["sub"]);
  });
});

describe("DriveClient.getStartPageToken / listChanges", () => {
  it("getStartPageToken returns the token", async () => {
    const mock = makeMockDrive();
    mock.changes.getStartPageToken.mockResolvedValue({ data: { startPageToken: "TOKEN" } });
    const c = new DriveClient(mock);
    expect(await c.getStartPageToken()).toBe("TOKEN");
  });

  it("listChanges returns changes and new token", async () => {
    const mock = makeMockDrive();
    mock.changes.list.mockResolvedValue({
      data: {
        changes: [
          { fileId: "F1", removed: false, file: { id: "F1", name: "a.txt", parents: ["ROOT"], modifiedTime: "2026-01-01T00:00:00Z", size: "5", mimeType: "text/plain" } },
        ],
        newStartPageToken: "TOKEN2",
      },
    });
    const c = new DriveClient(mock);
    const r = await c.listChanges("TOKEN1");
    expect(r.newPageToken).toBe("TOKEN2");
    expect(r.changes).toHaveLength(1);
    expect(r.changes[0].fileId).toBe("F1");
  });
});
