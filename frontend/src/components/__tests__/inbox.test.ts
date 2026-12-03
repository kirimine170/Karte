import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import html from '../../../index.html?raw';
import { Inbox } from '../inbox';
import type { EphyInbox, EphyProposal, InboxItem, WailsAppAPI } from '../../types/wails-api';

const timestamp = '2026-01-01T09:30:00Z';
const letter: InboxItem = {
    id: 'synthetic', path: 'content/inbox/2026-01/synthetic/message.md',
    from: { id: 'テスト差出人', type: 'agent' },
    subject: 'テストのお知らせ', received_at: timestamp,
    state: { read: false, trashed: false, status: 'inbox', read_at: timestamp, trashed_at: timestamp, status_at: timestamp },
    body: '\uFEFF---\r\ntitle: テストのお知らせ\r\nfrom: テスト差出人\r\nsensitivity: confidential\r\n---\r\n**本文の見本**\n\n<script>隠す内容</script>\n\n![画像](https://example.invalid/image.png)',
    metadata: { visibility: ['internal', 'public', 'restricted'], sensitivity: 'confidential', labels: ['見本'] },
    events: [{ type: 'received', at: timestamp, actor: 'テスト差出人', before_sha256: '', after_sha256: '' }],
};

let inbox: Inbox;
let panel: HTMLDialogElement;
let toolbar: HTMLButtonElement;
let current: InboxItem;
let proposals: EphyProposal[];
const openReview = vi.fn();
const openDocument = vi.fn();

function folder(name: string): void {
    panel.querySelector<HTMLButtonElement>(`[data-folder="${name}"]`)!.click();
}

function item(id = letter.id): HTMLButtonElement | null {
    return panel.querySelector<HTMLButtonElement>(`[data-item="${id}"]`);
}

function action(label: string): HTMLButtonElement | undefined {
    return [...panel.querySelectorAll<HTMLButtonElement>('[data-inbox-detail] button')]
        .find((node) => node.textContent === label);
}

function summary(item: InboxItem): InboxItem {
    return { ...item, state: { ...item.state }, body: '', metadata: null, events: null };
}

let api: ReturnType<typeof mockApi>;
function mockApi() {
    return {
        ListInbox: vi.fn(async () => current.state.trashed ? [] : [
            summary(current),
            summary({ ...current, id: 'filed', subject: 'ファイル済みの見本', state: { ...current.state, status: 'filed' } }),
        ]),
        ListInboxTrash: vi.fn(async () => current.state.trashed ? [summary(current)] : []),
        ReadInboxItem: vi.fn(async () => structuredClone(current)),
        ListEphyProposals: vi.fn(async (): Promise<EphyInbox> => ({
            proposals: proposals.map((proposal) => ({
                proposal,
                current_content: '',
                proposed_content: proposal.proposed_body,
                diff: '',
                current_sha256: null,
                resolved_doc_id: 'fixture',
                resolved_relative_path: 'content/fixture.md',
                routing_reason: '',
                placement_alternatives: [],
                content_warnings: [],
            })),
            errors: [],
        })),
        MarkInboxRead: vi.fn(async (_id: string, read: boolean) => { current.state.read = read; }),
        TrashInboxItem: vi.fn(async () => { current.state.trashed = true; }),
        RestoreInboxItem: vi.fn(async () => { current.state.trashed = false; }),
    };
}

beforeEach(() => {
    const template = new DOMParser().parseFromString(html, 'text/html');
    toolbar = template.querySelector<HTMLButtonElement>('#inboxBtn')!;
    panel = template.querySelector<HTMLDialogElement>('#inboxPanel')!;
    document.body.append(toolbar, panel);
    panel.showModal = () => { panel.open = true; };
    panel.close = () => { panel.open = false; panel.dispatchEvent(new Event('close')); };
    current = structuredClone(letter);
    proposals = [];
    openReview.mockClear();
    openDocument.mockReset();
    api = mockApi();
    inbox = new Inbox(api as unknown as WailsAppAPI, openReview, openDocument);
    inbox.init();
});

afterEach(() => {
    inbox.destroy();
    toolbar.remove();
    panel.remove();
    vi.useRealTimers();
});

it('lists inbox summaries, counts unread messages and shows the sender and history on open', async () => {
    await vi.waitFor(() => expect(toolbar.getAttribute('aria-label')).toContain('未読 1件'));
    toolbar.click();
    expect(item()?.textContent).toContain('テスト差出人');
    expect(item()?.textContent).toContain('テストのお知らせ');
    expect(item('filed')).toBeNull();
    expect(api.ReadInboxItem).not.toHaveBeenCalled();

    item()!.click();
    await vi.waitFor(() => expect(action('未読に戻す')).toBeDefined());
    expect(api.ReadInboxItem).toHaveBeenCalledWith(letter.id);
    expect(api.MarkInboxRead).toHaveBeenCalledWith(letter.id, true);
    const detail = panel.querySelector('[data-inbox-detail]')!;
    expect(detail.textContent).toContain('差出人  テスト差出人');
    expect(detail.textContent).toContain('公開範囲  内部向け、公開、閲覧制限あり');
    expect(detail.textContent).toContain('機密度  機密');
    expect(detail.querySelector('.inbox-body')?.textContent).not.toMatch(/title:|from:|sensitivity:/);
    expect(panel.querySelector('[data-folder="sent"], [data-folder="threads"]')).toBeNull();
    expect(detail.textContent).toContain('ラベル  見本');
    expect(detail.querySelector('ol li')?.textContent).toContain('受信');
    expect(detail.querySelector('strong')?.textContent).toBe('本文の見本');
    expect(detail.querySelector('script, img')).toBeNull();
    await vi.waitFor(() => expect(toolbar.getAttribute('aria-label')).toContain('未読 0件'));

    action('未読に戻す')!.click();
    await vi.waitFor(() => expect(toolbar.getAttribute('aria-label')).toContain('未読 1件'));
    expect(api.MarkInboxRead).toHaveBeenLastCalledWith(letter.id, false);
});

