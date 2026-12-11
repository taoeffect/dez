# AGENTS.md

This file is a high-level project overview (table of contents) and project Gotchas. Keep additions at that level: name the module, file, or rule in a short line. Never nitty-gritty details, those belong in code docstrings, comments, tests, etc.

If `CLAUDE.md` exists in this repository, it is a symlink to this file; edit only `AGENTS.md`, never `CLAUDE.md` directly.

## Commands

```bash
npm ci                         # install dependencies before building or packaging
npm run dev                    # frontend only, no Tauri shell
npm run tauri dev              # full desktop app
npm run build                  # frontend only: vue-tsc --noEmit && vite build
npm run tauri build            # production Tauri bundle; on Linux use build:linux:appimage (GStreamer paths, patchelf), on macOS build:macos:dmg (its DMG has "Allow Dez")
npm test                       # unit tests (Vitest)
npm run test:watch             # unit tests in watch mode
npm run test:e2e               # WebDriver UI tests on the real app; Linux only (see vitest.e2e.config.ts)
npm run typecheck:e2e          # type-check tests/e2e (`npm run build` does not)
npm run build:desktop          # native bundle for the current platform
npm run build:linux:appimage   # Linux AppImage for the host arch; Linux only; needs patchelf
npm run build:macos:dmg        # Apple Silicon macOS DMG; macOS only
npm run build:macos:app        # Apple Silicon macOS .app; macOS only
npm run bump-version -- [--check] <version>          # npm, Tauri, and Cargo version files; --check only checks
node scripts/release-notes.js <tag> [--out <file>]   # release notes body for a tag
node scripts/update-ffmpeg.js <release tag>           # vendor the ffmpeg and ffprobe programs of a release
node scripts/update-deno.js <version>                 # vendor the Deno program of a release (dez-deno), with its license texts
node scripts/update-libs.js                           # vendor the libraries that Dez ships for the code of runs (src-tauri/libs/)
node scripts/fetch-programs.js [--target <triple>]    # download the bundled programs and skia-canvas's native file of a build target (default: this computer)
node scripts/update-fonts.js                          # vendor the fonts that Dez ships (src-tauri/fonts/)
npm run preview                # preview the built frontend
cd src-tauri && cargo check
cd src-tauri && cargo test
```

- Tauri build scripts first run `npm run clean:rust` (`scripts/clean-rust.js`) and `scripts/fetch-programs.js`. A bare `cargo` build runs neither.
- `build:linux:appimage` runs `scripts/build-linux-appimage.js`; the AppImage bundles the build host's GStreamer plugins.
- macOS builds need Xcode 26+: `build:macos:*` first compile the app icon (`scripts/build-macos-icon.js`); a bare `tauri build` on macOS fails without it.
- `build:macos:dmg` builds the app, then `scripts/build-macos-dmg.js` makes the DMG with dmgbuild from `src-tauri/dmg/`. It needs `python3` 3.11+; `scripts/dmgbuild-requirements.txt` pins the Python wheels by hash, with the 14-day rule of `.npmrc`.
- The user docs of packaging and releases are in `docs/PACKAGING.md`.
- Releases: run `npm run bump-version` and commit before you tag. A pushed `v*` tag runs `.github/workflows/release-desktop.yml`.
- CI rules are in the workflow comments: the CA roots step that starts every job, the one step that may read `ZAI_API_KEY`, the Git LFS files of a job (`.github/actions/pull-lfs-files`), the bundled programs of a job (`.github/actions/fetch-programs`).

## Git conventions

Commit messages must use an 80-character maximum line width for both subject and body.

## Architecture

Dez follows an SBP MVC pattern: selectors are the cross-layer API, and code lives in the owning MVC layer. Tauri v2 is the Rust backend; Vue 3 / TypeScript / Vite is the frontend. Pinia setup stores are internal model details.

- `src/model/`: domain state, persistence formats, providers, chat/stream model logic, and model selectors.
- `src/controller/`: user workflows, startup/shutdown, native/Tauri boundaries, the native menubar, HTTP runtime orchestration, updates, and diagnostics.
- `src/view/`: Vue UI, view composables, CodeMirror editor services, toast/theme/clipboard UI selectors, and reactive read adapters.
- `src/utils/`: cross-layer utilities only.
- `src-tauri/`: Rust commands, native HTTP bridge, persistence file I/O, the runs of the bundled programs, the scheme of the app frames, credential storage, and app bootstrap; and the files that Dez ships (programs, fonts, libraries, built-in apps).

 Always build code cleanly, modularly, and with proper architecture and separation of concerns.

### Runtime data flow

The main path of one reply. The comments of each step tell the rest; start at the top comment of `src/controller/stream.ts`.

```text
ThreadEditor (CodeMirror doc) syncs to the active tab's sections
  -> Mod-Enter (key, Submit button, Conversation › Send) -> dez.controller/submitTab
    -> a tab whose reply runs sends nothing (the conversation is read-only until the reply ends)
    -> a message that cannot go gets a "Cannot send" toast and no request
    -> dez.stream/start: one reply is one agent section
      -> chat rounds: dez.provider/streamChat -> dez.http/stream
           -> dez.native/streamHttp -> Rust http_bridge::stream_http
         -> openaiSse.ts / anthropicSse.ts split the stream (tokens, thinking, tool calls, usage, images, audio)
         -> tokens go to the store at once, and to the editor if the tab is visible, in one update a frame (dez.editor/*)
         -> a round that ends with tool calls runs them (dez.controller/tools/run), then sends the next round
         -> slow tool work runs as jobs of the tab (controller/jobs.ts)
         -> a conversation near a limit of its model is compacted before a chat request (compactIfDue); the reply goes on after the notes, in the first section
      -> or, for a media model, one media round: dez.provider/generateMedia
    -> finish/error/cancel reconciles the editor, adds a user section, and saves
    -> finish/error of a reply the user does not look at -> dez.controller/alertReplyEnded
```

### Frontend map (`src/`)

