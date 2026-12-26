import { useUIStore } from '../stores/ui-store';
import type { InstagramDraftFile, WailsAppAPI } from '../types/wails-api';

const CHANNEL = 'karte.postlab.file.v1';

/** Owns the editor lifecycle and native file dialogs．Rendering belongs to KarteRenderer． */
export class PostLab {
    private frame: HTMLIFrameElement | null = null;
    private unsubscribe: (() => void) | null = null;
    private destroyed = false;
    private fileDialogOpen = false;

    constructor(private readonly api: WailsAppAPI) {}

    init(): void {
        window.addEventListener('message', this.onMessage);
        this.unsubscribe = useUIStore.subscribe(state => {
            if (state.activeTab === 'postlab') this.mount();
        });
        if (useUIStore.getState().activeTab === 'postlab') this.mount();
    }

    private mount(): void {
        if (this.frame || this.destroyed) return;
        const target = document.getElementById('postlab-tab');
        if (!target) return;
        this.frame = document.createElement('iframe');
        this.frame.title = 'Instagram 投稿シミュレータ';
        this.frame.className = 'postlab-frame';
        this.frame.src = '/postlab/index.html';
        target.replaceChildren(this.frame);
    }

    private onMessage = async (event: MessageEvent): Promise<void> => {
        if (!this.frame || event.source !== this.frame.contentWindow || event.origin !== window.location.origin) return;
        const data = event.data;
        if (!data || data.channel !== CHANNEL || typeof data.id !== 'string' || data.id.length > 100) return;
        if (!['draft', 'image', 'save-project', 'open-draft'].includes(data.operation)) return;
        const source = this.frame.contentWindow;
        const respond = (result: { path?: string; draft?: InstagramDraftFile | null; error?: string }) => {
            if (!this.destroyed) source?.postMessage({ channel: CHANNEL, id: data.id, ...result }, event.origin === 'null' ? '*' : event.origin);
        };
        if (this.fileDialogOpen) { respond({ error: 'ファイル選択ダイアログが開いています．' }); return; }
        this.fileDialogOpen = true;
        try {
            if (data.operation === 'open-draft') {
                if (!this.api.OpenInstagramDraftFile) throw new Error('下書きを開けません．');
                respond({ draft: await this.api.OpenInstagramDraftFile() });
                return;
            }
            let path: string;
            if (data.operation === 'draft') {
                if (typeof data.content !== 'string' || data.content.length > 1024 * 1024 || !this.api.SaveInstagramDraft) throw new Error('下書きを保存できません．');
                path = await this.api.SaveInstagramDraft(data.content);
            } else if (data.operation === 'save-project') {
                if (typeof data.filename !== 'string' || typeof data.content !== 'string' || data.content.length > 1024 * 1024 ||
                    !Array.isArray(data.sources) || data.sources.length > 20 || !data.sources.every((item: unknown) => typeof item === 'string') ||
                    data.sources.reduce((total: number, item: string) => total + item.length, 0) > 64 * 1024 * 1024 + 40 || !this.api.SaveInstagramProject) {
                    throw new Error('画像付き下書きを保存できません．');
                }
                path = await this.api.SaveInstagramProject(data.filename, data.content, data.sources);
            } else {
                if (typeof data.content !== 'string' || data.content.length > 24 * 1024 * 1024 || typeof data.filename !== 'string' || !this.api.SaveInstagramImage) throw new Error('画像を保存できません．');
                path = await this.api.SaveInstagramImage(data.filename, data.content);
            }
            respond({ path });
        } catch (error) {
            respond({ error: error instanceof Error ? error.message : String(error) });
        } finally { this.fileDialogOpen = false; }
    };

    destroy(): void {
        this.destroyed = true;
        this.unsubscribe?.();
        window.removeEventListener('message', this.onMessage);
        this.frame?.remove();
        this.frame = null;
    }
}
