import { TFile } from 'obsidian';
import FileTreeAlternativePlugin from 'main';
import { OZFile } from 'utils/types';
import * as Util from 'utils/Utils';
import { prepareContentMatcher, prepareQueryMatcher } from 'utils/searchQuery';

export interface ContentQuery {
    phrase: string;
    folder: string;
    getAllFiles: boolean;
}

export interface ContentResults {
    // Notes that only match because of their text
    matches: OZFile[];
    // Notes that match by name, but contain a term excluded with "-"
    excludedPaths: Set<string>;
}

export const NO_CONTENT_RESULTS: ContentResults = { matches: [], excludedPaths: new Set() };

const READ_BATCH_SIZE = 20;
// Hand control back to the UI after this many ms of work, so typing and scrolling stay smooth
const WORK_SLICE_MS = 10;
const PUBLISH_INTERVAL_MS = 300;

// Goes through the notes in batches and publishes matches as they are found. There is no own index or cache:
// vault.cachedRead keeps the text in memory after the first read, so only the first search reads from disk
export const searchContent = async (params: {
    query: ContentQuery;
    plugin: FileTreeAlternativePlugin;
    excludedExtensions: string[];
    excludedFolders: string[];
    isCancelled: () => boolean;
    onResults: (results: ContentResults) => void;
}): Promise<void> => {
    const { query, plugin, excludedExtensions, excludedFolders, isCancelled, onResults } = params;
    const contentMatches = prepareContentMatcher(query.phrase);
    if (!contentMatches) {
        onResults(NO_CONTENT_RESULTS);
        return;
    }
    const nameMatches = prepareQueryMatcher(query.phrase);
    const { vault } = plugin.app;
    const notes = Util.getFilesUnderPath({
        path: query.folder,
        plugin,
        excludedExtensions,
        excludedFolders,
        getAllFiles: query.getAllFiles,
    }).filter((file) => file.extension === 'md');

    const matches: OZFile[] = [];
    const excludedPaths = new Set<string>();
    const publish = () => onResults({ matches: [...matches], excludedPaths: new Set(excludedPaths) });

    let sliceStart = performance.now();
    let lastPublish = sliceStart;
    let publishedCount = 0;

    for (let i = 0; i < notes.length; i += READ_BATCH_SIZE) {
        const batch = notes.slice(i, i + READ_BATCH_SIZE);
        const contents = await Promise.all(
            batch.map(async (note) => {
                const file = vault.getAbstractFileByPath(note.path);
                // A note that can't be read (e.g. deleted meanwhile) is still matched by its name
                return file instanceof TFile ? vault.cachedRead(file).catch(() => '') : '';
            })
        );
        if (isCancelled()) return;

        batch.forEach((note, index) => {
            const matchesByName = nameMatches([note.basename]);
            const matchesWithContent = contentMatches(note.basename, contents[index]);
            if (matchesWithContent && !matchesByName) matches.push(note);
            else if (!matchesWithContent && matchesByName) excludedPaths.add(note.path);
        });

        const now = performance.now();
        const foundCount = matches.length + excludedPaths.size;
        if (now - lastPublish > PUBLISH_INTERVAL_MS && foundCount > publishedCount) {
            publish();
            publishedCount = foundCount;
            lastPublish = now;
        }
        if (now - sliceStart > WORK_SLICE_MS) {
            await new Promise((resolve) => setTimeout(resolve, 0));
            if (isCancelled()) return;
            sliceStart = performance.now();
        }
    }
    publish();
};
