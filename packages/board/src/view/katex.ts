/* KaTeX typesetting for the board page and transcript rail (#231).
   Runs only inside packages/board (bundled by Vite into dist/src/board/index.html);
   the MCP server and standalone SVG snapshots never import this module. */
import katex from 'katex';

const escapeHtml = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');

export function renderKatex(src: string, displayMode = false): string {
  try {
    return katex.renderToString(src, {
      displayMode,
      throwOnError: false,
      strict: false,
    });
  } catch {
    return escapeHtml(src);
  }
}
