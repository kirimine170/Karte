import { useDocStore, useUIStore } from '../stores/index';
import { readBase64 } from '../utils/editor-paste';

export function matchesFile(name: string, search?: HTMLInputElement | null): boolean {
    return name.toLowerCase().includes(search?.value.trim().toLowerCase() ?? '');
}

export function bindFilePicker(id: string, importFile: (name: string, data: string) => Promise<string>,
    refresh: () => Promise<void>): (() => void) | undefined {
    const input = document.getElementById(id) as HTMLInputElement | null;
    if (!input) return;
    const load = async () => {
        const file = input.files?.[0];
        if (!file || input.disabled) return;
        input.value = '';
        input.disabled = true;
        try {
            await importFile(file.name, await readBase64(file));
            await refresh();
        } catch (error) {
            reportFileError('ファイルを追加できませんでした', error);
        } finally {
            input.disabled = false;
        }
    };
    input.addEventListener('change', load);
    return () => input.removeEventListener('change', load);
}

export function fileActionButtons(name: string): HTMLElement {
    const actions = document.createElement('div');
    actions.className = 'media-actions';
    for (const [action, label] of [['rename', '名前を変更'], ['delete', '削除']] as const) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'btn';
        button.dataset.mediaAction = action;
        button.textContent = label;
        button.setAttribute('aria-label', `${name}の${label}`);
        actions.append(button);
    }
    return actions;
}

export function confirmFileDelete(name: string): boolean {
    return window.confirm(`「${name}」を削除してゴミ箱へ移しますか？`);
}

export function askFileName(name: string): Promise<string | undefined> {
    const dialog = document.getElementById('mediaRenameDialog') as HTMLDialogElement | null;
    const input = dialog?.querySelector('input');
    if (!dialog || !input || dialog.open) return Promise.resolve(undefined);

    input.value = name;
    dialog.returnValue = '';
    dialog.showModal();
    input.setSelectionRange(0, Math.max(0, name.lastIndexOf('.')));
    return new Promise(resolve => {
        dialog.addEventListener('close', () => {
            const next = input.value.trim();
            if (dialog.returnValue !== 'rename' || !next || next === name) {
                resolve(undefined);
                return;
            }
            if (useDocStore.getState().hasUnsavedChanges) {
                showMediaFeedback('ノートを保存してから名前を変更してください');
                resolve(undefined);
                return;
            }
            resolve(next);
        }, { once: true });
    });
}

let feedbackTimer: ReturnType<typeof setTimeout> | undefined;

export function showMediaFeedback(message: string): void {
    useUIStore.getState().setStatusMessage(message, 5000);
    const status = document.getElementById('mediaFeedback');
    if (!status) return;
    clearTimeout(feedbackTimer);
    status.textContent = message;
    feedbackTimer = setTimeout(() => { status.textContent = ''; }, 5000);
}

export function reportFileError(message: string, error: unknown): void {
    console.error(message, error);
    showMediaFeedback(`${message}。 ${String(error)}`);
}
