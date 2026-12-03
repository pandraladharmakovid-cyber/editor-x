import React, {
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import { Terminal as XTerm } from 'xterm';
import { FitAddon } from 'xterm-addon-fit';
import { SearchAddon } from 'xterm-addon-search';
import { WebLinksAddon } from 'xterm-addon-web-links';
import 'xterm/css/xterm.css';
import {
  ArrowDown,
  ChevronDown,
  ChevronUp,
  StopCircle as CircleStop,
  Copy,
  Eraser,
  Maximize2,
  Minimize2,
  Play,
  RefreshCw,
  Search,
  Terminal as TerminalIcon,
  Trash2,
  X,
} from 'lucide-react';

import { useStore, type FileTreeNode } from '../store/useStore';
import {
  analyzeSmartPaste,
  canCommitSmartPaste,
  commitSmartPasteProject,
  createFile,
  findSmartPasteConflicts,
  formatSmartPasteSummary,
  getSmartPastePreview,
  isSmartPasteProject,
  type SmartPasteAnalysis,
} from '../webcontainer/fileOperations';
import {
  clearTerminal as clearManagedTerminal,
  clearTerminalInstance,
  getProcess,
  interruptProcess,
  killProcess,
  runTerminalProcess,
  setTerminalInstance,
  writeToProcess,
} from '../webcontainer/terminalManager';
import { readFile } from '../webcontainer/webcontainer';
import { buildFileTree } from '../webcontainer/fileWatcher';

const INTERACTIVE_SHELL_ID =
  'editor-x-interactive-shell';

/*
 * 100,000 lines of scrollback so a full 100k-line paste remains
 * readable after it streams through the shell.
 */
const TERMINAL_SCROLLBACK = 100_000;

/*
 * Paste engine tuning.
 *
 * Chunks are written on line boundaries (with a surrogate-pair guard)
 * so the shell's stdin never receives half a character, and the UI
 * yields to the browser between chunks so a multi-megabyte paste
 * never freezes the page.
 */
const PASTE_CHUNK_SIZE = 16 * 1024;

/* Dialog thresholds: huge pastes, or multi-line pastes the shell would
 * execute line-by-line because it has not enabled bracketed paste. */
const PASTE_DIALOG_LINE_THRESHOLD = 50;

const PASTE_LARGE_LINE_THRESHOLD = 1000;

const PASTE_BYTE_THRESHOLD = 256 * 1024;

const countLines = (text: string): number => {
  if (!text) {
    return 0;
  }

  let lines = 1;

  for (let index = 0; index < text.length; index += 1) {
    if (text.charCodeAt(index) === 10) {
      lines += 1;
    }
  }

  return lines;
};

const byteLengthOf = (text: string): number =>
  new TextEncoder().encode(text).byteLength;

const formatBytes = (bytes: number): string => {
  if (bytes < 1024) {
    return `${bytes} B`;
  }

  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }

  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};

/*
 * Cheap language sniffing so "save paste as file" produces a useful
 * extension instead of always .txt.
 */
