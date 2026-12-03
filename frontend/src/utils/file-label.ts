import type { FileItem } from '../types/wails-api';

export function shortPath(path: string, limit = 28): string {
    const parts = path.split('/');
    if (path.length <= limit || parts.length < 3) return path;
    const suffix = parts.slice(-2).join('/');
    const compact = `${parts[0]}/…/${suffix}`;
    return compact.length <= limit ? compact : `${parts[0]}/…/${parts[parts.length - 1]}`;
}

export function inboxMonth(path: string): string | undefined {
    return /^(?:content\/)?inbox\/(\d{4}-\d{2})\//.exec(path)?.[1];
}

export function fileTitle(file: FileItem): string {
    const name = file.path.split('/').pop() || file.path;
    if (file.title && file.title !== name) return file.title;
    const body = file.searchText?.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, '');
    return body?.match(/^ {0,3}#{1,6}[ \t]+(.+?)\s*#*$/m)?.[1] || file.title || name;
}

export function fileCaption(file: FileItem): string {
    const month = inboxMonth(file.path);
    if (month) return file.from?.trim() || month;
    const parts = file.path.replace(/^content\//, '').split('/');
    return parts[parts.length - 2] || '文書';
}
