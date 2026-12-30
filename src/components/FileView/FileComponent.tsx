import React, { useState, useEffect, useMemo } from 'react';
import Dropzone from 'react-dropzone';
import { TFile, Platform } from 'obsidian';
import * as Icons from 'utils/icons';
import FileTreeAlternativePlugin from 'main';
import { OZFile } from 'utils/types';
import * as Util from 'utils/Utils';
import * as recoilState from 'recoil/pluginState';
import { useRecoilState, useRecoilValue, useSetRecoilState, SetterOrUpdater } from 'recoil';
import useForceUpdate from 'hooks/ForceUpdate';
import useLongPress from 'hooks/useLongPress';
import * as FileViewHandlers from 'components/FileView/handlers';
import LazyLoad from 'react-lazy-load';
import usePreview from 'hooks/usePreview';
import useSearchSnippet from 'hooks/useSearchSnippet';
import { prepareHighlighter } from 'utils/searchQuery';
import * as PreviewCache from 'utils/previewCache';
import { ContentQuery, ContentResults, NO_CONTENT_RESULTS, searchContent } from 'utils/contentSearch';

// Number of rows sharing one lazy loaded block in the file list
const FILES_PER_BLOCK = 25;

// Typing pause before the note texts are searched
const CONTENT_SEARCH_DELAY_MS = 250;
// Height of the line showing the content match in the compact list style
const SNIPPET_LINE_HEIGHT = 17;

interface FilesProps {
    plugin: FileTreeAlternativePlugin;
}

