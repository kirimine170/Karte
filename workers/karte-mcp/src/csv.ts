export const maxCsvBytes = 128 * 1024;

export function safeCsvPath(path: string) {
  return /\.csv$/i.test(path) && !/[%:\\\u0000-\u001f\u007f]/.test(path) &&
    path.split("/").every(part => part && !part.startsWith("."));
}

export function sharedCsvPath(path: string) {
  return path.startsWith("content/") && safeCsvPath(path) &&
    path.split("/")[1].toLowerCase() !== "inbox";
}
