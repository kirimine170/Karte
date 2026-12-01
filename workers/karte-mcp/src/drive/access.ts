export const folderMime = "application/vnd.google-apps.folder";

export interface DriveFile {
  id: string;
  name: string;
  mimeType: string;
  parents?: string[];
  trashed?: boolean;
  md5Checksum?: string;
  modifiedTime?: string;
  size?: string;
  version?: string;
}

export interface FilesPage {
  files?: DriveFile[];
  nextPageToken?: string;
}

export interface ChangesPage {
  changes?: { fileId: string; removed?: boolean; file?: DriveFile }[];
  nextPageToken?: string;
  newStartPageToken?: string;
}

export interface DriveAccess {
  startToken(): Promise<string>;
  changes(token: string): Promise<ChangesPage>;
  children(id: string, token?: string): Promise<FilesPage>;
  file(id: string): Promise<DriveFile>;
  download(id: string, offset: number, length: number, size: number): Promise<ArrayBuffer>;
}

export class DriveError extends Error {
  constructor(readonly status: number) {
    super(`Drive API returned HTTP ${status}`);
  }
}

export const maxRequests = 20;
export const maxDownloadBytes = 512 * 1024;

export class Budget {
  requests = maxRequests;
  bytes = maxDownloadBytes;

  fetch(url: string, init: RequestInit) {
    if (this.requests <= 0) throw new Error("Drive request budget exhausted");
    this.requests--;
    // Callers reject non-2xx responses. Manual mode keeps credentials off redirect targets.
    return fetch(url, { ...init, redirect: "manual" });
  }

  reserve(length: number) {
    if (length > this.bytes) throw new Error("Drive download budget exhausted");
    this.bytes -= length;
  }
}