export function FileComponent(props: FilesProps) {
    let searchInput = React.useRef<HTMLInputElement>(null);
    const plugin = props.plugin;

    // States Coming From Main Component
    const [_view, setView] = useRecoilState(recoilState.view);
    const [ozFileList, setOzFileList] = useRecoilState(recoilState.ozFileList);
    const [ozPinnedFiles, setOzPinnedFiles] = useRecoilState(recoilState.ozPinnedFileList);
    const activeOzFile = useRecoilValue(recoilState.activeOZFile);
    const setActiveOzFile = useSetRecoilState(recoilState.activeOZFile);
    const [activeFolderPath, setActiveFolderPath] = useRecoilState(recoilState.activeFolderPath);
    const [excludedExtensions] = useRecoilState(recoilState.excludedExtensions);
    const [excludedFolders] = useRecoilState(recoilState.excludedFolders);
    const [showSubFolders, setShowSubFolders] = useRecoilState(recoilState.showSubFolders);
    const [focusedFolder, _setFocusedFolder] = useRecoilState(recoilState.focusedFolder);
    const [selectedFiles, setSelectedFiles] = useRecoilState(recoilState.selectedFiles);
    const lastSelectedFileRef = React.useRef<string | null>(null);

    // Local States
    const [highlight, setHighlight] = useState<boolean>(false);
    const [searchPhrase, setSearchPhrase] = useState<string>('');
    const [searchBoxVisible, setSearchBoxVisible] = useState<boolean>(false);
    const [treeHeader, setTreeHeader] = useState<string>(Util.getFolderName(activeFolderPath, plugin.app));
    // Selection mode: taps toggle files instead of opening them (multi-select without modifier keys, e.g. on mobile)
    const [selectionMode, setSelectionMode] = useState<boolean>(false);

    // Search in note content (opt-in setting). The results are kept apart from ozFileList, so late results neither
    // scroll the list back to the active file nor interfere with the vault change handling in the Main Component
    const [contentSearchActive, setContentSearchActive] = useState<boolean>(plugin.settings.searchContentActive);
    const [contentQuery, setContentQuery] = useState<ContentQuery | null>(null);
    const [contentResults, setContentResults] = useState<ContentResults>(NO_CONTENT_RESULTS);
    const [contentSearching, setContentSearching] = useState<boolean>(false);
    const contentSearchOn = plugin.settings.searchContent && contentSearchActive;

    // Force Update
    const forceUpdate = useForceUpdate();

    // Clear selection on Escape key
    useEffect(() => {
        const handleGlobalKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape' && (selectedFiles.length > 0 || selectionMode)) {
                setSelectedFiles([]);
                setSelectionMode(false);
            }
        };
        document.addEventListener('keydown', handleGlobalKeyDown);
        return () => {
            document.removeEventListener('keydown', handleGlobalKeyDown);
        };
    }, [selectedFiles, selectionMode]);

    // Clear selection when active folder changes
    useEffect(() => {
        setTreeHeader(Util.getFolderName(activeFolderPath, plugin.app));
        setSelectedFiles([]);
        setSelectionMode(false);
        setContentQuery(null);
        lastSelectedFileRef.current = null;
    }, [activeFolderPath]);

    // File List Update once showSubFolders change
    useEffect(() => {
        setContentQuery(null);
        setOzFileList(
            Util.getFilesUnderPath({
                path: activeFolderPath,
                plugin: plugin,
                excludedExtensions: excludedExtensions,
                excludedFolders: excludedFolders,
            })
        );
    }, [showSubFolders, excludedExtensions, excludedFolders]);

    // Search the note texts after a short typing pause. Each new query cancels the running search
    useEffect(() => {
        setContentResults(NO_CONTENT_RESULTS);
        setContentSearching(false);
        if (!contentSearchOn || !contentQuery || contentQuery.phrase.trim() === '') return;

        let runId = 0;
        let timer: number;
        const startSearch = () => {
            const currentRun = ++runId;
            window.clearTimeout(timer);
            timer = window.setTimeout(async () => {
                setContentSearching(true);
                try {
                    await searchContent({
                        query: contentQuery,
                        plugin,
                        excludedExtensions,
                        excludedFolders,
                        isCancelled: () => currentRun !== runId,
                        onResults: setContentResults,
                    });
                } finally {
                    if (currentRun === runId) setContentSearching(false);
                }
            }, CONTENT_SEARCH_DELAY_MS);
        };
        startSearch();

        // Renamed or deleted notes would stay in the results with their old path
        const { vault } = plugin.app;
        const vaultEvents = [vault.on('rename', startSearch), vault.on('delete', startSearch)];
        return () => {
            runId++;
            window.clearTimeout(timer);
            vaultEvents.forEach((eventRef) => vault.offref(eventRef));
        };
    }, [contentQuery, contentSearchOn, excludedExtensions, excludedFolders]);

    // To focus on Search box if visible set
    useEffect(() => {
        if (searchBoxVisible) searchInput.current.focus();
    }, [searchBoxVisible]);

    // Name matches first, then the notes that only match by their content, both in the selected sort order
    const filesToList: OZFile[] = useMemo(() => {
        const { matches, excludedPaths } = contentResults;
        const sortFiles = (fileList: OZFile[]) => FileViewHandlers.sortedFiles({ fileList, plugin, ozPinnedFiles });
        const namedFiles = sortFiles(excludedPaths.size > 0 ? ozFileList.filter((f) => !excludedPaths.has(f.path)) : ozFileList);
        if (matches.length === 0) return namedFiles;
        const listedPaths = new Set(ozFileList.map((f) => f.path));
        return [...namedFiles, ...sortFiles(matches.filter((f) => !listedPaths.has(f.path)))];
    }, [excludedFolders, excludedExtensions, ozPinnedFiles, ozFileList, contentResults, plugin.settings.sortFilesBy, plugin.settings.sortReverse]);

    // Rows are lazy loaded in blocks: a placeholder (and its IntersectionObserver) per file made search
    // slow in large vaults, because each key stroke added or removed thousands of them
    const fileBlocks: OZFile[][] = useMemo(() => {
        const blocks: OZFile[][] = [];
        for (let i = 0; i < filesToList.length; i += FILES_PER_BLOCK) blocks.push(filesToList.slice(i, i + FILES_PER_BLOCK));
        return blocks;
    }, [filesToList]);

    // Rows only receive simple flags so they can skip re-rendering; list-wide data they need inside
    // event handlers (range select, drag, context menu) is read from this ref at event time instead
    const enterSelectionMode = (filePath: string) => {
        setSelectionMode(true);
        setSelectedFiles([filePath]);
        lastSelectedFileRef.current = filePath;
    };

    const exitSelectionMode = () => {
        setSelectionMode(false);
        setSelectedFiles([]);
    };

    const listStateRef = React.useRef<NavFileListState>(null);
    listStateRef.current = { filesToList, selectedFiles, ozPinnedFiles, enterSelectionMode };
    const selectedPaths = useMemo(() => new Set(selectedFiles), [selectedFiles]);
    const pinnedPaths = useMemo(() => new Set(ozPinnedFiles.map((f) => f.path)), [ozPinnedFiles]);

    // Found text is highlighted in the names, content matches also show the line where the text was found
    const highlightQuery = contentQuery?.phrase.trim() ?? '';
    const contentMatchPaths = useMemo(() => new Set(contentResults.matches.map((f) => f.path)), [contentResults]);

    // Go Back Button - Sets Main Component View to Folder
    const handleGoBack = (e: React.MouseEvent) => {
        setView('folder');
        setActiveFolderPath('');
    };

    // Toggle Search Box Visibility State
    const toggleSearchBox = () => {
        setSearchPhrase('');
        setContentQuery(null);
        setSearchBoxVisible(!searchBoxVisible);
        setOzFileList(
            Util.getFilesUnderPath({
                path: activeFolderPath,
                plugin: plugin,
                excludedExtensions: excludedExtensions,
                excludedFolders: excludedFolders,
            })
        );
    };

    const toggleContentSearch = async () => {
        plugin.settings.searchContentActive = !contentSearchActive;
        setContentSearchActive(!contentSearchActive);
        await plugin.saveSettings();
    };

    const toggleShowSubFolders = async () => {
        plugin.settings.showFilesFromSubFolders = !showSubFolders;
        await plugin.saveSettings();
        setShowSubFolders(!showSubFolders);
    };

    const topIconSize = 19;

    const previewMode = plugin.settings.fileListStyle === 'preview';
    const previewOptions: PreviewOptions = useMemo(
        () => ({
            lines: plugin.settings.previewLines,
            showThumbnail: plugin.settings.previewShowThumbnail,
            showTags: plugin.settings.previewShowTags,
            showAliases: plugin.settings.previewShowAliases,
            propertyKey: plugin.settings.previewPropertyKey,
            dateField: plugin.settings.sortFilesBy === 'created' ? 'ctime' : 'mtime',
        }),
        [
            plugin.settings.previewLines,
            plugin.settings.previewShowThumbnail,
            plugin.settings.previewShowTags,
            plugin.settings.previewShowAliases,
            plugin.settings.previewPropertyKey,
            plugin.settings.sortFilesBy,
        ]
    );
    // Placeholder height for rows not loaded yet: title + text lines + date line (taller with larger touch targets).
    // Loaded rows size to their content, see .LazyLoad.is-visible in styles.css
    const rowHeight = (previewMode ? 22 + previewOptions.lines * 17 + 22 : 22) + (Platform.isMobile && plugin.settings.mobileTouchFriendly ? 16 : 0);

    return (
        <React.Fragment>
            <Dropzone
                onDrop={(files) =>
                    FileViewHandlers.handleOnDropFiles({
                        files,
                        activeFolderPath,
                        plugin,
                    })
                }
                noClick={true}
                onDragEnter={() => setHighlight(true)}
                onDragLeave={() => setHighlight(false)}
                onDropAccepted={() => setHighlight(false)}
                onDropRejected={() => setHighlight(false)}>
                {({ getRootProps, getInputProps }) => (
                    <div {...getRootProps()} className={highlight ? 'drag-entered' : ''} style={{ width: '100%', height: '100%', position: 'relative' }}>
                        <input {...getInputProps()} />

                        <div className="oz-explorer-container">
                            {/* Header */}
                            <div className={`oz-file-tree-header-wrapper${plugin.settings.fixedHeaderInFileList ? ' file-tree-header-fixed' : ''}`}>
                                {selectionMode ? (
                                    <SelectionHeader
                                        selectedCount={selectedFiles.length}
                                        allSelected={filesToList.length > 0 && selectedFiles.length === filesToList.length}
                                        onSelectAll={() => setSelectedFiles(filesToList.map((f) => f.path))}
                                        onDeselectAll={() => setSelectedFiles([])}
                                        onDone={exitSelectionMode}
                                    />
                                ) : (
                                    <div className="oz-flex-container">
                                        <div className="oz-nav-action-button" style={{ marginLeft: '0px' }}>
                                            {['Horizontal', 'Vertical'].includes(plugin.settings.evernoteView) ? (
                                                <Icons.IoIosCloseCircleOutline
                                                    onClick={(e) => handleGoBack(e)}
                                                    size={topIconSize}
                                                    aria-label="Close File Pane"
                                                />
                                            ) : (
                                                <Icons.IoIosArrowBack
                                                    onClick={(e) => handleGoBack(e)}
                                                    size={topIconSize}
                                                    aria-label="Go Back to Folder View"
                                                />
                                            )}
                                        </div>
                                        <div className="oz-nav-buttons-right-block">
                                            {plugin.settings.revealActiveFileButton && (
                                                <div className="oz-nav-action-button">
                                                    <Icons.BiCurrentLocation
                                                        onClick={() => FileViewHandlers.handleRevealActiveFileButton({ plugin })}
                                                        size={topIconSize}
                                                        aria-label="Reveal Active File"
                                                    />
                                                </div>
                                            )}
                                            {plugin.settings.searchContent && searchBoxVisible && (
                                                <div
                                                    className={`oz-nav-action-button oz-content-search-button${contentSearchOn ? ' is-active' : ''}${
                                                        contentSearching ? ' is-searching' : ''
                                                    }`}
                                                    // Keeps the focus (and the mobile keyboard) in the search box
                                                    onMouseDown={(e) => e.preventDefault()}>
                                                    <Icons.MdOutlineFindInPage
                                                        onClick={toggleContentSearch}
                                                        size={topIconSize}
                                                        aria-label={contentSearchOn ? 'Search Only in Names' : 'Search in Names and Content'}
                                                    />
                                                </div>
                                            )}
                                            {plugin.settings.showFilesFromSubFoldersButton && (
                                                <div className="oz-nav-action-button">
                                                    {showSubFolders ? (
                                                        <Icons.IoIosEyeOff
                                                            onClick={toggleShowSubFolders}
                                                            size={topIconSize}
                                                            aria-label="Hide Files from Sub-Folders"
                                                        />
                                                    ) : (
                                                        <Icons.IoIosEye
                                                            onClick={toggleShowSubFolders}
                                                            size={topIconSize}
                                                            aria-label="Show Files from Sub-Folders"
                                                        />
                                                    )}
                                                </div>
                                            )}
                                            {plugin.settings.searchFunction && (
                                                <div className="oz-nav-action-button">
                                                    <Icons.IoIosSearch onClick={toggleSearchBox} size={topIconSize} aria-label="Search File by Name or Tag" />
                                                </div>
                                            )}
                                            <div className="oz-nav-action-button">
                                                <Icons.CgSortAz
                                                    size={topIconSize + 2}
                                                    onClick={(e) => {
                                                        FileViewHandlers.sortFileListClickHandle({ e, plugin, forceUpdate });
                                                    }}
                                                    aria-label="Sorting Options"
                                                />
                                            </div>
                                            <div className="oz-nav-action-button">
                                                <Icons.IoIosAddCircle
                                                    onClick={(e) => Util.createNewFile(e, activeFolderPath, plugin)}
                                                    size={topIconSize}
                                                    aria-label="Create a Note"
                                                />
                                            </div>
                                        </div>
                                    </div>
                                )}

                                {searchBoxVisible && (
                                    <div className="oz-input-container">
                                        <input
                                            type="search"
                                            placeholder="Search... (a b, a | b, -a, ~a)"
                                            ref={searchInput}
                                            value={searchPhrase}
                                            onChange={(e) => {
                                                FileViewHandlers.handleSearch({
                                                    e,
                                                    plugin,
                                                    activeFolderPath,
                                                    setSearchPhrase,
                                                    setTreeHeader,
                                                    setOzFileList,
                                                    excludedExtensions,
                                                    excludedFolders,
                                                    focusedFolder,
                                                    setContentQuery,
                                                });
                                            }}
                                            onKeyDown={(e) => {
                                                if (e.key === 'Escape') {
                                                    e.preventDefault();
                                                    toggleSearchBox();
                                                }
                                            }}
                                        />
                                    </div>
                                )}

                                <div className="oz-file-tree-header">{treeHeader}</div>
                            </div>
                            {/* End: Header */}

                            {/* File List */}
                            <div
                                className={`oz-file-tree-files${
                                    plugin.settings.fixedHeaderInFileList
                                        ? searchBoxVisible
                                            ? ' file-tree-files-fixed-with-search'
                                            : ' file-tree-files-fixed'
                                        : ''
                                }`}>
                                {fileBlocks.map((files, blockIndex) => (
                                    <LazyLoad
                                        height={
                                            rowHeight * files.length +
                                            (previewMode ? 0 : files.filter((f) => contentMatchPaths.has(f.path)).length * SNIPPET_LINE_HEIGHT)
                                        }
                                        key={`${activeFolderPath}-${blockIndex}`}>
                                        <NavFileBlock
                                            files={files}
                                            plugin={plugin}
                                            activePath={activeOzFile?.path}
                                            selectedPaths={selectedPaths}
                                            pinnedPaths={pinnedPaths}
                                            contentMatchPaths={contentMatchPaths}
                                            highlightQuery={highlightQuery}
                                            highlightContent={contentSearchOn}
                                            previewOptions={previewMode ? previewOptions : null}
                                            selectionMode={selectionMode}
                                            setSelectionMode={setSelectionMode}
                                            listStateRef={listStateRef}
                                            setSelectedFiles={setSelectedFiles}
                                            setOzPinnedFiles={setOzPinnedFiles}
                                            setActiveOzFile={setActiveOzFile}
                                            lastSelectedFileRef={lastSelectedFileRef}
                                        />
                                    </LazyLoad>
                                ))}
                            </div>
                            {/* End: File List */}

                            {selectionMode && (
                                <SelectionActionBar
                                    plugin={plugin}
                                    selectedFiles={selectedFiles}
                                    ozPinnedFiles={ozPinnedFiles}
                                    setOzPinnedFiles={setOzPinnedFiles}
                                    onDone={exitSelectionMode}
                                />
                            )}
                        </div>
                    </div>
                )}
            </Dropzone>
        </React.Fragment>
    );
}

