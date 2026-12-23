import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getByRole, within } from '@testing-library/dom';
import markup from '../../../index.html?raw';
import { Home } from '../home';
import { Rail } from '../rail';
import { useDocStore, useUIStore } from '../../stores/index';

const files = Array.from({ length: 8 }, (_, i) => ({
    path: i < 2 ? `content/shared/drafts/${i}.md` : `content/notes/${i}.md`,
    title: `文書 ${i}`,
}));

let home: Home;
let rail: Rail;
let view: HTMLElement;
let nav: HTMLElement;
let openDocument: ReturnType<typeof vi.fn<(path: string) => Promise<boolean>>>;

beforeEach(() => {
    document.body.innerHTML = new DOMParser().parseFromString(markup, 'text/html').body.innerHTML;
    useUIStore.setState({ homeVisible: true, activeTab: 'editor', sidebarVisible: true });
    useDocStore.setState({ files: [], searchQuery: '', currentPath: '' });
    openDocument = vi.fn(async (path: string) => {
        useDocStore.getState().setCurrentPath(path);
        return true;
    });
    rail = new Rail();
    rail.init();
    home = new Home(openDocument, (count) => rail.setUnread(count));
    home.init();
    view = document.getElementById('homeView')!;
    nav = getByRole(document.body, 'navigation', { name: '主な画面' });
});

afterEach(() => {
    home.destroy();
    rail.destroy();
});

describe('Home', () => {
    it('shows the five blocks, falls back to the file list, and opens a document', () => {
        expect(within(view).getByRole('heading', { name: '最近の文書' })).toBeTruthy();
        for (const name of ['受信箱', 'コルクボード', '会計', '共有フォルダ']) {
            expect(within(view).getByRole('button', { name })).toBeTruthy();
        }
        expect(view.querySelector('#homeFolders')?.textContent).toBe('共有フォルダはありません．');
        useDocStore.getState().setFiles(files);
        expect(view.querySelector('#homeFolders')?.textContent).toBe('1 件のフォルダ');
        expect(view.querySelectorAll('#homeRecent li')).toHaveLength(6);
        view.querySelector<HTMLButtonElement>('#homeRecent button')!.click();
        expect(openDocument).toHaveBeenCalledWith(files[0]!.path, expect.any(Function));
        expect(view.hidden).toBe(true);
    });

    it('keeps six unique recent paths and restores their titles from the file list', () => {
        useDocStore.getState().setFiles(files);
        for (const file of [...files, files[2]!]) useDocStore.getState().setCurrentPath(file.path);
        const expected = [2, 7, 6, 5, 4, 3];
        expect(JSON.parse(localStorage.getItem('karte.recentDocs')!)).toEqual(expected.map((i) => files[i]!.path));
        home.destroy();
        useUIStore.getState().setHomeVisible(true);
        home = new Home(openDocument, () => {});
        home.init();
        expect([...view.querySelectorAll('#homeRecent button span')].map((item) => item.textContent))
            .toEqual(expected.map((i) => files[i]!.title));
    });

    it('reuses the inbox badge and open button', async () => {
        const inbox = document.querySelector<HTMLButtonElement>('#inboxBtn')!;
        const badge = inbox.querySelector<HTMLElement>('[data-inbox-count]')!;
        const openInbox = vi.fn();
        inbox.addEventListener('click', openInbox);
        badge.textContent = '3';
        badge.hidden = false;
        await vi.waitFor(() => expect(view.querySelector('#homeUnread')?.textContent).toBe('未読 3 件'));
        const railInbox = within(nav).getByRole('button', { name: '受信箱' });
        expect(railInbox.hasAttribute('data-unread')).toBe(true);
        within(view).getByRole('button', { name: '受信箱' }).click();
        railInbox.click();
        expect(openInbox).toHaveBeenCalledTimes(2);
        badge.hidden = true;
        await vi.waitFor(() => expect(railInbox.hasAttribute('data-unread')).toBe(false));
    });

    it('hides and restores the matching rail button and card without changing the active tab', async () => {
        useUIStore.getState().setActiveTab('accounting');
        const tab = document.querySelector<HTMLButtonElement>('.tabs [data-tab="accounting"]')!;
        const card = view.querySelector<HTMLButtonElement>('[data-needs-tab="accounting"]')!;
        const icon = nav.querySelector<HTMLButtonElement>('[data-needs-tab="accounting"]')!;
        tab.hidden = true;
        await vi.waitFor(() => {
            expect(card.hidden).toBe(true);
            expect(icon.hidden).toBe(true);
        });
        expect(useUIStore.getState().activeTab).toBe('accounting');
        tab.hidden = false;
        await vi.waitFor(() => {
            expect(card.hidden).toBe(false);
            expect(icon.hidden).toBe(false);
        });
    });
});

describe('Rail', () => {
    it('labels every icon and marks the current page as the user switches views', () => {
        const labels = ['ホーム', 'ファイル', '受信箱', 'コルクボード', '会計', '画像', '表（CSV）', 'グラフ'];
        const buttons = within(nav).getAllByRole('button');
        expect(buttons.map((button) => button.title)).toEqual(labels);
        expect(buttons.map((button) => button.getAttribute('aria-label'))).toEqual(labels);

        const homeButton = within(nav).getByRole('button', { name: 'ホーム' });
        homeButton.click();
        expect(homeButton.getAttribute('aria-current')).toBe('page');
        expect(view.hidden).toBe(false);

        const graphButton = within(nav).getByRole('button', { name: 'グラフ' });
        graphButton.click();
        expect(graphButton.getAttribute('aria-current')).toBe('page');
        expect(homeButton.hasAttribute('aria-current')).toBe(false);
        expect(view.hidden).toBe(true);

        homeButton.click();
        expect(view.hidden).toBe(false);
        expect(homeButton.getAttribute('aria-current')).toBe('page');
    });
});
