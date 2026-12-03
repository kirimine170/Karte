import { openGoogleSetup } from './google-login';
import { BaseComponent } from './component-base';
import { DecisionLog } from './decision-log';
import { getWailsRuntimeAPI } from '../api/wails-api';
import type { EphyProposalReview, EphyReceipt, WailsAppAPI } from '../types/wails-api';
import { useUIStore } from '../stores/index';
import { eventLogger } from '../utils/event-logger';

export class EphyReview extends BaseComponent {
    private static readonly POLL_INTERVAL_MS = 5000;
    private readonly api: WailsAppAPI;
    private readonly unsubscribe: Array<() => void> = [];
    private readonly decisionEvents = new AbortController();
    private decisionLog: DecisionLog | null = null;
    private proposals: EphyProposalReview[] = [];
    private selected: EphyProposalReview | null = null;
    private openButton: HTMLButtonElement | null = null;
    private modal: HTMLElement | null = null;
    private proposalSelect: HTMLSelectElement | null = null;
    private metadata: HTMLElement | null = null;
    private errors: HTMLElement | null = null;
    private frontmatterEditor: HTMLTextAreaElement | null = null;
    private bodyEditor: HTMLTextAreaElement | null = null;
    private preview: HTMLElement | null = null;
    private diff: HTMLElement | null = null;
    private acceptButton: HTMLButtonElement | null = null;
    private editAcceptButton: HTMLButtonElement | null = null;
    private rejectButton: HTMLButtonElement | null = null;
    private closeButton: HTMLButtonElement | null = null;
    private pollTimer: number | null = null;

    constructor(api: WailsAppAPI, parent?: HTMLElement) {
        super(parent);
        this.api = api;
    }

    init(): void {
        this.openButton = document.getElementById('ephyReviewBtn') as HTMLButtonElement | null;
        this.modal = document.getElementById('ephyReviewModal');
        document.addEventListener(openGoogleSetup, () => this.close(), { signal: this.decisionEvents.signal });
        this.proposalSelect = document.getElementById('ephyProposalSelect') as HTMLSelectElement | null;
        this.metadata = document.getElementById('ephyProposalMetadata');
        this.errors = document.getElementById('ephyProposalErrors');
        this.frontmatterEditor = document.getElementById('ephyFrontmatterEditor') as HTMLTextAreaElement | null;
        this.bodyEditor = document.getElementById('ephyBodyEditor') as HTMLTextAreaElement | null;
        this.preview = document.getElementById('ephyProposalPreview');
        this.diff = document.getElementById('ephyProposalDiff');
        this.acceptButton = document.getElementById('ephyAcceptBtn') as HTMLButtonElement | null;
        this.editAcceptButton = document.getElementById('ephyEditAcceptBtn') as HTMLButtonElement | null;
        this.rejectButton = document.getElementById('ephyRejectBtn') as HTMLButtonElement | null;
        this.closeButton = document.getElementById('ephyReviewCloseBtn') as HTMLButtonElement | null;

        const decisionRoot = document.querySelector<HTMLDetailsElement>('#decisionLog');
        if (decisionRoot) {
            void getWailsRuntimeAPI().then((runtime) => {
                if (this.decisionEvents.signal.aborted) return;
                this.decisionLog = new DecisionLog(decisionRoot, this.api, runtime, () => this.refresh(), this.decisionEvents.signal);
                void this.decisionLog.refresh();
            });
        }
        if (this.openButton) {
            this.unsubscribe.push(this.addEventListener(this.openButton, 'click', () => void this.open()));
        }
        if (this.closeButton) {
            this.unsubscribe.push(this.addEventListener(this.closeButton, 'click', () => this.close()));
        }
        if (this.proposalSelect) {
            this.unsubscribe.push(this.addEventListener(this.proposalSelect, 'change', () => this.selectProposal(this.proposalSelect?.value || '')));
        }
        if (this.acceptButton) {
            this.unsubscribe.push(this.addEventListener(this.acceptButton, 'click', () => void this.accept(false)));
        }
        if (this.editAcceptButton) {
            this.unsubscribe.push(this.addEventListener(this.editAcceptButton, 'click', () => void this.accept(true)));
        }
        if (this.rejectButton) {
            this.unsubscribe.push(this.addEventListener(this.rejectButton, 'click', () => void this.reject()));
        }
        this.updateButtons();
        void this.refresh(true);
        this.pollTimer = window.setInterval(() => {
            if (this.modal?.getAttribute('aria-hidden') !== 'false') {
                void this.refresh(true);
            }
        }, EphyReview.POLL_INTERVAL_MS);
    }

