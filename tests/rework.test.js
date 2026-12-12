import {test} from 'node:test';
import assert from 'node:assert/strict';
import {sessions} from '../local/sessions.js';
import {pack} from '../observatory/pack.js';
import {downloadable} from '../portfolio/packet.js';
import {planRework} from '../trail/rework.js';
import {opening, campus, comparison, alumni, direct, directory, fixedClock, listening} from './workbench.js';

function fixture(t, mode = 'remote') {
  const store = sessions(':memory:', fixedClock());
  t.after(() => store.close());
  return {store, lesson: direct(store, mode)};
}

// The canonical route from the acceptance scenario: station two has three
// citations, including the one the teacher will return.
function completeIssuedRoute(lesson) {
  lesson.cite(opening, '旧桌先用于门厅的临时服务。');
  lesson.act('complete', {step: 'opening'});
  lesson.cite({...campus, page: 2}, '午后交流侧重分享同学读到的材料。', 1);
  lesson.cite({...campus, page: 1}, '校园投稿有独立的登记次序。', 2);
  lesson.cite(comparison, '公共阅览室用晚间时段补充服务。', 1);
  lesson.act('complete', {step: 'campus'});
  lesson.cite(alumni, '整理时保留尚未完成的推论。', 2);
  lesson.act('complete', {step: 'alumni'});
  const issued = lesson.act('issue', {caption: '走读港城研学记录'});
  return issued;
}

test('a return anchors to the frozen booklet and scopes only affected activities', t => {
  const {lesson} = fixture(t);
  completeIssuedRoute(lesson);
  const result = lesson.act('return', {
    step: 'campus', citation: 'campus/1/2/1', reason: '引文只记录交流场景，支撑不足，请补证。',
  });
  assert.equal(result.return, 'RT-001');
  assert.equal(result.round, 'RW-001');
  assert.deepEqual(result.scope.affected.map(item => [item.step, item.role]), [['campus', 'owner']]);
  assert.deepEqual(result.scope.retained, ['opening', 'alumni']);

  const state = lesson.read();
  const ret = state.rework.returns[0];
  assert.equal(ret.id, 'RT-001');
  assert.equal(ret.status, 'open');
  assert.equal(ret.original.quote, '同学在午后交流各自读过的材料。');
  assert.equal(ret.original.accession, 'CB-033');
  // Only the affected commitment is suspended; retained outcomes survive.
  assert.equal(state.progress.campus.done, null);
  assert.equal(state.progress.opening.done?.sources.includes('docks'), true);
  assert.deepEqual(state.progress.alumni.done?.sources, ['alumni']);
  // The issued booklet is untouched and still carries the returned note.
  assert.equal(state.portfolio.id, 'P-001');
  assert.ok(state.portfolio.sections[1].notes.some(note => note.citation === 'campus/1/2/1'));

  assert.throws(() => lesson.act('return', {step: 'campus', citation: 'campus/1/2/1', reason: '重复退回'}),
    {code: 'return_exists'});
  assert.throws(() => lesson.act('return', {step: 'campus', citation: 'alumni/1/1/2', reason: '不在本册这站'}),
    {code: 'missing_citation'});
  assert.throws(() => lesson.act('return', {step: 'bogus', citation: 'x/1/1/1', reason: '站点无效'}),
    {code: 'missing'});
  assert.throws(() => lesson.act('return', {step: 'campus', citation: 'campus/1/2/1', reason: '  '}),
    {code: 'invalid_text'});
});

test('the rework gate blocks completion and re-issue until a supplement is adopted', t => {
  const {lesson} = fixture(t);
  completeIssuedRoute(lesson);
  lesson.act('return', {step: 'campus', citation: 'campus/1/2/1', reason: '需要补证。'});
  assert.throws(() => lesson.act('complete', {step: 'campus'}), error => {
    assert.equal(error.code, 'rework_evidence_required');
    assert.deepEqual(error.details.returns, ['RT-001']);
    return true;
  });
  assert.throws(() => lesson.act('reissue', {caption: '后继册'}),
    {code: 'rework_not_ready'});
  // The old conclusion cannot be resubmitted verbatim as the supplement.
  assert.throws(() => lesson.act('supplement', {
    returnId: 'RT-001', step: 'campus', book: 'campus', version: 1, page: 2, paragraph: 1,
    explanation: '午后交流侧重分享同学读到的材料。',
  }), {code: 'supplement_unchanged'});
  // Remote seats cannot use the onsite-only original page as a supplement.
  assert.throws(() => lesson.act('supplement', {
    returnId: 'RT-001', step: 'campus', book: 'campus', version: 1, page: 3, paragraph: 1,
    explanation: '保管席当面材料的补证。',
  }), {code: 'not_available'});
  assert.equal(lesson.read().revision, 15);
});

