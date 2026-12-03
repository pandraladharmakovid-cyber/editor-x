/*
 * EDITOR X — Local Monaco bundling
 * ---------------------------------------------------------------------------
 * @monaco-editor/react loads Monaco from a CDN by default. In production we
 * serve the app behind Cross-Origin-Embedder-Policy: require-corp (required
 * by WebContainer), which blocks cross-origin subresources that do not send
 * CORP headers. Bundling Monaco locally removes that failure mode entirely
 * and makes the editor work offline / on restricted networks.
 *
 * Workers are registered through Vite's `?worker` imports so language
 * services (TypeScript, JSON, CSS, HTML) run off the main thread.
 */
import * as monaco from 'monaco-editor';
import { loader } from '@monaco-editor/react';

import EditorWorker from 'monaco-editor/esm/vs/editor/editor.worker.js?worker';
import JsonWorker from 'monaco-editor/esm/vs/language/json/json.worker.js?worker';
import CssWorker from 'monaco-editor/esm/vs/language/css/css.worker.js?worker';
import HtmlWorker from 'monaco-editor/esm/vs/language/html/html.worker.js?worker';
import TsWorker from 'monaco-editor/esm/vs/language/typescript/ts.worker.js?worker';

type MonacoLabel =
  | 'json'
  | 'css'
  | 'scss'
  | 'less'
  | 'html'
  | 'handlebars'
  | 'razor'
  | 'typescript'
  | 'javascript';

(self as unknown as { MonacoEnvironment?: unknown }).MonacoEnvironment = {
  getWorker(_moduleId: string, label: string): Worker {
    switch (label as MonacoLabel) {
      case 'json':
        return new JsonWorker();

      case 'css':
      case 'scss':
      case 'less':
        return new CssWorker();

      case 'html':
      case 'handlebars':
      case 'razor':
        return new HtmlWorker();

      case 'typescript':
      case 'javascript':
        return new TsWorker();

      default:
        return new EditorWorker();
    }
  },
};

loader.config({ monaco });

export { monaco };
