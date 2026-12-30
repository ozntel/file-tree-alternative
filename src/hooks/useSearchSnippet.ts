import { useEffect, useState } from 'react';
import { App } from 'obsidian';
import { getSearchSnippet } from 'utils/searchSnippet';
import { subscribePreview } from 'utils/previewCache';

// Loads the matching line of a note once its row is mounted. An empty query turns it off
export default function useSearchSnippet(path: string, query: string, app: App) {
    const [snippet, setSnippet] = useState<string>('');

    useEffect(() => {
        if (!query) {
            setSnippet('');
            return;
        }
        let cancelled = false;
        const load = () => {
            getSearchSnippet(path, query, app)
                .catch(() => '')
                .then((result) => {
                    if (!cancelled) setSnippet(result);
                });
        };
        load();
        const unsubscribe = subscribePreview(path, load);
        return () => {
            cancelled = true;
            unsubscribe();
        };
    }, [path, query]);

    return snippet;
}