test('same-round supplement may use the original page segment or an allowed alternative', t => {
  const original = fixture(t, 'onsite');
  completeIssuedRoute(original.lesson);
  original.lesson.act('return', {step: 'campus', citation: 'campus/1/2/1', reason: '请换页段补强。'});
  // Onsite may cite the restricted third leaf; same page, new paragraph + note.
  const viaOriginal = original.lesson.act('supplement', {
    returnId: 'RT-001', step: 'campus', book: 'campus', version: 1, page: 2, paragraph: 2,
    explanation: '志愿者留条说明互助有固定的材料流转。',
  });
  assert.equal(viaOriginal.source, 'original');
  assert.equal(viaOriginal.citation, 'campus/1/2/2');
  original.lesson.act('complete', {step: 'campus'});
  const successor = original.lesson.act('reissue', {caption: '到馆复办后继册'});
  assert.equal(successor.portfolio, 'P-002');
  const state = original.lesson.read();
  assert.equal(state.successors[0].trace[0].adopted.source, 'original');
  assert.equal(state.successors[0].trace[0].adopted.quote, '志愿者留下可供讨论的小纸条。');
  assert.deepEqual(state.successors[0].sections[1].notes.map(note => note.citation),
    ['campus/1/1/2', 'docks/1/2/1', 'campus/1/2/2']);
  assert.equal(state.portfolio.sections[1].notes.length, 3);

  const alternative = fixture(t, 'remote');
  completeIssuedRoute(alternative.lesson);
  alternative.lesson.act('return', {step: 'campus', citation: 'campus/1/2/1', reason: '请用替代出处。'});
  const viaAlternative = alternative.lesson.act('supplement', {
    returnId: 'RT-001', step: 'campus', book: 'docks', version: 1, page: 2, paragraph: 2,
    explanation: '以讨论桌与归还规则作两馆对照的补证。',
  });
  assert.equal(viaAlternative.source, 'alternative');
  assert.equal(viaAlternative.citation, 'docks/1/2/2');
  alternative.lesson.act('complete', {step: 'campus'});
  alternative.lesson.act('reissue', {});
  const after = alternative.lesson.read();
  const booklet = after.successors[0];
  assert.equal(booklet.kind, 'successor');
  assert.equal(booklet.replaces, 'P-001');
  assert.equal(booklet.round, 'RW-001');
  assert.deepEqual(booklet.sections[1].notes.map(note => note.citation),
    ['campus/1/1/2', 'docks/1/2/1', 'docks/1/2/2']);
  // The original download stays the issuance snapshot; the successor traces everything.
  const originalText = downloadable(after.portfolio);
  const successorText = downloadable(booklet);
  assert.match(originalText, /同学在午后交流各自读过的材料。/u);
  assert.doesNotMatch(originalText, /学生讨论使用靠窗桌/u);
  assert.match(successorText, /复办后继册：本册替换原完成册 P-001/u);
  assert.match(successorText, /退回 RT-001 · 第二站 · 校园阅读互助 · 被退回引文 campus\/1\/2\/1/u);
  assert.match(successorText, /请用替代出处。/u);
  assert.match(successorText, /同学在午后交流各自读过的材料。/u);
  assert.match(successorText, /新采用出处（该站允许的替代来源）/u);
  assert.match(successorText, /学生讨论使用靠窗桌，结束后归还材料。/u);
  // The round cannot be signed twice; a later return opens a fresh round.
  assert.throws(() => alternative.lesson.act('reissue', {}), {code: 'no_rework'});
  const second = alternative.lesson.act('return', {step: 'alumni', citation: 'alumni/1/1/2', reason: '第三站也需复核。'});
  assert.equal(second.round, 'RW-002');
  assert.equal(alternative.lesson.read().rework.id, 'RW-002');
});

