// Wails API型定義

export interface DecisionRecord {
    decision_id: string;
    date: string;
    business: string;
    business_label?: string;
    content: string;
    status: 'open' | 'decided' | 'withdrawn' | 'superseded';
    sources: Array<{ url: string; sha256: string }>;
    supersedes: string;
    replaced_by: string;
    updated_at: string;
}

export interface GoogleAccountStatus {
    keychainDenied?: boolean;
    clientConfigPending?: boolean;
    connected: boolean;
    email?: string;
    configured: boolean;
    clientStorage: boolean;
    clientSaved?: boolean;
    showGuide: boolean;
    accountError?: string;
    autoSync?: GoogleAutoSync;
}

export interface GoogleFolderTarget {
    name: string;
    folder_id: string;
    enabled: boolean;
    conflicts: number;
    last_sync?: string;
    error?: string;
}

export interface PersonalStatus {
    base: string;
    handle?: string;
    connected: boolean;
    keySaved: boolean;
    persistent: boolean;
    error?: string;
    last?: {
        at: string;
        pulled: number;
        pushed: number;
        localDeleted: number;
        remoteDeleted: number;
        conflicts: string[] | null;
        error?: string;
    };
}

export interface GoogleSyncTarget {
    hash: string;
    name: string;
    versions: number;
    modified_time?: string;
}

export type GoogleAutoSync =
    | { state: 'enabled'; name: string }
    | { state: 'configured' }
    | { state: 'choose'; targets: GoogleSyncTarget[] }
    | { state: 'error'; error: string };

export interface GoogleSyncStatus {
    enabled: boolean;
    name?: string;
    last_sync?: string;
    conflicts: number;
}

export interface DecisionImportResult {
    added: number;
    merged: number;
    unchanged: number;
}

export interface FileItem {
    path: string;
    title?: string;
    modTime?: string;
    searchText?: string;
    readOnly?: boolean;
    from?: string;
    [key: string]: unknown;
}

export interface GraphNode {
    id: string;
    label: string;
    kind: string;
    exists: boolean;
    degIn: number;
    degOut: number;
    tags: string[];
    [key: string]: unknown;
}

export interface GraphEdge {
    id: string;
    source: string;
    target: string;
    kind: string;
    weight: number;
    [key: string]: unknown;
}

export interface GraphData {
    nodes: GraphNode[];
    edges: GraphEdge[];
    meta: {
        directed?: boolean;
        [key: string]: unknown;
    };
}

export interface ASRStatus {
    initialized: boolean;
    initializing: boolean;
}

export interface ImageInfo {
    path: string;
    name: string;
    size: number;
    modTime: string;
}

export interface CsvInfo {
    path: string;
    name: string;
    size: number;
    modTime: string;
}

export interface BoardCardLayout {
    x: number;
    y: number;
    width: number;
    height: number;
}

export interface BoardViewport {
    x: number;
    y: number;
    zoom: number;
}

export interface BoardCard {
    id: string;
    type: string;
    title: string;
    source?: string;
    tags?: string[];
    createdBy?: string;
    updatedBy?: string;
    reviewed?: boolean;
    reviewedBy?: string;
    model?: string;
    body: string;
    meta?: Record<string, unknown>;
}

export interface BoardEdgeRecord {
    meta?: Record<string, any>;
    id: string;
    from: string;
    to: string;
    relation: string;
    label?: string;
    description?: string;
}

export interface BoardDocument {
    path: string;
    title: string;
    docId: string;
    type: string;
    version: number;
    created: string;
    updated: string;
    tags: string[];
    cards: BoardCard[];
    edges: BoardEdgeRecord[];
    layout: {
        cards: Record<string, BoardCardLayout>;
        viewport: BoardViewport;
    };
    notes: string;
    rawContent: string;
}

export type ConflictResolutionStrategy = 'local' | 'remote' | 'merge';

export type ClipImageMode = 'download' | 'link' | 'none';