    async open(candidateId?: string): Promise<void> {
        if (candidateId !== undefined) {
            if (this.proposalSelect) this.proposalSelect.value = '';
            this.selectProposal('');
        }
        if (this.modal) {
            this.modal.style.display = 'flex';
            this.modal.setAttribute('aria-hidden', 'false');
        }
        await Promise.all([this.refresh(false, candidateId), this.decisionLog?.refresh()]);
    }

    close(): void {
        if (this.modal) {
            this.modal.style.display = 'none';
            this.modal.setAttribute('aria-hidden', 'true');
        }
    }

    async refresh(silent = false, candidateId?: string): Promise<void> {
        try {
            const inbox = await this.api.ListEphyProposals();
            if (silent && this.modal?.getAttribute('aria-hidden') === 'false') return;
            this.proposals = inbox.proposals || [];
            this.updateOpenButton();
            if (this.errors) {
                this.errors.textContent = (inbox.errors || [])
                    .map((item) => `${item.filename}: ${item.code} — ${item.message}`)
                    .join('\n');
                this.errors.style.display = inbox.errors?.length ? 'block' : 'none';
            }
            if (this.proposalSelect) {
                this.proposalSelect.replaceChildren();
                for (const review of this.proposals) {
                    const option = document.createElement('option');
                    option.value = review.proposal.candidate_id;
                    option.textContent = isDecision(review)
                        ? `決定候補 · ${review.proposal.placement.project} · ${decisionLabel(review)}`
                        : `${review.proposal.operation} · ${review.resolved_relative_path}`;
                    this.proposalSelect.append(option);
                }
            }
            const selected = candidateId === undefined ? this.proposals[0]
                : this.proposals.find(({ proposal }) => proposal.candidate_id === candidateId);
            const id = selected?.proposal.candidate_id ?? '';
            if (this.proposalSelect) this.proposalSelect.value = id;
            this.selectProposal(id);
        } catch (error) {
            if (!silent) {
                useUIStore.getState().setStatusMessage('Ephy候補の読み込みに失敗しました', 4000);
                eventLogger.log('EphyReview', 'load-error', { error: String(error) });
            }
        }
    }

    private updateOpenButton(): void {
        if (!this.openButton) return;
        const count = this.proposals.length;
        this.openButton.textContent = count > 0 ? `候補レビュー (${count})` : '候補レビュー';
        this.openButton.setAttribute('aria-label', count > 0 ? `保留中の候補 ${count}件` : '候補レビュー');
    }

    private selectProposal(candidateId: string): void {
        this.selected = this.proposals.find((item) => item.proposal.candidate_id === candidateId) || null;
        const review = this.selected;
        const bodyLabel = document.getElementById('ephyBodyLabel');
        if (bodyLabel) {
            bodyLabel.textContent = review && isDecision(review) ? '決定候補（JSON）' : 'Markdown本文';
        }
        if (!review) {
            if (this.metadata) this.metadata.textContent = '保留中の候補はありません．';
            if (this.frontmatterEditor) this.frontmatterEditor.value = '';
            if (this.bodyEditor) this.bodyEditor.value = '';
            if (this.preview) this.preview.textContent = '';
            if (this.diff) this.diff.textContent = '';
            this.updateButtons();
            return;
        }
        const proposal = review.proposal;
        const baseHash = proposal.base_sha256 || '(create)';
        const targetDocId = review.resolved_doc_id || proposal.target_doc_id || '(new document)';
        const sources = proposal.source_refs.map((ref) => `${ref.type}: ${ref.reference}`).join('\n');
        const alternatives = review.placement_alternatives?.join('\n') || '(none)';
        const warnings = review.content_warnings.length > 0 ? review.content_warnings.join('\n') : '(none)';
        if (this.metadata) {
            this.metadata.textContent = [
                `Candidate: ${proposal.candidate_id}`,
                `Operation: ${proposal.operation}`,
                `Target: ${review.resolved_relative_path}`,
                `doc_id: ${targetDocId}`,
                `Base SHA-256: ${baseHash}`,
                `Sensitivity: ${proposal.sensitivity}`,
                `Placement: project=${proposal.placement.project}, kind=${proposal.placement.kind}, month=${proposal.placement.year_month}`,
                `Confidence: ${proposal.placement.confidence.toFixed(2)}`,
                `Routing reason: ${review.routing_reason}`,
                `Alternatives:\n${alternatives}`,
                `Warnings:\n${warnings}`,
                `Sources:\n${sources}`,
            ].join('\n');
        }
        if (this.frontmatterEditor) {
            this.frontmatterEditor.value = JSON.stringify(proposal.proposed_frontmatter, null, 2);
        }
        if (this.bodyEditor) {
            this.bodyEditor.value = proposal.proposed_body;
        }
        if (this.preview) {
            this.preview.textContent = review.proposed_content;
            this.preview.parentElement?.classList.toggle('ephy-hidden', proposal.operation !== 'create' || isDecision(review));
        }
        if (this.diff) {
            this.diff.textContent = review.diff;
            this.diff.parentElement?.classList.toggle('ephy-hidden', proposal.operation !== 'append');
        }
        this.updateButtons();
    }

