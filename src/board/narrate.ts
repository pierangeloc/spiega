/* ============================================================
   The transcript as a tape.

   Modelled on effect.institute, which gets the feel right: the words are read
   aloud, the word being spoken is lit as it is said, space plays and pauses,
   and you move between sections rather than clicking through a stepper. It
   plays like a film rather than like a slide deck, and the difference is
   almost entirely about who is in charge of time — the tape, not the reader.

   A section here is one line of the script. When that line is tagged with a
   step, the board walks to that step as the line begins, so the picture and
   the words move together without either leading the other.

   It is synthesised here, and that is a real difference from the reference,
   which ships pre-generated audio files with per-word timings as data and
   drives the highlight from `currentTime`. That buys a voice of any quality,
   true seeking, and exact word sync — and it costs a build step, because the
   audio has to exist before the page does.

   A board has no build step to put it in. Its lines are written by an agent
   seconds before they are heard, so synthesis at the moment of speaking is
   not a shortcut here, it is the only thing that fits. What it costs: the
   voice is whatever the browser has, seeking is impossible, and changing
   speed restarts the sentence.

   The highlight therefore comes from `onboundary`: as the synthesiser speaks
   it reports the character offset it has reached, and since the spans were
   built from the very string handed to it, an offset maps straight to a word.
   Coarser than shipped timings, and free.

   Three traps in the Web Speech API, each worth an afternoon:

   1. `getVoices()` is empty on the first call in Chrome; the list arrives
      later on `voiceschanged`.
   2. Chrome stops after roughly fifteen seconds of one utterance. Splitting
      into sentences avoids it, and reads better anyway — but the offsets then
      need rebasing onto the whole line.
   3. `cancel()` and an immediate `speak()` race in Chrome and the new
      utterance is dropped. A tick between them is the usual remedy.
   4. Not every voice reports boundaries. Chrome's network voices — "Google UK
      English Female" and the rest — speak and end but never fire a word
      event, so a highlight that waits for one never lights anything. Such a
      voice gets the words walked at an estimated pace instead, from the
      moment it starts speaking; the first real boundary retires the estimate
      for that voice for good.
   ============================================================ */

/* Wrap every word of an element in its own span, numbered by the character
   offset it starts at. The offsets index into `el.textContent`, which is also
   exactly the string given to the synthesiser, so the two cannot drift. */
export function wrapWords(el: Node): number {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const texts: Text[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) texts.push(n as Text);

  let at = 0;
  for (const node of texts) {
    const frag = document.createDocumentFragment();
    // keep the whitespace: it carries the offsets, and the layout
    for (const part of node.data.split(/(\s+)/)) {
      if (!part) continue;
      if (/^\s+$/.test(part)) {
        frag.appendChild(document.createTextNode(part));
      } else {
        const s = document.createElement('span');
        s.className = 'w';
        s.dataset.at = String(at);
        s.textContent = part;
        frag.appendChild(s);
      }
      at += part.length;
    }
    node.parentNode?.replaceChild(frag, node);
  }
  return at;
}

/* Which word is being spoken, given the offset the synthesiser reports.

   It says how far it has got, not which word it chose, so the answer is the
   last word that starts at or before that offset. Words are in order, so this
   is a scan rather than a search, and an offset before the first word — which
   happens when a sentence starts with punctuation — means no word yet rather
   than the first one. */
export function wordAt(starts: readonly number[], offset: number): number {
  let found = -1;
  for (let i = 0; i < starts.length; i++) {
    if (starts[i] <= offset) found = i; else break;
  }
  return found;
}

const GOOD = /siri|samantha|alex|daniel|serena|karen|moira|google (uk|us)/i;

/* The silences.

   A tape with no gaps in it reads as a machine working through a list. The
   one that matters is the gap at a step change: the board moves there, and
   talking over a picture that is still arriving means nobody looks at either.
   So the camera moves, there is a beat to let the eye land, and then the
   words. Within a step the lines are one thought continuing, and want only
   the breath a speaker would take.

   Both scale with rate, because a pause is a length of speech and not a
   length of time: at 1.5x the words come faster, and a fixed gap starts to
   sound like the tape has stopped. */
/* A synthesised voice at rate 1 says about fifteen characters a second,
   spaces included. Only a voice that reports no boundaries is paced by it, and
   a highlight a little ahead or behind beats one that never moves. */
const CHARS_PER_SECOND = 15;

/* Where each word of a piece starts, which is what an estimate walks. */
export const wordStarts = (piece: string): number[] =>
  [...piece.matchAll(/\S+/g)].map(m => m.index);

const LINE_GAP = 420;      // ms between two lines of the same step
const STEP_GAP = 1250;     // ms when the next line belongs to a different step
const CHAPTER_GAP = 2400;  // ms when the board is about to open another chapter

