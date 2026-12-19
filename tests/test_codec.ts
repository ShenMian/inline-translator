// Unit checks for text codecs: chunking, Edge tag round-trip, and LLM JSON parsing.
import { createSuite } from './helpers.ts';
import { decodeEdgeRich, encodeEdgeRich, MAX_Q, parseOpenAIArray, splitLong } from '../src/services/codec.ts';

const { check, eq, deepEq, finish } = createSuite('codec');

// splitLong
deepEq('splitLong returns the original single chunk under the limit', splitLong('short text', 50), ['short text']);
deepEq('splitLong keeps empty input as one empty chunk', splitLong(''), ['']);
deepEq('splitLong accepts an exact-limit input', splitLong('12345', 5), ['12345']);
deepEq('splitLong hard-cuts text with no boundaries', splitLong('abcdefghijklmnopqrstuvwxyz', 10), [
  'abcdefghij',
  'klmnopqrst',
  'uvwxyz',
]);
{
  const input = 'One two three. Four five six. Seven eight nine.';
  const chunks = splitLong(input, 20);
  check('splitLong splits over-long text into multiple chunks', chunks.length > 1, `chunks=${chunks.length}`);
  check('splitLong preserves text exactly when chunks are joined', chunks.join('') === input);
  check(
    'splitLong prefers sentence boundaries when available',
    chunks[0] === 'One two three.' && chunks.every((c) => c.length <= 20),
    JSON.stringify(chunks),
  );
  const newlineInput = 'Line one\nLine two\nLine three\nLine four';
  const newlineChunks = splitLong(newlineInput, 18);
  check(
    'splitLong treats newlines as sentence boundaries',
    newlineChunks.length > 1 && newlineChunks[0]!.endsWith('\n') && newlineChunks.join('') === newlineInput,
    JSON.stringify(newlineChunks),
  );
}
{
  const text = `${'A'.repeat(18)}<t0>short</t0>${'B'.repeat(20)}`;
  const chunks = splitLong(text, 22);
  check(
    'splitLong never cuts inside a pseudo tag pair',
    chunks.length > 1 && chunks.every((c) => (c.match(/<t\d+>/g) ?? []).length === (c.match(/<\/t\d+>/g) ?? []).length),
    JSON.stringify(chunks),
  );
  check('splitLong preserves pseudo-tag text across chunks', chunks.join('') === text);
}
{
  const text = `${'A'.repeat(15)}{{12}}tail ${'B'.repeat(15)}`;
  const chunks = splitLong(text, 20);
  check(
    'splitLong never splits an atomic {{N}} placeholder',
    chunks.every((c) => (c.match(/\{\{/g) ?? []).length === (c.match(/\}\}/g) ?? []).length),
    JSON.stringify(chunks),
  );
  check('splitLong keeps placeholders whole after joining', chunks.join('') === text && chunks.some((c) => c.includes('{{12}}')));
}
{
  const text = `${'a'.repeat(15)}&amp;${'b'.repeat(16)}&lt;${'c'.repeat(10)}`;
  const chunks = splitLong(text, 20);
  check(
    'splitLong keeps boundary-spanning HTML entities whole in their chunks',
    chunks[0] === `${'a'.repeat(15)}&amp;` &&
      chunks[1] === `${'b'.repeat(16)}&lt;` &&
      chunks.every((c) => (c.match(/&[a-z]+;/gi) ?? []).length === (c.match(/&/g) ?? []).length),
    JSON.stringify(chunks),
  );
  check('splitLong keeps entities exact when rejoined', chunks.join('') === text);
}
{
  const huge = 'Sentence number one is fairly long. '.repeat(120);
  const chunks = splitLong(huge);
  check('splitLong defaults to MAX_Q chunks', chunks.length > 1 && chunks.every((c) => c.length <= MAX_Q), `chunks=${chunks.length}`);
  check('splitLong default chunks preserve full input', chunks.join('') === huge);
}
{
  const unclosed = `${'x'.repeat(15)}<t0>never closed within the window and keeps going`;
  const chunks = splitLong(unclosed, 20);
  check('splitLong makes progress on unclosed markup', chunks.length > 1 && chunks.join('') === unclosed, JSON.stringify(chunks));
}
{
  const nested = `${'A'.repeat(25)}<t0>a<t1>b</t1></t0>${'B'.repeat(25)}`;
  const chunks = splitLong(nested, 30);
  check(
    'splitLong keeps nested pseudo tags balanced',
    chunks.length > 1 &&
      chunks.every(
        (c) =>
          (c.match(/<t0>/g) ?? []).length === (c.match(/<\/t0>/g) ?? []).length &&
          (c.match(/<t1>/g) ?? []).length === (c.match(/<\/t1>/g) ?? []).length,
      ),
    JSON.stringify(chunks),
  );
  check('splitLong preserves nested markup text', chunks.join('') === nested);
}
{
  const exact = 'X'.repeat(40);
  deepEq('splitLong does not split when length equals maxLen', splitLong(exact, 40), [exact]);
  deepEq('splitLong splits one char over maxLen', splitLong('Y'.repeat(41), 40), ['Y'.repeat(40), 'Y']);
}

