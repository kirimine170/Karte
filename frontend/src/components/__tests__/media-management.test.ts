import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import markup from '../../../index.html?raw';
import { CsvGallery } from '../csv-gallery';
import { EditorLayout } from '../editor-layout';
import { ImageGallery } from '../image-gallery';
import { ModalHost } from '../modal-host';
import { Rail } from '../rail';
import { Topbar } from '../topbar';
import { useDocStore, useModalStore, useUIStore } from '../../stores/index';
import { updateDocumentPreview } from '../../utils/preview-renderer';
import type { WailsAppAPI } from '../../types/wails-api';

const imagePath = 'data/image/photo.webp';
const csvPath = 'data/csv/table.csv';
const row = (path: string) => ({ path, name: path.slice(path.lastIndexOf('/') + 1), modTime: '', size: 0 });
const element = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const button = (selector: string) => document.querySelector<HTMLButtonElement>(selector)!;

async function submitName(name: string): Promise<void> {
    const dialog = element<HTMLDialogElement>('mediaRenameDialog');
    expect(dialog.open).toBe(true);
    dialog.querySelector('input')!.value = name;
    dialog.close('rename');
}

describe('media management', () => {
    const components: { destroy(): void }[] = [];
    let api: ReturnType<typeof mockApi>;
    let confirm: ReturnType<typeof vi.spyOn>;

    function mockApi() {
        return {
            GetImageList: vi.fn(async () => [row(imagePath), row('data/image/other.webp')]),
            GetImageFileURL: vi.fn(async () => 'data:image/webp;base64,'),
            GetCsvList: vi.fn(async () => [row(csvPath), row('data/csv/other.csv')]),
            GetCsvFile: vi.fn(async (_path: string) => [['column'], ['value']]),
            LoadFile: vi.fn(async (_path: string) => ''),
            PreviewMarkdownForPath: vi.fn(async (_path: string, markdown: string) => markdown),
            SaveCsvFile: vi.fn(async (_path: string, _data: string[][]) => {}),
            ImportCsvBase64: vi.fn(async () => 'data/csv/added.csv'),
            ImportImageBase64: vi.fn(async () => 'data/image/added.webp'),
            RenameCsvFile: vi.fn(async () => 'data/csv/renamed.csv'),
            RenameImageFile: vi.fn(async () => 'data/image/renamed.webp'),
            DeleteCsvFile: vi.fn(async () => {}),
            DeleteImageFile: vi.fn(async () => {}),
        };
    }

    beforeEach(async () => {
        document.body.innerHTML = new DOMParser().parseFromString(markup, 'text/html').body.innerHTML;
        useUIStore.setState({ homeVisible: true, activeTab: 'editor', imageGalleryVisible: false, csvGalleryVisible: false });
        useDocStore.setState({ currentPath: '', hasUnsavedChanges: false, markdownContent: '', previewHtml: '' });
        useModalStore.getState().hideCsvEditModal();
        confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
        const dialog = element<HTMLDialogElement>('mediaRenameDialog');
        dialog.showModal ??= () => { dialog.open = true; };
        dialog.close ??= (value = '') => {
            dialog.returnValue = value;
            dialog.open = false;
            dialog.dispatchEvent(new Event('close'));
        };
        vi.stubGlobal('IntersectionObserver', class {
            observe() {}
            disconnect() {}
        });
        api = mockApi();
        const wails = api as unknown as WailsAppAPI;
        const editor = new EditorLayout(wails);
        const rail = new Rail();
        const topbar = new Topbar(wails);
        const images = new ImageGallery(wails);
        const csvs = new CsvGallery(wails);
        const modal = new ModalHost(wails);
        for (const component of [editor, topbar, rail, images, csvs, modal]) {
            component.init();
            components.push(component);
        }
        await vi.waitFor(() => expect(document.querySelectorAll('.image-card')).toHaveLength(2));
    });

    afterEach(() => {
        for (const component of components.splice(0).reverse()) component.destroy();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it('opens both gallery views from the rail and preserves the other menu', () => {
        const images = button('[data-rail="image"]');
        const csvs = button('[data-rail="csv"]');
        images.click();
        expect(element('contentArea').classList.contains('media-view')).toBe(true);
        expect(element('imageGalleryContainer').style.display).toBe('flex');
        expect(element('csvGalleryContainer').style.display).toBe('none');
        expect(images.getAttribute('aria-current')).toBe('page');

        csvs.click();
        expect(element('csvGalleryContainer').style.display).toBe('flex');
        expect(element('imageGalleryContainer').style.display).toBe('none');
        expect(csvs.getAttribute('aria-current')).toBe('page');
        expect(images.hasAttribute('aria-current')).toBe(false);

        element('csvToggle').click();
        expect(element('contentArea').classList.contains('media-view')).toBe(false);
        expect(element('csvGalleryContainer').style.display).toBe('none');
        element('csvToggle').click();
        element('galleryToggle').click();
        expect(element('csvGalleryContainer').style.display).toBe('flex');
        expect(element('imageGalleryContainer').style.display).toBe('flex');
    });

    it('filters filenames and imports selected files', async () => {
        for (const [id, file, selector, importCall] of [
            ['image', 'photo.webp', '.image-card figcaption', api.ImportImageBase64],
            ['csv', 'table.csv', '.csv-name', api.ImportCsvBase64],
        ] as const) {
            const search = element<HTMLInputElement>(id + 'Search');
            search.value = file.toUpperCase();
            search.dispatchEvent(new Event('input'));
            await vi.waitFor(() => expect(Array.from(document.querySelectorAll(selector), node => node.textContent))
                .toEqual([file]));
            const picker = element<HTMLInputElement>(id + 'FilePicker');
            Object.defineProperty(picker, 'files', { value: [new File(['test'], file)] });
            picker.dispatchEvent(new Event('change'));
            await vi.waitFor(() => expect(importCall).toHaveBeenCalledWith(file, 'dGVzdA=='));
        }
    });

    it('opens CSV with one click and refreshes after saving', async () => {
        button(`.csv-item[data-csv-path="${csvPath}"] .csv-open`).click();
        await vi.waitFor(() => expect(element('csvEditModal').style.display).toBe('flex'));
        expect(api.GetCsvFile).toHaveBeenCalledExactlyOnceWith(csvPath);
        document.querySelector('#csvEditTableBody td')!.textContent = 'edited';
        api.GetCsvList.mockClear();
        element('csvSaveBtn').click();
        await vi.waitFor(() => expect(api.GetCsvList).toHaveBeenCalledOnce());
        expect(api.SaveCsvFile).toHaveBeenCalledExactlyOnceWith(csvPath, [['column'], ['edited']]);
        expect(element('csvEditModal').style.display).toBe('none');
    });

    it('keeps CSV dragging separate from opening and exposes the editor during a drag', () => {
        button('[data-rail="csv"]').click();
        const item = document.querySelector(`.csv-item[data-csv-path="${csvPath}"]`)!;
        const setData = vi.fn();
        const start = new Event('dragstart', { bubbles: true });
        Object.defineProperty(start, 'dataTransfer', { value: { setData } });
        item.dispatchEvent(start);
        expect(setData).toHaveBeenCalledWith('text/plain', csvPath);
        expect(useUIStore.getState().activeTab).toBe('editor');
        expect(element('csvGalleryContainer').style.display).toBe('flex');
        item.dispatchEvent(new Event('dragend', { bubbles: true }));
        expect(api.GetCsvFile).not.toHaveBeenCalled();
    });

    it('renames and confirms deletion from both galleries', async () => {
        for (const [selector, path, name, rename, remove, list] of [
            ['.image-card[data-image-path]', imagePath, 'renamed.webp', api.RenameImageFile, api.DeleteImageFile, api.GetImageList],
            ['.csv-item[data-csv-path]', csvPath, 'renamed.csv', api.RenameCsvFile, api.DeleteCsvFile, api.GetCsvList],
        ] as const) {
            const renamedPath = path.slice(0, path.lastIndexOf('/') + 1) + name;
            list.mockResolvedValueOnce([row(renamedPath)]);
            button(`${selector} [data-media-action="rename"]`).click();
            await submitName(name);
            await vi.waitFor(() => expect(rename).toHaveBeenCalledWith(path, name));
            await vi.waitFor(() => expect(list).toHaveBeenCalledTimes(2));

            const deleteButton = `${selector.slice(0, -1)}="${renamedPath}"] [data-media-action="delete"]`;
            await vi.waitFor(() => {
                expect(button(deleteButton)).toBeTruthy();
                expect(button(deleteButton).closest('[aria-busy="true"]')).toBeNull();
            });
            confirm.mockReturnValueOnce(false).mockReturnValueOnce(true);
            button(deleteButton).click();
            expect(remove).not.toHaveBeenCalled();
            button(deleteButton).click();
            await vi.waitFor(() => expect(remove).toHaveBeenCalledExactlyOnceWith(renamedPath));
        }
        expect(api.GetCsvFile).not.toHaveBeenCalled();
    });

    it.each(['save', 'gallery rename', 'gallery delete', 'modal rename', 'modal delete'] as const)(
        'refreshes the open preview after CSV %s',
        async (action) => {
            const path = 'content/note.md';
            const renamed = 'data/csv/renamed.csv';
            const note = `# Draft\n\n    @import ${csvPath}`;
            const dirty = !action.endsWith('rename');
            const csvs = new Map([[csvPath, [['column'], ['value']]]]);
            const log = vi.spyOn(console, 'error').mockImplementation(() => {});
            api.GetCsvFile.mockImplementation(async (name) => {
                const rows = csvs.get(name);
                if (!rows) throw new Error('missing CSV');
                return rows;
            });
            api.LoadFile.mockImplementation(async () => note.replace(csvPath, renamed));
            api.SaveCsvFile.mockImplementation(async (name, rows) => { csvs.set(name, rows); });
            api.RenameCsvFile.mockImplementation(async () => {
                csvs.delete(csvPath);
                csvs.set(renamed, [['column'], ['renamed value']]);
                return renamed;
            });
            api.DeleteCsvFile.mockImplementation(async () => { csvs.delete(csvPath); });
            useDocStore.setState({ currentPath: path, markdownContent: note, hasUnsavedChanges: dirty });
            await updateDocumentPreview(api as unknown as WailsAppAPI);
            expect(useDocStore.getState().previewHtml).toContain('<td>value</td>');
            api.GetCsvList.mockClear();

            const openModal = !action.startsWith('gallery');
            if (openModal) {
                button(`.csv-item[data-csv-path="${csvPath}"] .csv-open`).click();
                await vi.waitFor(() => expect(element('csvEditModal').style.display).toBe('flex'));
            }
            if (action === 'save') {
                document.querySelector('#csvEditTableBody td')!.textContent = 'edited';
                element('csvSaveBtn').click();
            } else {
                const rename = action.endsWith('rename');
                confirm.mockReturnValue(true);
                const galleryAction = `.csv-item[data-csv-path="${csvPath}"] [data-media-action="${rename ? 'rename' : 'delete'}"]`;
                const control = openModal ? element(rename ? 'csvRenameBtn' : 'csvTrashBtn') : button(galleryAction);
                control.click();
                if (rename) await submitName('renamed.csv');
            }

            await vi.waitFor(() => {
                expect(api.GetCsvList).toHaveBeenCalledOnce();
                const { previewHtml } = useDocStore.getState();
                expect(previewHtml).toContain('# Draft');
                expect(previewHtml).not.toContain('<td>value</td>');
                if (action === 'save') expect(previewHtml).toContain('<td>edited</td>');
                else if (!dirty) expect(previewHtml).toContain('<td>renamed value</td>');
                else expect(previewHtml).not.toContain('<table>');
            });
            expect(useDocStore.getState()).toMatchObject({
                markdownContent: dirty ? note : note.replace(csvPath, renamed),
                hasUnsavedChanges: dirty,
            });
            expect(api.LoadFile).toHaveBeenCalledTimes(dirty ? 0 : 1);
            if (dirty && action !== 'save') expect(log).toHaveBeenCalledWith('Failed to resolve CSV import:', expect.any(Error));
        },
    );

    it('keeps edited cells when the CSV is renamed and deletes the renamed file after confirmation', async () => {
        button(`.csv-item[data-csv-path="${csvPath}"] .csv-open`).click();
        await vi.waitFor(() => expect(element('csvEditModal').style.display).toBe('flex'));
        document.querySelector('#csvEditTableBody td')!.textContent = 'draft';
        element('csvRenameBtn').click();
        await submitName('renamed.csv');
        await vi.waitFor(() => expect(element('csvEditFileName').textContent).toBe('data/csv/renamed.csv'));
        expect(document.querySelector('#csvEditTableBody td')!.textContent).toBe('draft');
        expect(api.SaveCsvFile).not.toHaveBeenCalled();

        element('csvTrashBtn').click();
        expect(api.DeleteCsvFile).not.toHaveBeenCalled();
        confirm.mockReturnValueOnce(true);
        element('csvTrashBtn').click();
        await vi.waitFor(() => expect(element('csvEditModal').style.display).toBe('none'));
        expect(api.DeleteCsvFile).toHaveBeenCalledExactlyOnceWith('data/csv/renamed.csv');
    });
});
