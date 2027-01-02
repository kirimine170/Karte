// @ts-nocheck
import { researchWallPreview } from './research-wall-preview';
const isBrowser = typeof window !== 'undefined' && !window.go;

function sanitizeCsvValue(value) {
    const trimmed = value.trim();
    if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
        return trimmed.slice(1, -1);
    }
    return trimmed;
}

function parseCsvContent(csvText) {
    const rows = csvText
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0)
        .map((line) => line.split(',').map(sanitizeCsvValue));

    if (rows.length === 0) {
        return null;
    }

    const [headers, ...dataRows] = rows;
    return { headers, rows: dataRows };
}

function buildCsvTableHtml(parsedCsv, sourcePath) {
    const headerCells = parsedCsv.headers
        .map((cell) => `<th scope="col">${cell}</th>`)
        .join('');
    const bodyRows = parsedCsv.rows
        .map((row) => `<tr>${row.map((cell) => `<td>${cell}</td>`).join('')}</tr>`)
        .join('');

    return `
<figure data-testid="csv-import" aria-label="CSV preview">
    <figcaption>@import ${sourcePath}</figcaption>
    <table data-testid="csv-table">
        <thead><tr>${headerCells}</tr></thead>
        <tbody>${bodyRows}</tbody>
    </table>
</figure>`;
}

async function renderCsvImport(importPath) {
    const url = importPath.startsWith('http')
        ? importPath
        : `/${importPath.replace(/^\//, '')}`;
    const response = await fetch(url);
    if (!response.ok) {
        throw new Error(`Failed to load CSV (${response.status})`);
    }
    const csvText = await response.text();
    const parsed = parseCsvContent(csvText);
    if (!parsed) {
        throw new Error('CSV is empty');
    }
    return buildCsvTableHtml(parsed, importPath);
}