// encodeEdgeRich / decodeEdgeRich
eq('encodeEdgeRich escapes ampersands and rewrites tags', encodeEdgeRich('A &amp; <t0>x</t0>'), 'A & <b i=0>x</b>');
eq('encodeEdgeRich handles nested and multi-digit ids', encodeEdgeRich('<t0><t1><t10>z</t10></t1></t0>'), '<b i=0><b i=1><b i=10>z</b></b></b>');
eq('encodeEdgeRich leaves unrelated markup alone', encodeEdgeRich('<b>plain</b> &lt; &amp;'), '<b>plain</b> &lt; &');
eq('encodeEdgeRich handles empty string', encodeEdgeRich(''), '');
eq(
  'decodeEdgeRich rebuilds a balanced stack of pseudo tags',
  decodeEdgeRich('甲<b i=0>乙<b i=1>丙</b>丁</b>戊'),
  '甲<t0>乙<t1>丙</t1>丁</t0>戊',
);
eq(
  'decodeEdgeRich tolerates smart quotes, spaces and uppercase tags',
  decodeEdgeRich('A < B I = “0” >x< / B > B <b i=\'1\'>y</b>'),
  'A <t0>x</t0> B <t1>y</t1>',
);
eq(
  'decodeEdgeRich supports corner-bracket quoted ids',
  decodeEdgeRich('见<b i=「2」>图</b>与<b i=\'3\'>表</b>'),
  '见<t2>图</t2>与<t3>表</t3>',
);
eq('decodeEdgeRich handles mismatched ids by stack pop', decodeEdgeRich('<b i=0>a<b i=1>b</b></b>'), '<t0>a<t1>b</t1></t0>');
eq('decodeEdgeRich leaves plain translated text unchanged', decodeEdgeRich('完全没有标签的译文'), '完全没有标签的译文');
eq('decodeEdgeRich handles empty input', decodeEdgeRich(''), '');
eq('decodeEdgeRich strips a lone closing b tag', decodeEdgeRich('before</b>after'), 'beforeafter');
eq('decodeEdgeRich strips an unclosed b tag on malformed output', decodeEdgeRich('broken <b i=0>unfinished text'), 'broken unfinished text');
eq(
  'decodeEdgeRich strips all b tags when nesting is unbalanced',
  decodeEdgeRich('<b i=0><b i=1>text</b>'),
  'text',
);
eq(
  'decodeEdgeRich drops all bold markup when a plain </b> unbalances the stack',
  decodeEdgeRich('<b>keep?</b> <b i=0>tagged</b>'),
  'keep? tagged',
);