/* ----------- SINGLE NAVFILE ELEMENT ----------- */

type NavFileListState = {
    filesToList: OZFile[];
    selectedFiles: string[];
    ozPinnedFiles: OZFile[];
    enterSelectionMode: (filePath: string) => void;
};
type PreviewOptions = { lines: number; showThumbnail: boolean; showTags: boolean; showAliases: boolean; propertyKey: string; dateField: 'mtime' | 'ctime' };

// Memoized: a row only re-renders when its own props change (e.g. it becomes active/selected/pinned),
// not on every selection or active file change in the list
const NavFile = React.memo((props: {
    file: OZFile;
    plugin: FileTreeAlternativePlugin;
    isActive: boolean;
    isSelected: boolean;
    isPinned: boolean;
    isContentMatch: boolean;
    highlightQuery: string;
    highlightContent: boolean;
    iconBeforeFileName: boolean;
    showFileNameAsFullPath: boolean;
    previewOptions: PreviewOptions | null;
    selectionMode: boolean;
    setSelectionMode: (selectionMode: boolean) => void;
    listStateRef: React.MutableRefObject<NavFileListState>;
    setSelectedFiles: SetterOrUpdater<string[]>;
    setOzPinnedFiles: SetterOrUpdater<OZFile[]>;
    setActiveOzFile: SetterOrUpdater<OZFile>;
    lastSelectedFileRef: React.MutableRefObject<string | null>;
}) => {
    const {
        file,
        plugin,
        isActive,
        isSelected,
        isPinned,
        isContentMatch,
        highlightQuery,
        highlightContent,
        iconBeforeFileName,
        showFileNameAsFullPath,
        previewOptions,
        selectionMode,
        setSelectionMode,
        listStateRef,
        setSelectedFiles,
        setOzPinnedFiles,
        setActiveOzFile,
        lastSelectedFileRef,
    } = props;

    const [hoverActive, setHoverActive] = useState<boolean>(false);

    const triggerContextMenu = (e: React.MouseEvent | React.TouchEvent) => {
        const { ozPinnedFiles, selectedFiles, enterSelectionMode } = listStateRef.current;
        FileViewHandlers.triggerContextMenu({
            file,
            e,
            plugin,
            ozPinnedFiles,
            setOzPinnedFiles,
            selectedFiles,
            setSelectedFiles,
            onEnterSelectionMode: selectionMode ? undefined : () => enterSelectionMode(file.path),
        });
    };

    const longPressEvents = useLongPress(triggerContextMenu, 500);

    useEffect(() => {
        const handleKeyDownEvent = (e: KeyboardEvent) => {
            if (e.key === 'Control' || e.key === 'Meta') {
                let el = document.querySelector(`.oz-nav-file-title[data-path="${file.path}"]`);
                if (el) plugin.app.workspace.trigger('link-hover', {}, el, file.path, file.path);
            }
        };

        if (hoverActive && plugin.settings.filePreviewOnHover) {
            document.addEventListener('keydown', handleKeyDownEvent);
            return () => {
                document.removeEventListener('keydown', handleKeyDownEvent);
            };
        }
    }, [hoverActive]);

    const FileIcon = useMemo(
        () =>
            FileViewHandlers.getFileIcon({
                file,
            }),
        [iconBeforeFileName, file]
    );

    const fileDisplayName = useMemo(() => {
        return showFileNameAsFullPath ? Util.getFileNameAndExtension(file.path).fileName : file.basename;
    }, [showFileNameAsFullPath, file.path]);

    const snippet = useSearchSnippet(file.path, isContentMatch ? highlightQuery : '', plugin.app);
    // Only the note name is searched, so folders of a full path are not highlighted
    const folderPrefix = fileDisplayName.endsWith(file.basename) ? fileDisplayName.slice(0, -file.basename.length || undefined) : '';

    const handleFileClick = (e: React.MouseEvent) => {
        // Same modifiers as Obsidian's file explorer:
        // Ctrl/Cmd click opens in a new tab (with Shift/Alt to the right), Alt/Option click toggles selection, Shift click selects a range
        if (e.metaKey || e.ctrlKey) {
            // Outside selection mode the opened note gets highlighted like a plain click; a running selection is kept
            if (!selectionMode) {
                setSelectedFiles([file.path]);
                lastSelectedFileRef.current = file.path;
            }
            FileViewHandlers.openFile({
                e,
                file,
                plugin,
                setActiveOzFile,
            });
        } else if ((selectionMode && !e.shiftKey) || e.altKey) {
            // Toggle selection (plain tap in selection mode, Alt/Option click otherwise).
            // Any multi-select switches on selection mode, so its header and action bar show up
            setSelectedFiles((prev) => (prev.includes(file.path) ? prev.filter((p) => p !== file.path) : [...prev, file.path]));
            lastSelectedFileRef.current = file.path;
            setSelectionMode(true);
        } else if (e.shiftKey) {
            // Range selection
            setSelectionMode(true);
            const { filesToList } = listStateRef.current;
            const anchor = lastSelectedFileRef.current || file.path;
            const anchorIndex = filesToList.findIndex((f) => f.path === anchor);
            const currentIndex = filesToList.findIndex((f) => f.path === file.path);

            if (anchorIndex !== -1 && currentIndex !== -1) {
                const start = Math.min(anchorIndex, currentIndex);
                const end = Math.max(anchorIndex, currentIndex);
                const rangePaths = filesToList.slice(start, end + 1).map((f) => f.path);
                setSelectedFiles(rangePaths);
            } else {
                setSelectedFiles([file.path]);
                lastSelectedFileRef.current = file.path;
            }
        } else {
            // Single selection & open
            setSelectedFiles([file.path]);
            lastSelectedFileRef.current = file.path;
            FileViewHandlers.openFile({
                e,
                file,
                plugin,
                setActiveOzFile,
            });
        }
    };

    const titleElement = (
        <div className="oz-nav-file-title" data-path={file.path}>
            <div className="oz-nav-file-title-content">
                {selectionMode && (
                    <span className={'oz-nav-file-checkbox' + (isSelected ? ' is-checked' : '')} role="checkbox" aria-checked={isSelected}>
                        {isSelected && <Icons.BiCheck size={14} />}
                    </span>
                )}
                {iconBeforeFileName && <FileIcon className="oz-nav-file-icon" size={15} />}
                {folderPrefix}
                <HighlightedText text={fileDisplayName.slice(folderPrefix.length)} query={highlightQuery} fuzzy={true} />
            </div>
            {isPinned && <Icons.FaThumbtack className="oz-nav-file-tag" size={14} />}
            {file.extension !== 'md' && <span className="oz-nav-file-tag">{file.extension}</span>}
        </div>
    );

    return (
        <div
            className={
                'oz-nav-file' +
                (previewOptions ? ' oz-nav-file-preview-mode' : '') +
                (selectionMode ? ' oz-nav-file-selection-mode' : '') +
                (isActive ? ' is-active' : '') +
                (isSelected ? ' is-selected' : '')
            }
            key={file.path}
            // On phones a held finger would start a drag instead of opening the context menu
            draggable={!Platform.isPhone}
            onDragStart={(e) =>
                FileViewHandlers.dragStarted({
                    e,
                    file,
                    plugin,
                    selectedFiles: listStateRef.current.selectedFiles,
                })
            }
            onClick={handleFileClick}
            onAuxClick={(e) => FileViewHandlers.onAuxClick({ e, plugin, file })}
            onContextMenu={triggerContextMenu}
            onMouseEnter={(e) =>
                FileViewHandlers.mouseEnteredOnFile({
                    e,
                    file,
                    plugin,
                    setHoverActive,
                })
            }
            onMouseLeave={(e) => FileViewHandlers.mouseLeftFile({ e, file, setHoverActive })}
            {...longPressEvents}>
            {previewOptions ? (
                // The preview renders the title itself so its thumbnail can sit next to the title and the text
                <NavFilePreview
                    file={file}
                    plugin={plugin}
                    options={previewOptions}
                    title={titleElement}
                    snippet={snippet}
                    highlightQuery={highlightContent ? highlightQuery : ''}
                />
            ) : (
                <React.Fragment>
                    {titleElement}
                    {snippet && (
                        <div className="oz-nav-file-search-snippet">
                            <HighlightedText text={snippet} query={highlightQuery} fuzzy={false} />
                        </div>
                    )}
                </React.Fragment>
            )}
        </div>
    );
});

