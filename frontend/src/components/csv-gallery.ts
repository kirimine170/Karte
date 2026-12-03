import { icon } from './icons';
import { BaseComponent } from './component-base';
import type { WailsAppAPI, CsvInfo } from '../types/wails-api';
import { useModalStore, useUIStore } from '../stores/index';
import { eventLogger } from '../utils/event-logger';

export class CsvGallery extends BaseComponent {
    private unsubscribe: (() => void)[] = [];
    private api: WailsAppAPI;
    private csvGalleryGrid: HTMLElement | null = null;
    private csvGalleryEmpty: HTMLElement | null = null;
    private csvGalleryRequestId = 0;

    constructor(api: WailsAppAPI) {
        super();
        this.api = api;
    }

    init(): void {
        eventLogger.log('CsvGallery', 'init');

        this.csvGalleryGrid = document.getElementById('csvGalleryGrid');
        this.csvGalleryEmpty = document.getElementById('csvGalleryEmpty');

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
                if (findItem(event)?.classList.contains('csv-create-item')) {
                    void this.createNewCsv();
                }
            }),
            this.addEventListener(grid, 'dblclick', (event) => {
                const path = findItem(event)?.dataset.csvPath;
                if (path) void this.openCsvEditModal(path);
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
            const csvs = await this.api.GetCsvList();
            if (requestId !== this.csvGalleryRequestId) {
                return;
            }
            eventLogger.log('CsvGallery', 'load-gallery-success', { count: csvs.length });
            this.renderCsvGallery(csvs);
        } catch (error) {
            if (requestId !== this.csvGalleryRequestId) return;
            console.error('Failed to load CSV gallery:', error);
            eventLogger.log('CsvGallery', 'load-gallery-error', { error: String(error) });
            this.renderCsvGallery([]);
        }
    }

    private renderCsvGallery(csvs: CsvInfo[]): void {
        if (!this.csvGalleryGrid || !this.csvGalleryEmpty) {
            return;
        }

        (window as any).currentDragCsvData = null;
        this.csvGalleryGrid.innerHTML = '';

        const createItem = this.createElement('div', 'csv-item csv-create-item');
        const createIcon = this.createElement('div', 'csv-create-icon');
        createIcon.innerHTML = icon('plus', 16);
        createItem.appendChild(createIcon);
        createItem.title = '新規CSV作成';
        this.csvGalleryGrid.appendChild(createItem);

        if (!csvs || csvs.length === 0) {
            this.csvGalleryEmpty.style.display = 'block';
            this.csvGalleryGrid.style.display = 'grid';
            return;
        }

        this.csvGalleryEmpty.style.display = 'none';
        this.csvGalleryGrid.style.display = 'grid';

        csvs.forEach((csv) => {
            const item = this.createElement('div', 'csv-item');
            item.innerHTML = `
                <div class="csv-icon">${icon('file-spreadsheet', 16)}</div>
                <div class="csv-name">${csv.name}</div>
            `;
            item.setAttribute('data-csv-path', csv.path);
            item.setAttribute('data-csv-name', csv.name);

            item.draggable = true;
            this.csvGalleryGrid.appendChild(item);
        });
    }

    private async createNewCsv(): Promise<void> {
        const defaultData = [
            ['列1', '列2', '列3'],
            ['', '', ''],
            ['', '', ''],
        ];

        try {
            const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, -5);
            const filename = `data-${timestamp}.csv`;
            const path = `data/csv/${filename}`;

            await this.api.SaveCsvFile(path, defaultData);
            await this.loadCsvGallery();
            if (!this.csvGalleryGrid) return;
            await this.openCsvEditModal(path);
            if (!this.csvGalleryGrid) return;
            useUIStore.getState().setStatusMessage('新しいCSVファイルを作成しました', 3000);
        } catch (error) {
            if (!this.csvGalleryGrid) return;
            console.error('Failed to create CSV:', error);
            useUIStore.getState().setStatusMessage('CSVファイルの作成に失敗しました', 3000);
        }
    }

    private async openCsvEditModal(path: string): Promise<void> {
        try {
            const data = await this.api.GetCsvFile(path);
            if (!this.csvGalleryGrid) return;
            useModalStore.getState().showCsvEditModal(path, data);
        } catch (error) {
            if (!this.csvGalleryGrid) return;
            console.error('Failed to load CSV file:', error);
            useUIStore.getState().setStatusMessage('CSVファイルの読み込みに失敗しました', 3000);
        }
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