function basicMarkdownToHtml(content) {
    return content
        .replace(/^# (.*$)/gim, '<h1>$1</h1>')
        .replace(/^## (.*$)/gim, '<h2>$1</h2>')
        .replace(/^### (.*$)/gim, '<h3>$1</h3>')
        .replace(/\*\*(.*)\*\*/gim, '<strong>$1</strong>')
        .replace(/\*(.*)\*/gim, '<em>$1</em>')
        .replace(/\n/gim, '<br>');
}

export function createBrowserApi() {
    if (!isBrowser) {
        return null;
    }

    const csvFiles = new Map([
        ['data/csv/mock-1.csv', { name: 'mock-1.csv', data: [['項目', '値'], ['サンプル', '1']], size: 512, modTime: '2026-06-07T10:00:00.000Z' }],
        ['data/csv/mock-2.csv', { name: 'mock-2.csv', data: [['項目', '値'], ['サンプル', '2']], size: 768, modTime: '2026-06-06T10:00:00.000Z' }],
    ]);
    const imageFiles = new Map([
        ['data/image/mock-1.png', { name: 'mock-1.png', size: 1024, modTime: '2026-06-07T09:00:00.000Z' }],
        ['data/image/mock-2.jpg', { name: 'mock-2.jpg', size: 2048, modTime: '2026-06-05T09:00:00.000Z' }],
    ]);
    const list = (files) => Array.from(files, ([path, { name, size, modTime }]) => ({ path, name, size, modTime }))
        .sort((a, b) => b.modTime.localeCompare(a.modTime));
    const rename = (files, path, name) => {
        const next = path.slice(0, path.lastIndexOf('/') + 1) + name;
        if (!files.has(path) || files.has(next)) throw new Error('ファイル名を変更できません');
        files.set(next, { ...files.get(path), name });
        files.delete(path);
        return next;
    };
    const store = (files, path, data) => {
        files.set(path, { name: path.split('/').at(-1), size: 0, modTime: new Date().toISOString(), data });
    };
    const add = (files, dir, name, data) => {
        const dot = name.lastIndexOf('.');
        let path = dir + name;
        for (let number = 1; files.has(path); number++) {
            path = dir + name.slice(0, dot) + '_' + number + name.slice(dot);
        }
        store(files, path, data);
        return path;
    };

    return researchWallPreview({
        async GetAppVersion() {
            return { version: '0.0.0-dev', commit: '', os: '', arch: '' };
        },

        async CheckForUpdate(manual) {
            return { status: manual ? 'unpublished' : 'skipped' };
        },

        async GetAutoUpdateCheck() {
            return true;
        },

        async SetAutoUpdateCheck(_enabled: boolean) {
        },

        async IsTranslocated() {
            return false;
        },

        async GetFileList() {
            return [
                { path: 'content/README.md', title: 'README', modTime: '2026-06-06T08:00:00.000Z' },
                { path: 'content/Test.md', title: 'Test Document', modTime: '2026-06-07T08:00:00.000Z' },
                { path: 'content/Test.board.md', title: 'Test Board', modTime: '2026-06-05T08:00:00.000Z' }
            ];
        },

        async LoadFile(path) {
            return `# ${path.split('/').pop()}\n\nThis is a mock file content for testing in browser.\n\n## Features\n- Mock content\n- Browser testing\n- No backend required`;
        },

        async LoadBoard(path) {
            return {
                path,
                title: 'Mock Board',
                docId: 'board:mock',
                type: 'karte-board',
                version: 1,
                created: '2026-06-06',
                updated: '2026-06-06',
                tags: ['mock'],
                cards: [
                    {
                        id: 'card:resource-001',
                        type: 'resource',
                        title: 'README',
                        source: 'content/README.md',
                        tags: [],
                        createdBy: 'user',
                        body: 'Mock board card',
                        meta: {},
                    },
                ],
                edges: [],
                layout: {
                    cards: {
                        'card:resource-001': { x: 120, y: 80, width: 300, height: 180 },
                    },
                    viewport: { x: 0, y: 0, zoom: 1 },
                },
                notes: '',
                rawContent: '# Mock board source',
            };
        },

        async SaveBoard(_path, board) {
            return {
                ...board,
                updated: '2026-06-06',
                rawContent: board.rawContent || '# Mock board source',
            };
        },

        async CreateBoardForResource(path) {
            return this.LoadBoard(path.replace(/\.(md|pdf)$/i, '.board.md'));
        },

        async GetBoardResourceCandidates() {
            return this.GetFileList();
        },

        async SaveFile(path, content) {
            console.log('Mock SaveFile called:', path, content.length);
            return true;
        },

        async ExportDecisionLog(_recipient: string) {
            return false;
        },

        async PersonalStatus() {
            return { base: 'https://karte.hacksick.com', connected: false, keySaved: false, persistent: true };
        },
        async TestPersonal() {
            throw new Error('Karte Personal への接続はデスクトップアプリで使えます．');
        },
        async SavePersonal() {
            return this.TestPersonal();
        },
        async GoogleAccountStatus() {
            return { connected: false, configured: false, clientSaved: false, clientStorage: false, showGuide: false };
        },

        async GoogleClientConfigStatus() {
            return this.GoogleAccountStatus();
        },

        async RetryGoogleKeychain() {
            return this.GoogleAccountStatus();
        },

        async SignInGoogle() {
            throw new Error('Googleログインはデスクトップアプリで利用できます');
        },

        async SignOutGoogle() {},

        async SaveGoogleClientConfig() {
            return this.GoogleAccountStatus();
        },

        async ClearGoogleClientConfig() {
            throw new Error('Googleログインの設定はデスクトップアプリで保存できます．');
        },

        async DismissGoogleLoginGuide() {},

        async GoogleDecisionSyncStatus() {
            return { enabled: false, conflicts: 0 };
        },

        async SetGoogleDecisionSync() {
            throw new Error('Google同期はデスクトップアプリで利用できます');
        },

        async GoogleFolderTargets() {
            throw new Error('共有フォルダの同期はデスクトップアプリで利用できます');
        },

        async AddGoogleFolder() {
            throw new Error('共有フォルダの同期はデスクトップアプリで利用できます');
        },

        async SetGoogleFolderEnabled() {
            throw new Error('共有フォルダの同期はデスクトップアプリで利用できます');
        },

        async RemoveGoogleFolder() {
            throw new Error('共有フォルダの同期はデスクトップアプリで利用できます');
        },

        async SyncGoogleFolder() {
            throw new Error('共有フォルダの同期はデスクトップアプリで利用できます');
        },

        async SyncGoogleDecisions() {
            throw new Error('Google同期はデスクトップアプリで利用できます');
        },

        async ListDecisionLog() {
            return [];
        },
        async ImportDecisionSummary(_sourceURL: string) {
            return null;
        },
        async WithdrawDecision(_decisionID: string) {},
        async ListInbox() { return []; },
        async ListInboxTrash() { return []; },
        async ReadInboxItem() { throw new Error('受信箱の項目が見つかりません'); },
        async MarkInboxRead() {},
        async TrashInboxItem() {},
        async RestoreInboxItem() {},
        async ReturnToInbox() {},
        async ListEphyProposals() {
            return { proposals: [], errors: [] };
        },

        async AcceptEphyProposal(candidateId) {
            return {
                schema_version: '1.0',
                candidate_id: candidateId,
                result: 'accepted',
                doc_id: 'doc:mock',
                relative_path: 'content/mock.md',
                resulting_sha256: '0'.repeat(64),
                processed_at: new Date().toISOString(),
                error_code: null,
                message: 'Accepted after human review.',
            };
        },

        async RejectEphyProposal(candidateId, message) {
            return {
                schema_version: '1.0',
                candidate_id: candidateId,
                result: 'rejected',
                doc_id: null,
                relative_path: 'content/mock.md',
                resulting_sha256: null,
                processed_at: new Date().toISOString(),
                error_code: null,
                message,
            };
        },

        async ClipURL(request) {
            console.log('Mock ClipURL called:', request);
            return {
                markdownPath: `content/clips/mock-web-clip-${Date.now()}.md`,
                assetDir: `content/clips/assets/mock-web-clip-${Date.now()}`,
                title: 'Mock Web Clip',
                sourceUrl: request.url,
                warnings: [],
            };
        },

        async PreviewMarkdown(content) {
            const importRegex = /^@import\s+([^\s]+)\s*$/gm;
            const placeholders = [];

            const contentWithPlaceholders = content.replace(importRegex, (_match, importPath) => {
                const token = `__CSV_IMPORT_${placeholders.length}__`;
                placeholders.push({ token, importPath: importPath.trim() });
                return token;
            });

            let html = basicMarkdownToHtml(contentWithPlaceholders);

            for (const placeholder of placeholders) {
                try {
                    const tableHtml = await renderCsvImport(placeholder.importPath);
                    html = html.replace(placeholder.token, tableHtml);
                } catch (error) {
                    const message = error?.message || 'CSV import failed';
                    html = html.replace(
                        placeholder.token,
                        `<p data-testid="csv-error">Failed to import ${placeholder.importPath}: ${message}</p>`
                    );
                }
            }

            return html;
        },

        async PreviewMarkdownForPath(path, content) {
            console.log('Mock PreviewMarkdownForPath called:', path);
            return this.PreviewMarkdown(content);
        },

        async GetGraphData() {
            return {
                nodes: [
                    { id: 'doc:/README.md', label: 'README', kind: 'note', exists: true, degIn: 0, degOut: 1, tags: [] },
                    { id: 'doc:/Test.md', label: 'Test Document', kind: 'note', exists: true, degIn: 1, degOut: 0, tags: [] }
                ],
                edges: [
                    { id: 'e1', source: 'doc:/README.md', target: 'doc:/Test.md', kind: 'wikilink', weight: 1 }
                ],
                meta: { directed: true }
            };
        },

        async GetCsvFile(path) {
            const saved = csvFiles.get(path)?.data;
            if (saved) return saved;
            const url = path.startsWith('http')
                ? path
                : `/${path.replace(/^\//, '')}`;
            const response = await fetch(url);
            if (!response.ok) {
                throw new Error(`Failed to load CSV (${response.status})`);
            }
            const csvText = await response.text();
            const parsed = parseCsvContent(csvText);
            if (!parsed) {
                return [];
            }
            return [parsed.headers, ...parsed.rows];
        },

        async GetCsvList() {
            return list(csvFiles);
        },

        async SaveCsvFile(path, data) {
            store(csvFiles, path, data);
        },

        async ImportCsvFile(path) {
            return add(csvFiles, 'data/csv/', path.split(/[\\/]/).at(-1), []);
        },

        async ImportCsvBase64(name, data) {
            const text = new TextDecoder().decode(Uint8Array.from(atob(data), character => character.charCodeAt(0)));
            const parsed = parseCsvContent(text);
            return add(csvFiles, 'data/csv/', name, parsed ? [parsed.headers, ...parsed.rows] : []);
        },

        async RenameCsvFile(path, name) {
            return rename(csvFiles, path, name);
        },

        async DeleteCsvFile(path) {
            csvFiles.delete(path);
        },

        async CreateNewFile(filename) {
            console.log('Mock CreateNewFile called:', filename);
            return true;
        },

        async ExportPDF(relativePath) {
            console.log('Mock ExportPDF document:', relativePath);
            return '/mock/path/to/export.pdf';
        },

        async ExportPreviewHTML(relativePath) {
            console.log('Mock ExportPreviewHTML document:', relativePath);
            return 'file:///mock/path/to/preview.html';
        },

        async GetCustomCSS() {
            console.log('Mock GetCustomCSS called');
            return '';
        },

        async SetCustomCSS(css) {
            console.log('Mock SetCustomCSS called, CSS length:', css.length);
            return true;
        },

        async ClearCustomCSS() {
            console.log('Mock ClearCustomCSS called');
            return true;
        },

        async ResolveConflict(path, strategy) {
            console.log('Mock ResolveConflict called:', path, strategy);
            return true;
        },

        async ImportAudioFile(path) {
            console.log('Mock ImportAudioFile called:', path);
            return `data/audio/mock-${Date.now()}.wav`;
        },

        async ImportAudioBase64(name, data) {
            console.log('Mock ImportAudioBase64 called:', name, data.length);
            return `data/audio/mock-${Date.now()}.wav`;
        },

        async ImportImageFile(path) {
            return add(imageFiles, 'data/image/', path.split(/[\\/]/).at(-1));
        },

        async ImportImageBase64(name, data) {
            const ext = name.split('.').at(-1).toLowerCase();
            return add(imageFiles, 'data/image/', name, `data:image/${ext === 'jpg' ? 'jpeg' : ext};base64,${data}`);
        },

        async RenameImageFile(path, name) {
            return rename(imageFiles, path, name);
        },

        async DeleteImageFile(path) {
            imageFiles.delete(path);
        },

        async GetASRStatus() {
            console.log('Mock GetASRStatus called');
            return { initialized: false, initializing: false };
        },

        async GetAudioFileURL(audioPath) {
            console.log('Mock GetAudioFileURL called:', audioPath);
            return `/audio/${audioPath}`;
        },

        async GetImageFileURL(imagePath) {
            if (imageFiles.get(imagePath)?.data) return imageFiles.get(imagePath).data;
            console.log('Mock GetImageFileURL called:', imagePath);
            return `/image/${imagePath}`;
        },

        async ImportPdfFile(path) {
            console.log('Mock ImportPdfFile called:', path);
            return `content/mock-${Date.now()}.pdf`;
        },

        async ImportPdfBase64(name, data) {
            console.log('Mock ImportPdfBase64 called:', name, data.length);
            return `content/mock-${Date.now()}.pdf`;
        },

        async GetPdfFileURL(pdfPath) {
            console.log('Mock GetPdfFileURL called:', pdfPath);
            return `/pdf/${pdfPath}`;
        },

        async RenamePdfFile(oldPath, newPath) {
            console.log('Mock RenamePdfFile called:', oldPath, '->', newPath);
            return true;
        },

        async GetImageList() {
            return list(imageFiles);
        },

        async GetImageMetadata(path) {
            console.log('Mock GetImageMetadata called:', path);
            return 'title: mock image\nnotes: サンプルメタデータ';
        },

        async GetImageSystemMetadata(path) {
            console.log('Mock GetImageSystemMetadata called:', path);
            return 'schema: karte.image.metadata.v1\nsource:\n  kind: web_clip';
        },
        async SaveImageMetadata(path, yaml) {
            console.log('Mock SaveImageMetadata called:', path, yaml);
            return true;
        },

        async SaveImageSystemMetadata(path, yaml) {
            console.log('Mock SaveImageSystemMetadata called:', path, yaml);
            return true;
        },

        async StartRecording() {
            console.log('Mock StartRecording called');
            return true;
        },

        async StopRecording() {
            console.log('Mock StopRecording called');
            return 'data/audio/mock-recording.m4a';
        },

        async IsRecording() {
            console.log('Mock IsRecording called');
            return false;
        },

        async LogJS(level, msg) {
            console.log(`[Mock LogJS] ${level}: ${msg}`);
        },

        async RenameFile(oldPath, newPath) {
            console.log('Mock RenameFile called:', oldPath, '->', newPath);
            return true;
        },

        async UpdateLinkToLatest(sourceDocID, targetDocID) {
            console.log('Mock UpdateLinkToLatest called:', sourceDocID, targetDocID);
            return true;
        },

        async SaveEventLogs() {
            return true;
        }
    });
}