it('keeps a body that starts with a markdown divider, not a document header', async () => {
    current.body = '---\n\n大切な本文\n\n---\n\n続きの文';
    toolbar.click();
    item()!.click();
    await vi.waitFor(() => expect(action('未読に戻す')).toBeDefined());
    const text = panel.querySelector('[data-inbox-detail]')!.textContent ?? '';
    expect(text).toContain('大切な本文');
    expect(text).toContain('続きの文');
});

it.each(['inbox', 'trash'])('opens a message from %s in the editor', async (source) => {
    current.state.trashed = source === 'trash';
    openDocument.mockImplementation(() => {
        expect(panel.open).toBe(false);
        expect(current.state.read).toBe(source === 'inbox');
    });
    toolbar.click();
    folder(source);
    await vi.waitFor(() => expect(item()).not.toBeNull());
    item()!.click();
    await vi.waitFor(() => expect(action('Karteで編集')?.disabled).toBe(false));
    action('Karteで編集')!.click();
    expect(openDocument).toHaveBeenCalledExactlyOnceWith(letter.path);
    if (source === 'inbox') {
        expect(api.MarkInboxRead).toHaveBeenCalledExactlyOnceWith(letter.id, true);
    } else {
        expect(api.MarkInboxRead).not.toHaveBeenCalled();
    }
});

it('opens the chosen pending proposal in the existing review and moves mail to and from trash', async () => {
    proposals = [{
        schema_version: '1.1',
        candidate_id: 'pending',
        operation: 'create',
        target_doc_id: null,
        target_relative_path: null,
        base_sha256: null,
        append_position: null,
        placement: {
            project: 'fixture', kind: 'note', year_month: '2026-01', confidence: 0.5,
            preferred_filename: 'fixture.md', candidates: [], consultation_required: true, consultation_question: null,
        },
        source_refs: [],
        proposed_frontmatter: { title: '確認する見本' },
        proposed_body: '候補の本文',
        sensitivity: 'confidential',
        created_at: timestamp,
    }];
    toolbar.click();
    folder('review');
    await vi.waitFor(() => expect(item('pending')?.textContent).toContain('確認する見本'));
    item('pending')!.click();
    expect(panel.querySelector('[data-inbox-detail]')?.textContent).toContain('候補の本文');
    expect(api.ReadInboxItem).not.toHaveBeenCalled();
    action('候補レビューで開く')!.click();
    expect(openReview).toHaveBeenCalledWith('pending');
    expect(panel.open).toBe(false);

    toolbar.click();
    folder('inbox');
    item()!.click();
    await vi.waitFor(() => expect(action('未読に戻す')).toBeDefined());
    action('ゴミ箱に移す')!.click();
    await vi.waitFor(() => expect(item()).toBeNull());
    expect(api.TrashInboxItem).toHaveBeenCalledWith(letter.id);

    folder('trash');
    expect(item()?.textContent).toContain('テストのお知らせ');
    item()!.click();
    await vi.waitFor(() => expect(action('ゴミ箱から戻す')).toBeDefined());
    action('ゴミ箱から戻す')!.click();
    await vi.waitFor(() => expect(item()).toBeNull());
    expect(api.RestoreInboxItem).toHaveBeenCalledWith(letter.id);
    folder('inbox');
    expect(item()).not.toBeNull();
});

it('links to review notices when the existing policy withholds a proposal', async () => {
    api.ListEphyProposals.mockResolvedValue({
        proposals: [],
        errors: [{ filename: 'synthetic.json', code: 'proposal_policy_denied', message: 'Unavailable' }],
    });
    toolbar.click();
    folder('review');
    const notice = () => [...panel.querySelectorAll<HTMLButtonElement>('[data-inbox-list] button')]
        .find((node) => node.textContent === '候補レビューのお知らせを見る');
    await vi.waitFor(() => expect(notice()).toBeDefined());
    notice()!.click();
    expect(openReview).toHaveBeenCalledWith(undefined);
    expect(api.ReadInboxItem).not.toHaveBeenCalled();
});

it('refreshes all three folders while open', async () => {
    toolbar.click();
    await vi.waitFor(() => expect(item()).not.toBeNull());
    const calls = api.ListInboxTrash.mock.calls.length;
    current.subject = '新着の見本';
    await vi.waitFor(() => expect(item()?.textContent).toContain('新着の見本'), { timeout: 6500 });
    expect(api.ListInboxTrash.mock.calls.length).toBeGreaterThan(calls);
    expect(api.ListEphyProposals.mock.calls.length).toBeGreaterThan(calls);
}, 8000);