export interface ClipRequest {
    url: string;
    mode: 'article';
    imageMode: ClipImageMode;
    outputDir?: string;
}

export interface ClipResult {
    markdownPath: string;
    assetDir: string;
    title: string;
    sourceUrl: string;
    warnings: string[];
}

export interface EphySourceRef {
    type: string;
    reference: string;
    sha256?: string;
}

export interface EphyProposal {
    schema_version: '1.1';
    candidate_id: string;
    operation: 'create' | 'append';
    target_doc_id: string | null;
    target_relative_path: string | null;
    base_sha256: string | null;
    append_position: 'document_end' | null;
    proposed_frontmatter: Record<string, unknown>;
    proposed_body: string;
    placement: {
        project: string;
        kind: 'note' | 'meeting' | 'decision' | 'plan' | 'task' | 'research' | 'reference' | 'report' | 'person' | 'organization' | 'journal';
        year_month: string;
        confidence: number;
        preferred_filename: string;
        candidates: Array<{ project: string; kind: string; confidence: number; reason: string }>;
        consultation_required: boolean;
        consultation_question: string | null;
    };
    source_refs: EphySourceRef[];
    sensitivity: 'public' | 'internal' | 'confidential' | 'restricted';
    created_at: string;
}

export interface EphyProposalReview {
    proposal: EphyProposal;
    current_content: string;
    proposed_content: string;
    diff: string;
    current_sha256: string | null;
    resolved_doc_id: string;
    resolved_relative_path: string;
    routing_reason: string;
    placement_alternatives: string[] | null;
    content_warnings: string[];
}

export interface EphyProposalError {
    filename: string;
    candidate_id?: string;
    code: string;
    message: string;
}

export interface EphyInbox {
    proposals: EphyProposalReview[];
    errors: EphyProposalError[];
}

export interface EphyReceipt {
    schema_version: '1.1';
    candidate_id: string;
    result: 'accepted' | 'rejected' | 'conflict' | 'invalid';
    doc_id: string | null;
    relative_path: string | null;
    resulting_sha256: string | null;
    processed_at: string;
    error_code: string | null;
    message: string | null;
}

// Wails App API
export interface ResearchResource {
    path: string;
    kind: 'markdown' | 'pdf' | 'image' | 'audio';
    title: string;
    body: string;
    url: string;
    revision: string;
    editPath: string;
}

export interface InboxState {
    read: boolean;
    read_at: string;
    trashed: boolean;
    trashed_at: string;
    status: 'inbox' | 'filed' | 'review';
    status_at: string;
}

export interface InboxEvent {
    type: 'received' | 'read' | 'unread' | 'trashed' | 'restored' | 'filed' | 'returned' | 'edited';
    at: string;
    actor: string;
    before_sha256: string;
    after_sha256: string;
    auto?: boolean;
    path?: string;
    sha256?: string;
}

export interface InboxItem {
    id: string;
    path: string;
    from: { id: string; type: string };
    subject: string;
    received_at: string;
    state: InboxState;
    body: string;
    metadata: Record<string, unknown> | null;
    events: InboxEvent[] | null;
}

export interface AppVersion {
    version: string;
    commit: string;
    os: string;
    arch: string;
}

export type UpdateCheck =
    | { status: 'skipped' | 'unpublished' | 'current' | 'failed' }
    | {
        status: 'available';
        version: string;
        publishedAt: string;
        downloadable: boolean;
        notify: boolean;
        savedName?: string;
    };

export interface UpdateProgress {
    version: string;
    bytes: number;
    total: number;
}

