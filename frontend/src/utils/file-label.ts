import type { FileItem } from '../types/wails-api';

const personalPrefix = 'karte-personal/';

export function isPersonalNote(path: string): boolean {
    return Boolean(path?.startsWith(personalPrefix));
}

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

export function fileCaptions(files: readonly FileItem[]): Map<string, string> {
    const groups = new Map<string, FileItem[]>();
    const captions = new Map<string, string>();
    for (const file of files) {
        const month = inboxMonth(file.path);
        if (month) {
            captions.set(file.path, file.from?.trim() || month);
            continue;
        }
        for (const key of labelKeys(file)) {
            const group = groups.get(key) ?? [];
            group.push(file);
            groups.set(key, group);
        }
    }

    for (const file of files) {
        if (captions.has(file.path)) continue;
        const others = new Set(labelKeys(file).flatMap((key) => groups.get(key) ?? []));
        others.delete(file);
        if (!others.size) continue;
        if (isPersonalNote(file.path)) {
            captions.set(file.path, `Karte Personal · ${file.path.slice(personalPrefix.length, personalPrefix.length + 8)}`);
            continue;
        }

        const folders = parentFolders(file);
        const parents = [...others].map(parentFolders);
        // 外側のフォルダが違うときは，違いが出る階層まで表示する．
        let depth = 1;
        while (depth < folders.length && parents.some((parent) =>
            parent.slice(-depth).join('/') === folders.slice(-depth).join('/'))) {
            depth++;
        }
        const sameFolder = parents.some((parent) => parent.join('/') === folders.join('/'));
        const caption = sameFolder ? file.path.split('/').pop()! : folders.slice(-depth).join('/');
        captions.set(file.path, shortPath(caption) || '文書');
    }
    return captions;
}

function labelKeys(file: FileItem): string[] {
    return [`title:${fileTitle(file)}`, `name:${file.path.split('/').pop()}`];
}

function parentFolders(file: FileItem): string[] {
    return file.path.replace(/^content\//, '').split('/').slice(0, -1);
}