/* How long to wait before `next`, given what was said just before it.

   Three silences, each for a bigger move. A chapter change is the biggest: the
   whole drawing is replaced, and a reader needs the time to take in a new board
   that a step change gives them to take in a lit one. A card on the outline is
   a turn of its own kind — the next chapter being described — and gets the step
   silence, since nothing on screen changes but the one thing lit. */
export function gapBefore(prev: Gapped, next: Gapped): number {
  if (next.chapter !== prev.chapter) return CHAPTER_GAP;
  if (next.card != null && next.card !== prev.card) return STEP_GAP;
  if (next.step != null && next.step !== prev.step) return STEP_GAP;
  return LINE_GAP;
}

/* What the player needs of a section: the words, where they sit — which is
   what decides the silence before them — and the hooks the host hangs on it.
   The tape builds the first half (src/board/tape.ts); the board adds the hooks. */
type Gapped = {
  readonly chapter?: number | null,
  readonly card?: number | null,
  readonly step?: number | null,
};

export type NarratorSection = Gapped & {
  readonly text: string,
  onStart?(): void | Promise<void>,
  onWord?(offset: number): void,
  onDone?(alive: () => boolean): void | Promise<void>,
};

export type NarratorState = { playing: boolean, index: number, total: number, rate: number };

export type Voice = { name: string, lang: string, local: boolean };