- `main.ts`: registers all selectors; dev builds expose `window.__stores`.
- `view/thread/ThreadEditor.vue`: the one CodeMirror `EditorView` (no contenteditable).
- `view/thread/cmEditor.ts`: doc ⇄ sections, sentinels, state fields, role pill widgets, clipboard format, markdown parsing and styles, `dezTheme`.
- `view/thread/modelChip.ts`, `thinkingPill.ts`, `pillDuration.ts`: the parts of an agent pill (model, thinking, reply time: live, then final).
- `view/editor/liveTimes.ts`: the live parts of a reply that runs (the times of its pill and of its slow tool calls, the jobs that a `jobs_wait` call waits on), drawn by one ticker.
- `view/thread/editorMeasure.ts`: forced CodeMirror re-measures.
- `view/editor/selectors.ts`: `dez.editor/*`, the active-editor bridge (stream patching, scroll follow, Copy Markdown, the rebuild after a compaction, the cards of a deleted app).
- `view/editor/streamWrites.ts`: the stream writes of the visible tab: one editor update a frame (`StreamBatch`), and no write-back of a text that the store holds (`storeHoldsChanges`).
- `view/editor/streamEnd.ts`: the end of a reply in the visible tab: one editor update takes the text and the section models of the store (`streamEndTransactions`), and the undo history starts anew (`editorHistory`, `historyAnew`).
- `view/editor/find.ts`, `findState.ts`, `findHistory.ts`, `view/thread/FindDropdown.vue`: find and replace.
- `view/editor/tables.ts`, `links.ts`, `mentions.ts`: GFM tables, markdown links, and `@id` mentions, shown in place.
- `view/editor/pressClicks.ts`: the one click rule of a clickable mark (a link, a mention chip).
- `view/editor/assetJump.ts`, `drawnAssets.ts`: a click on a mention goes to its asset and flashes it; the drawn assets.
- `view/editor/assetPreview.ts`: the preview box of a mention chip: the asset that it names, which works there as in its place; also of an asset chip of the jobs popup (`dez.editor/previewOutsideChip`).
- `view/editor/mentionPaste.ts`, `model/chat/mentionPaste.ts`: a paste of `@id` mentions copied in another conversation brings along the assets that they name.
- `view/editor/focus.ts`: focus the editor and keep its scroll and caret; use `focusKeepingScroll`, not `view.focus()`.
- `view/editor/viewPlace.ts`: read and show the view place (scroll and caret) of the active tab, which the next start of Dez shows again.
- `view/editor/images.ts`, `imageInsert.ts`, `pendingRanges.ts`: images shown in place of their references, and the pictures of `asset_view` in the panel of a chip, with the same toolbar; the paste and the drop of images, clips, fonts, and data files.
- `view/editor/imageZoom.ts`, `coverBox.ts`: the image zoom (the magnifier of an image's or a font's toolbar shows the image, or the specimen of the font, over the conversation view, or over the Help panel for a shipped font), and the box that it and the expanded view of an app cover.
- `view/editor/fonts.ts`, `assetOverlay.ts`: `<dez:font>` tags shown as font cards (one card builder for a stored and a shipped font); the toolbar, the tooltips, the trash, and the asset menu of a drawn image or font.
- `model/chat/fontTags.ts`, `fontNames.ts`, `controller/fonts.ts`: the font tag, the name of a font from its own tables, and `dez.controller/fonts/*` (save, delete, and the facts of a stored font).
- `model/chat/fontPreviews.ts`, `controller/fontPreviews.ts`: `dez.controller/fonts/preview`, the checked previews of a stored or a shipped font, which the built-in app `dez-font-preview` draws.
- `view/editor/media.ts`, `view/media/`: `<dez:audio>` and `<dez:video>` tags shown as players (`MediaPlayer.vue`, video.js parts in Dez's own skin); `clipVolume.ts`, `model/clipVolume.ts`: the one remembered volume of each clip kind, and its saved value; `clipReads.ts`: the turns of the clip file reads.
- `view/editor/apps.ts`: `<dez:app>` tags shown as app cards (a poster with Run, the size, a trash), the apps that run in the editor, and the delete of an app.
- `view/apps/`: `appFrame.ts` (the frame of one app, and its messages), `appFrameHost.ts` (the frames of the apps that run, each over its card, with its bar, the expanded view, and fullscreen), `hiddenAppFrame.ts` (`dez.ui/runAppFrame`: the frame of one `apps invoke` run of a UI app, which the user does not see), `appFacts.ts` (the facts of an app for its card and its bar), `appIcon.ts`.
- `view/fullscreen.ts`, `view/panels.ts`, `view/focusBack.ts`: `leaveFullscreen` (players and apps); the panels and the prompt of Dez that are open, and `dez.ui/closeTopPanel`, which closes the top one (Escape, and the Close Tab key and menu item); the focus that goes back when the prompt or History closes.
- `view/editor/toolCalls.ts`: `<dez:tool>` blocks shown as chips, each with a panel (the call, its result, and the Job result part of the jobs that it started).
- `view/editor/hiddenAssets.ts`, `compactionChip.ts`, `AssetList.vue`: the hidden assets of a chip, the two compaction chips (assets, summary) with their panels, and the long list of kept assets; `keptAssetsFilter.ts`, `keptFilterBar.ts`: the filter bar of the kept assets (type, length, model, find).
- `view/editor/lineBlocks.ts`, `compaction.ts`, `compactionBlock.ts`, `lineCommands.ts`: the edit rules of whole-line blocks (chips, players, font cards, app cards, the compaction block).
- `view/editor/sectionSpans.ts`: the place and the key of each section of the doc (`sectionSpansField`); the editor fields keep what they read of a section by its key.
- `view/editor/agentTextEdits.ts`: whether a user edit changed the text of a reply (the edited mark of a tab).
- `view/editor/replyLock.ts`: the lock of the conversation while its reply runs (read-only, and the checks of the paths that change files).
- `view/editor/jobStartEdits.ts`: the job starts that a user edit took out of the doc (`goneJobStarts`).
- `view/editor/costReset.ts`: Select All, then a delete, sets the cost numbers of the tab back to those of a new tab, as one undo step.
- `view/editor/assetSelection.ts`, `view/assetFacts.ts`, `view/assetIcons.ts`, `view/assetIdCopy.ts`: the selected look, the facts text, the symbol of an asset, and the copy of its `@id` (the id button of its overlay).
- `view/assetModelLabel.ts`: the model label of an asset's overlay (name, tooltip, symbol). `view/earlierReplyLabel.ts`: the label of an asset that a job of an earlier reply made.
- `controller/images.ts`: `dez.controller/images/*`: store, delete, read, and redraw images; file drops.
- `controller/media.ts`, `clipSources.ts`: `dez.controller/media/*`: save, delete, read, and decode clips; the cleanup of old temp copies.
- `controller/playCopies.ts`, `model/chat/playCopies.ts`: `dez.controller/media/playCopy`, the copy that a local video plays from when this computer cannot play its file, and its memo.
- `controller/clipLengths.ts`: `dez.controller/media/clipLength`, the length of a local clip by the bundled ffprobe, kept for the session (the length filter of the kept assets).
- `model/chat/dataFiles.ts`, `controller/dataFiles.ts`: a pasted or dropped data file (`.csv`, `.tsv`, `.json`, `.txt`) is copied into the work folder of the conversation as `/work/data-<n>.<ext>`, with no id: it is no asset. A `.ttf` or `.otf` file is a font asset (`fontTags.ts`), not a data file.
- `controller/exportAsset.ts`, `model/chat/assetExport.ts`: `dez.controller/exportAsset`, the Export of the asset menu (the save dialog, then a copy of the file or a download of a URL clip).
- `controller/unusedFiles.ts`, `cacheHolds.ts`: the two cleanups of Settings: the files and the cache entries that nothing uses (with the work folders of the conversations that are gone), and the apps that no text names. `controller/workFolders.ts`: the start cleanup of the old run folders of the cache root.
- `model/chat/`: `Section` / `ContentNode` types and helpers, and the text forms of a conversation, each with one writer and recognizer:
  - `images.ts` (image references), `mediaTags.ts` (clips), `appTags.ts` (shown apps), `lineTags.ts` (the scan and the writer that the one-line tags of clips, fonts, and apps share), `toolBlocks.ts` (tool calls), `bridgedCalls.ts` (the tool calls of the code of a `js_eval` call), `pillMarker.ts` (pill markers), `compaction.ts`, `compactionNotes.ts`, `notesTable.ts` (the compaction block, the notes, and the tables of the notes).
  - `mediaIds.ts`, `imageMentions.ts`, `assetMentions.ts` (asset ids and `@id` mentions), `codeRanges.ts` (Markdown code), `hiddenAssets.ts`, `shownPictures.ts`, `fileSignatures.ts` (the type of a file from its first bytes), `assetModels.ts` (the model that made an image or a clip: its `model` mark, and the one rule that reads it).
  - `storedFilePaths.ts`, `linkedFiles.ts`, `mediaFiles.ts`, `unusedFiles.ts` (stored, linked, and unused files), `appNames.ts` (the apps that a text names), `jobStarts.ts` (where a conversation holds the start of a job), `promptNames.ts` (the one rule of a prompt name).
- `model/state/`: Pinia stores (internal) and `dez.model/*` selectors; views read state through `view/modelState.ts`.
- `controller/thread.ts`: `dez.controller/submitTab`. `controller/tabs.ts`: `dez.controller/newTab`, `closeTab`, `deleteConversation` (a delete of a conversation deletes its work folder), `revealConversation`, and the error toast of a failed save (`CONVERSATION_SAVE_EVENT`, `model/state/events.ts`).
- Incognito tabs: `model/chat/incognito.ts` (the rules), `view/thread/IncognitoButton.vue` (the mask of the bottom bar, shown only when `incognitoOption` is true in `app_state.json`), `dez.controller/turnOnIncognito` (`controller/tabs.ts`).
- `controller/stream.ts`, `model/state/streams.ts`, `controller/http.ts`: stream lifecycle (one reply), per-tab sessions, native HTTP streams.
- `model/streams/`: the pure parts of a reply: `messages.ts` (request messages), `toolRound.ts`, `mediaRequest.ts`, `pictureBudget.ts`.
- `model/chat/contextSize.ts`, `model/streams/contextEstimate.ts`: the context size of a tab (the provider's count, plus Dez's estimate; no tokenizer).
- `model/chat/moneyLimit.ts`: the money limit of a tab, the one rule that each paid request path checks (`moneyProblem`; the gates are in `controller/stream.ts`).
- Compaction (a model's notes take the place of the conversation): `controller/compaction.ts`, `compactionApps.ts`, `compactionHistory.ts`, `model/streams/compaction*.ts`, `compactedSections.ts`; `compactIfDue` (`controller/stream.ts`) runs it. The conversation history (`model/streams/compactionHistory.ts`): the sanitized turns since the previous compaction, which a model searches in `/work/conversation-history/`.
- `model/tools/`: the Dez tools (Dez runs them for a model; not a provider's own tools): `registry.ts` (`TOOL_DEFINITIONS`), `arguments.ts`, `subcommands.ts`, and one module per tool.
- `controller/tools.ts`: `dez.controller/tools/run`, the runner of each tool (`ToolRunContext`).
- `controller/modelInvoke.ts`, `videoTool.ts`, `audioTool.ts`, `assetInfo.ts`, `assetView.ts`, `jsEval.ts`: the work of a tool; they register no selector.
- `model/tools/modelInvoke.ts`, `model/tools/chatClips.ts`, `controller/chatClips.ts`: `model_invoke`; the clips that it sends to a text model that reads them (copies with no metadata), and the word times of a transcription, written to `/work/transcript-<clip id>-<provider>-<model>.json` (`transcriptTimesJson`).
- `controller/jobs.ts`, `model/tools/jobs.ts`: `TabJobs`, the jobs of a tab, and the job tools. `dez.stream/cancelJobs` (`controller/stream.ts`): the cancel of the user. `controller/goneJobs.ts`: `dez.controller/jobs/checkGone`, the question after an edit that took out the start of an open job.
- `model/tools/programRuns.ts`, `controller/programRuns.ts`, `model/tools/workFolders.ts`: what the tools that run a bundled program (ffmpeg, ffprobe, Deno) share (`runFfmpegLog`, `ffmpegRunDetails`, `errorOutputEnd`), and their run folders in the cache root (`/run` to a model).
- `model/tools/conversationWork.ts`: the work folder of a conversation (`/work` to a model), which `js_eval`, script apps, the `apps` tool, and `video ffmpeg` (`/work/` inputs, `save_to`) read and write.
- `model/tools/videoFonts.ts`, `videoTextFiles.ts`: the fonts (shipped, by font id, or from `/work`) and the text files of an ffmpeg run (the `fonts` and `text_files` parameters).
- `model/tools/jsEval.ts`, `jsEvalRunner.js`: the `js_eval` tool (code of a model in Deno), and Dez's module of every script run (a `js_eval` call or a script app): its line protocol, and the result texts.
- `model/tools/toolBridge.ts`, `controller/toolBridge.ts`: the tool bridge: the Dez tools that the code of a script run calls with `dez.sbp` (`ScriptRunBridge`, with the rules `JS_EVAL_BRIDGE` or `APP_RUN_BRIDGE`: asset handles `&1`, scoped jobs).
- `model/tools/appsTool.ts`, `lineEdits.ts`, `appManifest.ts`, `appTemplates.ts`, `controller/appsTool.ts`: the `apps` tool: the files of the apps on the virtual root `/apps/`, the shipped libraries on `/libs/` (read only), and the work folder on `/work/`; the built-in mark (`isBuiltInApp`); the one catalog of the libraries in the tool texts (`SHIPPED_LIBRARIES`, `PAGE_LIBRARIES`). `lineEdits.ts` also keeps the old line edits and diff of `edit`, with no caller.
- `model/tools/textEdits.ts`: `apps edit`, find and replace: the rules of each edit of a call, and the lines of the result.
- `model/tools/appsGrep.ts`, `grepMatch.ts`, `controller/grepWorker.ts`: `apps grep`: the checks of a call, the files to search, and the result texts; the matching (a leaf module); the Web Worker that runs the matching, with a time limit.
- `model/tools/appInvoke.ts`, `controller/appInvoke.ts`: `apps invoke`: one run of an app as a job, with checked output files: the code of a script app in Deno, with copies of its inputs, or the handler of the page of a UI app in a hidden frame. A built-in app runs from the bundle. The one script run path (`runScriptJob`) also runs the code of `js_eval`. Every script run gets the shipped fonts (`dez.fonts`); a `js_eval` run, and a run of an app whose manifest has `"native": ["skia-canvas"]`, also get skia-canvas (`runNativeCanvas`).
- `model/tools/inputDecode.ts`, `controller/inputDecode.ts`: the decode of the input clips of a script app before its run (the `decode` of the manifest or of the call, at most `APP_RUN_MAX_DECODED_BYTES`) into raw files that dez-media reads.
- `model/tools/frameSequences.ts`, `controller/frameSequences.ts`: the frame sequences of a script run (`<name>.frames` folders of its output, which `FrameWriter` of `dez-media/frames` writes, and `renderScene` of `dez-media/scene` for a scene of Wanim), encoded into one clip after the run.
- `model/tools/appAliases.ts`: the alias subcommands of `audio` and `video` (`audio beats`, `onsets`, `align`; `video cuts`, `sync`, `title`), each a run of a built-in app that the call waits for (`runAliasCall`, `controller/appInvoke.ts`).
- `model/tools/appBridge.ts`, `controller/appBridge.ts`: the frame bridge: the calls between the page of a UI app and Dez (the read and the save of an image or a clip, and the handler that `apps invoke` runs).
- `model/tools/appShow.ts`: `apps show`: Dez writes the `<dez:app>` tag of a UI app into the reply (`ToolRunContext.showApp`).
- `controller/apps.ts`: `dez.controller/apps/*`: the facts of an app for its card, the list of Settings › Apps (`dez.controller/apps/list`), its delete, its context menu, and the asset read and save of a shown app.
- `model/systemPrompt/`: the built-in system prompt (`systemPrompt.md`), the variables of a template, and its checks.
- `model/modelOutputs.ts`, `modelInputs.ts`, `modelSearch.ts`, `textSearch.ts`: the output types, what Dez can send a model, the model filter, and the one search rule of the model picker, `model_list`, and `apps find`.
- `controller/notifications.ts`, `view/sound.ts`, `assets/sounds/`: the reply-end alerts (sound, system notification).
- `controller/diagnostics/`: `dez.diagnostics/*`: sanitized probes, and the developer's request log (`requestLog.ts`).
- `model/shortcuts.ts`: the editable shortcut registry; user overrides are in the settings store.
- `controller/menu.ts`: the native menubar and the context menus (Tauri only; the asset menu has Reveal in File Manager and Export; the tab menu has Reveal in File Manager, Open Work Folder, and Delete…). `view/composables/useKeyboardShortcuts.ts`: app keys.
- `controller/window.ts`, `windowFit.ts`: restore and save the window size and position.
- `view/app/AppLayout.vue`: layout and bottom bar (`ModelSelector.vue`, `view/thread/UsageLabel.vue`, `view/thread/JobsButton.vue`, `view/thread/SubmitButton.vue`, `view/thread/IncognitoButton.vue`, the Help button).
- `view/thread/UsageLabel.vue`, `tokenLabel.ts`, `costLabel.ts`, `moneyLimitLabel.ts`: the token count, the cost, and the money limit (with its popup) of the active tab's conversation.
- `view/thread/JobsButton.vue`, `jobsLabel.ts`: the jobs tag of the bottom bar, shown while the active tab has jobs (a progress wheel in parts, and the done, failed, cancelled, and running jobs of the batch; counts alone in a narrow bar), and its popup (the jobs of the reply, also the ended ones: done, failed, and cancelled; the chips of the assets that a job made; cancel one, Cancel All; the size in `model/jobsPanelSize.ts`). `JobDetailsDialog.vue`, `jobDetailsDialog.ts`: the details of a job: the prompt and the parameters of a `model_invoke` job, or the call text of a job that runs code or a program.
- `view/composables/useActiveContextSize.ts`: the one view read of the context size; never read it in a `computed`.
- `view/model-selector/`: `ModelPicker.vue` (a virtual list), `ModelOutputFilter.vue`, `ProviderSettingsPopup.vue` (toggles and "Model Parameters" of the active model), `pickerResize.ts` and `PickerHandles.vue` (the resize of the boxes of the bottom bar: the picker, the settings panel, and the jobs popup).
- `view/history/HistoryPanel.vue`: saved conversations.
- `view/help/HelpView.vue`: the Help panel. Keep its texts true when a rule that they tell changes (the Assets page tells the asset rules; the Fonts page tells the rules of the fonts; the Apps page tells the rules of the apps, of the code that a model runs, and of the sandbox; the Providers page tells the ways of a provider that change what you pay or what leaves the computer). The Apps page lists the built-in apps by hand (`BUILT_IN_APPS`; `tests/e2e/help.e2e.ts` checks it against `src-tauri/builtin-apps/`); Thank You reads the `libraries` of `src-tauri/libs/manifest.json`.
- `view/help/ShippedFonts.vue`, `shippedFontCards.ts`: the cards of the shipped fonts on the Fonts page, in a small read-only editor view.
- `view/confirm/`: `dez.ui/confirm`, the in-app yes/no prompt (with an optional checkbox), or a notice with one OK button.
- `view/prompts/PromptManager.vue`, `view/thread/PromptAutocomplete.vue`: saved prompts and `/prompt ` insertion.
- `view/settings/`: Settings (`SettingsView.vue`, `ProviderManager.vue`, `ShortcutManager.vue`, `SystemPromptSettings.vue`, `unusedFiles.ts`, and `AppsSettings.vue`: Settings › Apps, the list of the apps with Open Folder and the trash).
- `view/tabs/TabBar.vue`: tabs (activity colors, drag to reorder, the scroll place that the strip keeps over a new width of the bar).
- `view/modelLabel.ts`: model display names and tooltip text. `view/theme.ts`: theme and editor font size.
- `utils/`: one place for each shared rule: `byteSize.ts`, `countText.ts`, `seriesText.ts`, `durationText.ts`, `oneLineCut.ts`, `textCut.ts`, `formatName.ts`, `homePath.ts`, `errorText.ts`, `abort.ts`, `turns.ts`, `dezLinks.ts`, `regExpSource.ts`, `freshness.ts`, `sameItems.ts`.

### SBP

[SBP](https://github.com/okTurtles/sbp): calls look like `sbp('domain/action', ...args)`; each domain is a stable API owned by one place:

- `dez.model/*`: `src/model/state/index.ts`
- `dez.persistence/*`: `src/model/persistence/index.ts`
- `dez.provider/*`: `src/model/providers/selectors.ts`
- `dez.controller/*`: `src/controller/`
- `dez.stream/*`: `src/controller/stream.ts`
- `dez.http/*`: `src/controller/http.ts`
- `dez.native/*`: `src/controller/native.ts`, the only frontend module that calls Tauri `invoke()`
- `dez.diagnostics/*`: `src/controller/diagnostics/` (sanitized probes, and the developer's request log; no secrets)
- `dez.editor/*`: `src/view/editor/selectors.ts`
- `dez.ui/*`: `src/view/toast/selectors.ts`, `src/view/confirm/selectors.ts`, `src/view/theme.ts`, `src/view/clipboard.ts`, `src/view/sound.ts`, `src/view/apps/hiddenAppFrame.ts`, `src/view/panels.ts`

Rules:

- Components call `dez.controller/*` for workflows, `dez.ui/*` for UI services, and data domains only for direct reads.
- Components and stores never call `dez.native/*`, import Tauri APIs, call `invoke()`, or `fetch()` at runtime.
- Put selector behavior in the registered function body (`export default sbp('sbp/selectors/register', { 'domain/selector': function (...) { ... } })`), not in a same-file wrapper helper.
- No selectors that only forward to another selector, and no controller aliases for simple model mutations (call `dez.model/settings/historyOpen`, not a new `dez.controller/openHistory`).
- Selectors are for high-level, cross-module actions; file-local handlers and helpers are plain functions. Prefer one selector with options over near-duplicates.

### Dependencies

- Zod for runtime validation at untrusted or persisted data boundaries, so malformed JSON never breaks startup.
- `@sbp/okturtles.eventqueue` to serialize async operations that must not race.
- `turtledash` for lodash-style helpers; use its `debounce`, not ad hoc timers.
- `w3c-keyname`, at the version CodeMirror uses, so that shortcut matching (`model/shortcuts.ts`) agrees with CodeMirror keymaps.
- `@lezer/markdown`, the CommonMark parser of the editor, also gives the code rule of `src/model/chat/codeRanges.ts`.
- `virtua` (the model picker's list, the kept assets list) and `@videojs/html` (the media player); `videoJsElements` in `vite.config.ts` must match the video.js elements in `MediaPlayer.vue`.
- `.npmrc` makes npm write exact pins (`save-exact`) and refuse a version that is younger than 14 days (`min-release-age`): pin the newest version that it allows.

### Providers (`src/model/providers/`)

- Every provider is one plain-JSON `ProviderConfig` (`config.ts`), served by one `Provider` class (`provider.ts`) over two wire formats (`apiFormats.ts`: `openai`, `anthropic`).
- Built-ins are in `builtins.ts` (add a config literal; no Rust change); custom providers are in `app_state.json`; `registry.ts` finds both. `docs/CUSTOM_PROVIDERS.md` tells users each config field: keep it true when a field changes.
- Put provider differences in config data, never in `if (providerId === …)` branches. Format code knows no provider name.
- Provider ids must pass `isValidProviderId` (`config.ts`).
- Chat and model HTTP stays in TypeScript (`dez.provider/*`, `dez.http/*`), not in Rust.
- What a model can do is config data, kept on `ModelInfo`: thinking (`thinking.ts`), outputs and request kinds (`types.ts`, `modelParsing.ts`), image, audio, and video input (`modelAudioInput`, `modelVideoInput`), tool calling.
- Toggles are per model: `modelToggles.ts` is the one rule, which the popup and the chat request both read.
- Prompt cache: earlier messages, the system prompt, and the tools array must stay the same bytes in every later request, until a compaction (`apiFormats.ts`, `model/streams/messages.ts`).
- Images of a chat request: which message carries an image and the two image limits are in `model/streams/messages.ts`; the one send size in `imageSize.ts`, `chatImageCopies.ts`.
- Clips of a chat request: only a `model_invoke` call sends them, to a model whose `audioInput` or `videoInput` is true, as the provider's `chatClips` allows (`takesChatClip`, `model/modelInputs.ts`). The format gate is `ApiFormat.sendsClips` (the Anthropic format has no clip parts). The main chat sends only the id of a clip.
- Tools: when a request offers the Dez tools is in `toolsSetting.ts`; the wire shapes of calls and results are in `apiFormats.ts`.
- Media requests: `dez.provider/generateMedia` (`mediaFormats.ts`, `clipRequests.ts`, `clipInputs.ts`). Never a resend with fewer images. At most `mediaApi.maxRequestsAtOnce` of one provider run at one time, of all tabs (`mediaTurns.ts`). Only a `model_invoke` transcription asks for word times (`wordTimes`).
- Media formats: `mediaFormats.ts` (Venice, OpenRouter), `apimartFormat.ts` with `apimartModels.ts` (the rules of its models that Dez cannot read from the docs: the input images and clips, the price rules of some image models, and the music and transcription models), `nanogptFormat.ts` with `nanogptModels.ts` (the facts of its media models that its lists do not tell) and `nanogptPrices.ts` (the prices of its media models, from the `pricing` of each entry); the parts that more than one format uses are in `mediaFormatParts.ts`, which imports only types from `mediaFormats.ts` (no import cycle).
- Generic media parts: the media-only model lists of a provider whose own list holds only text models (`MediaFormat.modelLists`, `listModels`), text jobs (`TextFormat.job`), the `lyrics` text kind (`TEXT_KINDS`, `types.ts`), and the `request` price unit and the price by input clip length (`SINGLE_PRICE_UNITS`, `InputLengthPrice`, `modelPrices.ts`).
- Input images and clips that a provider takes only at a web address are uploaded first (`MediaFormat.inputUpload`; APIMart: a public link for `APIMART_UPLOAD_DAYS` days). The money gate of the uploads has no price, so it is before them (`dez.provider/generateMedia`). A clip that a provider made goes by its own link (`clipLink`, `clipInputs.ts`) to a model that takes clips only so (`urlOnly`), or that takes a clip over its data limit so (`takesLinks`; NanoGPT).
- API docs of a media model (`modelDocs.ts`, `dez.provider/modelDocs`; APIMart's reader: `apimartDocs.ts`): Dez reads pages only on the origin of `mediaApi.docsIndexUrl`, with no key, and caps the facts. The facts are hints: they never make Dez refuse a value. They live in the model cache for an hour (`ModelInfo.docs`), loaded by `dez.controller/modelCache/loadDocs` before each path that reads the rows of the model.
- Prices (`modelPrices.ts`, `chatUsage.ts`): a price that Dez cannot find is unknown (null), never 0. A tab with a money limit refuses a request with an unknown price unless the tab allows unknown prices (`model/chat/moneyLimit.ts`). A chat price that only a price request of the provider tells (`modelPriceRequest`) is loaded before each paid path that reads it (`dez.controller/modelCache/loadPrice`).
- Model parameters (`modelParameters.ts`): Dez refuses a value only when the provider's data tells that the provider refuses it.
- Limits of a model: `knownLimits.json` (rules that the provider's data does not state), `learnedImageLimit.ts`, `modelFamilies.json` (context windows and image limits, from the makers' docs).
- HTTP errors (`errors.ts`): each failed request has a text for its reader, the user or a calling model.
- The API key goes only to URLs that Dez builds: a URL from a provider's response (a reply image, a clip) is fetched with no provider headers.

### Toasts

`src/view/toast/`: emit with `dez.ui/toast`. Payloads and rules: `src/view/toast/README.md`. Chat request errors are sticky error toasts; the thread shows no error text. A toast with a `tabId` shows only while its tab is active (`tabToasts.ts`).

### Backend (`src-tauri/src/`)

- **Keep Rust barebones**: a thin, generic OS interface, not a per-feature API. Reuse or generalize a command (e.g. `load_app_file`) instead of adding a near-copy.
- `commands.rs`, `http_bridge.rs`, `notification.rs`, `idle.rs`: Tauri commands, registered in `lib.rs`.
- `http_bridge.rs`: generic HTTP request, stream, and download. A request body is text or base64 text, never a JSON number array (slow).
- Rust HTTP is reqwest with rustls and the OS root store, not native-tls (no OpenSSL); the reason is in `Cargo.toml`.
- `bundled_tools.rs`, `confinement.rs`: one run of a program of `../binaries/` in a run folder of the cache root, by the rules of its program (`ProgramRules`) and under the OS rule of its run (the files that it can open, no network; on Linux also its system calls). `run_places` gives a Deno run its other places: the libraries and the fonts (read only), the work folder of its conversation, its app, and skia-canvas.
- `app_frames.rs`, `app_client.js`: the `dezapp://` scheme that serves the files of a UI app to its frame, and the shipped libraries at `~libs/` in the folder of each app; the guards of the app frames (the policy of each answer, the navigation guard, the rules of the webview); and Dez's script for the page of an app (`~dez.js`).
- `notification.rs`, `idle.rs`, `session_bus.rs`: system notifications, the user's idle time, and the one Linux D-Bus session connection.
- `persistence.rs`: the file roots (`app`, `cache`, and `FileRoot::Resource`: Tauri's resource dir, read only) and raw private-file I/O; write every private file with `write_private_file` or `PrivateFileWriter`. The places that programs own (`is_program_owned`: the cache root, `apps/`, `work/`) have rules of their own (`link_roots`, `through_link`). `export_file` (the `export_file` command of `commands.rs`) copies an asset only to a path that the save dialog put in the plugin-fs scope.
- `key_store.rs`: `provider_keys.json`. `copilot.rs`: Copilot device flow and token refresh.
- `lib.rs`: plugins, permission reasons, app bootstrap, and the quit hook that stops the bundled tools.
- `../tauri.linux.conf.json`: the Linux copy of the main window, with Tauri's native file drop on.
- `../binaries/`: the ffmpeg (a build of taoeffect/dez-ffmpeg), ffprobe, and Deno programs that Dez ships, with `manifest.json` and their license texts. Only `scripts/update-ffmpeg.js` and `scripts/update-deno.js` write the tracked files; `scripts/fetch-programs.js` downloads the programs, and `../build.rs` checks them.
- `../fonts/`: the fonts that Dez ships for ffmpeg's text filters, and the canvas and the Wanim scenes of a script run (Git LFS), with their licenses and `manifest.json`; only `scripts/update-fonts.js` writes it, `../build.rs` checks it, and `bundle.resources` ships it.
- `../libs/`: the libraries that Dez ships for the code of runs and the pages of UI apps, with Dez's own `dez-media`, `import_map.json`, and `manifest.json`. Each library has a `SKILL.md` for a model (numpy-ts and opentype.js are parts of Wanim). Only `scripts/update-libs.js` writes the vendored folders (with the patches of Wanim, `scripts/wanim-patches.js`), `../build.rs` checks them (`check_libs`), and `bundle.resources` ships the folder.
- `../builtin-apps/`: the built-in script apps (`dez-align`, `dez-beats`, `dez-captions`, `dez-chart`, `dez-cuts`, `dez-font-preview`, `dez-onsets`, `dez-sync`, `dez-title`), which run from the bundle, read only. The `dez-` prefix is theirs (`BUILT_IN_APP_PREFIX`, `src/model/tools/appManifest.ts`): no app of the user can have it, and the `apps` tool marks them `built-in`. `bundle.resources` ships it.
- `../dmg/`: the files of the macOS DMG (`scripts/build-macos-dmg.js`): the window background, the layout (`settings.py`), "Allow Dez" and its icon, and `README.txt`.

## Persistence layout

All app data is under `~/.config/dez/`, except the temp copies of clips and the run folders of the bundled tools. TypeScript owns every format; Rust only moves raw strings and bytes. The libraries, the built-in apps, and the fonts that Dez ships are in the app bundle (Tauri's resource dir), never in a Dez folder.

**"The Dez folders"** means every folder that Dez manages: the app root (`~/.config/dez/`) and Dez's folder in the OS cache (`<OS cache>/dez/`). Nothing else is a Dez folder.

The JSON and conversation files go through `dez.persistence/*` only; the asset files go through `dez.native/*` from their controllers.

- `app_state.json`: tabs, settings, window geometry, provider toggles, custom providers, the open jobs of each conversation, and the view place of the active tab (`src/model/persistence/appState.ts`).
- `conversations/<sanitized-id>.md`: conversations (`src/model/persistence/conversationFormat.ts`).
- `prompts.json`: saved prompt templates (`src/model/persistence/prompts.ts`).
- `model_cache.json`: last-known model lists, fresh price quotes, and the doc facts of media models; no secrets and no raw provider entries (`src/model/persistence/modelCache.ts`).
- `assets/images/`, `assets/audio/`, `assets/video/`: pasted files, and dropped files that Dez copies (`src/controller/images.ts`, `media.ts`).
- `assets/fonts/`: the copies of the pasted and dropped fonts; Dez links no font (`src/model/chat/fontTags.ts`, `src/controller/fonts.ts`).
- `assets/generated/images/`, `audio/`, `video/`: files that models and Dez tools made, and clips that the user saved.
- `assets/generated/views/`: the copies of the pictures that Dez showed a model (`src/model/chat/shownPictures.ts`).
- `apps/<name>/`: the files of an app, which the `apps` tool makes and changes (`src/model/tools/appsTool.ts`), and a script app those of its own folder. The trash of an app deletes the folder (`dez.controller/apps/delete`), and Delete Unreferenced Apps deletes an app that no text names (`src/model/chat/appNames.ts`).
- `work/<conversation-id>/`: the work folder of a conversation (`/work` to a model; `src/model/tools/conversationWork.ts`): the files of its runs, its data files, the word times of its transcriptions, and its conversation history (`conversation-history/`). It goes with its conversation (a History delete, the close of an empty tab), and Delete Unreferenced Files deletes the folder of a conversation that is gone.
- `<OS cache>/dez/media/`: temp copies of clips that are not saved (`src/model/chat/mediaFiles.ts`).
- `<OS cache>/dez/work/<id>/`: the run folder of one call of a bundled tool (`/run` to a model; `src/model/tools/workFolders.ts`).
- `<OS cache>/dez/font-previews/`: the kept previews of the stored fonts (`src/model/chat/fontPreviews.ts`). A shipped font has no kept preview.
- Linked files: a dropped file that is in no temp folder and no Dez folder stays where it is (`src/model/chat/linkedFiles.ts`). Dez never deletes it.
- A text edit or a conversation delete leaves the stored files. The trash of an image, a player, or a font card, Delete Unreferenced Files (`src/model/chat/unusedFiles.ts`), or a compaction (`src/model/streams/compactionFiles.ts`) deletes a stored file.
- `provider_keys.json`: API keys and Copilot tokens (`src-tauri/src/key_store.rs`).

Do not ever read, view, print, or `cat` `~/.config/dez/provider_keys.json`; it can contain API keys and OAuth tokens.

## Gotchas

Each line names a trap and the code whose comments tell it in full. Read those comments before you change that code.

### Editor and sections

- **Do not leak sentinels**: the section and prompt pill sentinels (`cmEditor.ts`) live only in the editor doc, never on disk or in the clipboard. Model text loses them before the store (`ModelTextEscaper`, `readCompactionAnswer`), and a prompt name cannot hold one (`src/model/chat/promptNames.ts`).
- **First section is `user`, or the compaction section** of a compacted conversation: the compaction block, then the reply that ran at the compaction. Its role follows its text and never toggles (`firstSectionRole`, `src/model/chat/compaction.ts`).
- **A role pill belongs to the section after it**, so separator index math is easy to get off by one (`cmEditor.ts`).
- **`model`, `thinking`, and `durationMs` are agent-only**: show, save, or send them only when `role === 'agent'`, and copy them only when set (`src/model/chat/types.ts`).
- **Per-section fields flow through the editor**: the editor writes sections back to the store on each doc change that the store does not hold yet; a new field must follow `SectionModel` in `cmEditor.ts`.
- **Section models are not doc text**: undo and redo put back the role and data of the sections they re-insert (`sectionsField`, `cmEditor.ts`).
- **Only a user edit has a `userEvent`**: a new user edit path must set one; a new program write must not (`view/editor/agentTextEdits.ts`, `costReset.ts`).
- **The conversation is read-only while its reply runs** (`view/editor/replyLock.ts`): a user edit path that changes a file checks `replyLocked` first; a write of Dez has no `userEvent`.
- **The tab of a doc is a part of its editor state** (`stateTab`, `writeBackTab`, `ThreadEditor.vue`): the view writes back only to the tab of its state, and only while `viewTabId` names it. The view holds the old tab for a tick after a switch: never give it another tab's section models. A reset that throws leaves the view with no tab, and an error toast.
- **A compaction swaps the sections under the editor**: `dez.model/tabs/compact` and `dez.editor/rebuildIfVisible` run in the same tick (`compactIfDue`), and it cannot be undone. No delete key next to the block deletes it or joins text to it (`src/view/editor/compaction.ts`).
- **Each section is its own markdown text, and each tool block one block with no markdown** (`sectionSeparatorMarkdown`, `toolBlockMarkdown`, `cmEditor.ts`); code fences and HTML blocks still run into the next sections.
- **Thinking has two copies during a stream** (store and visible editor), and the editor's copy can be a frame behind; see `dez.editor/setSectionThinkingIfVisible`.
- **Never change the stored thinking**: replays send it back, and the prompt cache needs the same bytes. The panel shows `readableThinking` (`src/model/chat/thinking.ts`).
- **Agent pill DOM changes in place**: see `RoleSeparatorWidget.eq` and `pillThinkingUpdater` in `cmEditor.ts`. A change of a section model builds the role pills again only when `samePillParts` tells a difference: a new part of a model that a pill shows must join it.
- **Live times tick in place** (`view/editor/liveTimes.ts`): no editor state and no widget `eq` holds a live time.
- **Streams patch only the visible editor**: the store gets every token at once; the editor only when its tab is active, in one update a frame (`dez.editor/appendTokenIfVisible`; `StreamBatch`, `view/editor/streamWrites.ts`).
- **The doc of the view can be a frame behind the store during a stream**: code that reads the doc for the store, or that writes at the doc end, calls `flushStreamWrites` first; code that gives the view the text of the store (a new state, the end of a reply) calls `dropStreamWrites`, never a flush (`src/view/editor/selectors.ts`).
- **A stream write gets no write-back** (`storeHoldsChanges`, `view/editor/streamWrites.ts`): a program write gets the stream mark only when the store got the same text first, and goes into the view in one update with the stream writes that wait (`StreamBatch.replaceTail`).
- **Stream scroll follow**: never add code that scrolls an editor view up; the frame that puts the stream text into the doc also scrolls (`requestStreamFrame`, `src/view/editor/selectors.ts`).
- **The end of a reply keeps the editor state** (`showEndedReply`, `ThreadEditor.vue`; `view/editor/streamEnd.ts`): one update takes what the store holds, with no write-back, and the undo history starts anew. Only a tab switch and a compaction give the view a new state (`resetViewToActiveTab`). The state of the view has `editorHistory()`, never a plain `history()` (`buildState`).
- **Chip spacing is view only** (`ChipSpacing`, `view/editor/toolCalls.ts`): never change the text of a reply for its look, as the rounds of a reply are read from it.
- **A chip is compared by the text of its block and its state** (`sameCall`, `view/editor/toolCalls.ts`): a part of a call that the chip draws from another source must join the compare.
- **The editor fields read one section at a time, and keep the result by the key of the section** (`sectionSpansField`, `sectionMemo`, `view/editor/sectionSpans.ts`): a kept value comes from the key alone, with offsets in the section text; a rule that needs another section is a pass over the kept values. A new field that reads `sectionTexts` has `sectionSpansField` in its extension list.
- **Never change a section object, or an array, that a memo by section got or gave** (`ChipSection`, `src/model/chat/hiddenAssets.ts`; `MentionSection`, `src/model/chat/assetMentions.ts`).
- **The apps that run are a part of the editor state**: code that gives the view a new state carries them over (`carriedAppRuns`) and calls `syncAppFrames` (`view/editor/apps.ts`). A tab switch stops them.
- **The frame of an app is never in a widget**: CodeMirror makes each widget again, and a frame that moves in the DOM loads again. The host puts it over the card (`view/apps/appFrameHost.ts`).
- **An app that covers the conversation is a modal** for the app keys (`isAppExpanded`, `view/apps/appFrameHost.ts`), and Escape closes a panel of Dez before it (`dez.ui/closeTopPanel`, `view/panels.ts`).
- **The image zoom is a modal too** (`isPanelOpen`, `view/panels.ts`), at z-index 40: under the model pickers of the bottom bar, which open over the editor. It follows its image or font into each new editor state (`zoomFollow`, `view/editor/imageZoom.ts`). A zoom over the Help panel closes with Escape before Help (`isZoomOverPanel`).
- **An app in fullscreen on Linux gets no Escape, `f`, or `F`**: WebKitGTK takes the three keys to leave fullscreen (`stepOut`, `view/apps/appFrameHost.ts`).
- **Never hard-code a shortcut key**: every binding path reads the effective keys from `src/model/shortcuts.ts` and the settings store.
- **Shortcut key order differs by platform**: on Linux the menu accelerator gets the key first; put context checks in the selector both paths call, never only in a key handler.

### Conversation text and assets

- **Image references, media tags, font tags, app tags, and tool calls are plain text** in a section; each has one writer and recognizer (`images.ts`, `mediaTags.ts`, `fontTags.ts`, `appTags.ts`, `toolBlocks.ts` in `src/model/chat/`).
- **Model text never forms a tag or a block**: `ModelTextEscaper` covers the tool blocks, the media tags, the font tags, the app tags, the compaction block, and the message parts of its notes (`toolBlocks.ts`).
- **Find tool blocks in one agent section at a time**, never in the whole doc (`src/model/chat/toolBlocks.ts`).
- **A linked path counts only in a user section, or in the compaction block when its tag lists it** (`linkedRuleParts`, `src/model/chat/compaction.ts`), so that a model's text never makes Dez read a file of the computer.
- **One id sequence for images, clips, and fonts** (`src/model/chat/mediaIds.ts`): never renumber an id that is in the doc, and never give an id that the conversation used before.
- **`@id` mentions** (`src/model/chat/assetMentions.ts`): the request builder and the editor chips find mentions in the same text pieces (`assetTextPieces`); keep the two on that one rule.
- **Code is text** (`src/model/chat/codeRanges.ts`): no reader takes an image, a clip, a font, an app, or a mention in Markdown code, but the id sequence counts its ids (`mediaIds.ts`), and a request sends a tag in code in its request form.
- **An app is no asset**: an app tag holds only the name of the app, with no id and no path (`src/model/chat/appTags.ts`).
- **A hidden asset and a kept asset are normal assets with a mark**: only the view hides them (`src/model/chat/hiddenAssets.ts`, `compaction.ts`); the compaction block is out of view as a whole, and its assets show in the assets chip.
- **The notes of a compaction section are read back** (`src/model/chat/compactionNotes.ts`): a change of a line's form needs a reader of the old form.
- **A compaction keeps only the last message pair word for word** (`compactionScope`, `src/model/streams/compactionAssets.ts`): the newest user message and the reply right before it (`## Last message`, `src/model/chat/compactionNotes.ts`); earlier turns go into `conversation-history/`, and `compactionNotes.ts` still reads the legacy `## User messages` layout of released conversations.
- **The scans of the two cleanups must read every text that can name a stored file or an app**: a new text place, stored-file folder, or kind of cache entry must join them (`src/controller/unusedFiles.ts`). The files of an app are no such text.
- **An app stays only while a text names it** (`namedApps`, `src/model/chat/appNames.ts`): Delete Unreferenced Apps deletes an app that no text names (Delete Unreferenced Files never does), so a compaction lists the apps of its conversation in its notes (`src/model/streams/compactionApps.ts`).
- **Long work in the cache root holds its entry** with `holdingCachePath` (`src/controller/cacheHolds.ts`), or the cleanup deletes it.
- **The work folder goes with its conversation** (`src/model/tools/conversationWork.ts`): a new path that deletes a conversation deletes its folder too. A model sees it only as `/work`, and a run folder of the cache root only as `/run`.
- **The conversation history is no text place for a compaction**: its mention scan does not read it, so a name in it keeps no asset (`workMentionFolder`, `src/model/streams/compactionApps.ts`). The two cleanups read it at each scan, and a name in it keeps a file or an app only while the box "Count conversation history as references" of their question is checked (`cleanupChoice`, `src/model/chat/unusedFiles.ts`). A Dez tool path that writes into `/work` refuses it (`isConversationHistoryPath`); the code of a run can still change it. The refusals and the scan take one rule of its paths (`isInConversationHistory`, `src/model/tools/conversationWork.ts`).
- **A data file is no asset** (`src/model/chat/dataFiles.ts`): it has no id and no tag, and its copy has a neutral name (`data-<n>`), so that no request holds the name of the user's file. A font is an asset: its name comes from its own tables, never from the name of its file (`fontNames.ts`).
- **The webview never parses a font** (no `FontFace`, no `@font-face` of a user or shipped font): the built-in app `dez-font-preview` draws every preview in Deno, and Dez checks its output (`src/model/chat/fontPreviews.ts`).

### Requests and replies

- **A request never starts with an agent message**: the block of the compaction section goes as a `user` message, and the reply text after it as agent rounds (`sectionsToStreamMessages`, `src/model/streams/messages.ts`).
- **Provider role mapping**: internal role `agent` maps to API role `assistant` in both formats.
- **An incognito request has no Dez system prompt, no Dez tools, and no compaction**, by one rule that every reader takes (`requestParts`, `src/model/chat/incognito.ts`). Incognito goes on only before the first request of a tab, and never off (`canTurnOnIncognito`).
- **No stored file path to providers**: every request text goes through `withoutStoredFilePaths` (`src/model/chat/storedFilePaths.ts`); a new request text needs the same.
- **A request holds at most the request form of a media tag or a font tag** (`mediaTagsForRequest`, `fontTagsForRequest`), so a Save, a Delete, or an expiry changes no request bytes.
- **A provider's link of a clip is a secret** (`url`, `fetch-url` of `src/model/chat/mediaTags.ts`): Dez never plays a clip from its `fetch-url`, only the media request that sends the clip by it holds a link (`clipLink`, `src/model/providers/clipInputs.ts`), and error texts drop it (`withoutLinks`, `errors.ts`; `ClipRun.hiddenLinks`).
- **The system prompt and the tools are in the cached prefix**: never put a value that changes between requests (a date, a running count, a random value) into `systemPrompt.md`, its placeholder values, or a tool definition. A constant of the code, such as a limit, is fine.
- **The pictures of `asset_view` stay until the next compaction**, as the same bytes in every request (`src/model/chat/shownPictures.ts`).
- **One picture count**: the picture budget, the compaction check, and what a compaction leaves read the same limits (`src/model/streams/pictureBudget.ts`).
- **An image round has no thinking replay** (`roundThinking`, `src/model/streams/messages.ts`).
- **One agent section per reply**: tool rounds stay in one section, and its thinking keeps one entry for each later round (`SectionThinking.rounds`). After a compaction, the reply text starts after the block (`sectionTextParts`).
- **A tool's image or clip goes after the blocks of its group**, and the next request ends at the last tool message: text after it would be a prefill (`runChatRounds`).
- **A round runs `jobs_wait` after its other calls** (`callRunOrder`, `src/model/streams/toolRound.ts`), and each call writes its final block when it ends (`runToolRound`, `controller/stream.ts`): the group text changes during the round, but the blocks and the results keep the call order.
- **A request names a tool's image or clip only in the tool result** (`madeAssetText`, `src/model/tools/jobs.ts`; `roundRequestText`, `src/model/streams/messages.ts`).
- **A request names a shown app only in the tool result** (`shownAppText`, `src/model/tools/appShow.ts`; `roundRequestText`): the tag of the app does not go in the round after its call.
- **Slow tool work is a job** (`TabJobs`, `controller/jobs.ts`): the tool returns the job's id at once, and the work writes nothing into the reply. Exception: a `js_eval` call first waits a short time for its job, and gives the result itself when the job ends in that time (`startWithWait`).
- **A reply that the user cuts hands its jobs to the next reply of the tab**; a reply that ends on its own ends them, and so does a tab close (`handOverJobs`, `controller/stream.ts`). A model ends the jobs that it names with `job_cancel`; the user ends them from the jobs tag (`dez.stream/cancelJobs`), which also drops a result that no reply got, with its files.
- **A quit of Dez loses no job of a provider**: the open jobs and the waiting media reply of each conversation are in `app_state.json` while they run, and the next start picks them up (`dez.stream/restoreJobs`, `controller/stream.ts`; `TabJobs.restore`). The record of a new job or media reply reaches `app_state.json` only after a save of the conversation file (`holdJobRecordUntilSaved`, `src/model/state/index.ts`). A new end of a job or of a reply must clear its record.
- **The output of a job of an earlier reply has a mark** (`earlier-reply`: `IMAGE_EARLIER_REPLY_KEY`, `src/model/chat/images.ts`; `MEDIA_EARLIER_REPLY_ATTRIBUTE`, `mediaTags.ts`): Dez writes it with the asset, never later, as a request keeps it; a mention paste drops it.
- **An edit that takes out the last start of an open job asks whether to end it** (`dez.controller/jobs/checkGone`): a new place of a conversation that holds a job start must join `src/model/chat/jobStarts.ts`.
- **Reply images and clips are written only while the reply is current** (`replyIsCurrent`, `controller/stream.ts`): a cancelled request can still give a response.
- **Raw model entries are in memory only** (`dez.model/modelCache/rawModel`): a fact of a model that a request or the UI needs must be a field of `ModelInfo`.
- **Provider data in a tool result** goes through `jsonWithoutLocalPaths` (`src/model/tools/localPaths.ts`): a tool result is stored as it was sent.
- **The tool calls of the code of a `js_eval` call are for its panel only** (the `bridged` attribute, `src/model/chat/bridgedCalls.ts`): no request sends them. A job that one of them started belongs to the chip of the `js_eval` call (`blockJobStarts`, `src/model/tools/jobs.ts`).
- **Persistence starts after init**: settings changes made before `dez.model/settings/startPersistence` can be lost.
- **One file queue for each conversation**: its saves and file deletes run in call order (`queueConversationFileTask`, `src/model/state/index.ts`). A task of the queue never awaits a save or a delete of its own conversation: it would wait for itself.
- **Every paid request path checks the money limit of its tab** (`moneyProblem`, `src/model/chat/moneyLimit.ts`): the gates of `controller/stream.ts`, `ToolRunContext.checkMoney` for a tool, and `beforeSend` of `dez.provider/generateMedia` for a media request. A new paid path needs a gate.
- **A media request waits for its turn of the provider before its last money check** (`takeMediaTurn`, `src/model/providers/mediaTurns.ts`; `beforeSend`): never put a wait between the check and the send.

### Media and bundled programs

- **Clips come through Rust**: a clip response goes to a file with `dez.native/downloadAppFile`, not through `dez.http/stream` (the exception: the audio of a chat answer, `chatAudio.ts`).
- **Local clips play from a blob URL with a type that WebKit knows**: WebKitGTK loads no media from the asset protocol; macOS reads the blob's type (`MediaPlayer.vue`, `clipPlayType`).
- **A local video that WebKit cannot play plays from a copy of the bundled ffmpeg** (Dez's PNG-in-MOV clips on macOS), in memory only; the facts, the menu, and the trash keep the clip's own file (`dez.controller/media/playCopy`, `MediaPlayer.vue`).
- **A new editor state makes new players**: a tab switch or a compaction stops a clip that plays; the end of a reply does not (`view/editor/media.ts`).
- **A removed media element frees nothing by itself**: a media element that Vue can remove needs `v-release-on-remove` (`view/media/releaseMedia.ts`).
- **A player loads its clip only near the view of its scroll box**, one time (`near`, `MediaPlayer.vue`): a new caller of `createPlayer` (`view/editor/media.ts`) gives the scroll box, or `null` for a place with a rule of its own. The file reads take turns (`view/media/clipReads.ts`).
- **A clip or an image that is not drawn has the height of a drawn one** (`fallbackPlayerHeight`, `view/editor/media.ts`; `ImageWidget.estimatedHeight`), so CodeMirror draws only the ones near the view. The numbers of the player height are in `cmEditor.ts` (`MEDIA_BAR_HEIGHT_PX` and the constants after it) and in the CSS of `MediaPlayer.vue`: change both.
- **A clip's volume is what its controls set, not what its element reads back**: WebKitGTK reads back the sound server's late reports (`followClipVolume`, `view/media/clipVolume.ts`).
- **A fullscreen player or app hides Dez's layers**: code that shows a prompt or a toast for one calls `leaveFullscreen` first (`view/fullscreen.ts`).
- **File drops differ by platform**: Tauri's native drop on Linux, HTML5 drops on macOS (`dez.controller/images/watchFileDrops`, `droppedFilePaths`); a drop copies or links its file.
- **A bundled tool gets copies, never links**, into its run folder or one private subfolder of it (`fonts/<file>`); a `/work/` input or font of `video ffmpeg` is a copy too. Rust does not check the arguments of ffmpeg and ffprobe: the caller keeps every path outside the run folder out of them. Rust builds the command line of Deno itself (`src-tauri/src/bundled_tools.rs`).
- **The argument rule of the `video` tool is string checks; the OS rule guards the files, and the ffmpeg build has no network code** (`src/model/tools/videoTool.ts`, `src-tauri/src/confinement.rs`): keep all three.
- **After `scripts/update-ffmpeg.js`**, check `REFUSED_PROTOCOLS` and `REFUSED_DEVICES` (`src/model/tools/videoTool.ts`) against the new ffmpeg, that its `-buildconf` still has `--disable-network`, the demuxers that read names from a file's text (`src/model/tools/videoTextFiles.ts`), and whether its x86 bug that `frameCompareArgs` (`src/model/tools/clipAnalysis.ts`) works around is fixed.
- **Deno runs the code of a model behind two guards: the OS rule and Deno's own permissions** (`DENO_RULES`, `src-tauri/src/bundled_tools.rs`; `confinement.rs`). Keep both, and keep its flags and its environment in Rust: only the OS rule holds an `import` in the folders of a run, and one variable of the environment turns the flags off. Deno does not run where the OS cannot confine it. Every Deno run gets Deno's read flag of the libraries and the fonts. A `js_eval` run, and a run of an app whose manifest asks, also get skia-canvas (`run_places`): its native code opens files with no check of Deno, so the OS rule is its only guard.
- **Dez follows no link in a place that programs own** (the cache root, `apps/`, and `work/`; `is_program_owned`, `src-tauri/src/persistence.rs`): Dez's own file code is not confined.
- **Each text of a Deno run goes through `textForModel` as a whole, before any cut** (`src/model/tools/jsEval.ts`): it hides the paths of the computer.
- **After `scripts/update-deno.js`**, run the two sandbox audits: `tests/e2e/js-eval-sandbox.e2e.ts`, and the Rust tests of the OS rule (`mod runs`, `src-tauri/src/bundled_tools.rs`).

### App, build, and tools

- **The asset protocol reads every file** (`assetProtocol` in `tauri.conf.json`), so the webview must never load remote code.
- **CSP disabled**: `"csp": null` in `tauri.conf.json` on purpose during development.
- **An app frame loads only from `dezapp://`**, never from the asset protocol, in an `<iframe sandbox="allow-scripts">`. Its guards are in `src-tauri/src/app_frames.rs`; the audit `tests/e2e/app-frames.e2e.ts` must pass after an update of WebKit, wry, or Tauri.
- **An app is one page**: a frame that loads a second time, or whose page is not the page of its app (a reload, a link), is closed (`src/view/apps/appFrame.ts`).
- **`~dez.js` and `~libs` are reserved names** of the app scheme: no file of an app can have them (`src-tauri/src/app_frames.rs`).
- **The page of an app runs on the thread of Dez's page**: a page that never yields stops Dez, and no time limit of Dez ends it (`src/view/apps/hiddenAppFrame.ts`). So a shown app starts only on a click (`src/view/editor/apps.ts`).
- **The page of an app has no origin**: WebKit hides the errors of a script file that the page loads without `crossorigin` (`UI_OWN_SCRIPT_TAG`, `src/model/tools/appTemplates.ts`).
- **Dez trusts nothing of the page of an app**: the page gets the two asset calls of the frame bridge and no Dez tool (`src/model/tools/appBridge.ts`), and a shown app saves only into the message that the user writes, while the user works in the app (`saveProblem`, `src/view/editor/apps.ts`; `SAVE_NEEDS_USER_TEXT`).
- **`src/model/tools/appBridge.ts` imports no other module of the apps**: `appsTool.ts`, `appTemplates.ts`, and `appInvoke.ts` import it.
- **`apps grep` matches in a Web Worker** (`grepInWorker`, `src/controller/appsTool.ts`): keep the `new Worker(new URL(…))` call in the one form that Vite bundles, and keep `src/model/tools/grepMatch.ts` a leaf module. WebKit gives up on a match that backtracks too much, with no error (`GREP_SLOW_LINE_MS`, `grepMatch.ts`).
- **Linux needs WebKitGTK 2.42 or newer**, to build and to run (`src-tauri/Cargo.toml`, `app_frames.rs`).
- **Tauri capabilities**: a new plugin or core command needs a permission in `src-tauri/capabilities/default.json`; app commands registered in `lib.rs` need none.
- **Copilot auth differs**: device flow commands, not the API-key commands.
- **The window starts hidden**: `dez.controller/window/restore` shows it, so a frontend failure before init shows no window; read the Vite output.
- **Saved window position units differ by platform**: logical points on macOS, physical px elsewhere (`src/controller/window.ts`).
- **Wayland windows have no place**: GTK's Wayland backend cannot read or set the window position (`src/controller/window.ts`). The AppImage is on Wayland too in a Wayland session: its GTK hook does not force X11 (tauri-bundler 2.10 or newer).
- **Long lists draw only the rows in view** (`virtua`; `ModelPicker.vue`, the kept assets list `AssetList.vue`): a far row has no DOM, and a far kept clip has no player unless it plays.
- **`dez.model/tabs/list` copies every section of every tab**: no view reads it. The tab bar reads `dez.model/tabs/summaries`, which reads no section, so a token of a stream does not draw the bar again.
- **Vite port is fixed**: `1420` with `strictPort: true`.
- **`@tauri-apps/plugin-store` is unused**: app files use Dez's own Rust file I/O.
- **Secrets wrapper is not a vault**: `src/utils/secret.ts`; never log provider headers, native HTTP payloads, or diagnostics without sanitization.
- **Sounds and the fonts are in Git LFS**: clone with LFS (`git lfs pull`). A pointer file in place of a sound builds with no error; one in place of a font stops the build.
- **The bundled programs are not in Git**, nor the native `skia.node` of skia-canvas: a new clone has none until `scripts/fetch-programs.js` runs. `build.rs` downloads nothing; it stops the build when a program or a file of a library is missing or is not the file that `binaries/manifest.json` or `libs/manifest.json` pins.
- **The shipped libraries are pinned file by file** (`src-tauri/libs/manifest.json`, `check_libs` in `build.rs`): a new import of `OWN_LIBRARIES` or a change of `import_map.json` needs `node scripts/update-libs.js`, or the build stops. An edit of a file of dez-media or of a `SKILL.md` does not.
- **Wanim is patched when it is vendored** (`scripts/wanim-patches.js`): never edit `src-tauri/libs/wanim/` by hand. Change a patch, then run `node scripts/update-libs.js`; a patch whose anchor text is gone stops it.
- **tauri-build puts the bundled programs next to a debug build**: keep it at 2.7 or newer (`src-tauri/Cargo.toml`).
- **A signed macOS build signs the bundled programs again**, with the hardened runtime and the one entitlements file of the app (`src-tauri/Entitlements.plist`): Deno needs `allow-jit` there, and `disable-library-validation` to load `skia.node` (not yet tested on macOS). A build with no signing identity (`cargo`, `tauri dev`) does not show it (`docs/PACKAGING.md`).
- **Apple has not notarized Dez**: the "Allow Dez" step of the DMG lets the app open (`docs/PACKAGING.md`). The background art, the icon places of `settings.py`, `README.txt` (`src-tauri/dmg/`), and `.github/release-notes-template.md` tell the same steps: keep them in agreement. A macOS app with only the linker's signature is "damaged" for macOS, so `bundle.macOS.signingIdentity` stays `-`.
- When using the `agentic_fetch` tool:
  - If searching the web, *ALWAYS* tell the tool to never use local tools like Grep, and only search the web
  - If searching local folders, *ALWAYS* tell the tool to restrict its searches to this folder only and to never search outside of it

## Code conventions

- Vue SFCs use `<script setup lang="ts">`.
- Pinia stores use setup-function style, not options-style stores.
- TypeScript is strict with `noUnusedLocals` / `noUnusedParameters`; unused imports or parameters break `npm run build`.
- In `src/`, imports omit semicolons and use single quotes; config files keep their double quotes. Match the surrounding file.
- Frontend ids come from `crypto.randomUUID()`.
- Rust uses `thiserror` for error types.
- Rust/TypeScript JSON names are mapped by hand, often with per-field `#[serde(rename = "camelCase")]`; check each struct before changing payloads.
- Styling uses component-scoped CSS or CodeMirror theme rules in `cmEditor.ts`; global theme variables are in `src/view/app/App.vue`. No CSS framework.
- Theme is `data-theme` on `<html>` with a `prefers-color-scheme` fallback.

## Comments

ALWAYS add comments above any code that could be considered confusing, unclear, hackish, or non-idiomatic explaining why the code exists, what scenarios it covers, and what it does.

Brief comments are encouraged above functions that do anything non-trivial explaining the "why and what" of the function.

## Misc. Directives

- When a file needs to move to a new location with only small changes, use the `cp` command to copy it and then the Edit tool instead of reconstructing it manually.
- Import the live SBP function only from the package: `import sbp from '@sbp/sbp'`. Do not import `sbp` via relative paths like `./sbp` or `../sbp`; relative imports are only for selector registration side effects or local SBP types/modules.
- When using the 'tasks' skill, if while working you discover that the steps in a `STEP-*` file are wrong, incomplete, or not the best approach, rewrite that step file to follow the better approach before continuing.
- Any errors should be logged with `console.error` (in addition to being thrown when throwing is still needed).
- Error texts for the user tell whose fault it is and what to do, with raw details last (`src/utils/errorText.ts`). Throw one as an `ExplainedError`; never show only a raw error when Dez knows why.
- A Dez tool that gets a bad call answers with a text that tells the model how to fix the call. A runner throws a `ToolError` (`src/model/tools/types.ts`); a tool result holds no local path.
- Modifications to the project README must be tiny and generally avoided. Larger modifications require user approval (ask first).
- Dez should avoid taking actions on its own that would result in the user's private info (like file paths) being exposed to providers.
  - It's fine if users type them manually themselves, but for example, when designing features like image drag and drop, the image's file path shouldn't be sent to providers.

## Testing approach

- Unit tests: Vitest with colocated `*.test.ts` files; `npm test` also runs `scripts/*.test.js`. Rust unit tests are in the `src-tauri/src/*.rs` files.
- Shared unit test helpers are in a `testing.ts` module next to their tests; never copy one into a test file.
- An editor field that keeps values from state to state has a test that compares its value after a list of edits with that of a new state of the same doc (`applyEdits`, `sameAsNewState`, `conversationEdits`, `longConversation`; `src/view/editor/testing.ts`).
- Unit tests of the shipped JavaScript: `tests/dez-media/` checks dez-media against what NumPy gives (`numpy.json`; run `numpyOracle.py` again after a change of an input), `tests/builtin-apps/` runs the built-in apps with the `dez` object of `testing.ts`, and `tests/wanim/` checks the text of the patched Wanim. `npm run build` type-checks the three, and the files of dez-media and of the built-in apps.
- A module that the editor modules import must not register a selector that a unit test of them registers as a stub: SBP keeps the first registration, and the test hangs (`src/view/confirm/request.ts`).
- Run `npm run build` at the end of a task step with frontend changes (it type-checks), not after every edit.
- Run `npm test` after frontend logic changes.
- Run `cd src-tauri && cargo check` after significant Rust changes, and `cargo test` when touching Rust logic with tests.
- CI runs only `typecheck:e2e` and `test:e2e` (`.github/workflows/e2e.yml`): no unit test and no Rust test runs there.
- Run `npm run test:e2e` after UI behavior changes covered by `tests/e2e/`. It runs the existing debug binary: rebuild first (`tests/e2e/harness/app.ts`).
- Run `npm run typecheck:e2e` after changing the e2e harness or specs.
- No test may call a real provider or run a paid generation: media specs use mock servers only (`tests/e2e/harness/mockServer.ts`, `media.ts`).
- Shared e2e helpers are in `tests/e2e/harness/`; never copy one into a spec. Read the header of a harness module before you use it.
- E2E clicks: never use webdriverio's `.click()`; use the click helpers of `tests/e2e/harness/dom.ts`.
- E2E model data: a spec answers the model list data and the price requests of its model with `jsonAnswers`, and the API docs of a provider with `textAnswers` (`tests/e2e/harness/mockProviderApp.ts`; see `tests/e2e/music.e2e.ts`, and the APIMart mock `tests/e2e/harness/apimartMock.ts`).
- The e2e app has its own `HOME`, `XDG_CONFIG_HOME`, and `XDG_CACHE_HOME` in a temp folder (`tests/e2e/harness/app.ts`).
- E2E cannot send GTK menu accelerators, real clipboard data, or OS file drags; the manual recipes are in `vitest.e2e.config.ts`. It cannot drive a native menu: specs record the context menus that the page asks for (`tests/e2e/harness/menus.ts`).
- E2E specs that restart the app use `MockProviderApp.relaunch()`, after a wait for `model_cache.json` with `readModelCache` (`tests/e2e/harness/fixtures.ts`).
- E2E seeds turn the reply-end alerts off (`quietAppState`); alert specs use the fake notification server (`tests/e2e/harness/notificationServer.ts`).
- E2E clips must be in a format that the CI GStreamer packages decode (VP9 in webm or mp4, wav, Opus in WebM; `.github/workflows/e2e.yml`), except the clips of the tests of a clip that the computer cannot play (`NOT_A_CLIP`, `magicYuvClip`; `tests/e2e/harness/media.ts`).
- E2E stream writes: `tests/e2e/stream-edits.e2e.ts` checks that keys change nothing while a reply streams, and counts the write-backs of the editor. `holdFrames` and `releaseFrames` (`tests/e2e/harness/dom.ts`) hold the frames of the page; a harness helper that waits for a frame hangs between the two.
- E2E end of a reply: `tests/e2e/reply-end.e2e.ts` (a clip that plays goes on in the same player; the undo history starts anew). The unit tests of the update compare its state with a new state of the same sections (`src/view/editor/streamEnd.test.ts`).
- E2E many assets: `tests/e2e/many-assets.e2e.ts` opens a conversation with many clips and images (how many are drawn, the heights of the ones that are not, the load of a clip near the view). CodeMirror draws only the lines near the view, and a player far from it has no source: a spec brings an asset into view before it reads it (`scrollEditorBy`, `tests/e2e/harness/thread.ts`).
- E2E kept assets filters: `tests/e2e/kept-assets-filter.e2e.ts` (the filter bar of the assets chip of a compaction: the type, the length slider with real thumb drags and the real ffprobe, Made by, Find, Clear, and the jump of a mention).
- E2E bundled tools: the specs run the real ffmpeg, ffprobe, and Deno of the debug build (`tests/e2e/bundled-tools.e2e.ts`, `tests/e2e/video-tool.e2e.ts`, `tests/e2e/js-eval.e2e.ts`, and the sandbox audit of Deno, `tests/e2e/js-eval-sandbox.e2e.ts`). The audit of the OS rule alone is Rust tests (`mod runs`, `src-tauri/src/bundled_tools.rs`). A spec reads the files that the app made with the same ffmpeg and ffprobe (`tests/e2e/harness/programs.ts`).
- E2E `apps` tool: `tests/e2e/apps-tool.e2e.ts` runs the file subcommands on the real file commands of the backend, with links in the folder of an app, and `show`; `tests/e2e/apps-invoke.e2e.ts` runs script apps in the real Deno (with the built-in apps, skia-canvas, a scene of Wanim, and decoded inputs) and UI apps in the hidden frame. The unit tests use the in-memory files of `fakeAppFiles` (`src/controller/testing.ts`).
- E2E scenes of Wanim against Manim: `tests/e2e/explainer-frames.e2e.ts` renders JavaScript ports of two Manim CE scenes (`tests/e2e/fixtures/explainer/`) and compares chosen frames with frames of Manim.
- E2E app frames: `tests/e2e/app-frames.e2e.ts` is the audit of the guards of the app frames: pages that try to get out, a server that counts what reaches it, and the controls in Dez's own page (`tests/e2e/harness/appFrames.ts`).
- E2E apps in a conversation: `tests/e2e/app-host.e2e.ts` (the poster, Run, Stop, the keyboard, the trash, the context click, the expanded view, fullscreen, the asset calls of a shown app, the one-page rule). A read of the page of a frame gives the frame the keyboard for WebDriver: read the doc comment of `inFrame` (`tests/e2e/harness/appFrames.ts`) before you use it.
- A `browser.execute` result must not be an object with a set `error` field: webdriverio takes it for a failure of the script.
- E2E specs that open a URL call `stopOpenUrl` (`tests/e2e/harness/dom.ts`), so no browser opens.
- **No display server** (every spec fails with `Hook timed out in 120000ms` in `beforeAll`): run under headless `kwin_wayland`; the recipe is in `vitest.e2e.config.ts`.
- **CI draws with software GL** (Xvfb), so a new page can take a second to draw: read CodeMirror's layout after a frame (`misplacedLines`). `LIBGL_ALWAYS_SOFTWARE=1` gives the same slow frames locally.
- For UI changes beyond unit-testable logic, also check by hand with `npm run tauri dev`.