test('scope graph follows exact citation reuse into downstream stations and keeps independent ones', () => {
  const booklet = {
    id: 'P-001',
    sections: [
      {id: 'opening', notes: [{citation: 'docks/1/1/1', book: 'docks', version: 1, page: 1}]},
      {id: 'campus', notes: [
        {citation: 'campus/1/2/1', book: 'campus', version: 1, page: 2},
        {citation: 'docks/1/2/1', book: 'docks', version: 1, page: 2},
      ]},
      {id: 'alumni', notes: [
        {citation: 'docks/1/2/1', book: 'docks', version: 1, page: 2},
        {citation: 'alumni/1/1/2', book: 'alumni', version: 1, page: 1},
      ]},
    ],
  };
  const plan = planRework(booklet, 'campus', 'docks/1/2/1');
  assert.deepEqual(plan.affected.map(item => [item.step, item.role]),
    [['campus', 'owner'], ['alumni', 'downstream']]);
  assert.deepEqual(plan.retained, ['opening']);
  const alumniLink = plan.affected.find(item => item.step === 'alumni').links[0];
  assert.equal(alumniLink.kind, 'exact');
  // A same-page different-paragraph relation is visible but not a commitment dependency.
  const pageOnly = planRework(booklet, 'campus', 'campus/1/2/1');
  assert.deepEqual(pageOnly.affected.map(item => item.step), ['campus']);
  assert.equal(pageOnly.relations.some(row => row.step === 'alumni'), false);
});

test('the ordinary note editor can deliver the same-round supplement with traceability', t => {
  const {lesson} = fixture(t);
  completeIssuedRoute(lesson);
  lesson.act('return', {step: 'campus', citation: 'campus/1/2/1', reason: '通过编辑器补证。'});
  // A new paragraph on the already-registered original page via the legacy note action.
  const saved = lesson.act('note', {
    ...campus, page: 2, paragraph: 2, explanation: '志愿者留条说明互助材料的流转。',
  });
  assert.equal(saved.citation, 'campus/1/2/2');
  const state = lesson.read();
  const ret = state.rework.returns[0];
  assert.equal(ret.status, 'supplemented');
  assert.equal(ret.adopted.citation, 'campus/1/2/2');
  assert.equal(ret.adopted.source, 'original');
  assert.equal(state.progress.campus.notes['campus/1/2/1'], undefined);
  assert.ok(state.progress.campus.notes['campus/1/2/2']);
  lesson.act('complete', {step: 'campus'});
  const issued = lesson.act('reissue', {caption: '编辑器补证后继册'});
  assert.equal(issued.portfolio, 'P-002');
  const booklet = lesson.read().successors[0];
  assert.equal(booklet.trace[0].adopted.citation, 'campus/1/2/2');
  assert.match(downloadable(booklet), /新采用出处（原件页段）/u);
});

test('return receipts are idempotent with the same operation number and content', t => {
  const {store, lesson} = fixture(t);
  completeIssuedRoute(lesson);
  const payload = {step: 'campus', citation: 'campus/1/2/1', reason: '同一操作号重试。', revision: lesson.read().revision};
  const first = store.perform(lesson.id, 'return', 'return-key-0001', payload);
  assert.equal(first.replayed, false);
  const second = store.perform(lesson.id, 'return', 'return-key-0001', payload);
  assert.deepEqual(second, {...first, replayed: true});
  assert.equal(lesson.read().returnSeq, 1);
  assert.throws(() => store.perform(lesson.id, 'return', 'return-key-0001',
    {...payload, reason: '换了原因'}), {code: 'different_operation'});
});

