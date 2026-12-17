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

/* The reader's quoted words (#44, Phase 1b), marked in a line of the script that
   has already been through `mdish`: the first place each quote occurs in the
   text, between the tags, and never inside one. A quote that ran across markup
   — half of it bold — is not found and is not guessed at; the remark's own row
   says what it picked out either way. */
export const markQuotes = (html: string, quotes: readonly string[]): string => {
  let out = html;
  for (const quote of quotes) {
    const q = quote.trim();
    if (!q) continue;
    const re = new RegExp(escapeHtml(q).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+'), 'i');
    let done = false;
    out = out.split(/(<[^>]*>)/).map(seg => {
      if (done || seg.startsWith('<')) return seg;
      const m = re.exec(seg);
      if (!m) return seg;
      done = true;
      return `${seg.slice(0, m.index)}<mark class="remark-span">${m[0]}</mark>${seg.slice(m.index + m[0].length)}`;
    }).join('');
  }
  return out;
};