/* ----------- BLOCK OF NAVFILES (rendered once scrolled into view) ----------- */

const NavFileBlock = (
    props: Omit<React.ComponentProps<typeof NavFile>, 'file' | 'isActive' | 'isSelected' | 'isPinned' | 'isContentMatch' | 'iconBeforeFileName' | 'showFileNameAsFullPath'> & {
        files: OZFile[];
        activePath: string | undefined;
        selectedPaths: Set<string>;
        pinnedPaths: Set<string>;
        contentMatchPaths: Set<string>;
    }
) => {
    const { files, activePath, selectedPaths, pinnedPaths, contentMatchPaths, ...rowProps } = props;
    const { iconBeforeFileName, showFileNameAsFullPath } = props.plugin.settings;
    return (
        <React.Fragment>
            {files.map((file) => (
                <NavFile
                    {...rowProps}
                    key={file.path}
                    file={file}
                    isActive={activePath === file.path}
                    isSelected={selectedPaths.has(file.path)}
                    isPinned={pinnedPaths.has(file.path)}
                    isContentMatch={contentMatchPaths.has(file.path)}
                    iconBeforeFileName={iconBeforeFileName}
                    showFileNameAsFullPath={showFileNameAsFullPath}
                />
            ))}
        </React.Fragment>
    );
};

