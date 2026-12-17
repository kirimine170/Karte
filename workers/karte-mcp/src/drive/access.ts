export const folderMime = "application/vnd.google-apps.folder";

export interface DriveFile {
  id: string;
  name: string;
  mimeType: string;
  parents?: string[];
  description?: string;
  trashed?: boolean;
  md5Checksum?: string;
  sha256Checksum?: string;
  modifiedTime?: string;
  size?: string;
  version?: string;
}

export interface FilesPage {
  files?: DriveFile[];
  nextPageToken?: string;
}

export interface ChangesPage {
  changes?: { changeType?: string; fileId?: string; removed?: boolean; file?: DriveFile }[];
  nextPageToken?: string;
  newStartPageToken?: string;
}

export interface DriveAccess {
  startToken(): Promise<string>;
  changes(token: string): Promise<ChangesPage>;
  children(id: string, token?: string): Promise<FilesPage>;
  namedChildren(id: string, name: string, token?: string): Promise<FilesPage>;
  createFolder(parent: string, name: string): Promise<DriveFile>;
  createMarkdown(parent: string, name: string, source: ArrayBuffer): Promise<DriveFile>;
  updateMarkdown(id: string, source: ArrayBuffer): Promise<DriveFile>;
  file(id: string, checksum?: boolean): Promise<DriveFile>;
  download(id: string, offset: number, length: number, size: number): Promise<ArrayBuffer>;
}

export class DriveFailure extends Error {}
export class DriveRelogin extends DriveFailure {}

export class DriveError extends DriveFailure {
  constructor(readonly status: number) {
    super(`Drive API returned HTTP ${status}`);
  }
}

export function driveJson<T>(response: Response) {
  return response.json<T>().catch((cause: unknown) => {
    throw new DriveFailure("invalid JSON response", { cause });
  });
}

export const maxRequests = 20;
export const maxDownloadBytes = 512 * 1024;

export class Budget {
  requests = maxRequests;
  bytes = maxDownloadBytes;

  constructor(private readonly signal?: AbortSignal) {}

  async fetch(url: string, init: RequestInit) {
    if (this.requests <= 0) throw new Error("Drive request budget exhausted");
    this.requests--;
    // Callers reject non-2xx responses. Manual mode keeps credentials off redirect targets.
    try {
      return await fetch(url, { ...init, signal: this.signal, redirect: "manual" });
    } catch (error) {
      throw new DriveFailure(error instanceof Error ? error.message : "Drive request failed", { cause: error });
    }
  }

  reserve(length: number) {
    if (length > this.bytes) throw new Error("Drive download budget exhausted");
    this.bytes -= length;
  }
}
