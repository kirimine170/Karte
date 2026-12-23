import { askFileName, bindFilePicker, confirmFileDelete, fileActionButtons, matchesFile, reportFileError } from './media-actions';
import { icon } from './icons';
import { BaseComponent } from './component-base';
import type { WailsAppAPI, CsvInfo } from '../types/wails-api';
import { useDocStore, useModalStore, useUIStore } from '../stores/index';
import { eventLogger } from '../utils/event-logger';
import { updateDocumentPreview } from '../utils/preview-renderer';

export class CsvGallery extends BaseComponent {
    private unsubscribe: (() => void)[] = [];
    private api: WailsAppAPI;
    private csvGalleryGrid: HTMLElement | null = null;
    private csvGalleryEmpty: HTMLElement | null = null;
    private csvGalleryRequestId = 0;
    private openRequest = 0;
    private csvs: CsvInfo[] = [];
    private search: HTMLInputElement | null = null;
    private changingFile = false;

    constructor(api: WailsAppAPI) {
        super();
        this.api = api;
    }

    init(): void {
        eventLogger.log('CsvGallery', 'init');

        this.csvGalleryGrid = document.getElementById('csvGalleryGrid');
        this.csvGalleryEmpty = document.getElementById('csvGalleryEmpty');
        this.search = document.querySelector('#csvSearch');
        if (this.search) {
            this.unsubscribe.push(this.addEventListener(this.search, 'input', () => this.renderCsvGallery()));
        }
        const onCsvChanged = () => void this.refreshAfterChange();
        const body = document.body;
        body.addEventListener('csv-changed', onCsvChanged);
        const unbindPicker = bindFilePicker('csvFilePicker',
            (name, data) => this.api.ImportCsvBase64(name, data), () => this.refresh());
        if (unbindPicker) this.unsubscribe.push(unbindPicker);
        this.unsubscribe.push(() => body.removeEventListener('csv-changed', onCsvChanged));

        this.setupGridListeners();
        void this.loadCsvGallery();
    }

    private setupGridListeners(): void {
        const grid = this.csvGalleryGrid;
        if (!grid) return;

        const findItem = (event: Event) => {
            const item = event.target instanceof Element ? event.target.closest<HTMLElement>('.csv-item') : null;
            return grid.contains(item) ? item : null;
        };

        this.unsubscribe.push(
            this.addEventListener(grid, 'click', (event) => {
                const item = findItem(event);
                if (!item) return;
                const { csvPath: path, csvName: name } = item.dataset;
                if (item.classList.contains('csv-create-item')) {
                    void this.createNewCsv();
                } else if (path && name !== undefined) {
                    const action = (event.target as Element).closest<HTMLElement>('[data-media-action]')?.dataset.mediaAction;
                    if (action) void this.changeFile(action, path, name);
                    else if (!event.detail || event.detail === 1) void this.openCsvEditModal(path);
                }
            }),
            this.addEventListener(grid, 'dragstart', (event) => {
                const item = findItem(event);
                if (!item || !event.dataTransfer) return;
                const { csvPath: path, csvName: name } = item.dataset;
                if (!path || name === undefined) return;

                const data = { type: 'csv', path, name };
                event.dataTransfer.effectAllowed = 'copy';
                event.dataTransfer.setData('text/plain', path);
                event.dataTransfer.setData('application/json', JSON.stringify(data));
                (window as any).currentDragCsvData = data;
                item.style.opacity = '0.5';
                const ui = useUIStore.getState();
                if (ui.activeTab === 'csv') {
                    ui.setCsvGalleryVisible(true);
                    ui.setActiveTab('editor');
                }
            }),
            this.addEventListener(grid, 'dragend', (event) => {
                const item = findItem(event);
                if (item?.dataset.csvPath) {
                    item.style.opacity = '1';
                    (window as any).currentDragCsvData = null;
                }
            })
        );
    }

    private async loadCsvGallery(): Promise<void> {
        if (!this.csvGalleryGrid || !this.api.GetCsvList) {
            return;
        }

        const requestId = ++this.csvGalleryRequestId;

        try {
            eventLogger.log('CsvGallery', 'load-gallery-start');
            const csvs = (await this.api.GetCsvList()) ?? [];
            if (requestId !== this.csvGalleryRequestId) {
                return;
            }
            eventLogger.log('CsvGallery', 'load-gallery-success', { count: csvs.length });
            this.csvs = csvs;
            this.renderCsvGallery();
        } catch (error) {
            if (requestId !== this.csvGalleryRequestId) return;
            console.error('Failed to load CSV gallery:', error);
            eventLogger.log('CsvGallery', 'load-gallery-error', { error: String(error) });
            this.csvs = [];
            this.renderCsvGallery();
        }
    }

