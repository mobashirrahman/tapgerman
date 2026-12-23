// The known-word model: which German words this learner knows, is learning, or has yet to meet.
//
// A word is judged by its lemma, so knowing "gehen" covers "ging". Evidence, strongest first:
//   1. the learner said they know it
//   2. Anki has it at an interval of 21 days or more
//   3. it is saved, or a younger Anki card                      → learning
//   4. the learner said they do not know it, here or in the level check
//   5. it ranks inside the vocabulary size the check estimated  → known
// Names, numbers and foreign words are never counted either way.
//
// The Android app ports this file and is held to it by golden vectors; change both together.

export const DEFAULT_LEVEL = 500;
export const MINIMUM_LEVEL = 100;
export const CHECK_BANDS = [0, 300, 700, 1300, 2200, 3500, 5500, 8500, 13_000];
export const WORDS_PER_BAND = 5;

// Plausible German that does not exist. Claiming to know these is how the check measures guessing.
export const PSEUDO_WORDS = [
  "Pflenke", "verstolgen", "drömlich", "Knelter", "schnerig", "Tralbung", "bekrolen", "Flonde",
  "Grispel", "zerwöhnen", "mulzig", "Streuge", "abflinsen", "Hölfte", "kralsam", "Wernung"
];

export function parseLexicon(text) {
  const lemmas = [];
  const classes = [];
  const byLemma = new Map();
  const byForm = new Map();
  const unrated = new Set();
  const add = (form, index) => {
    const list = byForm.get(form);
    if (!list) byForm.set(form, [index]);
    else if (list[list.length - 1] !== index) list.push(index);
  };
  for (const line of String(text).split("\n")) {
    if (!line || line.startsWith("#")) continue;
    const parts = line.split(" ");
    if (parts[0] === "=") {
      for (let i = 1; i < parts.length; i += 1) if (parts[i]) unrated.add(parts[i]);
      continue;
    }
    const index = lemmas.length;
    const lower = parts[0].toLowerCase();
    lemmas.push(parts[0]);
    classes.push(parts[1]);
    // "sein" is both a verb and a pronoun; evidence is kept per spelling, at the commoner rank.
    if (!byLemma.has(parts[0])) byLemma.set(parts[0], index);
    add(lower, index);
    for (let i = 2; i < parts.length; i += 1) add(lower.slice(0, parseInt(parts[i][0], 36)) + parts[i].slice(1), index);
  }
  return { lemmas, classes, byLemma, byForm, unrated };
}

// Real and frequent in film dialogue, but nothing to put in front of someone checking their level.
const NOT_FOR_CHECK = /fick|fotze|wichs|hure|nutte|titte|arsch|scheiß|penis|vagina|muschi|porno|neger|schlampe|schwuch|bastard|sex|vergewalt/i;

const isUpper = (character) => character !== character.toLowerCase();