    private async accept(edited: boolean): Promise<void> {
        if (!this.selected) return;
        const proposal = this.selected.proposal;
        let frontmatter = proposal.proposed_frontmatter;
        let body = proposal.proposed_body;
        if (edited) {
            try {
                frontmatter = JSON.parse(this.frontmatterEditor?.value || '{}') as Record<string, unknown>;
            } catch {
                useUIStore.getState().setStatusMessage('frontmatter JSONを確認してください', 4000);
                return;
            }
            body = this.bodyEditor?.value ?? '';
        }
        try {
            const receipt = await this.api.AcceptEphyProposal(proposal.candidate_id, frontmatter, body);
            this.showReceipt(receipt);
            await Promise.all([this.refresh(), this.decisionLog?.refresh()]);
        } catch (error) {
            useUIStore.getState().setStatusMessage(isDecision(this.selected) ? `決定候補の採用に失敗しました．${String(error)}` : 'Ephy候補の採用に失敗しました', 6000);
            eventLogger.log('EphyReview', 'accept-error', { candidateId: proposal.candidate_id, error: String(error) });
        }
    }

    private async reject(): Promise<void> {
        if (!this.selected) return;
        const candidateId = this.selected.proposal.candidate_id;
        try {
            const receipt = await this.api.RejectEphyProposal(candidateId, 'Rejected after human review.');
            this.showReceipt(receipt);
            await this.refresh();
        } catch (error) {
            useUIStore.getState().setStatusMessage('Ephy候補の破棄に失敗しました', 4000);
            eventLogger.log('EphyReview', 'reject-error', { candidateId, error: String(error) });
        }
    }

    private showReceipt(receipt: EphyReceipt): void {
        if (receipt.result === 'accepted') {
            useUIStore.getState().setStatusMessage('候補を採用しました', 3000);
        } else if (receipt.result === 'rejected') {
            useUIStore.getState().setStatusMessage('候補を破棄しました', 3000);
        } else if (receipt.result === 'conflict') {
            useUIStore.getState().setStatusMessage(`競合のため保存しませんでした: ${receipt.message || receipt.error_code || ''}`, 6000);
        } else {
            useUIStore.getState().setStatusMessage(`無効な候補です: ${receipt.message || receipt.error_code || ''}`, 6000);
        }
    }

    private updateButtons(): void {
        const disabled = this.selected === null;
        if (this.acceptButton) this.acceptButton.disabled = disabled;
        if (this.editAcceptButton) this.editAcceptButton.disabled = disabled;
        if (this.rejectButton) this.rejectButton.disabled = disabled;
    }

    destroy(): void {
        this.decisionEvents.abort();
        if (this.pollTimer !== null) {
            window.clearInterval(this.pollTimer);
            this.pollTimer = null;
        }
        this.unsubscribe.forEach((unsubscribe) => unsubscribe());
        this.unsubscribe.length = 0;
    }
}

function isDecision(review: EphyProposalReview | null): boolean {
    return !!review && /^decision-[a-f0-9]{64}$/.test(review.proposal.candidate_id);
}

function decisionLabel(review: EphyProposalReview): string {
    try {
        const { content } = JSON.parse(review.proposal.proposed_body) as { content?: string };
        return typeof content === 'string' ? content.slice(0, 72) : '';
    } catch {
        return '';
    }
}