/* ----------- TEXT WITH THE FOUND PARTS HIGHLIGHTED ----------- */

const HighlightedText = (props: { text: string; query: string; fuzzy: boolean }) => {
    const { text, query, fuzzy } = props;
    const ranges = useMemo(() => (query ? prepareHighlighter(query, { fuzzy })(text) : []), [text, query, fuzzy]);
    if (ranges.length === 0) return <React.Fragment>{text}</React.Fragment>;
    return (
        <React.Fragment>
            {ranges.map(([from, to], i) => (
                <React.Fragment key={from}>
                    {text.slice(i === 0 ? 0 : ranges[i - 1][1], from)}
                    <span className="oz-search-highlight">{text.slice(from, to)}</span>
                </React.Fragment>
            ))}
            {text.slice(ranges[ranges.length - 1][1])}
        </React.Fragment>
    );
};

/* ----------- NAVFILE PREVIEW (excerpt, date, tags, thumbnail) ----------- */

const NavFilePreview = (props: {
    file: OZFile;
    plugin: FileTreeAlternativePlugin;
    options: PreviewOptions;
    title: React.ReactNode;
    snippet: string;
    highlightQuery: string;
}) => {
    const { file, plugin, options, title, snippet, highlightQuery } = props;
    const preview = usePreview(file.path, plugin.app);

    const thumbnailSrc = useMemo(() => {
        if (!options.showThumbnail || !preview?.imagePath) return null;
        const imageFile = plugin.app.vault.getAbstractFileByPath(preview.imagePath);
        return imageFile instanceof TFile ? plugin.app.vault.getResourcePath(imageFile) : null;
    }, [options.showThumbnail, preview?.imagePath]);

    // For content matches the line with the match replaces the beginning of the note
    const excerpt = snippet || preview?.excerpt;

    const timestamp = preview ? preview[options.dateField] : file.stat[options.dateField];
    const tags = options.showTags && preview ? preview.tags.slice(0, 3) : [];
    const aliases = options.showAliases && preview ? preview.aliases.slice(0, 2) : [];
    const propertyValue = preview ? PreviewCache.getPropertyValue(preview.frontmatter, options.propertyKey) : '';

    return (
        <div className="oz-nav-file-preview">
            <div className="oz-nav-file-preview-body">
                {title}
                {excerpt && (
                    <div className="oz-nav-file-preview-excerpt" style={{ WebkitLineClamp: options.lines }}>
                        <HighlightedText text={excerpt} query={highlightQuery} fuzzy={false} />
                    </div>
                )}
                <div className="oz-nav-file-preview-meta">
                    <span className="oz-nav-file-preview-date">{PreviewCache.formatPreviewDate(timestamp)}</span>
                    {propertyValue && (
                        <span className="oz-nav-file-preview-property" aria-label={options.propertyKey}>
                            {propertyValue}
                        </span>
                    )}
                    {aliases.map((alias) => (
                        <span className="oz-nav-file-preview-alias" key={'alias-' + alias} aria-label="Alias">
                            {alias}
                        </span>
                    ))}
                    {tags.map((tag) => (
                        <span className="oz-nav-file-preview-tag" key={tag}>
                            {tag}
                        </span>
                    ))}
                </div>
            </div>
            {thumbnailSrc && <img className="oz-nav-file-preview-thumbnail" src={thumbnailSrc} loading="lazy" draggable={false} alt="" />}
        </div>
    );
};