const guessPasteExtension = (text: string): string => {
  const head = text.trimStart().slice(0, 500);

  if (head.startsWith('{') || head.startsWith('[')) {
    return 'json';
  }

  if (/^<!doctype html|^<html[\s>]/i.test(head)) {
    return 'html';
  }

  if (/^<\?xml/.test(head)) {
    return 'xml';
  }

  if (
    /(^|\n)\s*(import\s+.*from|export\s+(default\s+)?|const\s|let\s|var\s|function\s|class\s|=>)/.test(
      head,
    ) ||
    /\binterface\s+\w+\s*\{/.test(head)
  ) {
    return /\binterface\s+\w+\s*\{|:\s*(string|number|boolean)\b/.test(head)
      ? 'ts'
      : 'js';
  }

  if (/[.#][a-zA-Z][\w-]*\s*(,[^{}]*)?\{[^}]*:[^}]*;/.test(head)) {
    return 'css';
  }

  if (/^#{1,3}\s+\S/.test(head)) {
    return 'md';
  }

  return 'txt';
};

const sortFileNodes = (
  nodes: FileTreeNode[],
): FileTreeNode[] =>
  [...nodes]
    .sort((left, right) => {
      if (left.type !== right.type) {
        return left.type === 'directory' ? -1 : 1;
      }

      return left.name.localeCompare(right.name);
    })
    .map((node) =>
      node.children
        ? { ...node, children: sortFileNodes(node.children) }
        : node,
    );

const TERMINAL_FONT_SIZE = 14;

const TERMINAL_FONT_FAMILY =
  '"Cascadia Code", Menlo, Monaco, "Courier New", monospace';

const SHELL_STARTUP_TIMEOUT = 15000;

type ShellStatus =
  | 'starting'
  | 'ready'
  | 'stopped'
  | 'error';

interface TerminalNotice {
  type: 'info' | 'success' | 'error';
  message: string;
}

interface TerminalStats {
  startedAt: number | null;
  commandsSent: number;
  bytesWritten: number;
}

interface PendingWrite {
  data: string;
}

const wait = (
  milliseconds: number,
): Promise<void> =>
  new Promise((resolve) => {
    window.setTimeout(
      resolve,
      milliseconds,
    );
  });

const isModifierOnlyInput = (
  data: string,
): boolean =>
  data === '\u0000' ||
  data === '\u001b' ||
  data === '\u001b[O' ||
  data === '\u001b[Z';

interface PasteProgress {
  sentLines: number;
  totalLines: number;
  sentBytes: number;
  totalBytes: number;
}

interface PendingLargePaste {
  text: string;
  lines: number;
  bytes: number;
  bracketed: boolean;
}

export const Terminal: React.FC = () => {
  const terminalRef =
    useRef<HTMLDivElement>(null);

  const xtermRef =
    useRef<XTerm | null>(null);

  const fitAddonRef =
    useRef<FitAddon | null>(null);

  const shellReadyRef =
    useRef<Promise<void> | null>(null);

  const shellProcessIdRef =
    useRef<string | null>(null);

  const pendingInputRef =
    useRef<PendingWrite[]>([]);

  /*
   * WebContainer's process.input is a WritableStream. Only one writer may
   * own that stream at a time, so every keyboard event must be serialized.
   * Without this queue, fast typing causes overlapping getWriter()/write()
   * calls; later keystrokes can fail and the shell can be restarted while
   * the user is still typing.
   */
  const inputWriteChainRef =
    useRef<Promise<void>>(Promise.resolve());

  const disposedRef =
    useRef(false);

  const shellStartGenerationRef =
    useRef(0);

  const resizeFrameRef =
    useRef<number | null>(null);

  const noticeTimeoutRef =
    useRef<number | null>(null);

  const lastInputTimeRef =
    useRef(0);

  /* Guards against overlapping paste streams and allows cancellation. */
  const pasteStreamActiveRef =
    useRef(false);

  const pasteCancelRef =
    useRef(false);

  const { clearTerminal, setFileTree, openFile } =
    useStore();

  const [shellStatus, setShellStatus] =
    useState<ShellStatus>('starting');

  const [showScrollButton, setShowScrollButton] =
    useState(false);

  const [isRestarting, setIsRestarting] =
    useState(false);

  const [isMaximized, setIsMaximized] =
    useState(false);

  const [notice, setNotice] =
    useState<TerminalNotice | null>(null);

  const [smartPasteAnalysis, setSmartPasteAnalysis] =
    useState<SmartPasteAnalysis | null>(null);

  const [smartPasteConflicts, setSmartPasteConflicts] =
    useState<string[]>([]);

  const [smartPasteOverwrite, setSmartPasteOverwrite] =
    useState(false);

  const [isSmartPasteBusy, setIsSmartPasteBusy] =
    useState(false);

  /*
   * SUPER terminal paste state.
   *
   * `pasteProgress` streams a live progress readout while a huge
   * paste drains into the shell, and `pendingLargePaste` holds a
   * paste that needs a user decision (stream vs. save as file).
   */
  const [pasteProgress, setPasteProgress] =
    useState<PasteProgress | null>(null);

  const [pendingLargePaste, setPendingLargePaste] =
    useState<PendingLargePaste | null>(null);

  const [isSavingPaste, setIsSavingPaste] =
    useState(false);

  /* Ctrl+F search inside the terminal scrollback. */
  const [isSearchOpen, setIsSearchOpen] =
    useState(false);

  const [searchQuery, setSearchQuery] =
    useState('');

  const [searchMatchCount, setSearchMatchCount] =
    useState(0);

  const [searchMatchIndex, setSearchMatchIndex] =
    useState(0);

  const searchAddonRef =
    useRef<SearchAddon | null>(null);

  const searchInputRef =
    useRef<HTMLInputElement | null>(null);

  const [stats, setStats] =
    useState<TerminalStats>({
      startedAt: null,
      commandsSent: 0,
      bytesWritten: 0,
    });

  const showNotice = useCallback(
    (
      type: TerminalNotice['type'],
      message: string,
    ) => {
      setNotice({
        type,
        message,
      });

      if (
        noticeTimeoutRef.current !== null
      ) {
        window.clearTimeout(
          noticeTimeoutRef.current,
        );
      }

      noticeTimeoutRef.current =
        window.setTimeout(() => {
          setNotice(null);
          noticeTimeoutRef.current =
            null;
        }, 3500);
    },
    [],
  );

  const fitTerminal = useCallback(() => {
    const fitAddon =
      fitAddonRef.current;

    if (!fitAddon) {
      return;
    }

    try {
      fitAddon.fit();
    } catch {
      /*
       * xterm can briefly reject fitting while the
       * container is being mounted or resized.
       */
    }
  }, []);

  const writeRaw = useCallback(
    (data: string) => {
      xtermRef.current?.write(data);
    },
    [],
  );

  const writeLine = useCallback(
    (data: string) => {
      xtermRef.current?.writeln(data);
    },
    [],
  );

  const printInfo = useCallback(
    (message: string) => {
      writeLine(
        `\r\n\x1b[38;5;75mℹ ${message}\x1b[0m`,
      );
    },
    [writeLine],
  );

  const printSuccess = useCallback(
    (message: string) => {
      writeLine(
        `\r\n\x1b[1;32m✔ ${message}\x1b[0m`,
      );
    },
    [writeLine],
  );

  const printError = useCallback(
    (message: string) => {
      writeLine(
        `\r\n\x1b[1;31m✖ ${message}\x1b[0m`,
      );
    },
    [writeLine],
  );

  const updateStatsForInput =
    useCallback((data: string, countCommand = true) => {
      if (isModifierOnlyInput(data)) {
        return;
      }

      const bytes =
        new TextEncoder().encode(
          data,
        ).byteLength;

      setStats((previous) => ({
        ...previous,
        commandsSent:
          previous.commandsSent +
          (countCommand &&
          (data.includes('\r') ||
          data.includes('\n'))
            ? 1
            : 0),
        bytesWritten:
          previous.bytesWritten +
          bytes,
      }));

      lastInputTimeRef.current =
        Date.now();
    }, []);

  const flushPendingInput =
    useCallback(
      async (
        processId: string,
      ): Promise<void> => {
        const pending =
          pendingInputRef.current.splice(
            0,
          );

        if (pending.length === 0) {
          return;
        }

        for (
          const item of pending
        ) {
          const success =
            await writeToProcess(
              processId,
              item.data,
            );

          if (!success) {
            pendingInputRef.current.unshift(
              item,
            );

            break;
          }

          updateStatsForInput(
            item.data,
          );
        }
      },
      [updateStatsForInput],
    );

  const waitForShellProcess =
    useCallback(
      async (): Promise<string | null> => {
        const startedAt =
          Date.now();

        while (
          !disposedRef.current &&
          Date.now() - startedAt <
            SHELL_STARTUP_TIMEOUT
        ) {
          const processId =
            shellProcessIdRef.current;

          if (
            processId &&
            getProcess(processId)
          ) {
            return processId;
          }

          await wait(50);
        }

        return null;
      },
      [],
    );

  const startShell =
    useCallback(
      async (): Promise<void> => {
        if (
          disposedRef.current
        ) {
          return;
        }

        if (
          shellProcessIdRef.current
        ) {
          const existing =
            getProcess(
              shellProcessIdRef.current,
            );

          if (existing) {
            setShellStatus('ready');
            return;
          }

          shellProcessIdRef.current =
            null;
        }

        if (shellReadyRef.current) {
          await shellReadyRef.current;
          return;
        }

        const generation =
          shellStartGenerationRef.current +
          1;

        shellStartGenerationRef.current =
          generation;

        setShellStatus('starting');

        const startup =
          runTerminalProcess(
            'jsh',
            [],
            {
              id: INTERACTIVE_SHELL_ID,

              writeOutputToTerminal:
                true,

              onExit: (
                exitCode,
              ) => {
                if (
                  disposedRef.current
                ) {
                  return;
                }

                if (
                  generation !==
                  shellStartGenerationRef.current
                ) {
                  return;
                }

                if (
                  shellProcessIdRef.current ===
                  INTERACTIVE_SHELL_ID
                ) {
                  shellProcessIdRef.current =
                    null;
                }

                setShellStatus(
                  exitCode === 0
                    ? 'stopped'
                    : 'error',
                );
              },
            },
          )
            .then(
              async (result) => {
                if (
                  disposedRef.current ||
                  generation !==
                    shellStartGenerationRef.current
                ) {
                  killProcess(
                    result.id,
                  );

                  return;
                }

                shellProcessIdRef.current =
                  result.id;

                setShellStatus(
                  'ready',
                );

                setStats(
                  (previous) => ({
                    ...previous,
                    startedAt:
                      previous.startedAt ??
                      Date.now(),
                  }),
                );

                await flushPendingInput(
                  result.id,
                );
              },
            )
            .catch((error) => {
              if (
                disposedRef.current
              ) {
                return;
              }

              shellProcessIdRef.current =
                null;

              setShellStatus(
                'error',
              );

              const message =
                error instanceof Error
                  ? error.message
                  : String(error);

              printError(
                `Terminal startup failed: ${message}`,
              );
            });

        shellReadyRef.current =
          startup;

        try {
          await startup;
        } finally {
          if (
            shellReadyRef.current ===
            startup
          ) {
            shellReadyRef.current =
              null;
          }
        }
      },
      [flushPendingInput, printError],
    );

  const sendInput =
    useCallback(
      (data: string, options?: { countCommand?: boolean }): Promise<void> => {
        if (
          disposedRef.current ||
          !data
        ) {
          return Promise.resolve();
        }

        const countCommand = options?.countCommand ?? true;

        /*
         * IMPORTANT: do not start an independent async write for every
         * xterm onData event. Typing one command produces many events, and
         * paste can produce a very large event. A single promise chain keeps
         * process.input strictly ordered and prevents WritableStream writer
         * collisions.
         */
        const queuedWrite =
          inputWriteChainRef.current.then(
            async () => {
              if (
                disposedRef.current ||
                !data
              ) {
                return;
              }

              const processId =
                shellProcessIdRef.current;

              if (!processId) {
                pendingInputRef.current.push({
                  data,
                });

                void startShell();

                return;
              }

              const process =
                getProcess(processId);

              if (!process) {
                shellProcessIdRef.current =
                  null;

                pendingInputRef.current.push({
                  data,
                });

                setShellStatus(
                  'starting',
                );

                void startShell();

                return;
              }

              const success =
                await writeToProcess(
                  processId,
                  data,
                );

              if (!success) {
                pendingInputRef.current.push({
                  data,
                });

                shellProcessIdRef.current =
                  null;

                setShellStatus(
                  'starting',
                );

                void startShell();

                return;
              }

              updateStatsForInput(
                data,
                countCommand,
              );
            },
          );

        /*
         * Keep the chain alive even if a future write unexpectedly throws.
         * The individual sendInput call still exposes the original promise
         * to its caller, while later keyboard input is never permanently
         * blocked by one failed event.
         */
        inputWriteChainRef.current =
          queuedWrite.catch(() => undefined);

        return queuedWrite;
      },
      [
        startShell,
        updateStatsForInput,
      ],
    );

  const closeSmartPastePreview =
    useCallback(() => {
      if (isSmartPasteBusy) {
        return;
      }

      setSmartPasteAnalysis(null);
      setSmartPasteConflicts([]);
      setSmartPasteOverwrite(false);
    }, [isSmartPasteBusy]);

  const prepareSmartPastePreview =
    useCallback(
      async (source: string): Promise<void> => {
        const analysis = analyzeSmartPaste(source);

        if (!analysis.isProjectPayload) {
          const error = analysis.issues.find(
            (issue) => issue.severity === 'error',
          );

          if (error) {
            printError(error.message);
          }

          return;
        }

        if (!canCommitSmartPaste(analysis)) {
          printError(
            'Smart Paste contains validation errors and cannot be committed.',
          );
          return;
        }

        setIsSmartPasteBusy(true);

        try {
          const conflicts =
            await findSmartPasteConflicts(
              analysis,
              '/',
            );

          if (disposedRef.current) {
            return;
          }

          setSmartPasteAnalysis(analysis);
          setSmartPasteConflicts(conflicts);
          setSmartPasteOverwrite(false);

          printInfo(
            `${formatSmartPasteSummary(analysis)}. Review before creating files.`,
          );
        } catch (error) {
          const message =
            error instanceof Error
              ? error.message
              : String(error);

          printError(
            `Smart Paste preview failed: ${message}`,
          );
        } finally {
          setIsSmartPasteBusy(false);
        }
      },
      [printError, printInfo],
    );

  const handleSmartPasteCommit =
    useCallback(async (): Promise<void> => {
      const analysis = smartPasteAnalysis;

      if (!analysis || isSmartPasteBusy) {
        return;
      }

      if (!canCommitSmartPaste(analysis)) {
        printError(
          'Smart Paste cannot be committed because validation errors remain.',
        );
        return;
      }

      setIsSmartPasteBusy(true);

      try {
        const latestConflicts =
          await findSmartPasteConflicts(
            analysis,
            '/',
          );

        if (latestConflicts.length > 0 && !smartPasteOverwrite) {
          setSmartPasteConflicts(latestConflicts);
          printInfo(
            `${latestConflicts.length} existing file${latestConflicts.length === 1 ? '' : 's'} will be skipped. Enable overwrite if you want to replace them.`,
          );
        }

        const previewFiles = getSmartPastePreview(analysis);

        if (previewFiles.length === 0) {
          printError(
            'Smart Paste preview contains no files.',
          );
          return;
        }

        const result =
          await commitSmartPasteProject(
            analysis,
            {
              targetPath: '/',
              overwrite: smartPasteOverwrite,
              continueOnError: false,
              showProgress: false,
              onFileWritten: (file, index, total) => {
                if (
                  index === 0 ||
                  index === total - 1 ||
                  (index + 1) % 25 === 0
                ) {
                  writeRaw(
                    `\r\n\x1b[38;5;75m[EDITOR X] Smart Paste ${index + 1}/${total}: ${file.path}\x1b[0m`,
                  );
                }
              },
            },
          );

        if (disposedRef.current) {
          return;
        }

        setSmartPasteAnalysis(null);
        setSmartPasteConflicts([]);
        setSmartPasteOverwrite(false);

        if (result.failedFiles.length > 0) {
          printError(
            `Smart Paste finished with ${result.failedFiles.length} failed file${result.failedFiles.length === 1 ? '' : 's'}.`,
          );
        } else {
          printSuccess(
            `Smart Paste created ${result.filesCreated} file${result.filesCreated === 1 ? '' : 's'} and ${result.directoriesCreated} director${result.directoriesCreated === 1 ? 'y' : 'ies'} (${result.bytesWritten.toLocaleString()} bytes).`,
          );
        }
      } catch (error) {
        const message =
          error instanceof Error
            ? error.message
            : String(error);

        printError(
          `Smart Paste commit failed: ${message}`,
        );
      } finally {
        setIsSmartPasteBusy(false);
      }
    }, [
      isSmartPasteBusy,
      printError,
      printInfo,
      printSuccess,
      smartPasteAnalysis,
      smartPasteOverwrite,
      writeRaw,
    ]);

  /*
   * SUPER terminal paste engine.
   *
   * Writes the payload to the shell in ~16 KB line-boundary chunks so a
   * 100k-line paste never freezes the page, never splits a surrogate
   * pair, and stays cancellable. When the shell has enabled bracketed
   * paste (mode 2004) the payload is wrapped in ESC[200~…ESC[201~ so
   * newlines insert text instead of executing it — matching xterm's own
   * paste pipeline. ESC bytes are stripped while bracketing so a crafted
   * clipboard cannot forge the end marker.
   */
  const streamPasteToShell = useCallback(
    async (
      rawText: string,
      options: { bracketed: boolean },
    ): Promise<void> => {
      if (
        disposedRef.current ||
        !rawText
      ) {
        return;
      }

      if (pasteStreamActiveRef.current) {
        showNotice(
          'info',
          'Another paste is still streaming — wait for it to finish.',
        );
        return;
      }

      pasteStreamActiveRef.current = true;
      pasteCancelRef.current = false;

      try {
        /*
         * Preserve the LF newline convention the shell already accepts
         * in this app (CRLF is normalised first).
         */
        let payload = rawText.replace(/\r\n/g, '\n');

        if (options.bracketed) {
          payload = payload.replace(/\x1b/g, '');
          payload = `\x1b[200~${payload}\x1b[201~`;
        }

        const totalBytes = byteLengthOf(payload);
        const totalLines = countLines(rawText);
        const startedAt = performance.now();

        /* Chunk on line boundaries; never split a surrogate pair. */
        const chunks: string[] = [];
        let offset = 0;

        while (offset < payload.length) {
          let end = Math.min(
            offset + PASTE_CHUNK_SIZE,
            payload.length,
          );

          if (end < payload.length) {
            const breakAt = Math.max(
              payload.lastIndexOf('\n', end - 1),
              payload.lastIndexOf('\r', end - 1),
            );

            if (breakAt > offset) {
              end = breakAt + 1;
            } else {
              const tail = payload.charCodeAt(end - 1);

              if (
                tail >= 0xd800 &&
                tail <= 0xdbff
              ) {
                end -= 1;
              }
            }
          }

          if (end <= offset) {
            end = Math.min(
              offset + 1,
              payload.length,
            );
          }

          chunks.push(
            payload.slice(offset, end),
          );
          offset = end;
        }

        const showProgressUi = chunks.length > 1;
        let sentBytes = 0;
        let sentLines = 0;
        let lastProgressAt = 0;
        let cancelled = false;

        if (showProgressUi) {
          setPasteProgress({
            sentLines: 0,
            totalLines,
            sentBytes: 0,
            totalBytes,
          });
        }

        for (
          let index = 0;
          index < chunks.length;
          index += 1
        ) {
          if (
            disposedRef.current ||
            pasteCancelRef.current
          ) {
            cancelled = true;
            break;
          }

          const chunk = chunks[index];

          await sendInput(chunk, {
            countCommand: false,
          });

          sentBytes += byteLengthOf(chunk);
          sentLines +=
            chunk.match(/\n/g)?.length ?? 0;

          const now = performance.now();

          if (
            showProgressUi &&
            (index === chunks.length - 1 ||
              now - lastProgressAt > 80)
          ) {
            lastProgressAt = now;

            setPasteProgress({
              sentLines: Math.min(
                sentLines,
                totalLines,
              ),
              totalLines,
              sentBytes,
              totalBytes,
            });
          }

          if (
            index < chunks.length - 1
          ) {
            /* Yield so the UI stays responsive mid-paste. */
            await new Promise<void>(
              (resolve) => {
                window.setTimeout(resolve, 0);
              },
            );
          }
        }

        const durationSeconds =
          (performance.now() - startedAt) /
          1000;

        if (cancelled) {
          /*
           * A cancelled bracketed paste must still emit the end marker,
           * otherwise the shell keeps treating typed input as pasted text.
           */
          if (options.bracketed) {
            await sendInput('\x1b[201~', {
              countCommand: false,
            });
          }

          showNotice(
            'info',
            `Paste cancelled after ${sentLines.toLocaleString()} lines (${formatBytes(sentBytes)}).`,
          );
        } else if (showProgressUi) {
          const throughput =
            sentBytes /
            1024 /
            1024 /
            Math.max(durationSeconds, 0.001);

          showNotice(
            'success',
            `Pasted ${totalLines.toLocaleString()} lines (${formatBytes(totalBytes)}) in ${durationSeconds.toFixed(1)}s — ${throughput.toFixed(1)} MB/s`,
          );
        }
      } finally {
        setPasteProgress(null);
        pasteStreamActiveRef.current =
          false;
        pasteCancelRef.current = false;
      }
    },
    [sendInput, showNotice],
  );

  /*
   * Save a large paste straight into the workspace as a real file and
   * open it in the editor — the sensible default for pasting code.
   */
  const savePasteAsFile = useCallback(
    async (): Promise<void> => {
      const pending = pendingLargePaste;

      if (!pending || isSavingPaste) {
        return;
      }

      setIsSavingPaste(true);

      try {
        const extension =
          guessPasteExtension(pending.text);

        let path = `pasted.${extension}`;
        let index = 2;

        /*
         * Pick a free filename so repeated pastes never clobber an
         * earlier one.
         */
        while (index < 1000) {
          try {
            await readFile(path);
            path = `pasted-${index}.${extension}`;
            index += 1;
          } catch {
            break;
          }
        }

        await createFile(
          path,
          pending.text,
        );

        const tree =
          await buildFileTree();

        setFileTree(
          sortFileNodes(tree),
        );

        openFile(path, pending.text);

        setPendingLargePaste(null);

        showNotice(
          'success',
          `Saved ${pending.lines.toLocaleString()} lines to ${path} and opened it in the editor.`,
        );
      } catch (error) {
        const message =
          error instanceof Error
            ? error.message
            : String(error);

        showNotice(
          'error',
          `Could not save paste: ${message}`,
        );
      } finally {
        setIsSavingPaste(false);
      }
    },
    [
      isSavingPaste,
      openFile,
      pendingLargePaste,
      setFileTree,
      showNotice,
    ],
  );

  const processPastedText =
    useCallback(
      async (text: string): Promise<void> => {
        if (
          disposedRef.current ||
          !text ||
          isSmartPasteBusy
        ) {
          return;
        }

        if (isSmartPasteProject(text)) {
          await prepareSmartPastePreview(text);
          return;
        }

        const lines = countLines(text);
        const bytes = byteLengthOf(text);
        const bracketed =
          xtermRef.current?.modes
            .bracketedPasteMode ?? false;

        const isHuge =
          lines >=
            PASTE_LARGE_LINE_THRESHOLD ||
          bytes >= PASTE_BYTE_THRESHOLD;

        const needsDecision =
          isHuge ||
          (!bracketed &&
            lines >=
              PASTE_DIALOG_LINE_THRESHOLD);

        /*
         * Huge pastes (e.g. 100k lines) and risky multi-line pastes get
         * an explicit choice: stream into the shell with live progress,
         * or land the text in a file where code belongs. Small pastes
         * stream straight through — no friction.
         */
        if (needsDecision) {
          setPendingLargePaste({
            text,
            lines,
            bytes,
            bracketed,
          });
          return;
        }

        await streamPasteToShell(text, {
          bracketed,
        });
      },
      [
        isSmartPasteBusy,
        prepareSmartPastePreview,
        streamPasteToShell,
      ],
    );

  const handleTerminalPaste =
    useCallback(
      async (event: ClipboardEvent): Promise<void> => {
        if (disposedRef.current) {
          return;
        }

        const text =
          event.clipboardData?.getData('text/plain') ?? '';

        if (!text) {
          return;
        }

        /*
         * Own the browser paste event. xterm's default clipboard bridge is
         * not reliable enough inside the WebContainer terminal, so the
         * pasted text is explicitly forwarded to the shell.
         */
        event.preventDefault();
        event.stopPropagation();

        await processPastedText(text);
      },
      [processPastedText],
    );

  const handleKeyboardPaste =
    useCallback(async (): Promise<void> => {
      if (
        disposedRef.current ||
        isSmartPasteBusy
      ) {
        return;
      }

      try {
        const text =
          await navigator.clipboard.readText();

        if (!text) {
          return;
        }

        await processPastedText(text);
      } catch (error) {
        const message =
          error instanceof Error
            ? error.message
            : String(error);

        printError(
          `Unable to read clipboard: ${message}`,
        );
      }
    }, [
      isSmartPasteBusy,
      printError,
      processPastedText,
    ]);

  const handleClear =
    useCallback(() => {
      const terminal =
        xtermRef.current;

      if (!terminal) {
        return;
      }

      terminal.clear();

      clearManagedTerminal();

      clearTerminal();

      showNotice(
        'success',
        'Terminal output cleared.',
      );
    }, [
      clearTerminal,
      showNotice,
    ]);

  const handleReset =
    useCallback(() => {
      const terminal =
        xtermRef.current;

      if (!terminal) {
        return;
      }

      terminal.reset();

      clearManagedTerminal();

      showNotice(
        'info',
        'Terminal display reset.',
      );
    }, [showNotice]);

  const handleInterrupt =
    useCallback(async () => {
      const processId =
        shellProcessIdRef.current;

      if (!processId) {
        printInfo(
          'No active shell process.',
        );

        return;
      }

      const success =
        await interruptProcess(
          processId,
        );

      if (!success) {
        printError(
          'Unable to send Ctrl+C to the shell.',
        );

        return;
      }

      showNotice(
        'info',
        'Interrupt signal sent.',
      );
    }, [
      printError,
      printInfo,
      showNotice,
    ]);

  const handleRestart =
    useCallback(async () => {
      if (isRestarting) {
        return;
      }

      setIsRestarting(true);

      shellStartGenerationRef.current +=
        1;

      const currentProcessId =
        shellProcessIdRef.current;

      shellProcessIdRef.current =
        null;

      shellReadyRef.current =
        null;

      if (currentProcessId) {
        killProcess(
          currentProcessId,
        );
      }

      setShellStatus(
        'starting',
      );

      const terminal =
        xtermRef.current;

      terminal?.writeln(
        '\r\n\x1b[1;36m────────────────────────────────────────\x1b[0m',
      );

      terminal?.writeln(
        '\x1b[1;36m  Restarting EDITOR X shell...\x1b[0m',
      );

      terminal?.writeln(
        '\x1b[1;36m────────────────────────────────────────\x1b[0m',
      );

      try {
        await wait(100);

        if (
          !disposedRef.current
        ) {
          await startShell();

          const processId =
            await waitForShellProcess();

          if (processId) {
            printSuccess(
              'Interactive shell ready.',
            );
          } else {
            printError(
              'Shell did not become ready in time.',
            );
          }
        }
      } catch (error) {
        const message =
          error instanceof Error
            ? error.message
            : String(error);

        printError(
          `Shell restart failed: ${message}`,
        );
      } finally {
        setIsRestarting(false);
      }
    }, [
      isRestarting,
      printError,
      printSuccess,
      startShell,
      waitForShellProcess,
    ]);

  const handleScrollToBottom =
    useCallback(() => {
      const terminal =
        xtermRef.current;

      if (!terminal) {
        return;
      }

      terminal.scrollToBottom();

      setShowScrollButton(
        false,
      );
    }, []);

  const handleFocus =
    useCallback(() => {
      xtermRef.current?.focus();
    }, []);

  const handleCopySelection =
    useCallback(async () => {
      const terminal =
        xtermRef.current;

      if (!terminal) {
        return;
      }

      const selection =
        terminal.getSelection();

      if (!selection) {
        showNotice(
          'info',
          'Select terminal text first.',
        );

        return;
      }

      try {
        await navigator.clipboard.writeText(
          selection,
        );

        showNotice(
          'success',
          'Terminal selection copied.',
        );
      } catch {
        showNotice(
          'error',
          'Clipboard access was blocked by the browser.',
        );
      }
    }, [showNotice]);

  const handleToggleMaximize =
    useCallback(() => {
      setIsMaximized(
        (previous) => !previous,
      );

      window.setTimeout(
        fitTerminal,
        50,
      );
    }, [fitTerminal]);

  /* ------------------------------------------------------------------ */
  /* In-terminal search (Ctrl+F)                                         */
  /* ------------------------------------------------------------------ */

  const runSearch = useCallback(
    (term: string, direction: 'next' | 'previous' = 'next'): void => {
      const addon = searchAddonRef.current;

      if (!addon) {
        return;
      }

      if (!term) {
        addon.clearDecorations();
        setSearchMatchCount(0);
        setSearchMatchIndex(0);
        return;
      }

      const options = {
        caseSensitive: false,
        incremental: true,
        decorations: {
          matchBackground: '#3a5a8c',
          matchBorder: '#5a8acc',
          matchOverviewRuler: '#5a8acc',
          activeMatchBackground: '#b58a2a',
          activeMatchBorder: '#e0b040',
          activeMatchColorOverviewRuler: '#e0b040',
        },
      };

      if (direction === 'next') {
        addon.findNext(term, options);
      } else {
        addon.findPrevious(term, {
          ...options,
          incremental: false,
        });
      }
    },
    [],
  );

  const closeSearch = useCallback(() => {
    searchAddonRef.current?.clearDecorations();
    setIsSearchOpen(false);
    setSearchQuery('');
    setSearchMatchCount(0);
    setSearchMatchIndex(0);
    xtermRef.current?.focus();
  }, []);

  /* Live match counter while the search bar is open. */
  useEffect(() => {
    const addon = searchAddonRef.current;

    if (!isSearchOpen || !addon) {
      return;
    }

    const subscription =
      addon.onDidChangeResults((results) => {
        setSearchMatchCount(results.resultCount);
        setSearchMatchIndex(
          results.resultIndex >= 0
            ? results.resultIndex
            : 0,
        );
      });

    return () => {
      subscription.dispose();
    };
  }, [isSearchOpen]);

  /* Focus the search input whenever the bar opens. */
  useEffect(() => {
    if (isSearchOpen) {
      window.setTimeout(() => {
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      }, 0);
    }
  }, [isSearchOpen]);

  const getStatusLabel =
    (): string => {
      switch (shellStatus) {
        case 'starting':
          return 'STARTING';

        case 'ready':
          return 'READY';

        case 'stopped':
          return 'STOPPED';

        case 'error':
          return 'ERROR';

        default:
          return 'UNKNOWN';
      }
    };

  const getStatusClass =
    (): string => {
      switch (shellStatus) {
        case 'starting':
          return 'text-yellow-400';

        case 'ready':
          return 'text-emerald-400';

        case 'stopped':
          return 'text-gray-500';

        case 'error':
          return 'text-red-400';

        default:
          return 'text-gray-500';
      }
    };

  useEffect(() => {
    if (
      !terminalRef.current ||
      xtermRef.current
    ) {
      return;
    }

    disposedRef.current = false;

    const xterm =
      new XTerm({
        cursorBlink: true,

        cursorStyle: 'block',

        fontSize:
          TERMINAL_FONT_SIZE,

        fontFamily:
          TERMINAL_FONT_FAMILY,

        theme: {
          background: '#0a0a0a',
          foreground: '#d4d4d4',
          cursor: '#00ff00',
          cursorAccent: '#000000',
          selectionBackground:
            '#3a3d41',

          black: '#000000',
          red: '#cd3131',
          green: '#0dbc79',
          yellow: '#e5e510',
          blue: '#2472c8',
          magenta: '#bc3fbc',
          cyan: '#11a8cd',
          white: '#e5e5e5',

          brightBlack:
            '#666666',
          brightRed:
            '#f14c4c',
          brightGreen:
            '#23d18b',
          brightYellow:
            '#f5f543',
          brightBlue:
            '#3b8eea',
          brightMagenta:
            '#d670d6',
          brightCyan:
            '#29b8db',
          brightWhite:
            '#ffffff',
        },

        scrollback:
          TERMINAL_SCROLLBACK,

        convertEol: true,

        allowProposedApi: true,

        rightClickSelectsWord: true,

        scrollOnUserInput: true,

        fastScrollModifier: 'alt',

        fastScrollSensitivity: 5,

        tabStopWidth: 4,
      });

    const fitAddon =
      new FitAddon();

    const webLinksAddon =
      new WebLinksAddon();

    const searchAddon =
      new SearchAddon();

    xterm.loadAddon(
      fitAddon,
    );

    xterm.loadAddon(
      webLinksAddon,
    );

    xterm.loadAddon(
      searchAddon,
    );

    searchAddonRef.current =
      searchAddon;

    xterm.open(
      terminalRef.current,
    );

    const pasteHandler = (event: ClipboardEvent) => {
      void handleTerminalPaste(event);
    };

    terminalRef.current.addEventListener(
      'paste',
      pasteHandler,
      true,
    );

    xtermRef.current =
      xterm;

    fitAddonRef.current =
      fitAddon;

    setTerminalInstance(
      xterm,
    );

    const initialFit =
      () => {
        fitTerminal();
      };

    requestAnimationFrame(
      () => {
        requestAnimationFrame(
          initialFit,
        );
      },
    );

    /*
     * Keyboard handling.
     *
     * The shell remains responsible for:
     * - command editing
     * - cursor movement
     * - shell history
     * - Ctrl+C
     * - Ctrl+D (explicitly forwarded so browser shortcuts cannot swallow EOF)
     * - tab completion
     * - interactive programs
     *
     * EDITOR X only transports the input.
     */
    const dataDisposable =
      xterm.onData((data) => {
        if (
          disposedRef.current
        ) {
          return;
        }

        void sendInput(data);
      });

    /*
     * Allow normal browser copy when a selection exists.
     *
     * Ctrl+C is deliberately left to xterm/shell when
     * there is no selection so it continues to interrupt
     * the running process.
     */
    const customKeyHandler =
      xterm.attachCustomKeyEventHandler(
        (event) => {
          if (
            event.type !== 'keydown'
          ) {
            return true;
          }

          const isCopy =
            (event.ctrlKey ||
              event.metaKey) &&
            event.key.toLowerCase() ===
              'c';

          if (
            isCopy &&
            xterm.hasSelection()
          ) {
            void handleCopySelection();

            return false;
          }

          const isPaste =
            (event.ctrlKey ||
              event.metaKey) &&
            event.key.toLowerCase() ===
              'v';

          if (isPaste) {
            event.preventDefault();
            void handleKeyboardPaste();

            return false;
          }

          const isEndOfInput =
            event.ctrlKey &&
            !event.shiftKey &&
            !event.altKey &&
            event.key.toLowerCase() ===
              'd';

          if (isEndOfInput) {
            event.preventDefault();
            void sendInput('\u0004');

            return false;
          }

          if (
            event.key === 'F5'
          ) {
            event.preventDefault();

            void handleRestart();

            return false;
          }

          if (
            event.ctrlKey &&
            event.shiftKey &&
            event.key.toLowerCase() ===
              'l'
          ) {
            event.preventDefault();

            handleClear();

            return false;
          }

          if (
            event.ctrlKey &&
            event.shiftKey &&
            event.key.toLowerCase() ===
              'k'
          ) {
            event.preventDefault();

            void handleRestart();

            return false;
          }

          /*
           * Ctrl/Cmd+F opens the in-terminal search bar.
           */
          if (
            (event.ctrlKey ||
              event.metaKey) &&
            !event.altKey &&
            !event.shiftKey &&
            event.key.toLowerCase() ===
              'f'
          ) {
            event.preventDefault();

            setIsSearchOpen(true);

            return false;
          }

          return true;
        },
      );

    void (async () => {
      xterm.writeln(
        '\x1b[1;36m╔══════════════════════════════════════════════╗\x1b[0m',
      );

      xterm.writeln(
        '\x1b[1;36m║              EDITOR X TERMINAL              ║\x1b[0m',
      );

      xterm.writeln(
        '\x1b[1;36m╚══════════════════════════════════════════════╝\x1b[0m',
      );

      xterm.writeln('');

      xterm.writeln(
        '\x1b[90mWebContainer persistent shell\x1b[0m',
      );

      xterm.writeln(
        '\x1b[90m100,000-line scrollback · Ctrl+F search · Interactive jsh\x1b[0m',
      );

      xterm.writeln('');

      await startShell();
    })();

    let scrollTimeout:
      ReturnType<
        typeof setTimeout
      > | null = null;

    const scrollDisposable =
      xterm.onScroll(() => {
        if (
          scrollTimeout !== null
        ) {
          clearTimeout(
            scrollTimeout,
          );
        }

        scrollTimeout =
          setTimeout(() => {
            try {
              const buffer =
                xterm.buffer.active;

              const isAtBottom =
                buffer.viewportY >=
                buffer.baseY;

              setShowScrollButton(
                !isAtBottom,
              );
            } catch {
              /*
               * Ignore transient xterm buffer
               * state while disposing/resizing.
               */
            }
          }, 100);
      });

    const resizeObserver =
      new ResizeObserver(() => {
        if (
          resizeFrameRef.current !==
          null
        ) {
          cancelAnimationFrame(
            resizeFrameRef.current,
          );
        }

        resizeFrameRef.current =
          requestAnimationFrame(() => {
            resizeFrameRef.current =
              null;

            fitTerminal();
          });
      });

    resizeObserver.observe(
      terminalRef.current,
    );

    return () => {
      disposedRef.current = true;

      shellStartGenerationRef.current +=
        1;

      dataDisposable.dispose();

      terminalRef.current?.removeEventListener(
        'paste',
        pasteHandler,
        true,
      );

      scrollDisposable.dispose();

      resizeObserver.disconnect();

      if (
        scrollTimeout !== null
      ) {
        clearTimeout(
          scrollTimeout,
        );
      }

      if (
        resizeFrameRef.current !==
        null
      ) {
        cancelAnimationFrame(
          resizeFrameRef.current,
        );

        resizeFrameRef.current =
          null;
      }

      if (
        noticeTimeoutRef.current !==
        null
      ) {
        window.clearTimeout(
          noticeTimeoutRef.current,
        );

        noticeTimeoutRef.current =
          null;
      }

      const processId =
        shellProcessIdRef.current;

      if (processId) {
        killProcess(
          processId,
        );
      }

      shellProcessIdRef.current =
        null;

      shellReadyRef.current =
        null;

      pendingInputRef.current =
        [];

      inputWriteChainRef.current =
        Promise.resolve();

      /*
       * Drop the registered instance BEFORE disposing it — re-registering
       * a terminal that is about to be disposed left writeToTerminal
       * targeting a dead xterm after unmount/remount.
       */
      clearTerminalInstance();

      xterm.dispose();

      xtermRef.current =
        null;

      fitAddonRef.current =
        null;

      searchAddonRef.current =
        null;
    };
  }, [
    fitTerminal,
    handleClear,
    handleCopySelection,
    handleKeyboardPaste,
    handleRestart,
    handleTerminalPaste,
    sendInput,
    startShell,
  ]);

  useEffect(() => {
    return () => {
      if (
        noticeTimeoutRef.current !==
        null
      ) {
        window.clearTimeout(
          noticeTimeoutRef.current,
        );
      }
    };
  }, []);

  return (
    <div
      className={`
        relative flex h-full min-h-0 flex-col bg-black
        ${
          isMaximized
            ? 'fixed inset-0 z-[80]'
            : ''
        }
      `}
    >
      {/* ================================================================ */}
      {/* Terminal Toolbar                                                 */}
      {/* ================================================================ */}

      <div className="flex h-9 shrink-0 items-center justify-between border-b border-gray-800 bg-gray-900 px-2 sm:px-3">
        {/* Left */}
        <div className="flex min-w-0 items-center gap-2">
          <TerminalIcon
            size={15}
            className="shrink-0 text-green-400"
            aria-hidden="true"
          />

          <span className="text-xs font-semibold tracking-wide text-gray-300">
            TERMINAL
          </span>

          <span className="hidden text-[10px] text-gray-600 sm:inline">
            /
          </span>

          <span className="hidden truncate text-[10px] text-gray-600 sm:inline">
            WebContainer
          </span>

          <span
            className={`ml-1 flex items-center gap-1.5 text-[10px] ${getStatusClass()}`}
            title={`Shell status: ${getStatusLabel()}`}
          >
            <span
              className={`
                h-1.5 w-1.5 rounded-full
                ${
                  shellStatus ===
                  'starting'
                    ? 'animate-pulse bg-yellow-400'
                    : shellStatus ===
                        'ready'
                      ? 'bg-emerald-400'
                      : shellStatus ===
                          'error'
                        ? 'bg-red-400'
                        : 'bg-gray-600'
                }
              `}
            />

            <span>
              {getStatusLabel()}
            </span>
          </span>
        </div>

        {/* Right */}
        <div className="flex shrink-0 items-center gap-0.5">
          {/* Interrupt */}
          <button
            type="button"
            onClick={() => {
              void handleInterrupt();
            }}
            disabled={
              shellStatus !==
              'ready'
            }
            className="
              rounded p-1.5
              text-gray-500
              transition-colors
              hover:bg-gray-800
              hover:text-red-400
              disabled:cursor-not-allowed
              disabled:opacity-40
            "
            title="Interrupt running process (Ctrl+C)"
            aria-label="Interrupt running process"
          >
            <CircleStop
              size={14}
            />
          </button>

          {/* Restart */}
          <button
            type="button"
            onClick={() => {
              void handleRestart();
            }}
            disabled={
              isRestarting
            }
            className="
              rounded p-1.5
              text-gray-500
              transition-colors
              hover:bg-gray-800
              hover:text-gray-200
              disabled:cursor-not-allowed
              disabled:opacity-40
            "
            title="Restart shell (F5)"
            aria-label="Restart shell"
          >
            <RefreshCw
              size={14}
              className={
                isRestarting
                  ? 'animate-spin'
                  : ''
              }
            />
          </button>

          {/* Search */}
          <button
            type="button"
            onClick={() => {
              setIsSearchOpen((open) => !open);
            }}
            className="
              rounded p-1.5
              text-gray-500
              transition-colors
              hover:bg-gray-800
              hover:text-gray-200
            "
            title="Search terminal (Ctrl+F)"
            aria-label="Search terminal"
          >
            <Search size={14} />
          </button>

          {/* Copy */}
          <button
            type="button"
            onClick={() => {
              void handleCopySelection();
            }}
            className="
              hidden rounded p-1.5
              text-gray-500
              transition-colors
              hover:bg-gray-800
              hover:text-gray-200
              sm:block
            "
            title="Copy selected terminal text"
            aria-label="Copy selected terminal text"
          >
            <Copy size={14} />
          </button>

          {/* Clear */}
          <button
            type="button"
            onClick={handleClear}
            className="
              rounded p-1.5
              text-gray-500
              transition-colors
              hover:bg-gray-800
              hover:text-gray-200
            "
            title="Clear terminal (Ctrl+Shift+L)"
            aria-label="Clear terminal"
          >
            <Trash2
              size={14}
            />
          </button>

          {/* Reset */}
          <button
            type="button"
            onClick={handleReset}
            className="
              hidden rounded p-1.5
              text-gray-500
              transition-colors
              hover:bg-gray-800
              hover:text-gray-200
              sm:block
            "
            title="Reset terminal display"
            aria-label="Reset terminal display"
          >
            <Eraser
              size={14}
            />
          </button>

          {/* Maximize */}
          <button
            type="button"
            onClick={handleToggleMaximize}
            className="
              hidden rounded p-1.5
              text-gray-500
              transition-colors
              hover:bg-gray-800
              hover:text-gray-200
              md:block
            "
            title={
              isMaximized
                ? 'Restore terminal'
                : 'Maximize terminal'
            }
            aria-label={
              isMaximized
                ? 'Restore terminal'
                : 'Maximize terminal'
            }
          >
            {isMaximized ? (
              <Minimize2
                size={14}
              />
            ) : (
              <Maximize2
                size={14}
              />
            )}
          </button>

          {/* Focus */}
          <button
            type="button"
            onClick={handleFocus}
            className="
              rounded p-1.5
              text-gray-500
              transition-colors
              hover:bg-gray-800
              hover:text-gray-200
            "
            title="Focus terminal"
            aria-label="Focus terminal"
          >
            <Play
              size={13}
            />
          </button>
        </div>
      </div>

      {/* ================================================================ */}
      {/* Terminal Output                                                   */}
      {/* ================================================================ */}

      <div
        ref={terminalRef}
        className="
          min-h-0
          flex-1
          overflow-hidden
          p-3
        "
        style={{
          backgroundColor:
            '#0a0a0a',
        }}
        onClick={handleFocus}
      />

      {/* ================================================================ */}
      {/* Search bar (Ctrl+F)                                               */}
      {/* ================================================================ */}

      {isSearchOpen && (
        <div
          className="
            absolute
            right-2
            top-11
            z-30
            flex
            items-center
            gap-1
            rounded-md
            border
            border-gray-700
            bg-gray-900/95
            px-2
            py-1.5
            shadow-xl
            backdrop-blur
          "
        >
          <Search
            size={12}
            className="shrink-0 text-gray-500"
          />

          <input
            ref={searchInputRef}
            type="text"
            value={searchQuery}
            onChange={(event) => {
              const value = event.target.value;
              setSearchQuery(value);
              runSearch(value, 'next');
            }}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                closeSearch();
                return;
              }

              if (event.key === 'Enter') {
                event.preventDefault();
                runSearch(
                  searchQuery,
                  event.shiftKey
                    ? 'previous'
                    : 'next',
                );
              }
            }}
            placeholder="Find in terminal…"
            className="
              w-40
              bg-transparent
              text-xs
              text-gray-200
              outline-none
              placeholder:text-gray-600
              sm:w-56
            "
          />

          <span className="min-w-[3rem] text-center text-[10px] tabular-nums text-gray-500">
            {searchQuery && searchMatchCount > 0
              ? `${searchMatchIndex + 1}/${searchMatchCount}`
              : searchQuery
                ? '0/0'
                : ''}
          </span>

          <button
            type="button"
            onClick={() => {
              runSearch(searchQuery, 'previous');
            }}
            className="rounded p-1 text-gray-500 transition-colors hover:bg-gray-800 hover:text-gray-200"
            aria-label="Previous match"
            title="Previous match (Shift+Enter)"
          >
            <ChevronUp size={12} />
          </button>

          <button
            type="button"
            onClick={() => {
              runSearch(searchQuery, 'next');
            }}
            className="rounded p-1 text-gray-500 transition-colors hover:bg-gray-800 hover:text-gray-200"
            aria-label="Next match"
            title="Next match (Enter)"
          >
            <ChevronDown size={12} />
          </button>

          <button
            type="button"
            onClick={closeSearch}
            className="rounded p-1 text-gray-500 transition-colors hover:bg-gray-800 hover:text-gray-200"
            aria-label="Close search"
            title="Close search (Escape)"
          >
            <X size={12} />
          </button>
        </div>
      )}

      {/* ================================================================ */}
      {/* Paste progress bar                                                */}
      {/* ================================================================ */}

      {pasteProgress && (
        <div
          className="
            absolute
            inset-x-0
            bottom-14
            z-30
            px-4
          "
          role="status"
          aria-live="polite"
        >
          <div className="rounded-lg border border-cyan-500/30 bg-gray-950/95 px-3 py-2 shadow-2xl">
            <div className="mb-1.5 flex items-center justify-between text-[10px] text-gray-400">
              <span className="text-cyan-300">
                Streaming paste to shell…
              </span>

              <span className="tabular-nums">
                {pasteProgress.sentLines.toLocaleString()} /{' '}
                {pasteProgress.totalLines.toLocaleString()} lines ·{' '}
                {formatBytes(pasteProgress.sentBytes)} /{' '}
                {formatBytes(pasteProgress.totalBytes)}
              </span>
            </div>

            <div className="h-1.5 overflow-hidden rounded-full bg-gray-800">
              <div
                className="
                  h-full
                  rounded-full
                  bg-gradient-to-r
                  from-cyan-500
                  to-blue-500
                  transition-all
                  duration-150
                "
                style={{
                  width: `${
                    pasteProgress.totalBytes > 0
                      ? Math.min(
                          100,
                          (pasteProgress.sentBytes /
                            pasteProgress.totalBytes) *
                            100,
                        )
                      : 0
                  }%`,
                }}
              />
            </div>

            <div className="mt-1.5 flex justify-end">
              <button
                type="button"
                onClick={() => {
                  pasteCancelRef.current = true;
                }}
                className="
                  rounded
                  px-2
                  py-0.5
                  text-[10px]
                  text-gray-500
                  transition-colors
                  hover:bg-gray-800
                  hover:text-red-400
                "
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ================================================================ */}
      {/* Large paste decision dialog                                       */}
      {/* ================================================================ */}

      {pendingLargePaste && (
        <div
          className="
            absolute
            inset-0
            z-40
            flex
            items-center
            justify-center
            bg-black/70
            p-4
          "
          role="dialog"
          aria-modal="true"
          aria-label="Large paste options"
        >
          <div
            className="
              w-full
              max-w-md
              rounded-xl
              border
              border-gray-700
              bg-gray-900
              p-5
              shadow-2xl
            "
          >
            <div className="mb-1 flex items-center gap-2">
              <ArrowDown
                size={16}
                className="text-cyan-400"
              />
              <h3 className="text-sm font-semibold text-gray-100">
                Large paste detected
              </h3>
            </div>

            <p className="mb-3 text-xs leading-relaxed text-gray-400">
              <span className="font-semibold text-gray-200">
                {pendingLargePaste.lines.toLocaleString()} lines
              </span>{' '}
              ·{' '}
              <span className="font-semibold text-gray-200">
                {formatBytes(pendingLargePaste.bytes)}
              </span>
              {!pendingLargePaste.bracketed && (
                <>
                  {' '}
                  — this shell has{' '}
                  <span className="text-amber-300">
                    bracketed paste off
                  </span>
                  , so streaming it would run every line as a
                  command.
                </>
              )}
              {pendingLargePaste.bracketed && (
                <>
                  {' '}
                  — the shell accepts{' '}
                  <span className="text-emerald-300">
                    bracketed paste
                  </span>
                  , so streaming inserts the text safely.
                </>
              )}
            </p>

            <div className="mb-4 rounded-lg border border-gray-800 bg-gray-950 p-2.5">
              <div className="mb-1 text-[10px] uppercase tracking-wide text-gray-600">
                Preview
              </div>
              <pre className="max-h-32 overflow-hidden whitespace-pre-wrap break-all text-[10px] leading-relaxed text-gray-500">
                {pendingLargePaste.text.slice(0, 400)}
                {pendingLargePaste.text.length > 400
                  ? '\n…'
                  : ''}
              </pre>
            </div>

            <div className="flex flex-col gap-2 sm:flex-row-reverse">
              <button
                type="button"
                onClick={() => {
                  const pending = pendingLargePaste;
                  setPendingLargePaste(null);
                  void streamPasteToShell(pending.text, {
                    bracketed: pending.bracketed,
                  });
                }}
                className="
                  flex-1
                  rounded-lg
                  bg-cyan-600
                  px-3
                  py-2
                  text-xs
                  font-semibold
                  text-white
                  transition-colors
                  hover:bg-cyan-500
                "
              >
                Stream into terminal
              </button>

              <button
                type="button"
                onClick={() => {
                  void savePasteAsFile();
                }}
                disabled={isSavingPaste}
                className="
                  flex-1
                  rounded-lg
                  border
                  border-gray-600
                  px-3
                  py-2
                  text-xs
                  font-semibold
                  text-gray-200
                  transition-colors
                  hover:border-gray-500
                  hover:bg-gray-800
                  disabled:cursor-wait
                  disabled:opacity-60
                "
              >
                {isSavingPaste
                  ? 'Saving…'
                  : 'Save as file + open'}
              </button>

              <button
                type="button"
                onClick={() => {
                  setPendingLargePaste(null);
                }}
                className="
                  rounded-lg
                  px-3
                  py-2
                  text-xs
                  text-gray-500
                  transition-colors
                  hover:bg-gray-800
                  hover:text-gray-300
                "
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ================================================================ */}
      {/* Runtime Statistics                                                */}
      {/* ================================================================ */}

      <div className="flex h-6 shrink-0 items-center justify-between border-t border-gray-900 bg-gray-950 px-3 text-[10px] text-gray-700">
        <div className="flex items-center gap-3">
          <span>
            Scrollback: 100k
          </span>

          <span className="hidden sm:inline">
            Input: {stats.commandsSent}{' '}
            commands
          </span>

          <span className="hidden md:inline">
            {stats.bytesWritten.toLocaleString()}{' '}
            bytes
          </span>

          {pasteProgress && (
            <span className="text-cyan-400/80">
              Pasting{' '}
              {pasteProgress.sentLines.toLocaleString()}
              /
              {pasteProgress.totalLines.toLocaleString()}{' '}
              lines (
              {formatBytes(pasteProgress.sentBytes)}/
              {formatBytes(pasteProgress.totalBytes)})
            </span>
          )}
        </div>

        <span className="hidden sm:inline">
          F5 restart · Ctrl+C interrupt · Ctrl+F
          search
        </span>
      </div>

      {/* ================================================================ */}
      {/* Scroll To Bottom                                                  */}
      {/* ================================================================ */}

      {showScrollButton && (
        <button
          type="button"
          onClick={
            handleScrollToBottom
          }
          className="
            absolute
            bottom-10
            right-5
            flex
            h-9
            w-9
            items-center
            justify-center
            rounded-full
            border
            border-gray-700
            bg-gray-900
            text-gray-300
            shadow-xl
            transition-all
            hover:scale-105
            hover:border-blue-500/50
            hover:bg-gray-800
            hover:text-white
          "
          title="Scroll to bottom"
          aria-label="Scroll to bottom"
        >
          <ArrowDown
            size={17}
          />
        </button>
      )}

      {/* ================================================================ */}
      {/* Smart Paste Preview                                               */}
      {/* ================================================================ */}

      {smartPasteAnalysis && (
        <div
          className="absolute inset-0 z-30 flex items-center justify-center bg-black/70 p-3 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
          aria-labelledby="smart-paste-title"
        >
          <div className="flex max-h-[90%] w-full max-w-2xl flex-col overflow-hidden rounded-lg border border-gray-700 bg-gray-950 shadow-2xl">
            <div className="flex shrink-0 items-center justify-between border-b border-gray-800 px-4 py-3">
              <div className="min-w-0">
                <h2
                  id="smart-paste-title"
                  className="text-sm font-semibold text-gray-200"
                >
                  Smart Paste Preview
                </h2>
                <p className="mt-0.5 text-[10px] text-gray-500">
                  Review the detected project before EDITOR X writes anything.
                </p>
              </div>

              <button
                type="button"
                onClick={closeSmartPastePreview}
                disabled={isSmartPasteBusy}
                className="rounded p-1.5 text-gray-500 transition-colors hover:bg-gray-800 hover:text-gray-200 disabled:opacity-40"
                aria-label="Close Smart Paste preview"
              >
                <X size={15} />
              </button>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto p-4">
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <div className="rounded-md border border-gray-800 bg-gray-900/70 p-2">
                  <div className="text-[10px] uppercase tracking-wide text-gray-600">Files</div>
                  <div className="mt-1 text-sm font-semibold text-gray-200">{smartPasteAnalysis.totalFiles.toLocaleString()}</div>
                </div>
                <div className="rounded-md border border-gray-800 bg-gray-900/70 p-2">
                  <div className="text-[10px] uppercase tracking-wide text-gray-600">Folders</div>
                  <div className="mt-1 text-sm font-semibold text-gray-200">{smartPasteAnalysis.totalDirectories.toLocaleString()}</div>
                </div>
                <div className="rounded-md border border-gray-800 bg-gray-900/70 p-2">
                  <div className="text-[10px] uppercase tracking-wide text-gray-600">Lines</div>
                  <div className="mt-1 text-sm font-semibold text-gray-200">{smartPasteAnalysis.totalLines.toLocaleString()}</div>
                </div>
                <div className="rounded-md border border-gray-800 bg-gray-900/70 p-2">
                  <div className="text-[10px] uppercase tracking-wide text-gray-600">Size</div>
                  <div className="mt-1 text-sm font-semibold text-gray-200">{smartPasteAnalysis.totalBytes.toLocaleString()} B</div>
                </div>
              </div>

              <div className="mt-3 rounded-md border border-gray-800 bg-gray-900/50 px-3 py-2 text-xs text-gray-400">
                Detected format: <span className="font-medium text-gray-200">{smartPasteAnalysis.format}</span> · Confidence: <span className="font-medium text-gray-200">{Math.round(smartPasteAnalysis.confidence * 100)}%</span>
              </div>

              {smartPasteConflicts.length > 0 && (
                <div className="mt-3 rounded-md border border-amber-900/60 bg-amber-950/20 p-3">
                  <div className="text-xs font-semibold text-amber-300">
                    {smartPasteConflicts.length} existing path{smartPasteConflicts.length === 1 ? '' : 's'} detected
                  </div>
                  <p className="mt-1 text-[11px] leading-5 text-amber-200/70">
                    Overwrite is off by default. Existing files will be skipped unless you explicitly enable overwrite.
                  </p>
                  <div className="mt-2 max-h-28 overflow-y-auto rounded border border-amber-900/40 bg-black/20 px-2 py-1.5 font-mono text-[10px] text-amber-100/70">
                    {smartPasteConflicts.slice(0, 50).map((path) => (
                      <div key={path} className="truncate py-0.5">{path}</div>
                    ))}
                    {smartPasteConflicts.length > 50 && (
                      <div className="pt-1 text-amber-300/60">+ {smartPasteConflicts.length - 50} more</div>
                    )}
                  </div>
                </div>
              )}

              {smartPasteAnalysis.issues.length > 0 && (
                <div className="mt-3 rounded-md border border-gray-800 bg-gray-900/50 p-3">
                  <div className="text-xs font-semibold text-gray-300">Validation notes</div>
                  <div className="mt-2 space-y-1">
                    {smartPasteAnalysis.issues.slice(0, 20).map((issue, index) => (
                      <div key={`${issue.path ?? 'issue'}-${index}`} className={`text-[10px] ${issue.severity === 'error' ? 'text-red-400' : 'text-gray-500'}`}>
                        {issue.severity === 'error' ? '✖' : '•'} {issue.message}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="mt-3 overflow-hidden rounded-md border border-gray-800">
                <div className="border-b border-gray-800 bg-gray-900 px-3 py-2 text-[10px] font-semibold uppercase tracking-wide text-gray-500">
                  Files to create
                </div>
                <div className="max-h-64 overflow-y-auto bg-black/20 px-3 py-2 font-mono text-[10px] text-gray-400">
                  {getSmartPastePreview(smartPasteAnalysis).slice(0, 200).map((file) => (
                    <div key={file.path} className="flex items-center justify-between gap-3 py-1">
                      <span className="min-w-0 truncate">{file.path}</span>
                      <span className="shrink-0 text-gray-700">{file.lineCount}L · {file.bytes}B</span>
                    </div>
                  ))}
                  {smartPasteAnalysis.totalFiles > 200 && (
                    <div className="pt-2 text-gray-600">+ {smartPasteAnalysis.totalFiles - 200} more files</div>
                  )}
                </div>
              </div>

              <label className="mt-3 flex cursor-pointer items-start gap-2 rounded-md border border-gray-800 bg-gray-900/40 p-3">
                <input
                  type="checkbox"
                  checked={smartPasteOverwrite}
                  onChange={(event) => setSmartPasteOverwrite(event.target.checked)}
                  disabled={isSmartPasteBusy}
                  className="mt-0.5 accent-blue-500"
                />
                <span>
                  <span className="block text-xs font-medium text-gray-300">Allow overwrite</span>
                  <span className="mt-0.5 block text-[10px] leading-4 text-gray-600">Replace existing files with the pasted versions.</span>
                </span>
              </label>
            </div>

            <div className="flex shrink-0 items-center justify-between gap-2 border-t border-gray-800 bg-gray-900/70 px-4 py-3">
              <span className="hidden text-[10px] text-gray-600 sm:block">No shell commands are executed by Smart Paste.</span>
              <div className="ml-auto flex items-center gap-2">
                <button
                  type="button"
                  onClick={closeSmartPastePreview}
                  disabled={isSmartPasteBusy}
                  className="rounded-md border border-gray-700 px-3 py-1.5 text-xs text-gray-400 transition-colors hover:bg-gray-800 hover:text-gray-200 disabled:opacity-40"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => { void handleSmartPasteCommit(); }}
                  disabled={isSmartPasteBusy || !canCommitSmartPaste(smartPasteAnalysis)}
                  className="rounded-md bg-blue-600 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {isSmartPasteBusy ? 'Creating…' : smartPasteOverwrite ? 'Create & Overwrite' : 'Create Project'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ================================================================ */}
      {/* Terminal Notice                                                   */}
      {/* ================================================================ */}

      {notice && (
        <div
          className="
            absolute
            right-3
            top-11
            z-20
            max-w-xs
            rounded-md
            border
            border-gray-700
            bg-gray-900
            px-3
            py-2
            text-xs
            text-gray-300
            shadow-2xl
          "
          role="status"
          aria-live="polite"
        >
          <div className="flex items-center gap-2">
            <span
              className={`
                h-1.5
                w-1.5
                shrink-0
                rounded-full
                ${
                  notice.type ===
                  'success'
                    ? 'bg-emerald-400'
                    : notice.type ===
                        'error'
                      ? 'bg-red-400'
                      : 'bg-blue-400'
                }
              `}
            />

            <span>
              {notice.message}
            </span>

            <button
              type="button"
              onClick={() =>
                setNotice(null)
              }
              className="
                ml-1
                shrink-0
                rounded
                p-0.5
                text-gray-600
                hover:text-gray-300
              "
              aria-label="Dismiss terminal notice"
            >
              <X size={12} />
            </button>
          </div>
        </div>
      )}

      {/* ================================================================ */}
      {/* Maximized Exit Hint                                               */}
      {/* ================================================================ */}

      {isMaximized && (
        <div className="pointer-events-none absolute bottom-10 left-1/2 -translate-x-1/2 rounded-md border border-gray-800 bg-gray-900/90 px-3 py-1.5 text-[10px] text-gray-500 shadow-xl">
          Click the maximize button again to restore
        </div>
      )}
    </div>
  );
};