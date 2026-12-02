import { Fragment } from 'react';
import { renderKatex } from './katex.js';

/* The synthesiser indexes the whole plain sentence, so one position is shared
   across every fragment and markdown delimiters do not advance it. */
export function spokenWords(text: string, offset: number) {
  let position = 0;
  const words = (part: string) => part.split(/(\s+)/).filter(Boolean).map((word, i) => {
    const start = position;
    position += word.length;
    return /^\s+$/.test(word) ? word : <span key={i} className={`w${start <= offset && offset < position ? ' lit' : ''}`}>{word}</span>;
  });
  return text.split(/(`[^`]+`|\$\$[^$\n]+?\$\$|\$(?!\s)[^$\n]+?(?<!\s)\$|\*\*[^*]+\*\*)/g).filter(Boolean).map((part, i) => {
    if (part.startsWith('`') && part.endsWith('`')) return <code key={i}>{words(part.slice(1, -1))}</code>;
    if (part.length > 4 && part.startsWith('$$') && part.endsWith('$$')) {
      const inner = part.slice(2, -2).trim();
      const start = position;
      position += inner.length;
      const lit = start <= offset && offset < position;
      return <span key={i} className={`w${lit ? ' lit' : ''}`} dangerouslySetInnerHTML={{ __html: renderKatex(inner, true) }} />;
    }
    if (part.length > 2 && part.startsWith('$') && part.endsWith('$')) {
      const inner = part.slice(1, -1);
      const start = position;
      position += inner.length;
      const lit = start <= offset && offset < position;
      return <span key={i} className={`w${lit ? ' lit' : ''}`} dangerouslySetInnerHTML={{ __html: renderKatex(inner, false) }} />;
    }
    if (part.startsWith('**') && part.endsWith('**')) return <b key={i}>{words(part.slice(2, -2))}</b>;
    return <Fragment key={i}>{words(part)}</Fragment>;
  });
}
