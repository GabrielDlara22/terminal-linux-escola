import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CHALLENGES, buildWorld, progress } from '../src/core/challenges.js';
import { runLine, saveEdit } from '../src/core/shell.js';
import { getNode } from '../src/core/fs.js';

for (const ch of CHALLENGES) {
  test(`desafio "${ch.title}": começa incompleto e a solução cumpre tudo`, () => {
    const w = buildWorld(ch);
    assert.ok(progress(ch, w).some((x) => !x), 'já começou resolvido');
    const w2 = JSON.parse(JSON.stringify(w)); // tem que sobreviver a salvar/carregar
    const log = [];
    for (const step of ch.solution) {
      if (typeof step === 'string') log.push(`$ ${step}\n${runLine(w2, step).out}`);
      else { const old = getNode(w2.fs, step.edit).content; const r = saveEdit(w2, { path: step.edit, as: step.as ?? w2.user }, step.content(old)); assert.ok(r.ok, r.error); }
    }
    const p = progress(ch, w2);
    assert.deepEqual(p, ch.goals.map(() => true), `faltou: ${ch.goals.filter((_, i) => !p[i]).map((g) => g.text).join(' | ')}\n${log.join('\n')}`);
    assert.ok(ch.hints.length && ch.teach && ch.story);
  });
}
