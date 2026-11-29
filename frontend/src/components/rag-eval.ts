import { useUIStore } from '../stores/ui-store';
import type { RAGEvalDataset, RAGEvalResult, WailsAppAPI } from '../types/wails-api';

const passLabel = (passed: boolean) => passed ? '合格' : '不合格';
const percent = new Intl.NumberFormat('ja-JP', { style: 'percent', maximumFractionDigits: 1 });

function paragraph(content: string): HTMLParagraphElement {
    const element = document.createElement('p');
    element.textContent = content;
    return element;
}

function renderResult(container: HTMLElement, result: RAGEvalResult): void {
    const heading = document.createElement('h3');
    heading.textContent = `評価結果 ${passLabel(result.passed)}`;
    const summary = paragraph(`${result.dataset} / ${result.project} / Top ${result.top_k} / ${result.provider}`);
    const metrics = paragraph(
        `${result.case_count} 件 · ヒット率 ${percent.format(result.hit_rate)} · MRR ${result.mrr.toFixed(3)} · 権限 ${passLabel(result.permission_passed)} · 出典 ${passLabel(result.provenance_passed)}`,
    );
    container.replaceChildren(heading, summary, metrics);

    for (const evaluation of result.cases) {
        const details = document.createElement('details');
        const title = document.createElement('summary');
        const rank = evaluation.rank ? `第 ${evaluation.rank} 位` : '圏外';
        title.textContent = `${evaluation.query} — ${rank}`;
        details.append(title, paragraph(
            `期待する文書 ${evaluation.expected_doc_id} · 権限 ${passLabel(evaluation.permission_passed)} · 出典 ${passLabel(evaluation.provenance_passed)}`,
        ));
        if (result.with_answer) {
            details.append(paragraph(evaluation.answer
                ? `回答 ${evaluation.answer.text}（出典 ${evaluation.answer.source_doc_id} / ${passLabel(evaluation.answer.verified)}）`
                : '根拠付き回答を生成できませんでした。'));
        }
        const results = document.createElement('ol');
        for (const hit of evaluation.results) {
            const item = document.createElement('li');
            item.textContent = `${hit.title} (${hit.doc_id}) — ${hit.snippet}`;
            results.append(item);
        }
        details.append(results);
        container.append(details);
    }
}

export class RAGEvalPanel {
    private dispose?: () => void;

    constructor(private readonly api: Pick<WailsAppAPI, 'GetRAGEvalDatasets' | 'RunRAGEval'>) {}

    init(): void {
        this.destroy();
        const form = document.querySelector<HTMLFormElement>('#eval-form');
        const status = document.querySelector<HTMLElement>('#eval-status');
        const retry = document.querySelector<HTMLButtonElement>('#eval-retry');
        const output = document.querySelector<HTMLElement>('#eval-result');
        if (!form || !status || !retry || !output) return;

        const fields = form.querySelector('fieldset')!;
        const dataset = form.querySelector<HTMLSelectElement>('[name="dataset"]')!;
        const project = form.querySelector<HTMLSelectElement>('[name="project"]')!;
        const topK = form.querySelector<HTMLInputElement>('[name="top_k"]')!;
        const withAnswer = form.querySelector<HTMLInputElement>('[name="with_answer"]')!;
        const controller = new AbortController();
        const { signal } = controller;
        let datasets: RAGEvalDataset[] = [];
        let loading = false;

        const updateProjects = () => {
            const projects = datasets.find((entry) => entry.id === dataset.value)?.projects ?? [];
            project.replaceChildren(...projects.map((name) => new Option(name, name)));
            fields.disabled = projects.length === 0;
        };
        const loadDatasets = async () => {
            if (loading || datasets.length) return;
            if (typeof this.api.GetRAGEvalDatasets !== 'function' || typeof this.api.RunRAGEval !== 'function') {
                status.textContent = 'RAG 評価は Karte デスクトップアプリで利用できます。';
                return;
            }
            loading = true;
            retry.hidden = true;
            status.textContent = 'データセットを読み込んでいます。';
            try {
                const available = await this.api.GetRAGEvalDatasets();
                if (signal.aborted) return;
                if (!available.length) throw new Error('評価用データセットがありません。');
                datasets = available;
                dataset.replaceChildren(...datasets.map((entry) => new Option(entry.label, entry.id)));
                updateProjects();
                status.textContent = '';
            } catch (error) {
                if (signal.aborted) return;
                status.textContent = `設定を読み込めませんでした。 ${String(error)}`;
                retry.hidden = false;
            } finally {
                loading = false;
            }
        };

        form.addEventListener('submit', async (event) => {
            event.preventDefault();
            if (fields.disabled || !form.reportValidity()) return;
            const request = {
                dataset: dataset.value,
                project: project.value,
                top_k: topK.valueAsNumber,
                with_answer: withAnswer.checked,
            };
            fields.disabled = true;
            output.replaceChildren();
            status.textContent = '評価を実行しています。';
            try {
                const result = await this.api.RunRAGEval(request);
                if (signal.aborted) return;
                renderResult(output, result);
                status.textContent = `評価が完了しました。 ${passLabel(result.passed)}`;
            } catch (error) {
                if (signal.aborted) return;
                status.textContent = `評価を実行できませんでした。 ${String(error)}`;
            } finally {
                if (!signal.aborted) fields.disabled = false;
            }
        }, { signal });
        dataset.addEventListener('change', updateProjects, { signal });
        retry.addEventListener('click', loadDatasets, { signal });
        const unsubscribe = useUIStore.subscribe((state, previous) => {
            if (state.activeTab === 'eval' && state.activeTab !== previous.activeTab) void loadDatasets();
        });
        if (useUIStore.getState().activeTab === 'eval') void loadDatasets();
        this.dispose = () => {
            controller.abort();
            unsubscribe();
        };
    }

    destroy(): void {
        this.dispose?.();
        this.dispose = undefined;
    }
}
