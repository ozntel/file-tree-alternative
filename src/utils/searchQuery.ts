import { prepareFuzzySearch } from 'obsidian';

// Search query syntax:
//   space        -> AND   e.g. "west rewards"      both terms must match
//   | or OR      -> OR    e.g. "west | rewards"    either side may match
//   -term        -> NOT   e.g. "west -rewards"     term must not match
//   ~term        -> FUZZY e.g. "~scrw"             letters in order, gaps allowed (like the Quick Switcher)
//   "two words"  -> keeps the quoted text together as a single term
// Terms without ~ match as case-insensitive substrings. Prefixes combine: "-~term", '~"two words"'.
// AND binds tighter than OR, so "a b | c" means (a AND b) OR c.

type Term = { text: string; negate: boolean; fuzzy: boolean };
type Query = Term[][]; // OR of AND-groups

const tokenize = (query: string): string[] => {
    const tokens: string[] = [];
    const tokenRegex = /(-?~?)"([^"]*)"?|(\S+)/g;
    let match: RegExpExecArray | null;
    while ((match = tokenRegex.exec(query)) !== null) {
        if (match[3] !== undefined) tokens.push(match[3]);
        else if (match[2].trim().length > 0) tokens.push(`${match[1]}"${match[2]}"`);
    }
    return tokens;
};

export const parseSearchQuery = (query: string): Query => {
    const groups: Query = [[]];
    for (const token of tokenize(query)) {
        if (token === '|' || token === 'OR') {
            groups.push([]);
            continue;
        }
        const negate = token.startsWith('-') && token.length > 1;
        let text = negate ? token.slice(1) : token;
        const fuzzy = text.startsWith('~') && text.length > 1;
        if (fuzzy) text = text.slice(1);
        if (text.startsWith('"')) text = text.slice(1, -1);
        if (text.length === 0) continue;
        groups[groups.length - 1].push({ text, negate, fuzzy });
    }
    return groups.filter((group) => group.length > 0);
};

const makeTermMatcher = (term: Term): ((candidate: string) => boolean) => {
    if (term.fuzzy) {
        const fuzzyMatch = prepareFuzzySearch(term.text);
        return (candidate) => fuzzyMatch(candidate) !== null;
    }
    const lowerText = term.text.toLowerCase();
    return (candidate) => candidate.toLowerCase().includes(lowerText);
};

// Returns a predicate that tests a list of candidate strings (e.g. a file name, or a file's tags)
// against the query. A term matches if it matches any of the candidates.
// An empty query matches everything.
export const prepareQueryMatcher = (query: string) => {
    const groups = parseSearchQuery(query).map((group) =>
        group.map((term) => ({ negate: term.negate, test: makeTermMatcher(term) }))
    );
    if (groups.length === 0) return (_candidates: string[]) => true;
    return (candidates: string[]) =>
        groups.some((group) => group.every((term) => candidates.some((c) => term.test(c)) !== term.negate));
};

// Matcher for note name + note text, used by the optional content search. Terms may be spread over name and text.
// Fuzzy terms only look at the name, in a long text their letters would match nearly everything.
// Returns null when reading the notes can't add anything useful: only fuzzy terms or single latin letters
export const prepareContentMatcher = (query: string): ((name: string, content: string) => boolean) | null => {
    const groups = parseSearchQuery(query);
    const worthReading = groups.some((group) => group.some((term) => !term.fuzzy && (term.text.length > 1 || term.text.charCodeAt(0) > 127)));
    if (!worthReading) return null;
    const matchers = groups.map((group) =>
        group.map((term) => {
            const nameMatches = makeTermMatcher(term);
            const lowerText = term.text.toLowerCase();
            return {
                negate: term.negate,
                test: (name: string, lowerContent: string) => nameMatches(name) || (!term.fuzzy && lowerContent.includes(lowerText)),
            };
        })
    );
    return (name, content) => {
        const lowerContent = content.toLowerCase();
        return matchers.some((group) => group.every((term) => term.test(name, lowerContent) !== term.negate));
    };
};

// Text positions [from, to) to highlight
export type TextRange = [number, number];

const findText = (text: string, searched: string): TextRange[] => {
    // Case-insensitive regex instead of toLowerCase, which can change the text length (e.g. for the Turkish İ)
    const regex = new RegExp(searched.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
    const ranges: TextRange[] = [];
    let match: RegExpExecArray | null;
    while ((match = regex.exec(text)) !== null) ranges.push([match.index, match.index + match[0].length]);
    return ranges;
};

const allTerms = (query: string): Term[] => ([] as Term[]).concat(...parseSearchQuery(query));

const mergeRanges = (ranges: TextRange[]): TextRange[] => {
    const merged: TextRange[] = [];
    for (const [from, to] of ranges.sort((a, b) => a[0] - b[0])) {
        const last = merged[merged.length - 1];
        if (last && from <= last[1]) last[1] = Math.max(last[1], to);
        else merged.push([from, to]);
    }
    return merged;
};

// Finds what to highlight for a query. Fuzzy terms are only used for names, as in the search itself
export const prepareHighlighter = (query: string, options: { fuzzy: boolean }): ((text: string) => TextRange[]) => {
    const finders = allTerms(query)
        .filter((term) => !term.negate && (options.fuzzy || !term.fuzzy))
        .map((term) => {
            if (!term.fuzzy) return (text: string) => findText(text, term.text);
            const fuzzyMatch = prepareFuzzySearch(term.text);
            return (text: string) => (fuzzyMatch(text)?.matches ?? []).map(([from, to]): TextRange => [from, to]);
        });
    return (text) => mergeRanges(([] as TextRange[]).concat(...finders.map((find) => find(text))));
};

// Position of the first searched term in a note text. Terms missing in the name come first, they are the reason
// why the note is listed
export const findFirstContentMatch = (query: string, name: string, content: string): TextRange | null => {
    const terms = allTerms(query).filter((term) => !term.negate && !term.fuzzy);
    const missingInName = terms.filter((term) => findText(name, term.text).length === 0);
    for (const candidates of [missingInName, terms]) {
        const first = candidates.map((term) => findText(content, term.text)[0]).filter(Boolean);
        if (first.length > 0) return first.reduce((a, b) => (b[0] < a[0] ? b : a));
    }
    return null;
};
