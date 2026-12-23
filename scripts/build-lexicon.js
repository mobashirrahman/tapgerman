// Builds extension/data/de-lexicon.txt: the German lemmas most worth knowing, most frequent first,
// each with the inflected forms that occur in real text. The known-word model needs both halves —
// rank says what a learner at a given level has probably met, forms say that "ging" is "gehen".
//
//   node scripts/build-lexicon.js [cache-directory]
//
// Sources are pinned by commit and hash, so a rebuild is reproducible. Both are CC BY-SA 4.0, which
// is what lets them be combined into one file; see THIRD_PARTY_NOTICES.md before swapping either.
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { readDictionary } from "./lib/morfologik.js";

const SOURCES = {
  "german.dict": {
    url: "https://raw.githubusercontent.com/languagetool-org/german-pos-dict/a0d7adc94c13c0532e087b839159452663f7ea93/src/main/resources/org/languagetool/resource/de/german.dict",
    sha256: "c9e1365054bc0c507e4d4de219c6a6794ae9e5616c2f6e985eb122684a8ad58b"
  },
  "de_full.txt": {
    url: "https://raw.githubusercontent.com/hermitdave/FrequencyWords/525f9b560de45753a5ea01069454e72e9aa541c6/content/2018/de/de_full.txt",
    sha256: "a5fc13f4efaaf70fd9226d11295fd3cd4c2264852ee1fad22c0abaf64acec8dc"
  }
};
const OUTPUT = new URL("../extension/data/de-lexicon.txt", import.meta.url);

const MAX_LEMMAS = 20_000;
const MIN_FORM_COUNT = 5;
const MIN_DERIVED_COUNT = 20;
const MIN_NAME_COUNT = 50;
// A reading that explains under 2% of a form's uses is a dictionary curiosity, and letting it
// through would let evidence about a word nobody meant decide how a common one is coloured. Nouns
// are weighed only against nouns: the capital already tells "Waren" from "waren" when reading.
const MIN_READING_SHARE = 0.02;

// Everyday words the morphology dictionary leaves out. Checked against the frequency list by hand.
const SUPPLEMENT = {
  f: `ok hi wow äh ähm hm tschüss nee jawohl drinnen draußen herein neulich einander füreinander miteinander
      irgendwelche:irgendwelchen,irgendwelcher,irgendwelches selben:selbe,selber,selbem hä ciao kein:keins
      zurzeit dergleichen jedermann draus irgend welch apropos inwiefern hinauf hinüber drunter gratis herrje
      aneinander vorüber dahinten meinerseits tagelang außer:ausser meinetwegen deinetwegen ihretwegen gefälligst letztendlich glücklicherweise unglücklicherweise
      nirgendwohin dreimal zweimal einmal soviel tschuldigung euer:eurer,eure,euren,eurem,eures rüber`,
  n: `Mama:Mamas Papa:Papas Mami Hintern Trottel:Trotteln Dämon:Dämonen,Dämons Hauptmann:Hauptmanns,Hauptmänner
      Ding:Dinger Zutritt Ausschau Bursche:Burschen Gräfin:Gräfinnen Kreatur:Kreaturen Koordinaten Angesicht:Angesichts
      Weltall Einkaufszentrum:Einkaufszentren Straße:Strasse,Strassen Scheiße:Scheisse Gehirn:Gehirns`,
  v: `wissen:weisst,weißt heißen:heisst geben:gibts gehen:gehts stimmen:stimmts`
};

const POS = { SUB: "n", VER: "v", ADJ: "a", PA1: "a", PA2: "a" };
const PARTICLES = `ab an auf aus bei durch ein fest fort her hin los mit nach raus rein rauf runter rüber rum ran
  vor weg weiter wieder zu zurück zusammen fern sicher hier da`.split(/\s+/);
const INSEPARABLE = ["be", "ent", "er", "ver", "zer"];
const LINKS = ["", "s", "es", "n", "en", "e"];
// Endings that only ever make German nouns, each with the plural that shares its lemma.
const NOUN_ENDING = /(?:ung|heit|keit|schaft|tät)(en)?$/;

async function source(name, cache) {
  const path = join(cache, name);
  let bytes = await readFile(path).catch(() => null);
  if (!bytes) {
    const response = await fetch(SOURCES[name].url);
    if (!response.ok) throw new Error(`${name}: HTTP ${response.status}`);
    bytes = Buffer.from(await response.arrayBuffer());
    await writeFile(path, bytes);
  }
  const actual = createHash("sha256").update(bytes).digest("hex");
  if (actual !== SOURCES[name].sha256) throw new Error(`${name} does not match its pinned hash (${actual}).`);
  return bytes;
}

