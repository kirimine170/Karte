import { createStore } from 'zustand/vanilla';
import type { DocumentState } from '../types/ui-state';
import type { FileItem } from '../types/wails-api';

interface DocStore extends DocumentState {
    documentRevision: number;
    previewRevision: number;
    // Actions
    setCurrentPath: (path: string) => void;
    setFiles: (files: FileItem[]) => void;
    setSearchQuery: (query: string) => void;
    setHasUnsavedChanges: (hasChanges: boolean) => void;
    setMarkdownContent: (content: string) => void;
    setPreviewHtml: (html: string, content?: string) => void;
    clearUnsavedChanges: () => void;
}

export const useDocStore = createStore<DocStore>((set) => ({
    // Initial state
    currentPath: '',
    files: [],
    searchQuery: '',
    hasUnsavedChanges: false,
    markdownContent: '',
    previewHtml: '',
    documentRevision: 0,
    previewRevision: 0,

    // Actions
    setCurrentPath: (path) => set((state) => path === state.currentPath ? state : {
        currentPath: path,
        documentRevision: state.documentRevision + 1,
        previewHtml: '',
    }),
    setFiles: (files) => set({ files }),
    setSearchQuery: (query) => set({ searchQuery: query }),
    setHasUnsavedChanges: (hasChanges) => set({ hasUnsavedChanges: hasChanges }),
    setMarkdownContent: (content) => set((state) => content === state.markdownContent ? state : {
        markdownContent: content,
        documentRevision: state.documentRevision + 1,
    }),
    setPreviewHtml: (html, content) => set((state) => ({
        previewHtml: html,
        previewRevision: state.previewRevision + 1,
        ...(content !== undefined && content !== state.markdownContent && {
            markdownContent: content,
            documentRevision: state.documentRevision + 1,
        }),
    })),
    clearUnsavedChanges: () => set({ hasUnsavedChanges: false }),
}));

