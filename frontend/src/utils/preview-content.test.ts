import { expect, it, vi } from 'vitest';
import type { WailsAppAPI } from '../types/wails-api';
import { prepareMarkdownForPreview } from './preview-content';

it('passes existing CSV import paths to the data root reader', async () => {
    const paths = ['metrics.csv', 'data/metrics.csv', './data/csv/metrics.csv', 'content/metrics.csv'];
    const readCsv = vi.fn(async (path: string) => [['Path'], [path]]);
    const api = { GetCsvFile: readCsv } as unknown as WailsAppAPI;
    const note = paths.map(path => `@import(type="csv", path="${path}")`).join('\n');

    const rendered = await prepareMarkdownForPreview(note, api);

    expect(readCsv.mock.calls).toEqual(paths.map(path => [path]));
    for (const path of paths) {
        expect(rendered).toContain(`<td>${path}</td>`);
    }
});
