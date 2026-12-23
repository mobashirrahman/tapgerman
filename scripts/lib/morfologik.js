// Reads the Morfologik automata LanguageTool ships its dictionaries in, so the lexicon can be
// rebuilt with Node alone. Only what german.dict needs is here: walking every entry of an FSA5 or
// CFSA2 automaton, and the SUFFIX encoder that stores a base form as an edit of the inflected one.

const MAGIC = "\\fsa";
const FSA5 = 0x05;
const CFSA2 = 0xc6;
const CFSA2_NUMBERS = 1 << 8;

function fsa5(bytes) {
  const gotoLength = bytes[7] & 0x0f;
  const nodeDataLength = (bytes[7] >> 4) & 0x0f;
  const data = bytes.subarray(8);
  const address = 1; // label byte precedes flags + goto
  const nextSet = (arc) => (data[arc + address] & 4) !== 0;
  const skipArc = (arc) => arc + (nextSet(arc) ? 2 : 1 + gotoLength);
  const target = (arc) => {
    if (nextSet(arc)) return skipArc(arc);
    let value = 0;
    for (let index = gotoLength - 1; index >= 0; index -= 1) value = value * 256 + data[arc + address + index];
    return Math.floor(value / 8);
  };
  const firstArc = (node) => node + nodeDataLength;
  const epsilon = skipArc(firstArc(0));
  return {
    root: target(firstArc(epsilon)),
    firstArc,
    target,
    label: (arc) => data[arc],
    isFinal: (arc) => (data[arc + address] & 1) !== 0,
    nextArc: (arc) => ((data[arc + address] & 2) !== 0 ? -1 : skipArc(arc))
  };
}

function cfsa2(bytes) {
  const flags = (bytes[5] << 8) | bytes[6];
  const mappingSize = bytes[7];
  const mapping = bytes.subarray(8, 8 + mappingSize);
  const data = bytes.subarray(8 + mappingSize);
  const LABEL = 0x1f;
  const skipVInt = (offset) => {
    let position = offset;
    while (data[position] & 0x80) position += 1;
    return position + 1;
  };
  const readVInt = (offset) => {
    let position = offset;
    let value = data[position] & 0x7f;
    for (let shift = 7; data[position] & 0x80; shift += 7) {
      position += 1;
      value |= (data[position] & 0x7f) << shift;
    }
    return value;
  };
  const labelEnd = (arc) => arc + ((data[arc] & LABEL) === 0 ? 2 : 1);
  const skipArc = (arc) => ((data[arc] & 0x80) !== 0 ? labelEnd(arc) : skipVInt(labelEnd(arc)));
  const isLast = (arc) => (data[arc] & 0x40) !== 0;
  const target = (arc) => {
    if ((data[arc] & 0x80) === 0) return readVInt(labelEnd(arc));
    let last = arc;
    while (!isLast(last)) last = skipArc(last);
    return skipArc(last);
  };
  const firstArc = (node) => ((flags & CFSA2_NUMBERS) !== 0 ? skipVInt(node) : node);
  return {
    root: target(firstArc(0)),
    firstArc,
    target,
    label: (arc) => ((data[arc] & LABEL) === 0 ? data[arc + 1] : mapping[data[arc] & LABEL]),
    isFinal: (arc) => (data[arc] & 0x20) !== 0,
    nextArc: (arc) => (isLast(arc) ? -1 : skipArc(arc))
  };
}

/** Calls `visit(form, lemma, tag)` for every reading in a SUFFIX-encoded dictionary. */
export function readDictionary(bytes, visit, { separator = "_" } = {}) {
  if (Buffer.from(bytes.subarray(0, 4)).toString("latin1") !== MAGIC) throw new Error("Not a Morfologik automaton.");
  const version = bytes[4];
  if (version !== FSA5 && version !== CFSA2) throw new Error(`Unsupported automaton version ${version}.`);
  const fsa = version === FSA5 ? fsa5(bytes) : cfsa2(bytes);
  const split = separator.charCodeAt(0);
  const path = Buffer.alloc(1024);

  const emit = (length) => {
    const first = path.indexOf(split);
    const second = path.indexOf(split, first + 1);
    if (first < 0 || first >= length) return;
    const end = second < 0 || second >= length ? length : second;
    const trim = path[first + 1] - 65; // 'A' means "remove nothing"
    const stem = path.subarray(0, first - trim);
    const lemma = Buffer.concat([stem, path.subarray(first + 2, end)]).toString("utf8");
    visit(path.toString("utf8", 0, first), lemma, end < length ? path.toString("latin1", end + 1, length) : "");
  };
  const walk = (node, depth) => {
    for (let arc = fsa.firstArc(node); arc !== -1; arc = fsa.nextArc(arc)) {
      path[depth] = fsa.label(arc);
      if (fsa.isFinal(arc)) emit(depth + 1);
      const next = fsa.target(arc);
      if (next !== 0) walk(next, depth + 1);
    }
  };
  walk(fsa.root, 0);
}