function readCounts(text) {
  const counts = new Map();
  for (const line of text.split("\n")) {
    const space = line.lastIndexOf(" ");
    if (space < 1) continue;
    const word = line.slice(0, space).toLowerCase();
    counts.set(word, (counts.get(word) || 0) + Number(line.slice(space + 1)));
  }
  return counts;
}

/** Map of lowercase form → Map of "pos lemma" keys, plus the forms that are only ever names. */
function readReadings(bytes, counts) {
  const raw = new Map();
  const verbOf = new Map();
  readDictionary(bytes, (form, lemma, tag) => {
    const kind = tag.split(":", 1)[0];
    const key = form.toLowerCase();
    if (kind === "VER" && tag.includes(":PA2")) verbOf.set(key, lemma);
    if ((counts.get(key) || 0) < MIN_FORM_COUNT) return;
    let readings = raw.get(key);
    if (!readings) raw.set(key, (readings = new Set()));
    readings.add(`${kind} ${lemma}`);
  });

  const readings = new Map();
  const names = new Set();
  for (const [form, entries] of raw) {
    const kept = new Map();
    for (const entry of entries) {
      const [kind, ...rest] = entry.split(" ");
      let lemma = rest.join(" ");
      let pos = POS[kind] || "f";
      if (kind === "EIG" || kind === "ABK") continue;
      // Participles are listed under themselves; a learner who knows "anrufen" knows "angerufene".
      if (kind === "PA2" && verbOf.has(lemma)) [lemma, pos] = [verbOf.get(lemma), "v"];
      if (kind === "PA1" && raw.get(lemma.slice(0, -1))?.has(`VER ${lemma.slice(0, -1)}`)) [lemma, pos] = [lemma.slice(0, -1), "v"];
      kept.set(`${pos} ${lemma}`, 0);
    }
    if (kept.size) readings.set(form, kept);
    else names.add(form);
  }
  return { readings, names };
}

/**
 * The dictionary expects compounds to be split at lookup time, so ordinary words such as
 * "Augenblick" and "reinkommen" have no entry. Derive them from their last part, which is the one
 * that inflects in German.
 */
function deriveLemma(form, readings, counts) {
  const verbFor = (part) => [...(readings.get(part)?.keys() || [])].find((key) => key.startsWith("v "))?.slice(2) || "";
  for (const particle of PARTICLES) {
    if (!form.startsWith(particle)) continue;
    const rest = form.slice(particle.length);
    // "rauszukommen" wraps "zu" inside the verb, and must win over the unrelated "zukommen".
    const infinitive = rest.startsWith("zu") ? verbFor(rest.slice(2)) : "";
    const verb = infinitive === rest.slice(2) && infinitive ? infinitive : rest.length >= 4 ? verbFor(rest) : "";
    if (verb) return `v ${particle}${verb}`;
  }
  for (const prefix of INSEPARABLE) {
    const verb = form.startsWith(prefix) && form.length - prefix.length >= 5 ? verbFor(form.slice(prefix.length)) : "";
    if (verb) return `v ${prefix}${verb}`;
  }
  for (let split = 3; split <= form.length - 3; split += 1) {
    const tail = form.slice(split);
    const noun = [...(readings.get(tail)?.keys() || [])].find((key) => key.startsWith("n "));
    if (!noun || (tail.length === 3 && counts.get(tail) < 5000)) continue;
    const head = form.slice(0, split);
    const known = LINKS.some((link) => {
      const stem = link && head.endsWith(link) ? head.slice(0, -link.length) : link ? "" : head;
      return stem.length >= 3 && readings.has(stem) && (counts.get(stem) || 0) >= 500;
    });
    if (known) return `n ${head[0].toUpperCase()}${head.slice(1)}${noun.slice(2).toLowerCase()}`;
  }
  const ending = form.length >= 7 && form.match(NOUN_ENDING);
  if (ending) {
    const lemma = ending[1] ? form.slice(0, -2) : form;
    return `n ${lemma[0].toUpperCase()}${lemma.slice(1)}`;
  }
  return null;
}

/** Splits each form's count between its readings in proportion to how common each lemma is. */
function weigh(readings, counts) {
  let mass = new Map();
  const prior = (key) => {
    const count = (counts.get(key.slice(2).toLowerCase()) || 0) + 1;
    // The list is lowercase, so "das Essen" and "essen" share a count; the noun made from an
    // infinitive or a function word is nearly always the rarer of the two.
    // Likewise "einen" (to unite) and "meinen" borrow their count from "ein" and "mein".
    const rivals = [...(readings.get(key.slice(2).toLowerCase())?.keys() || [])];
    if (key.startsWith("n ")) return rivals.some((other) => /^[vf] /.test(other)) ? count * 0.05 : count;
    if (key.startsWith("v ")) return rivals.some((other) => /^f /.test(other)) ? count * 0.02 : count;
    return count;
  };
  for (let round = 0; round < 3; round += 1) {
    const next = new Map();
    for (const [form, options] of readings) {
      const weights = [...options.keys()].map((key) => [key, mass.get(key) ?? prior(key)]);
      const sum = weights.reduce((total, [, weight]) => total + weight, 0);
      for (const [key, weight] of weights) {
        const share = weight / sum;
        options.set(key, share);
        next.set(key, (next.get(key) || 0) + share * counts.get(form));
      }
    }
    mass = next;
  }
  return mass;
}