export interface WailsAppAPI {
    GetAppVersion(): Promise<AppVersion>;
    CheckForUpdate(manual: boolean): Promise<UpdateCheck>;
    GetAutoUpdateCheck(): Promise<boolean>;
    SetAutoUpdateCheck(enabled: boolean): Promise<void>;
    DownloadUpdate(version: string): Promise<string>;
    DismissUpdate(version: string): Promise<void>;
    OpenUpdateFolder(version: string): Promise<void>;
    OpenUpdateNotes(version: string): Promise<void>;
    IsTranslocated(): Promise<boolean>;
    GetRAGEvalDatasets(): Promise<RAGEvalDataset[]>;
    RunRAGEval(request: RAGEvalRequest): Promise<RAGEvalResult>;
    SaveInstagramDraft?(draftJSON: string): Promise<string>;
    SaveInstagramImage?(filename: string, jpegBase64: string): Promise<string>;
    GetFileList(): Promise<FileItem[]>;
    ListResearchResources(): Promise<ResearchResource[]>;
    LoadResearchResource(path: string): Promise<ResearchResource>;
    ImportResearchResource(filename: string, encoded: string, restoreAudioNotes: boolean): Promise<ResearchResource>;
    EditResearchResource(path: string): Promise<string>;
    CreateResearchBoard(title: string): Promise<BoardDocument>;
    SaveResearchBoardExport(filename: string, content: string): Promise<string>;
    LoadFile(path: string): Promise<string>;
    LoadBoard(path: string): Promise<BoardDocument>;
    SaveBoard(path: string, board: BoardDocument): Promise<BoardDocument>;
    CreateBoardForResource(path: string): Promise<BoardDocument>;
    GetBoardResourceCandidates(boardPath: string): Promise<FileItem[]>;
    SaveFile(path: string, content: string): Promise<boolean>;
    PreviewMarkdown(content: string): Promise<string>;
    PreviewMarkdownForPath?(path: string, content: string): Promise<string>;
    GetGraphData(): Promise<GraphData>;
    CreateNewFile(filename: string): Promise<boolean>;
    ExportPDF(relativePath: string): Promise<string>;
    ExportPreviewHTML(relativePath: string): Promise<string>;
    GetCustomCSS(): Promise<string>;
    SetCustomCSS(css: string): Promise<boolean>;
    ClearCustomCSS(): Promise<boolean>;
    ResolveConflict(path: string, strategy: ConflictResolutionStrategy): Promise<boolean>;
    ImportAudioFile(path: string): Promise<string>;
    ImportAudioBase64(name: string, data: string): Promise<string>;
    RenameImageFile(path: string, name: string): Promise<string>;
    DeleteImageFile(path: string): Promise<void>;
    ImportImageFile(path: string): Promise<string>;
    ImportImageBase64(name: string, data: string): Promise<string>;
    ImportPdfFile(path: string): Promise<string>;
    ImportPdfBase64(name: string, data: string): Promise<string>;
    GetASRStatus(): Promise<ASRStatus>;
    GetAudioFileURL(audioPath: string): Promise<string>;
    GetImageFileURL(imagePath: string): Promise<string>;
    GetPdfFileURL(pdfPath: string): Promise<string>;
    GetImageList(): Promise<ImageInfo[]>;
    GetImageMetadata(path: string): Promise<string>;
    SaveImageMetadata(path: string, yaml: string): Promise<boolean>;
    GetImageSystemMetadata(path: string): Promise<string>;
    SaveImageSystemMetadata(path: string, yaml: string): Promise<boolean>;
    StartRecording(): Promise<boolean>;
    StopRecording(): Promise<string>;
    IsRecording(): Promise<boolean>;
    LogJS(level: string, msg: string): Promise<void>;
    RenamePdfFile?(oldPath: string, newPath: string): Promise<boolean>;
    RenameFile?(oldPath: string, newPath: string): Promise<boolean>;
    UpdateLinkToLatest?(sourceDocID: string, targetDocID: string): Promise<boolean>;
    CaptureScreenInteractive(): Promise<string>;
    AllowClose(): Promise<boolean>;
    GetCsvList(): Promise<CsvInfo[]>;
    GetCsvFile(path: string): Promise<string[][]>;
    SaveCsvFile(path: string, data: string[][]): Promise<void>;
    RenameCsvFile(path: string, name: string): Promise<string>;
    DeleteCsvFile(path: string): Promise<void>;
    ImportCsvFile(src: string): Promise<string>;
    ImportCsvBase64(filename: string, base64Data: string): Promise<string>;
    SaveEventLogs(logsJson: string): Promise<boolean>;
    ClipURL(request: ClipRequest): Promise<ClipResult>;
    ListDecisionLog(): Promise<DecisionRecord[]>;
    ExportDecisionLog(recipient: string): Promise<boolean>;
    GoogleAccountStatus(): Promise<GoogleAccountStatus>;
    GoogleClientConfigStatus(): Promise<GoogleAccountStatus>;
    RetryGoogleKeychain(): Promise<GoogleAccountStatus>;
    SaveGoogleClientConfig(id: string, secret: string): Promise<GoogleAccountStatus>;
    ClearGoogleClientConfig(): Promise<GoogleAccountStatus>;
    DismissGoogleLoginGuide(): Promise<void>;
    SignInGoogle(): Promise<GoogleAccountStatus>;
    SignOutGoogle(): Promise<void>;
    GoogleDecisionSyncStatus(): Promise<GoogleSyncStatus>;
    SetGoogleDecisionSync(name: string, enabled: boolean): Promise<GoogleSyncStatus>;
    SyncGoogleDecisions(): Promise<GoogleSyncStatus>;
    GoogleFolderTargets(): Promise<GoogleFolderTarget[]>;
    AddGoogleFolder(name: string, input: string): Promise<void>;
    SetGoogleFolderEnabled(name: string, enabled: boolean): Promise<void>;
    RemoveGoogleFolder(name: string): Promise<void>;
    SyncGoogleFolder(name: string): Promise<void>;
    PersonalStatus(): Promise<PersonalStatus>;
    TestPersonal(base: string, id: string, key: string): Promise<void>;
    SavePersonal(base: string, id: string, key: string): Promise<PersonalStatus>;
    DisconnectPersonal(): Promise<PersonalStatus>;
    SyncPersonal(): Promise<PersonalStatus>;
    SavePersonalNote(path: string, previous: string, body: string): Promise<void>;
    OpenPersonalFolder(): Promise<void>;
    ImportDecisionSummary(sourceURL: string): Promise<DecisionImportResult | null>;
    WithdrawDecision(decisionID: string): Promise<void>;
    ListInbox(): Promise<InboxItem[]>;
    ListInboxTrash(): Promise<InboxItem[]>;
    ReadInboxItem(id: string): Promise<InboxItem>;
    MarkInboxRead(id: string, read: boolean): Promise<void>;
    TrashInboxItem(id: string): Promise<void>;
    RestoreInboxItem(id: string): Promise<void>;
    ReturnToInbox(id: string): Promise<void>;
    ListEphyProposals(): Promise<EphyInbox>;
    AcceptEphyProposal(candidateId: string, editedFrontmatter: Record<string, unknown>, editedBody: string): Promise<EphyReceipt>;
    RejectEphyProposal(candidateId: string, message: string): Promise<EphyReceipt>;
}

export interface RAGEvalDataset {
    id: string;
    label: string;
    projects: string[];
}

export interface RAGEvalRequest {
    dataset: string;
    project: string;
    top_k: number;
    with_answer: boolean;
}

export interface RAGEvalResult extends RAGEvalRequest {
    provider: string;
    case_count: number;
    hit_rate: number;
    mrr: number;
    permission_passed: boolean;
    provenance_passed: boolean;
    passed: boolean;
    cases: Array<{
        id: string;
        query: string;
        expected_doc_id: string;
        rank: number;
        permission_passed: boolean;
        provenance_passed: boolean;
        results: Array<{ doc_id: string; title: string; snippet: string; score: number }>;
        answer?: { text: string; source_doc_id: string; verified: boolean };
    }>;
}

// Wails Runtime API
export interface WailsRuntimeAPI {
    EventsOn(eventName: string, callback: (...args: unknown[]) => void): () => void;
    BrowserOpenURL(url: string): void;
}