// parseOpenAIArray
deepEq('parseOpenAIArray parses a plain JSON array', parseOpenAIArray('["一","二"]', 2), ['一', '二']);
deepEq('parseOpenAIArray stringifies numbers in arrays', parseOpenAIArray('[1,2,3]', 3), ['1', '2', '3']);
eq('parseOpenAIArray accepts expected=0 with empty array', parseOpenAIArray('[]', 0)?.length ?? -1, 0);
eq('parseOpenAIArray rejects an empty array for expected>0', parseOpenAIArray('[]', 1), null);
eq('parseOpenAIArray rejects a wrong array length', parseOpenAIArray('["a","b"]', 3), null);
deepEq('parseOpenAIArray extracts an array from surrounding prose', parseOpenAIArray('Here you go: ["甲", "乙"] — done', 2), ['甲', '乙']);
deepEq('parseOpenAIArray strips reasoning think blocks', parseOpenAIArray(' reasoning\nstep by step\n reasoning\n["丙"]', 1), ['丙']);
deepEq(
  'parseOpenAIArray strips multiple and uppercase think blocks',
  parseOpenAIArray('first\nsecond\n["丁","戊"]', 2),
  ['丁', '戊'],
);
deepEq('parseOpenAIArray strips markdown code fences', parseOpenAIArray('```json\n["A","B"]\n```', 2), ['A', 'B']);
deepEq('parseOpenAIArray strips fences without a language tag', parseOpenAIArray('```\n["C"]\n```', 1), ['C']);
deepEq('parseOpenAIArray tolerates trailing commas in arrays', parseOpenAIArray('["x", "y", ]', 2), ['x', 'y']);
deepEq('parseOpenAIArray tolerates nested trailing commas', parseOpenAIArray('{"a": ["q",]}', 1) ? ['q'] : [], ['q']);
deepEq(
  'parseOpenAIArray keeps commas and brackets inside strings',
  parseOpenAIArray('["hello, ]", "a, }"]', 2),
  ['hello, ]', 'a, }'],
);
deepEq('parseOpenAIArray handles escaped quotes in strings', parseOpenAIArray('["say \\"hi\\", ok", "b"]', 2), ['say "hi", ok', 'b']);
for (const key of ['translations', 'results', 'result', 'items', 'data', 'output']) {
  deepEq(`parseOpenAIArray unwraps json object key ${key}`, parseOpenAIArray(`{"${key}": ["一","二"]}`, 2), ['一', '二']);
}
deepEq('parseOpenAIArray unwraps an arbitrary single-array wrapper', parseOpenAIArray('{"whatever": ["x","y"]}', 2), ['x', 'y']);
deepEq('parseOpenAIArray accepts a 0-based indexed object', parseOpenAIArray('{"0":"零","1":"一"}', 2), ['零', '一']);
deepEq('parseOpenAIArray accepts a 1-based indexed object', parseOpenAIArray('{"1":"一","2":"二"}', 2), ['一', '二']);
deepEq('parseOpenAIArray accepts numeric values in indexed objects', parseOpenAIArray('{"0":10,"1":20}', 2), ['10', '20']);
eq('parseOpenAIArray rejects an indexed object with extra keys', parseOpenAIArray('{"0":"a","1":"b","2":"c"}', 2), null);
eq('parseOpenAIArray rejects indexed objects with missing keys', parseOpenAIArray('{"1":"a","3":"b"}', 2), null);
eq('parseOpenAIArray rejects indexed objects with non-primitive values', parseOpenAIArray('{"0":"a","1":[]}', 2), null);
eq('parseOpenAIArray rejects malformed JSON', parseOpenAIArray('not json at all', 1), null);
eq('parseOpenAIArray rejects unclosed arrays', parseOpenAIArray('["a","b"', 2), null);
eq('parseOpenAIArray rejects a plain string result', parseOpenAIArray('"just one"', 1), null);
eq('parseOpenAIArray rejects an object ring with mismatched wrapper length', parseOpenAIArray('{"translations":["only"]}', 2), null);
deepEq(
  'parseOpenAIArray picks a valid wrapper key even if another key has wrong length',
  parseOpenAIArray('{"translations":["x"],"results":["y","z"]}', 2),
  ['y', 'z'],
);
deepEq('parseOpenAIArray handles multiline JSON', parseOpenAIArray('[\n  "甲",\n  "乙"\n]', 2), ['甲', '乙']);

finish();
