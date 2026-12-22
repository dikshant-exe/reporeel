import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { validate } from '../src/storyboard.ts';

const good = async () => JSON.parse(await readFile(new URL('../examples/tasks.storyboard.json', import.meta.url), 'utf8'));

test('the example storyboard is valid', async () => {
  assert.equal(validate(await good()).scenes.length, 3);
});

const cases: [string, (sb: any) => void, RegExp][] = [
  ['too few scenes', (sb) => { sb.scenes.pop(); sb.scenes.pop(); }, /needs 2 or 3 scenes/],
  ['too many scenes', (sb) => sb.scenes.push(structuredClone(sb.scenes[0]), structuredClone(sb.scenes[0])), /needs 2 or 3 scenes/],
  ['link without http', (sb) => { sb.url = 'ftp://x'; }, /must start with http/],
  ['unknown step', (sb) => { sb.scenes[0].steps[0] = { do: 'press', key: 'Enter' }; }, /unknown step "press"/],
  ['scene too long', (sb) => { sb.scenes[0].steps.push({ do: 'wait', ms: 3000 }); }, /headroom/],
  ['caption too long', (sb) => { sb.scenes[1].caption = 'x'.repeat(60); }, /limit is 48/],
  ['typed command', (sb) => { sb.scenes[1].steps[0].text = 'delete all'; }, /looks like a command/],
  ['bad colour', (sb) => { sb.accent = 'purple'; }, /must look like/],
  ['missing post caption', (sb) => { delete sb.postCaption; }, /postCaption/],
];
for (const [name, change, message] of cases) {
  test(`rejects: ${name}`, async () => {
    const sb = await good();
    change(sb);
    assert.throws(() => validate(sb), message);
  });
}

test('two scenes are a valid storyboard, and Enter is a typed-step option', async () => {
  const sb: any = JSON.parse(await readFile(new URL('../examples/tasks.storyboard.json', import.meta.url), 'utf8'));
  sb.scenes.pop();
  sb.scenes[0].steps = [{ do: 'type', target: '#new', text: 'Hi', enter: true }, { do: 'wait', ms: 500 }];
  const ok = validate(sb);
  assert.equal(ok.scenes.length, 2);
  assert.equal((ok.scenes[0]!.steps[0] as { enter?: boolean }).enter, true);
});
