import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  CHECK_BANDS,
  DEFAULT_LEVEL,
  MINIMUM_LEVEL,
  PSEUDO_WORDS,
  WORDS_PER_BAND,
  buildKnowledge,
  estimateLevel,
  evidenceKey,
  isCheckFinished,
  lemmasFor,
  makeLevelCheck,
  parseLexicon,
  scoreText,
  wordState
} from "../extension/src/known-words.js";

const lexicon = parseLexicon(await readFile(new URL("../extension/data/de-lexicon.txt", import.meta.url), "utf8"));
const know = (input) => buildKnowledge(lexicon, input);
const states = (input, text) => Object.fromEntries(scoreText(know(input), text).words.map((word) => [word.text, word.state]));

test("inflected forms resolve to their lemma", () => {
  for (const [form, lemma] of [
    ["ging", "gehen"], ["gegangen", "gehen"], ["Häuser", "Haus"], ["höchste", "hoch"], ["angerufen", "anrufen"],
    ["anzurufen", "anrufen"], ["geht's", "gehen"], ["reingekommen", "reinkommen"], ["Augenblicke", "Augenblick"]
  ]) {
    assert.equal(lemmasFor(lexicon, form)[0], lemma, form);
  }
});

test("old and new spellings are one word", () => {
  for (const [form, lemma] of [["daß", "dass"], ["Schluß", "Schluss"], ["Flüsse", "Fluss"], ["Zuschüsse", "Zuschuss"], ["Spass", "Spaß"]]) {
    assert.deepEqual(lemmasFor(lexicon, form), [lemma], form);
  }
});

test("capitals separate nouns from verbs, except at the start of a sentence", () => {
  assert.deepEqual(lemmasFor(lexicon, "Waren"), ["Ware"]);
  assert.deepEqual(lemmasFor(lexicon, "waren"), ["sein"]);
  assert.deepEqual(lemmasFor(lexicon, "Waren", true), ["sein"]);
  assert.equal(states({ saved: ["Ware"] }, "Waren Sie da? Die Waren sind da.").Waren, "learning");
  assert.equal(scoreText(know({ saved: ["Ware"] }), "Waren Sie da?").words[0].state, "known");
});

test("saving a word marks every form of it as learning", () => {
  const result = states({ level: 5000, saved: ["gehen"] }, "Er ging nach Hause und ist dann gegangen.");
  assert.equal(result.ging, "learning");
  assert.equal(result.gegangen, "learning");
  assert.equal(result.nach, "known");
});

test("common words nobody would ever save count as known", () => {
  const score = scoreText(know({}), "Das ist nicht mein Haus und er ist auch nicht da.");
  assert.equal(score.percent, 100);
  assert.equal(score.target, -1);
});

test("stronger evidence wins", () => {
  const word = "Versicherung";
  const state = (input) => wordState(know(input), word);
  assert.equal(state({ level: 1000 }), "new");
  assert.equal(state({ level: 5000 }), "known");
  assert.equal(state({ level: 5000, checked: { [word]: false } }), "new");
  assert.equal(state({ level: 5000, marks: { [word]: "new" } }), "new");
  assert.equal(state({ level: 5000, marks: { [word]: "new" }, saved: [word] }), "learning");
  assert.equal(state({ level: 5000, saved: [word], anki: { known: [word], learning: [] } }), "known");
  assert.equal(state({ level: 100, anki: { known: [], learning: [word] } }), "learning");
  assert.equal(state({ level: 100, saved: [word], marks: { [word]: "known" } }), "known");
});

test("names, numbers and foreign words count neither way", () => {
  const result = states({}, "John fuhr 2024 mit Rachel nach Berlin.");
  for (const word of ["John", "2024", "Rachel", "Berlin"]) assert.equal(result[word], "unrated", word);
  assert.equal(scoreText(know({}), "John, Rachel!").percent, null);
});

test("a word missing from the lexicon can still be saved or marked", () => {
  const word = "Ausländerbehörde";
  assert.equal(evidenceKey(lexicon, word), word);
  assert.equal(wordState(know({}), word), "new");
  assert.equal(wordState(know({ saved: [word] }), word), "learning");
  assert.equal(wordState(know({ marks: { [word]: "known" } }), word), "known");
});

test("evidence for a word missing from the lexicon covers its other forms", () => {
  assert.deepEqual(lemmasFor(lexicon, "Freibetrag"), []);
  const knowledge = know({ marks: { Freibetrag: "known" }, saved: ["Steuererklärungspflicht"] });
  for (const form of ["Freibetrag", "Freibetrags", "Freibeträge", "Freibeträgen"]) {
    assert.equal(wordState(knowledge, form), "known", form);
  }
  assert.equal(wordState(knowledge, "Steuererklärungspflichten"), "learning");
  assert.equal(wordState(knowledge, "Freibetragsgrenze"), "new");
});

test("the one new word in an understood line is singled out", () => {
  const score = scoreText(know({ level: 500 }), "Ich habe die Rechnung nicht.");
  assert.equal(score.words[score.target].text, "Rechnung");
  assert.equal(score.newCount, 1);
  assert.equal(scoreText(know({ level: 500 }), "Die Rechnung für die Versicherung ist da.").target, -1);
  // A line with a saved word in it is already doing its job.
  assert.equal(scoreText(know({ level: 500, saved: ["haben"] }), "Ich habe die Rechnung nicht.").target, -1);
  // Repeating the new word does not make it two.
  assert.equal(scoreText(know({ level: 500 }), "Die Rechnung! Wo ist die Rechnung?").newCount, 1);
});

test("the level check asks real words by band and fakes that are not words", () => {
  let seed = 7;
  const random = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
  const items = makeLevelCheck(lexicon, random);
  assert.equal(items.length, (CHECK_BANDS.length - 1) * (WORDS_PER_BAND + 1));
  assert.equal(new Set(items.map((item) => item.word)).size, items.length);
  assert.deepEqual(items.map((item) => item.band), items.map((item) => item.band).sort((a, b) => a - b));
  for (const word of PSEUDO_WORDS) {
    assert.deepEqual(lemmasFor(lexicon, word), [], `${word} is a real word`);
    assert.ok(!lexicon.unrated.has(word.toLowerCase()), `${word} occurs in real text`);
  }
});

test("the level estimate follows the answers and discounts guessing", () => {
  const answer = (knows, claimsFakes = false) =>
    CHECK_BANDS.slice(0, -1).flatMap((_, band) => [
      ...Array.from({ length: WORDS_PER_BAND }, () => ({ band, real: true, known: knows(band) })),
      { band, real: false, known: claimsFakes }
    ]);
  assert.equal(estimateLevel(answer(() => true)), CHECK_BANDS.at(-1));
  assert.equal(estimateLevel(answer((band) => band < 4)), CHECK_BANDS[4]);
  assert.equal(estimateLevel(answer(() => false)), MINIMUM_LEVEL);
  assert.equal(estimateLevel(answer(() => true, true)), MINIMUM_LEVEL, "yes to everything proves nothing");
  assert.ok(!isCheckFinished(answer((band) => band < 3).slice(0, 24)));
  assert.ok(isCheckFinished(answer((band) => band < 3).slice(0, 30)));
  assert.ok(!isCheckFinished([]));
});

test("an unchecked learner gets the default level", () => {
  assert.equal(know({}).level, DEFAULT_LEVEL);
  assert.equal(know({ level: null }).level, DEFAULT_LEVEL);
});
