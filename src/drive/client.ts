import { Readable } from "node:stream";
import { drive_v3 } from "googleapis";

export interface UploadInput {
  name: string;
  parentId: string;
  fileId: string | null;
  body: Readable;
  mimeType: string;
}

export interface UploadResult {
  id: string;
  modifiedTimeMs: number;
}

export interface RemoteFile {
  id: string;
  path: string;
  parentDriveId: string;
  modifiedTimeMs: number;
  size: number;
  mimeType: string;
}

export interface RemoteFolder {
  id: string;
  path: string;
  parentDriveId: string;
}

export interface ListFolderResult {
  files: RemoteFile[];
  folders: RemoteFolder[];
}

export interface DriveChange {
  fileId: string;
  removed: boolean;
  file?: RemoteFile;
}

export interface ChangesResult {
  changes: DriveChange[];
  newPageToken: string;
}

export class DriveClient {
  constructor(private drive: drive_v3.Drive) {}

  async createFolder(name: string, parentId: string): Promise<string> {
    const res = await this.drive.files.create({
      requestBody: {
        name,
        mimeType: "application/vnd.google-apps.folder",
        parents: [parentId],
      },
      fields: "id",
    });
    if (!res.data.id) throw new Error("createFolder: no id returned");
    return res.data.id;
  }

  async uploadFile(input: UploadInput): Promise<UploadResult> {
    const media = { mimeType: input.mimeType, body: input.body };
    const fields = "id,modifiedTime";
    const res = input.fileId
      ? await this.drive.files.update({
          fileId: input.fileId,
          media,
          fields,
        })
      : await this.drive.files.create({
          requestBody: { name: input.name, parents: [input.parentId] },
          media,
          fields,
        });
    if (!res.data.id) throw new Error("uploadFile: no id returned");
    return {
      id: res.data.id,
      modifiedTimeMs: Date.parse(res.data.modifiedTime ?? new Date().toISOString()),
    };
  }

  async deleteFile(fileId: string): Promise<void> {
    await this.drive.files.update({
      fileId,
      requestBody: { trashed: true },
    });
  }

  async downloadFile(fileId: string): Promise<Readable> {
    const res = await this.drive.files.get(
      { fileId, alt: "media" },
      { responseType: "stream" }
    );
    return res.data as unknown as Readable;
  }

  async listFolderRecursive(rootId: string): Promise<ListFolderResult> {
    const files: RemoteFile[] = [];
    const folders: RemoteFolder[] = [];

    const walk = async (folderId: string, prefix: string): Promise<void> => {
      let pageToken: string | undefined;
      do {
        const res = await this.drive.files.list({
          q: `'${folderId}' in parents and trashed = false`,
          fields: "nextPageToken, files(id, name, mimeType, parents, modifiedTime, size)",
          pageSize: 1000,
          pageToken,
        });
        pageToken = res.data.nextPageToken ?? undefined;
        for (const f of res.data.files ?? []) {
          const childPath = prefix ? `${prefix}/${f.name}` : (f.name ?? "");
          if (f.mimeType === "application/vnd.google-apps.folder") {
            folders.push({
              id: f.id!,
              path: childPath,
              parentDriveId: folderId,
            });
            await walk(f.id!, childPath);
          } else {
            files.push({
              id: f.id!,
              path: childPath,
              parentDriveId: folderId,
              modifiedTimeMs: Date.parse(f.modifiedTime ?? new Date().toISOString()),
              size: Number(f.size ?? 0),
              mimeType: f.mimeType ?? "application/octet-stream",
            });
          }
        }
      } while (pageToken);
    };

    await walk(rootId, "");
    return { files, folders };
  }

  async getStartPageToken(): Promise<string> {
    const res = await this.drive.changes.getStartPageToken({});
    if (!res.data.startPageToken) throw new Error("getStartPageToken: empty");
    return res.data.startPageToken;
  }

  async listChanges(pageToken: string): Promise<ChangesResult> {
    const changes: DriveChange[] = [];
    let token: string | undefined = pageToken;
    let newPageToken = pageToken;
    let data: drive_v3.Schema$ChangeList;
    do {
      data = (await this.drive.changes.list({
        pageToken: token,
        fields:
          "nextPageToken, newStartPageToken, changes(fileId, removed, file(id, name, parents, modifiedTime, size, mimeType))",
        pageSize: 1000,
      }) as { data: drive_v3.Schema$ChangeList }).data;
      for (const ch of data.changes ?? []) {
        const f = ch.file;
        changes.push({
          fileId: ch.fileId!,
          removed: ch.removed === true,
          file: f
            ? {
                id: f.id!,
                path: f.name ?? "",
                parentDriveId: f.parents?.[0] ?? "",
                modifiedTimeMs: Date.parse(f.modifiedTime ?? new Date().toISOString()),
                size: Number(f.size ?? 0),
                mimeType: f.mimeType ?? "application/octet-stream",
              }
            : undefined,
        });
      }
      if (data.newStartPageToken) newPageToken = data.newStartPageToken;
      token = data.nextPageToken ?? undefined;
    } while (token);
    return { changes, newPageToken };
  }
}