export function createNarrator({ onState = () => {} }: { onState?: (state: NarratorState) => void } = {}) {
  const synth = typeof speechSynthesis !== 'undefined' ? speechSynthesis : null;

  let voice: SpeechSynthesisVoice | null = null;
  let rate = 1;
  let playing = false;          // the tape is running
  let index = -1;               // which section
  let sections: NarratorSection[] = [];  // [{ text, step, chapter, onStart, onWord, onDone }]
  let ended = false;            // the tape ran off its own end, as opposed to being paused
  let token = 0;                // invalidates callbacks from an abandoned run
  const reports = new Set<string>();  // voices seen firing a word boundary

  /* Every English voice the browser offers, likely-good ones first.

     A Mac has around 180 installed and most are novelties — Boing, Bells,
     Jester, Organ — so an alphabetical list buries the handful anyone would
     narrate with. Ordering is a courtesy, not a filter: everything is still
     in the list, because which voice sounds right is not mine to decide. */
  function listVoices(): Voice[] {
    if (!synth) return [];
    return synth.getVoices()
      .filter(v => /^en(-|$)/i.test(v.lang))
      .map(v => ({ name: v.name, lang: v.lang, local: v.localService }))
      .sort((a, b) => (Number(GOOD.test(b.name)) - Number(GOOD.test(a.name)))
        || (Number(b.local) - Number(a.local))
        || a.name.localeCompare(b.name));
  }

  function chooseVoice() {
    if (!synth) return;
    const all = synth.getVoices().filter(v => /^en(-|$)/i.test(v.lang));
    if (!all.length) return;
    // a chosen voice outranks the guess, and survives a reload
    let want: string | null = null;
    try { want = localStorage.getItem('spiega.voiceName'); } catch { /* private window */ }
    voice = (want && all.find(v => v.name === want))
      || all.find(v => v.localService && GOOD.test(v.name))
      || all.find(v => GOOD.test(v.name))
      || all.find(v => v.localService) || all[0];
  }
  if (synth) {
    chooseVoice();
    synth.addEventListener?.('voiceschanged', chooseVoice);
  }

  const announce = () => onState({ playing, index, total: sections.length, rate });

  function stop() {
    token++;
    playing = false;
    try { synth?.cancel(); } catch { /* nothing to stop */ }
    announce();
  }

  /* Speak one section, lighting each word as it is said, and resolve when it
     is finished rather than when it was started. */
  function speak(section: NarratorSection, mine: number): Promise<boolean> {
    return new Promise(resolve => {
      if (!synth) return resolve(false);
      const text = section.text;
      /* Sentences, for Chrome's fifteen-second limit. Each piece reports
         offsets from its own start, so it carries the offset of its start
         within the line to put them back on the same scale. */
      const parts: { piece: string, start: number }[] = [];
      let cursor = 0;
      for (const piece of text.split(/(?<=[.!?:;])\s+/)) {
        if (!piece) continue;
        const start = text.indexOf(piece, cursor);
        parts.push({ piece, start });
        cursor = start + piece.length;
      }

      let i = 0;
      const next = () => {
        if (mine !== token) return resolve(false);
        if (i >= parts.length) return resolve(true);
        const { piece, start } = parts[i++];
        const u = new SpeechSynthesisUtterance(piece);
        if (voice) u.voice = voice;
        u.rate = rate;
        const name = voice?.name ?? '';
        const timers: ReturnType<typeof setTimeout>[] = [];
        const quiet = () => { timers.forEach(clearTimeout); timers.length = 0; };
        u.onstart = () => {
          if (mine !== token || reports.has(name)) return;
          const pace = 1000 / (CHARS_PER_SECOND * rate);
          for (const at of wordStarts(piece)) {
            timers.push(setTimeout(() => {
              if (mine === token && !reports.has(name)) section.onWord?.(start + at);
            }, at * pace));
          }
        };
        u.onboundary = ev => {
          if (mine !== token || ev.name === 'sentence') return;
          reports.add(name);
          quiet();
          section.onWord?.(start + (ev.charIndex || 0));
        };
        u.onend = () => { quiet(); next(); };
        u.onerror = () => { quiet(); resolve(false); };
        synth.speak(u);
      };
      setTimeout(next, 30);     // Chrome races cancel() with speak()
    });
  }

  /* A silence that can be interrupted. Resolves false if the tape moved on
     while it was waiting, which is what a pause pressed mid-gap looks like. */
  const hush = (ms: number, mine: number) => new Promise<boolean>(r => setTimeout(() => r(mine === token), ms));

  async function run(from: number): Promise<void> {
    const mine = ++token;
    playing = true;
    ended = false;
    for (let k = from; k < sections.length; k++) {
      if (mine !== token) return;
      index = k;
      announce();
      /* onStart first, then the pause: the board moves, you get a beat to
         look at what moved, and the words arrive to a picture that has
         settled. The other order spends the silence on the old picture and
         then cuts to the new one mid-sentence.

         It is waited for, because moving can take time: opening a chapter
         from the map holds the card on screen while it grows, and a step
         focused before the chapter is there would be a step of the one being
         left. */
      await sections[k].onStart?.();
      if (mine !== token) return;
      if (k !== from) {
        if (!await hush(gapBefore(sections[k - 1], sections[k]) / rate, mine)) return;
      }
      const finished = await speak(sections[k], mine);
      if (mine !== token) return;
      if (!finished) break;
      /* `alive` lets a section that wants to do something after it is read —
         the last one, taking the reader back to the map — notice that it was
         paused in the meantime, and leave things where they are. */
      await sections[k].onDone?.(() => mine === token);
      if (mine !== token) return;
      if (k === sections.length - 1) ended = true;
    }
    if (mine === token) { playing = false; announce(); }
  }

  return {
    get available() { return Boolean(synth); },
    get playing() { return playing; },
    get index() { return index; },
    get voiceName() { return voice?.name || null; },
    get rate() { return rate; },
    voices: listVoices,

    /* Pick one. Remembered, and applied to whatever is said next — changing
       voice mid-sentence would mean cutting the sentence off. */
    setVoice(name: string): string | null {
      if (!synth) return null;
      const found = synth.getVoices().find(v => v.name === name);
      if (!found) return voice?.name || null;
      voice = found;
      try { localStorage.setItem('spiega.voiceName', name); } catch { /* private window */ }
      announce();
      return name;
    },

    /* A sentence in the chosen voice, so you can hear it before committing.
       Stops the tape: two voices at once is nobody's idea of a preview. */
    sample(text = 'This is how the board will read your explanation.') {
      if (!synth) return;
      stop();
      const mine = token;
      const u = new SpeechSynthesisUtterance(text);
      if (voice) u.voice = voice;
      u.rate = rate;
      setTimeout(() => { if (mine === token) synth.speak(u); }, 30);
    },

    /* The tape's contents. Replacing it keeps the position if it still
       exists, so a line arriving mid-session does not rewind anything. */
    load(next: NarratorSection[]): void {
      if (next.length > sections.length) ended = false;
      sections = next;
      if (index >= sections.length) index = sections.length - 1;
      announce();
    },

    setRate(v: unknown): void {
      rate = Math.max(0.5, Math.min(2.5, Number(v) || 1));
      if (playing) { const at = index; stop(); run(at); } else announce();
    },

    /* A tape that finished starts again from the top, as a player does; one
       that was paused carries on from where it was. */
    play(from: number = ended || index < 0 ? 0 : index) {
      if (!synth || !sections.length) return;
      stop();
      run(Math.max(0, Math.min(from, sections.length - 1)));
    },

    pause() { if (playing) stop(); },

    toggle(from?: number): void {
      if (playing) this.pause();
      else this.play(from);
    },

    /* Move the tape. Playing follows you; paused, it just marks the place. */
    go(to: number): void {
      const k = Math.max(0, Math.min(to, sections.length - 1));
      if (playing) this.play(k);
      else { index = k; ended = false; announce(); sections[k]?.onStart?.(); }
    },

    /* Put the playhead on a section without moving the board or speaking —
       the click that marks where the next play will begin. */
    park(to: number): void {
      if (playing || !sections.length) return;
      index = Math.max(0, Math.min(to, sections.length - 1));
      ended = false;
      announce();
    },

    /* Back to before the beginning. For when the tape has been replaced by one
       that is about something else, so the old position means nothing. */
    rewind() { stop(); index = -1; ended = false; announce(); },

    next() { this.go(index + 1); },
    prev() { this.go(index - 1); },
    restart() { this.go(index < 0 ? 0 : index); },
    stop,
  };
}
