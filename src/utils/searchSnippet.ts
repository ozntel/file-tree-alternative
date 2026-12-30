import { App, TFile } from 'obsidian';
import { stripMarkdown } from 'utils/previewCache';
import { findFirstContentMatch, prepareHighlighter } from 'utils/searchQuery';

const CONTEXT_BEFORE = 24;
const SNIPPET_LENGTH = 200;

// The line of the note where the search found something, starting shortly before the match
export const getSearchSnippet = async (path: string, query: string, app: App): Promise<string> => {
    const file = app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) return '';
    const content = await app.vault.cachedRead(file);

    // Prefer a match in the text over one in the properties
    const bodyStart = app.metadataCache.getFileCache(file)?.frontmatterPosition?.end.offset ?? 0;
    let source = content.slice(bodyStart);
    let match = findFirstContentMatch(query, file.basename, source);
    if (!match) {
        source = content;
        match = findFirstContentMatch(query, file.basename, source);
    }
    if (!match) return '';

    const lineStart = source.lastIndexOf('\n', match[0] - 1) + 1;
    const nextBreak = source.indexOf('\n', match[1]);
    const line = source.slice(lineStart, nextBreak === -1 ? undefined : nextBreak);

    // Without markdown if the match is still visible then (it can be part of a link target or a comment)
    const highlight = prepareHighlighter(query, { fuzzy: false });
    const searched = source.slice(match[0], match[1]).toLowerCase();
    const cleaned = stripMarkdown(line);
    const cleanedIndex = highlight(cleaned).find(([from, to]) => cleaned.slice(from, to).toLowerCase().includes(searched))?.[0];
    const text = cleanedIndex === undefined ? line : cleaned;
    const matchStart = cleanedIndex ?? match[0] - lineStart;

    let start = Math.max(0, matchStart - CONTEXT_BEFORE);
    if (start > 0) {
        // Begin with a whole word if there is one before the match
        const nextSpace = text.indexOf(' ', start);
        if (nextSpace !== -1 && nextSpace < matchStart) start = nextSpace + 1;
    }
    const end = Math.max(start + SNIPPET_LENGTH, matchStart + searched.length);
    return (start > 0 ? '…' : '') + text.slice(start, end).trim() + (end < text.length ? '…' : '');
};
