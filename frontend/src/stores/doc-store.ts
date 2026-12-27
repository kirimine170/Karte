import { subscribeWithSelector } from 'zustand/middleware';
import { createStore } from 'zustand/vanilla';
import type { DocumentState } from '../types/ui-state';
import type { FileItem } from '../types/wails-api';

interface DocStore extends DocumentState {
    documentRevision: number;
    lastSavedContent: string;
    previewRevision: number;
    boardPreview: boolean;
    // Actions
    setCurrentPath: (path: string, boardPreview?: boolean) => void;
    setFiles: (files: FileItem[]) => void;
    setSearchQuery: (query: string) => void;
    setHasUnsavedChanges: (hasChanges: boolean) => void;
    setMarkdownContent: (content: string) => void;
    editMarkdown: (content: string) => void;
    setPreviewHtml: (html: string, content?: string) => void;
    clearUnsavedChanges: () => void;
}

export const useDocStore = createStore<DocStore>()(subscribeWithSelector((set) => ({
    // Initial state
    currentPath: '',
    files: [],
    searchQuery: '',
    hasUnsavedChanges: false,
    markdownContent: '',
    previewHtml: '',
    documentRevision: 0,
    lastSavedContent: '',
    previewRevision: 0,
    boardPreview: false,

    // Actions
    setCurrentPath: (path, boardPreview = false) => set((state) => path === state.currentPath && boardPreview === state.boardPreview ? state : {
        currentPath: path,
        boardPreview,
        lastSavedContent: '',
        documentRevision: state.documentRevision + 1,
        previewHtml: '',
    }),
    setFiles: (files) => set({ files }),
    setSearchQuery: (query) => set({ searchQuery: query }),
    setHasUnsavedChanges: (hasChanges) => set({ hasUnsavedChanges: hasChanges }),
    setMarkdownContent: (content) => set((state) => content === state.markdownContent && content === state.lastSavedContent ? state : {
        markdownContent: content,
        lastSavedContent: content,
        documentRevision: state.documentRevision + 1,
    }),
    editMarkdown: (content) => set((state) => {
        const contentChanged = content !== state.markdownContent;
        if (!contentChanged && state.hasUnsavedChanges) return state;
        return {
            markdownContent: content,
            documentRevision: state.documentRevision + (contentChanged ? 1 : 0),
            hasUnsavedChanges: true,
        };
    }),
    setPreviewHtml: (html, content) => set((state) => ({
        previewHtml: html,
        previewRevision: state.previewRevision + 1,
        ...(content !== undefined && content !== state.markdownContent && {
            markdownContent: content,
            lastSavedContent: content,
            documentRevision: state.documentRevision + 1,
        }),
    })),
    clearUnsavedChanges: () => set({ hasUnsavedChanges: false }),
})));