test('HTTP rework endpoints expose the board, one return, booklets and frozen downloads', async t => {
  const {origin, seat} = await listening(t, 'unused');
  const desk = await seat('remote');
  for (const [step, sources] of [['opening', [opening]], ['campus', [campus, comparison]], ['alumni', [alumni]]]) {
    for (const ref of sources) {
      assert.equal((await desk.act('mark', ref)).status, 201);
      assert.equal((await desk.act('note', {...ref, paragraph: 1, explanation: '研学单 · ' + ref.book})).status, 201);
    }
    assert.equal((await desk.act('complete', {step})).status, 201);
  }
  const issued = await desk.act('issue', {caption: '接口复办测试册'});
  assert.equal(issued.status, 201);

  const returned = await desk.act('return', {
    step: 'campus', citation: 'campus/1/1/1', reason: '接口侧发现第二站引文支撑不足。',
  }, 'http-return-0001');
  assert.equal(returned.status, 201);
  assert.equal(returned.body.return, 'RT-001');

  const board = await desk.get('/api/rework').then(r => r.json());
  assert.equal(board.id, 'RW-001');
  assert.equal(board.status, 'active');
  assert.deepEqual(board.scope.affected.map(item => item.step), ['campus']);
  assert.deepEqual(board.scope.retained, ['opening', 'alumni']);
  assert.equal(board.returns[0].original.quote, '教学新楼的走廊挂着读者投稿。');
  assert.equal(board.ready, false);

  const trail = await desk.get('/api/trail').then(r => r.json());
  assert.equal(trail.issued, true);
  assert.equal(trail.successor, null);
  assert.equal(trail.rework.id, 'RW-001');
  const historyCampus = await desk.get('/api/history/campus').then(r => r.json());
  assert.equal(historyCampus.latest, trail.revision);
  assert.ok(historyCampus.notes.some(note => note.citation === 'campus/1/1/1'));

  const one = await desk.get('/api/rework/returns/RT-001').then(r => r.json());
  assert.equal(one.activity.id, 'campus');
  assert.equal(one.activity.sources.length, 2);
  assert.equal(one.original.citation, 'campus/1/1/1');
  const missing = await desk.get('/api/rework/returns/RT-999');
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).error, 'missing_return');

  const supplement = await desk.act('supplement', {
    returnId: 'RT-001', step: 'campus', book: 'campus', version: 1, page: 2, paragraph: 1,
    explanation: '改用同站第2页的互助场景补证。',
  }, 'http-supplement-0001');
  assert.equal(supplement.status, 201);
  assert.equal(supplement.body.source, 'alternative');
  assert.equal((await desk.act('complete', {step: 'campus'}, 'http-recomplete-0001')).status, 201);
  const reissued = await desk.act('reissue', {caption: '接口后继册'}, 'http-reissue-0001');
  assert.equal(reissued.status, 201);
  assert.equal(reissued.body.portfolio, 'P-002');

  const outline2 = await desk.get('/api/portfolio?booklet=P-002').then(r => r.json());
  assert.equal(outline2.kind, 'successor');
  assert.equal(outline2.replaces, 'P-001');
  assert.equal(outline2.trace[0].reason, '接口侧发现第二站引文支撑不足。');
  const campus2 = await desk.get('/api/portfolio/campus?booklet=P-002').then(r => r.json());
  assert.deepEqual(campus2.notes.map(note => note.citation), ['docks/1/2/1', 'campus/1/2/1']);

  const originalDownload = await desk.get('/api/portfolio.txt');
  assert.equal(originalDownload.headers.get('content-disposition'), 'attachment; filename="P-001.txt"');
  const originalText = await originalDownload.text();
  assert.match(originalText, /教学新楼的走廊挂着读者投稿。/u);
  assert.doesNotMatch(originalText, /同学在午后交流各自读过的材料。/u);
  const successorDownload = await desk.get('/api/booklet/P-002.txt');
  assert.equal(successorDownload.headers.get('content-disposition'), 'attachment; filename="P-002.txt"');
  const successorText = await successorDownload.text();
  assert.match(successorText, /接口侧发现第二站引文支撑不足。/u);
  assert.match(successorText, /同学在午后交流各自读过的材料。/u);

  // A different seat has its own empty rework state and cannot read this booklet.
  const other = await seat('remote');
  assert.equal((await other.get('/api/rework')).status, 404);
  assert.equal((await other.get('/api/booklet/P-002.txt')).status, 404);
  const anonymous = await fetch(origin + '/api/rework');
  assert.equal(anonymous.status, 401);
  assert.equal((await anonymous.json()).error, 'not_enrolled');
});

test('the split rework entry chunk stays under the 12,000 byte transfer budget', async t => {
  const target = await directory(t);
  const manifest = await pack(target);
  const entry = manifest.split.find(chunk => chunk.modules.includes('viewer/rework.js'));
  assert.ok(entry, 'split build must emit a rework chunk');
  // Raw file plus HTTP response headers is what the browser monitor counts
  // as encoded network bytes; keep a comfortable margin under 12,000.
  assert.ok(entry.bytes + 512 <= 12000, 'rework chunk is ' + entry.bytes + ' bytes');
  assert.ok(manifest.single[0].modules.includes('viewer/rework.js'));
});
