/* The transcript's inline typography (#231): backticks become code, `$...$`
   and `$$...$$` become KaTeX math (matching `formula` nodes on the board),
   double asterisks become bold, markdown punctuation escapes (`\*`, `\_`, `\$`,
   …) unescape in prose, and `&` and `<` are escaped first so prose about
   software cannot write markup into the rail. */
import { renderKatex } from './katex.js';

const escapeHtml = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');

const formatProse = (s: string): string => s
  .split(/((?<!\\)\$\$[^$\n]+?(?<!\\)\$\$|(?<!\\)\$(?!\s)[^$\n]+?(?<!\s)(?<!\\)\$)/g)
  .map(part => {
    if (part.length > 4 && part.startsWith('$$') && part.endsWith('$$')) {
      return renderKatex(part.slice(2, -2).trim(), true);
    }
    if (part.length > 2 && part.startsWith('$') && part.endsWith('$')) {
      return renderKatex(part.slice(1, -1), false);
    }
    return escapeHtml(part).replace(
      /\\([*_~$[\]`\\])|\*\*([^*]+)\*\*/g,
      (_m, escaped: string | undefined, bold: string | undefined) =>
        escaped !== undefined ? escaped : `<b>${bold ?? ''}</b>`,
    );
  })
  .join('');

export const mdish = (s: string): string => s
  .split(/(`[^`]+`)/g)
  .map(part => part.startsWith('`') && part.endsWith('`')
    ? `<code>${escapeHtml(part.slice(1, -1))}</code>`
    : formatProse(part))
  .join('');