/* ----------- SELECTION MODE HEADER & ACTION BAR ----------- */

const SelectionHeader = (props: {
    selectedCount: number;
    allSelected: boolean;
    onSelectAll: () => void;
    onDeselectAll: () => void;
    onDone: () => void;
}) => {
    const { selectedCount, allSelected, onSelectAll, onDeselectAll, onDone } = props;
    return (
        <div className="oz-flex-container oz-selection-header">
            <button className="oz-selection-header-button" onClick={allSelected ? onDeselectAll : onSelectAll}>
                {allSelected ? 'Deselect all' : 'Select all'}
            </button>
            <div className="oz-selection-count">{selectedCount} selected</div>
            <button className="oz-selection-header-button mod-cta" onClick={onDone}>
                Done
            </button>
        </div>
    );
};

const SelectionActionBar = (props: {
    plugin: FileTreeAlternativePlugin;
    selectedFiles: string[];
    ozPinnedFiles: OZFile[];
    setOzPinnedFiles: SetterOrUpdater<OZFile[]>;
    onDone: () => void;
}) => {
    const { plugin, selectedFiles, ozPinnedFiles, setOzPinnedFiles, onDone } = props;
    const nothingSelected = selectedFiles.length === 0;
    const allPinned = FileViewHandlers.allFilesPinned(selectedFiles, ozPinnedFiles);

    return (
        <div className="oz-selection-action-bar">
            <button
                className="oz-selection-action"
                disabled={nothingSelected}
                onClick={() => {
                    FileViewHandlers.moveFiles({ plugin, filePaths: selectedFiles });
                    onDone();
                }}>
                <Icons.MdDriveFileMove size={20} />
                <span>Move</span>
            </button>
            <button
                className="oz-selection-action"
                disabled={nothingSelected}
                onClick={() => {
                    FileViewHandlers.togglePinFiles({ plugin, filePaths: selectedFiles, ozPinnedFiles, setOzPinnedFiles });
                    onDone();
                }}>
                <Icons.FaThumbtack size={17} />
                <span>{allPinned ? 'Unpin' : 'Pin'}</span>
            </button>
            <button
                className="oz-selection-action mod-warning"
                disabled={nothingSelected}
                onClick={() => FileViewHandlers.deleteFiles({ plugin, filePaths: selectedFiles, onDeleted: onDone })}>
                <Icons.BiTrash size={20} />
                <span>Delete</span>
            </button>
        </div>
    );
};
