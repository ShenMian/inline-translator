// Unit checks for translation service helpers (tag-safe splitting, Edge tag round-trip, OpenAI JSON parsing).
import { decodeEdgeRich, encodeEdgeRich, parseOpenAIArray, splitLong } from '../src/services/codec.ts';
import { ServiceError, ShapeError, splitOnShapeError } from '../src/services/types.ts';

let pass = 0;
let fail = 0;
function check(name: string, cond: boolean, detail = ''): void {
  if (cond) {
    pass++;
    console.log(`PASS  ${name}  ${detail}`);
  } else {
    fail++;
    console.log(`FAIL  ${name}  ${detail}`);
  }
}

// Construct a >4000-char rich string where the 4000-char boundary lands right inside <t0>...</t0>
const prefix = 'This is a normal introductory sentence. '.repeat(99); // 3960 chars
const tagged = `${prefix}<t0>This linked span crosses the four thousand character mark safely. And more inside link.</t0> Trailing sentence after link.`;
const chunks = splitLong(tagged);
check('splitLong splits over-long string into >=2 chunks', chunks.length >= 2, `len=${chunks.length}`);
check('splitLong preserves full text when rejoined', chunks.join('') === tagged);
check(
  'splitLong never leaves unclosed <t0> in any chunk',
  chunks.every((c) => (c.match(/<t0>/g) ?? []).length === (c.match(/<\/t0>/g) ?? []).length),
  JSON.stringify(chunks.map((c) => c.length)),
);

const atomicBoundary = `${'A'.repeat(3999)}{{12}} trailing text.`;
const atomicChunks = splitLong(atomicBoundary);
check('splitLong never splits {{12}} atomic placeholder', atomicChunks.every((c) => !c.includes('{{1') || c.includes('{{12}}')));

const richSrc = 'Second paragraph with <t0><t1>nested <t2>inline</t2> elements</t1></t0> &amp; {{0}}.';
const edgeEncoded = encodeEdgeRich(richSrc);
check('encodeEdgeRich converts <tN> to unquoted <b i=N>', edgeEncoded === 'Second paragraph with <b i=0><b i=1>nested <b i=2>inline</b> elements</b></b> & {{0}}.');
check(
  'decodeEdgeRich reconstructs nested <tN> tags',
  decodeEdgeRich('第二段，<b i=0><b i=1>嵌套<b i=2>内嵌</b>元素</b></b> & {{0}}。') ===
    '第二段，<t0><t1>嵌套<t2>内嵌</t2>元素</t1></t0> & {{0}}。',
);
check(
  'decodeEdgeRich tolerates smart-quoted attributes',
  decodeEdgeRich('参见 <b i=“0”>深色链接</b> 和 <b i="1">蓝色链接</b>。') === '参见 <t0>深色链接</t0> 和 <t1>蓝色链接</t1>。',
);
check(
  'decodeEdgeRich strips unbalanced <b> tags cleanly on malformed output',
  decodeEdgeRich('Broken <b i=0>unclosed tag text') === 'Broken unclosed tag text',
);

check(
  'parseOpenAIArray handles <think>, code fences, and trailing commas',
  JSON.stringify(parseOpenAIArray('<think>step 1</think>\n```json\n["甲", "乙, ]", ]\n```', 2)) === '["甲","乙, ]"]',
);
check(
  'parseOpenAIArray unwraps json_object translations wrapper',
  JSON.stringify(parseOpenAIArray('{"translations": ["一", "二"]}', 2)) === '["一","二"]',
);
check(
  'parseOpenAIArray accepts 0-based and 1-based indexed objects even with brackets inside strings',
  JSON.stringify(parseOpenAIArray('{"0": "参见 [文档]", "1": "完成"}', 2)) === '["参见 [文档]","完成"]' &&
    JSON.stringify(parseOpenAIArray('{"1": "第一", "2": "第二"}', 2)) === '["第一","第二"]',
);
check('parseOpenAIArray rejects mismatched lengths', parseOpenAIArray('["only-one"]', 2) === null);

// splitOnShapeError: one bad unit must not cost its siblings their translations
let calls = 0;
const badUnit = 'BAD';
const askWithBadUnit = async (list: string[]): Promise<string[]> => {
  calls++;
  if (list.includes(badUnit)) throw new ShapeError('shape mismatch');
  return list.map((s) => `T:${s}`);
};
const mixed = await splitOnShapeError(askWithBadUnit, ['a', 'b', badUnit, 'c'], undefined);
check(
  'splitOnShapeError keeps healthy units and blanks the failing half',
  JSON.stringify(mixed) === JSON.stringify(['T:a', 'T:b', '', 'T:c']),
  JSON.stringify(mixed),
);
check('splitOnShapeError splits only as deep as needed', calls === 5, `calls=${calls}`);

calls = 0;
const alwaysShape = async (list: string[]): Promise<string[]> => {
  calls++;
  throw new ShapeError('shape mismatch');
};
const capped = await splitOnShapeError(alwaysShape, ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'], undefined).then(
  () => 'resolved',
  (e: unknown) => (e instanceof ShapeError ? 'shape' : 'other'),
);
check('splitOnShapeError rethrows when both halves fail', capped === 'shape', capped);
check('splitOnShapeError stops at the depth cap', calls === 15, `calls=${calls}`);

calls = 0;
const serviceFailure = async (): Promise<string[]> => {
  calls++;
  throw new ServiceError('401 unauthorized');
};
const propagated = await splitOnShapeError(serviceFailure, ['a', 'b', 'c', 'd'], undefined).then(
  () => 'resolved',
  (e: unknown) => (e instanceof ServiceError ? 'service' : 'other'),
);
check('splitOnShapeError never splits on a service error', propagated === 'service' && calls === 1, `${propagated} calls=${calls}`);

calls = 0;
const aborted = new AbortController();
aborted.abort();
const onAbort = await splitOnShapeError(alwaysShape, ['a', 'b', 'c', 'd'], aborted.signal).then(
  () => 'resolved',
  (e: unknown) => (e instanceof ShapeError ? 'shape' : 'other'),
);
check('splitOnShapeError does not split after an abort', onAbort === 'shape' && calls === 1, `${onAbort} calls=${calls}`);

calls = 0;
const single = await splitOnShapeError(alwaysShape, ['only'], undefined).then(
  () => 'resolved',
  (e: unknown) => (e instanceof ShapeError ? 'shape' : 'other'),
);
check('splitOnShapeError leaves a single unit alone', single === 'shape' && calls === 1, `${single} calls=${calls}`);

console.log(`\n${pass}/${pass + fail} passed`);
if (fail) throw new Error(`${fail} service checks failed`);