    private renderCsvGallery(): void {
        const grid = this.csvGalleryGrid;
        if (!grid || !this.csvGalleryEmpty) {
            return;
        }

        (window as any).currentDragCsvData = null;
        this.csvGalleryGrid.innerHTML = '';

        const createItem = this.createElement<HTMLButtonElement>('button', 'csv-item csv-create-item');
        const createIcon = this.createElement('div', 'csv-create-icon');
        createIcon.innerHTML = icon('plus', 16);
        createIcon.setAttribute('aria-hidden', 'true');
        createItem.append(createIcon, document.createTextNode('新規CSV作成'));
        createItem.type = 'button';
        this.csvGalleryGrid.appendChild(createItem);

        const csvs = this.csvs.filter(csv => matchesFile(csv.name, this.search));
        if (csvs.length === 0) {
            this.csvGalleryEmpty.textContent = this.search?.value.trim() ? '一致するCSVがありません' : 'CSVファイルがありません';
            this.csvGalleryEmpty.style.display = 'block';
            this.csvGalleryGrid.style.display = 'grid';
            return;
        }

        this.csvGalleryEmpty.style.display = 'none';
        this.csvGalleryGrid.style.display = 'grid';

        csvs.forEach((csv) => {
            const item = this.createElement('div', 'csv-item');
            const open = this.createElement<HTMLButtonElement>('button', 'csv-open');
            open.type = 'button';
            const glyph = this.createElement('span', 'csv-icon');
            glyph.innerHTML = icon('file-spreadsheet', 16);
            glyph.setAttribute('aria-hidden', 'true');
            open.append(glyph, this.createElement('span', 'csv-name', csv.name));
            item.append(open, fileActionButtons(csv.name));
            item.setAttribute('data-csv-path', csv.path);
            item.setAttribute('data-csv-name', csv.name);

            item.draggable = true;
            grid.appendChild(item);
        });
    }

    private async createNewCsv(): Promise<void> {
        const defaultData = [
            ['列1', '列2', '列3'],
            ['', '', ''],
            ['', '', ''],
        ];

        try {
            const suffix = crypto.getRandomValues(new Uint32Array(2)).join('-');
            const filename = `data-${Date.now()}-${suffix}.csv`;
            const path = `data/csv/${filename}`;

            await this.api.SaveCsvFile(path, defaultData);
            await this.refreshAfterChange();
            if (!this.csvGalleryGrid) return;
            await this.openCsvEditModal(path);
            if (!this.csvGalleryGrid) return;
            useUIStore.getState().setStatusMessage('新しいCSVファイルを作成しました', 3000);
        } catch (error) {
            if (!this.csvGalleryGrid) return;
            reportFileError('CSVファイルを作成できませんでした', error);
        }
    }

    private async openCsvEditModal(path: string): Promise<void> {
        const request = ++this.openRequest;
        try {
            const data = await this.api.GetCsvFile(path);
            if (!this.csvGalleryGrid || request !== this.openRequest) return;
            useModalStore.getState().showCsvEditModal(path, data ?? []);
        } catch (error) {
            if (!this.csvGalleryGrid || request !== this.openRequest) return;
            reportFileError('CSVファイルを読み込めませんでした', error);
        }
    }

    private async changeFile(action: string, path: string, name: string): Promise<void> {
        if (this.changingFile) return;
        this.changingFile = true;
        const grid = this.csvGalleryGrid;
        grid?.setAttribute('aria-busy', 'true');
        this.openRequest++;
        try {
            if (action === 'rename') {
                const next = await askFileName(name);
                if (!next) return;
                await this.api.RenameCsvFile(path, next);
            } else {
                if (!confirmFileDelete(name)) return;
                await this.api.DeleteCsvFile(path);
            }
            await this.refreshAfterChange();
        } catch (error) {
            reportFileError('CSVファイルを変更できませんでした', error);
        } finally {
            this.changingFile = false;
            grid?.removeAttribute('aria-busy');
        }
    }

    private async refreshAfterChange(): Promise<void> {
        const preview = useDocStore.getState().currentPath
            ? updateDocumentPreview(this.api, { reload: true }).catch(error => {
                console.error('Failed to refresh preview:', error);
            })
            : undefined;
        await Promise.all([this.refresh(), preview]);
    }

    async refresh(): Promise<void> {
        await this.loadCsvGallery();
    }

    destroy(): void {
        this.csvGalleryRequestId++;
        (window as any).currentDragCsvData = null;
        this.csvGalleryGrid = null;
        this.csvGalleryEmpty = null;
        this.unsubscribe.forEach((unsub) => unsub());
        this.unsubscribe = [];
    }
}
