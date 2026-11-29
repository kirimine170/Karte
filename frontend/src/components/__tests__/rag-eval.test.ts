import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import markup from '../../../index.html?raw';
import { useUIStore } from '../../stores/ui-store';
import type { RAGEvalRequest, RAGEvalResult } from '../../types/wails-api';
import { RAGEvalPanel } from '../rag-eval';

describe('RAGEvalPanel', () => {
    const datasets = [{ id: 'karte-context-v1', label: 'Karte Context v1', projects: ['research', 'workspace'] }];
    const result = (request: RAGEvalRequest): RAGEvalResult => ({
        ...request, provider: 'lexical-v1', case_count: 1, hit_rate: 1, mrr: 1,
        permission_passed: true, provenance_passed: true, passed: true,
        cases: [{
            id: 'reference', query: '検索語', expected_doc_id: 'reference-1', rank: 1,
            permission_passed: true, provenance_passed: true,
            results: [{ doc_id: 'reference-1', title: '<b>資料</b>', snippet: '根拠の本文', score: 1 }],
            answer: { text: '根拠の本文', source_doc_id: 'reference-1', verified: true },
        }],
    });
    const getDatasets = vi.fn();
    const runEval = vi.fn();
    let panel: RAGEvalPanel;

    beforeEach(() => {
        const doc = new DOMParser().parseFromString(markup, 'text/html');
        document.body.replaceChildren(doc.querySelector('#eval-tab')!);
        useUIStore.getState().setActiveTab('editor');
        getDatasets.mockReset().mockResolvedValue(datasets);
        runEval.mockReset().mockImplementation(async (request: RAGEvalRequest) => result(request));
        panel = new RAGEvalPanel({ GetRAGEvalDatasets: getDatasets, RunRAGEval: runEval });
        panel.init();
    });

    afterEach(() => panel.destroy());

    it('loads dataset options on entry and sends the chosen evaluation conditions', async () => {
        expect(getDatasets).not.toHaveBeenCalled();
        useUIStore.getState().setActiveTab('eval');
        const form = document.querySelector<HTMLFormElement>('#eval-form')!;
        await vi.waitFor(() => expect(form.querySelector('fieldset')?.disabled).toBe(false));
        form.querySelector<HTMLSelectElement>('[name="project"]')!.value = 'workspace';
        form.querySelector<HTMLInputElement>('[name="top_k"]')!.value = '2';
        form.querySelector<HTMLInputElement>('[name="with_answer"]')!.checked = true;
        form.requestSubmit();
        expect(runEval).toHaveBeenCalledWith({
            dataset: 'karte-context-v1', project: 'workspace', top_k: 2, with_answer: true,
        });
        const output = document.querySelector('#eval-result')!;
        await vi.waitFor(() => expect(output.textContent).toContain('評価結果 合格'));
        expect(output.textContent).toContain('回答 根拠の本文');
        expect(output.textContent).toContain('<b>資料</b>');
        expect(output.querySelector('b')).toBeNull();
    });

    it('retries a dataset load and restores the form after an evaluation error', async () => {
        getDatasets.mockRejectedValueOnce('読み込みエラー');
        runEval.mockRejectedValueOnce('実行エラー');
        useUIStore.getState().setActiveTab('eval');
        const status = document.querySelector('#eval-status')!;
        const retry = document.querySelector<HTMLButtonElement>('#eval-retry')!;
        await vi.waitFor(() => expect(status.textContent).toContain('読み込みエラー'));
        expect(retry.hidden).toBe(false);
        retry.click();
        const form = document.querySelector<HTMLFormElement>('#eval-form')!;
        await vi.waitFor(() => expect(form.querySelector('fieldset')?.disabled).toBe(false));
        form.requestSubmit();
        await vi.waitFor(() => expect(status.textContent).toContain('実行エラー'));
        expect(form.querySelector('fieldset')?.disabled).toBe(false);
        form.requestSubmit();
        await vi.waitFor(() => expect(status.textContent).toContain('評価が完了しました'));
        expect(document.querySelector('#eval-result')!.textContent).not.toContain('回答 根拠の本文');
    });
});
