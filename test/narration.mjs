/* The word being spoken is lit, whichever voice is speaking it.

   Run with `node dist/test/narration.mjs`, or `pnpm test`.

   The highlight goes through four pieces — the narrator (narrate.ts), the
   runner that turns its callbacks into messages (narration.ts), the model, and
   the rail that renders the lit word — and the tests elsewhere each check one
   of them by calling the next one by hand. That is how this broke without a
   test going red: Chrome's network voices ("Google UK English Female") speak
   and end but never fire `onboundary`, so the narrator never reported a word
   and nothing lit, while every piece passed on its own.

   So here the whole chain runs, from a stand-in `speechSynthesis` to the
   rendered page, against both kinds of voice: one that reports its
   boundaries, as the local macOS voices do, and one that is silent. */
import assert from 'node:assert/strict';

import { fixtureStore, renderBoard } from '../support/board-view.js';
import { createNarrator, wordStarts } from '../src/board/narrate.js';
import { narrationRunner } from '../packages/board/src/app/narration.js';

let n = 0;
const test = async (name, fn) => {
  try {
    await fn();
    n++;
    console.log('  ok  ' + name);
  } catch (e) {
    process.exitCode = 1;
    console.log('  FAIL  ' + name + '\n        ' + (e.stack || e.message).split('\n').join('\n        '));
  }
};

const settled = ms => new Promise(r => setTimeout(r, ms));
const until = async (cond, what) => {
  for (let i = 0; i < 300 && !cond(); i++) await settled(10);
  assert.ok(cond(), `timed out waiting for ${what}`);
};

/* A voice that starts every utterance a moment after it is handed one and
   then keeps talking until the test is done with it. `reports` decides
   whether it fires word boundaries, which the test does by hand, at the
   offsets it wants to see lit. */
function installVoice(name, { reports }) {
  const voice = { name, lang: 'en-GB', localService: reports };
  const said = [];
  globalThis.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
  globalThis.speechSynthesis = {
    getVoices: () => [voice],
    addEventListener() {},
    cancel() {},
    speak(u) { said.push(u); setTimeout(() => u.onstart?.(), 5); },
  };
  return { said, boundary: (charIndex) => said.at(-1)?.onboundary?.({ name: 'word', charIndex }) };
}

/* The real narrator behind the real runner, feeding the fixture store. */
function narratedBoard() {
  let store;
  const narrator = createNarrator();
  const run = narrationRunner(narrator, () => store.getSnapshot());
  store = fixtureStore(true, { narratorAvailable: true, voice: narrator.voiceName, runCmd: run });
  return { store, narrator };
}

const litWords = html => [...html.matchAll(/class="w lit">([^<]*)</g)].map(m => m[1]);
const wordsOf = text => wordStarts(text).map(at => text.slice(at).match(/^\S+/)[0]);

await test('a voice that reports its boundaries lights the word it reports', async () => {
  const voice = installVoice('Samantha', { reports: true });
  const { store, narrator } = narratedBoard();
  store.dispatch({ type: 'narratePlay', index: 0 });
  await until(() => voice.said.length, 'the first line to be spoken');
  const text = store.getSnapshot().playback.tape[0].text;
  const third = wordStarts(text)[2];
  voice.boundary(third);
  assert.deepEqual(litWords(renderBoard(store)), [wordsOf(text)[2]]);
  await settled(150);
  assert.deepEqual(litWords(renderBoard(store)), [wordsOf(text)[2]],
    'a voice that reports is followed, not second-guessed by an estimate');
  narrator.pause();
});

await test('a voice that never reports a boundary still walks the words', async () => {
  const voice = installVoice('Google UK English Female', { reports: false });
  const { store, narrator } = narratedBoard();
  narrator.setRate(2.5);
  store.dispatch({ type: 'narratePlay', index: 0 });
  await until(() => litWords(renderBoard(store)).length, 'a word to light');
  const text = store.getSnapshot().playback.tape[0].text;
  const words = wordsOf(text);
  assert.deepEqual(litWords(renderBoard(store)), [words[0]], 'it starts on the first word');
  await until(() => litWords(renderBoard(store))[0] !== words[0], 'the highlight to move on');
  assert.deepEqual(litWords(renderBoard(store)), [words[1]], 'and moves on to the next');
  assert.equal(voice.said.length, 1);
  narrator.pause();
});

await test('a paused tape stops walking an estimate', async () => {
  installVoice('Google UK English Female', { reports: false });
  const { store, narrator } = narratedBoard();
  narrator.setRate(2.5);
  store.dispatch({ type: 'narratePlay', index: 0 });
  await until(() => litWords(renderBoard(store)).length, 'a word to light');
  store.dispatch({ type: 'narratePause' });
  const offset = store.getSnapshot().playback.wordOffset;
  await settled(150);
  assert.equal(store.getSnapshot().playback.wordOffset, offset);
});

console.log(`\n  ${n} checks on the word being lit`);