function normalizeToken(token) {
  // Spoken contractions: "geht's", "hab’" and "so'n" are their first word for this purpose.
  return String(token ?? "").normalize("NFC").trim().replace(/['’](?:s|n|ne|nen|m)?$/u, "");
}

/**
 * The lemmas a word in running text can stand for, most frequent first.
 *
 * German spells its nouns with a capital, which settles "Waren" (goods) against "waren" (were) —
 * except in the first word of a sentence, where the more frequent reading is assumed.
 */
export function lemmasFor(lexicon, token, sentenceStart = false) {
  const word = normalizeToken(token);
  const all = lexicon.byForm.get(word.toLowerCase());
  if (!all) return [];
  const names = all.map((index) => lexicon.lemmas[index]);
  if (names.length === 1 || (word.length > 1 && word === word.toUpperCase())) return names;
  const wantNoun = sentenceStart ? isUpper(names[0][0]) : isUpper(word[0]);
  const matching = names.filter((lemma) => isUpper(lemma[0]) === wantNoun);
  return matching.length ? matching : names;
}

/** The lemma to file evidence under. Words outside the lexicon are filed under their own spelling. */
export function evidenceKey(lexicon, word) {
  const clean = normalizeToken(word);
  if (lexicon.byLemma.has(clean)) return clean;
  return lemmasFor(lexicon, clean)[0] || clean;
}

export function buildKnowledge(lexicon, input = {}) {
  const { level = null, checked = {}, marks = {}, saved = [], anki = {} } = input;
  const evidence = new Map();
  const file = (words, state) => {
    for (const word of words || []) if (word) evidence.set(evidenceKey(lexicon, word), state);
  };
  const entries = (source, wanted) => Object.keys(source || {}).filter((key) => source[key] === wanted);
  // Weakest first, so stronger evidence overwrites it.
  file(entries(checked, false), "new");
  file(entries(checked, true), "known");
  file(entries(marks, "new"), "new");
  file(saved, "learning");
  file(anki.learning, "learning");
  file(anki.known, "known");
  file(entries(marks, "known"), "known");
  return { lexicon, evidence, level: Number.isFinite(level) && level !== null ? level : DEFAULT_LEVEL };
}

const NOUN_ENDINGS = ["", "s", "es", "e", "n", "en", "er", "ern"];

/**
 * Evidence for a word the lexicon does not list, usually a compound. Its forms are not listed
 * either, so the endings a noun can take are tried: a saved "Freibetrag" has to cover
 * "Freibetrags" and "Freibeträge".
 */
function unlistedEvidence(evidence, word) {
  for (const ending of NOUN_ENDINGS) {
    const stem = word.slice(0, word.length - ending.length);
    if (!word.endsWith(ending) || (ending && stem.length < 4)) continue;
    const state = evidence.get(stem) || (ending && evidence.get(stem.replace(/[äöü](?=[^äöü]*$)/u, (vowel) => vowel.normalize("NFD")[0])));
    if (state) return state;
  }
  return evidence.get(word.toLowerCase());
}

/** "known", "learning" or "new", or "unrated" for anything that is not German vocabulary. */
export function wordState(knowledge, token, sentenceStart = false) {
  const { lexicon, evidence, level } = knowledge;
  const word = normalizeToken(token);
  const lemmas = lemmasFor(lexicon, word, sentenceStart);
  if (!lemmas.length) {
    const direct = unlistedEvidence(evidence, word);
    if (direct) return direct;
    return word.length < 2 || /\p{N}/u.test(word) || lexicon.unrated.has(word.toLowerCase()) ? "unrated" : "new";
  }
  const states = lemmas.map((lemma) => evidence.get(lemma)).filter(Boolean);
  for (const state of ["learning", "known", "new"]) if (states.includes(state)) return state;
  return lexicon.byLemma.get(lemmas[0]) < level ? "known" : "new";
}

function segment(text) {
  return [...new Intl.Segmenter("de", { granularity: "word" }).segment(String(text ?? ""))];
}

/**
 * Judges every word of a text, in order.
 *
 * `percent` is the share of running words that are known. `target` is the index of the one new
 * word in an otherwise understood line — the line worth stopping for — or -1.
 */
export function scoreText(knowledge, text) {
  const words = [];
  let start = true;
  for (const part of segment(text)) {
    if (part.isWordLike) {
      words.push({ text: part.segment, state: wordState(knowledge, part.segment, start) });
      start = false;
    } else if (/[.!?…:"„“”»«\n]|(?:^|\s)[-–—]/u.test(part.segment)) {
      start = true;
    }
  }
  const rated = words.filter((word) => word.state !== "unrated");
  const known = rated.filter((word) => word.state === "known").length;
  const fresh = rated.filter((word) => word.state === "new");
  const learning = rated.length - known - fresh.length;
  const distinct = new Set(fresh.map((word) => evidenceKey(knowledge.lexicon, word.text)));
  const isTarget = distinct.size === 1 && learning === 0 && known > 0;
  return {
    words,
    percent: rated.length ? Math.round((known / rated.length) * 100) : null,
    newCount: distinct.size,
    learningCount: learning,
    target: isTarget ? words.findIndex((word) => word.state === "new") : -1
  };
}

/** Easiest band first, so a beginner can stop early: WORDS_PER_BAND real words and one fake each. */
export function makeLevelCheck(lexicon, random = Math.random) {
  const pick = (list) => list.splice(Math.floor(random() * list.length), 1)[0];
  const pseudo = [...PSEUDO_WORDS];
  const items = [];
  for (let band = 0; band < CHECK_BANDS.length - 1; band += 1) {
    const pool = [];
    for (let index = CHECK_BANDS[band]; index < Math.min(CHECK_BANDS[band + 1], lexicon.lemmas.length); index += 1) {
      const lemma = lexicon.lemmas[index];
      const unambiguous = (lexicon.byForm.get(lemma.toLowerCase()) || []).length === 1;
      if (lexicon.classes[index] !== "f" && lemma.length > 3 && unambiguous && !NOT_FOR_CHECK.test(lemma)) pool.push(lemma);
    }
    const group = [{ word: pick(pseudo), band, real: false }];
    while (group.length <= WORDS_PER_BAND && pool.length) group.push({ word: pick(pool), band, real: true });
    while (group.length) items.push(pick(group));
  }
  return items;
}

function hitsByBand(answers) {
  const bands = CHECK_BANDS.slice(0, -1).map(() => ({ asked: 0, known: 0 }));
  for (const { band, real, known } of answers) {
    if (!real || !bands[band]) continue;
    bands[band].asked += 1;
    if (known) bands[band].known += 1;
  }
  return bands;
}

/** Two bands in a row with at most one known word: everything rarer is assumed unknown. */
export function isCheckFinished(answers) {
  const bands = hitsByBand(answers);
  const failed = ({ asked, known }) => asked >= WORDS_PER_BAND && known <= 1;
  return bands.some((band, index) => index > 0 && failed(band) && failed(bands[index - 1]));
}

/** Vocabulary size: each band's hit rate, corrected for how often fake words were claimed. */
export function estimateLevel(answers) {
  const fakes = answers.filter((answer) => !answer.real);
  const guessing = fakes.length ? fakes.filter((answer) => answer.known).length / fakes.length : 0;
  let level = 0;
  hitsByBand(answers).forEach(({ asked, known }, band) => {
    if (!asked || guessing >= 1) return;
    const rate = Math.max(0, (known / asked - guessing) / (1 - guessing));
    level += rate * (CHECK_BANDS[band + 1] - CHECK_BANDS[band]);
  });
  return Math.max(MINIMUM_LEVEL, Math.round(level / 50) * 50);
}