/**
 * Folds "Schluß" into "Schluss". The dictionary lists the spelling from before the 1996 reform as a
 * lemma of its own, which would split both a word's frequency and what is known about it. Where the
 * ß is still correct, as in "Spaß", it outnumbers the ss by far; old spellings at best tie with it.
 */
function mergeOldSpellings(readings, mass) {
  const replacement = new Map();
  for (const key of mass.keys()) {
    const modern = key.replaceAll("ß", "ss");
    if (modern === key || !mass.has(modern)) continue;
    if (mass.get(key) > 3 * mass.get(modern)) replacement.set(modern, key);
    else replacement.set(key, modern);
  }
  for (const [form, options] of readings) {
    if (![...options.keys()].some((key) => replacement.has(key))) continue;
    readings.set(form, new Map([...options.keys()].map((key) => [replacement.get(key) || key, 0])));
  }
  return replacement;
}

function encodeForm(lemma, form) {
  let shared = 0;
  while (shared < 35 && shared < lemma.length && lemma[shared] === form[shared]) shared += 1;
  return shared.toString(36) + form.slice(shared);
}

export async function buildLexicon(cache) {
  await mkdir(cache, { recursive: true });
  const [dictionary, frequency] = await Promise.all([source("german.dict", cache), source("de_full.txt", cache)]);
  const counts = readCounts(frequency.toString("utf8"));
  const { readings, names } = readReadings(dictionary, counts);

  for (const [pos, list] of Object.entries(SUPPLEMENT)) {
    for (const item of list.trim().split(/\s+/)) {
      const [lemma, forms = ""] = item.split(":");
      for (const form of [lemma, ...forms.split(",")].filter(Boolean)) {
        const key = form.toLowerCase();
        names.delete(key);
        if (counts.has(key)) readings.set(key, (readings.get(key) || new Map()).set(`${pos} ${lemma}`, 0));
      }
    }
  }

  const derived = [];
  const unexplained = [];
  for (const [form, count] of counts) {
    if (count < MIN_DERIVED_COUNT || readings.has(form) || names.has(form) || !/^\p{Ll}+$/u.test(form)) continue;
    const key = deriveLemma(form, readings, counts);
    if (key) derived.push([form, key]);
    else unexplained.push(form);
  }
  for (const [form, key] of derived) readings.set(form, new Map([[key, 0]]));

  const merged = mergeOldSpellings(readings, weigh(readings, counts));
  const mass = weigh(readings, counts);
  const ranked = [...mass].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, MAX_LEMMAS);
  const forms = new Map(ranked.map(([key]) => [key, []]));
  for (const [form, options] of readings) {
    const isNoun = (key) => key.startsWith("n ");
    const total = { true: 0, false: 0 };
    for (const [key, share] of options) total[isNoun(key)] += share;
    for (const [key, share] of options) {
      if (share >= MIN_READING_SHARE * total[isNoun(key)] && key.slice(2).toLowerCase() !== form) forms.get(key)?.push(form);
    }
  }

  const unrated = [...names, ...unexplained].filter((form) => counts.get(form) >= MIN_NAME_COUNT && form.length > 1).sort();
  const lines = [
    "# TapGerman German lexicon v1. Generated by scripts/build-lexicon.js; do not edit.",
    "# Lemmas in frequency order: lemma, class, then forms as <shared prefix length><rest>.",
    "# Data: LanguageTool german-pos-dict and FrequencyWords (OpenSubtitles 2018), CC BY-SA 4.0.",
    ...ranked.map(([key]) => {
      const lemma = key.slice(2);
      const encoded = forms.get(key).sort().map((form) => encodeForm(lemma.toLowerCase(), form));
      return [lemma, key[0], ...encoded].join(" ");
    }),
    // Names and foreign words: never counted for or against the learner.
    `= ${unrated.join(" ")}`,
    ""
  ];
  return { text: lines.join("\n"), ranked, derived, unexplained, counts, merged };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { text, ranked } = await buildLexicon(process.argv[2] || join(tmpdir(), "tapgerman-lexicon"));
  await mkdir(new URL("./", OUTPUT), { recursive: true });
  await writeFile(OUTPUT, text);
  console.log(`Wrote ${ranked.length} lemmas (${(Buffer.byteLength(text) / 1024).toFixed(0)} KB).`);
}
