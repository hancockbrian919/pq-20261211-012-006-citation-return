import assert from 'node:assert/strict';

const tag = (page, field, value) => page.locator('[data-' + field + (value ? '="' + value + '"' : '') + ']');

async function tap(page, field, value) {
  await tag(page, field, value).click();
}

async function read(page, key) {
  await tap(page, 'page', key);
  await page.waitForFunction(() => document.querySelector('[data-leaf] img')?.naturalWidth === 176);
}

async function clickReceipt(page, control, action, status = 201) {
  const response = page.waitForResponse(item => item.url().endsWith('/api/act/' + action));
  await control.click();
  const reply = await response;
  assert.equal(reply.status(), status, await reply.text());
  const result = await reply.json();
  await page.waitForFunction(() => document.getElementById('announcement').textContent.includes('办理完成。')
    || document.getElementById('announcement').textContent.includes('已确认原办理结果。'));
  return result;
}

async function evidence(page, key, paragraph, explanation) {
  await read(page, key);
  await clickReceipt(page, tag(page, 'mark'), 'mark');
  await tap(page, 'compose');
  await page.locator('select[name="paragraph"]').selectOption(String(paragraph));
  await page.locator('textarea').fill(explanation);
  await clickReceipt(page, page.getByRole('button', {name: '保存笔记'}), 'note');
}

async function markWithLostReply(page) {
  let original;
  const lose = async route => {
    const response = await route.fetch();
    original = await response.json();
    assert.equal(response.status(), 201);
    await route.abort('failed');
  };
  await page.route('**/api/act/mark', lose, {times: 1});
  await tap(page, 'mark');
  const retry = page.getByRole('button', {name: '重新确认'});
  await retry.waitFor({state: 'visible'});
  const recovered = await clickReceipt(page, retry, 'mark', 200);
  assert.deepEqual(recovered, {...original, replayed: true});
  return recovered.revision;
}

async function finishStation(page, id) {
  await clickReceipt(page, tag(page, 'complete'), 'complete');
  await page.waitForFunction(step =>
    document.querySelector('[data-progress="' + step + '"]')?.textContent === '已完成', id);
}

function normalizePacket(outline, sections) {
  return {
    caption: outline.caption, seat: outline.mode, revision: outline.from,
    stations: sections.map(unit => ({
      id: unit.id, sources: unit.sources,
      notes: unit.notes.map(({accession, page, version, paragraph, quote, explanation}) =>
        ({accession, page, version, paragraph, quote, explanation})),
    })),
  };
}

async function reworkChapter(page, monitor, origin, originalArtifact) {
  const result = {};
  const reason = '该引文只记录午后交流场景，不足以支撑“侧重分享材料”的笔记判断，请按退回项补交可核对的补证。';

  // Teacher: open the frozen original booklet's station two section and
  // return the exact citation whose support is insufficient.
  monitor.stage('teacher-return');
  await tap(page, 'section', 'campus');
  await tag(page, 'return-citation', 'campus/1/2/1').waitFor({state: 'visible'});
  await tap(page, 'return-citation', 'campus/1/2/1');
  await tag(page, 'return-reason').fill(reason);
  const returned = await clickReceipt(page, tag(page, 'return-confirm'), 'return');
  const returnId = returned.return;
  assert.equal(returnId, 'RT-001');
  result.returnId = returnId;
  result.reason = reason;

  // The packet view re-renders after the action; reopen the section to reach
  // the one-tap entry from the original booklet to this return's supplement.
  await tap(page, 'section', 'campus');
  const entry = tag(page, 'rework-entry', returnId);
  await entry.waitFor({state: 'visible'});

  // Mobile split path under throttling: the tap loads only the rework entry
  // chunk and the board; the frozen citation-at-return is readable immediately.
  monitor.stage('rework-entry');
  await entry.click();
  await tag(page, 'rework-view').waitFor({state: 'visible'});
  const quote = page.locator('[data-return-card="' + returnId + '"] [data-return-quote]');
  await quote.waitFor();
  assert.equal(await quote.textContent(), '同学在午后交流各自读过的材料。');
  await tag(page, 'supp-page', 'docks/1/2').waitFor({state: 'visible'});
  result.entryQuote = '同学在午后交流各自读过的材料。';

  // Student: supplement with an allowed alternative source of station two
  // (the docks reading-room page two, second paragraph).
  monitor.stage('supplement');
  await tag(page, 'supp-page', 'docks/1/2').click();
  await page.waitForResponse(item =>
    item.url().includes('/api/leaf/docks/1/2') && !item.url().endsWith('.png'));
  await page.locator('[data-supp-paragraph]').selectOption('2');
  await page.locator('[data-supp-explanation]').fill(
    '用公共阅览室第2页第2段的讨论与归还规则，补全两馆对照的第二份出处。');
  const supplement = await clickReceipt(page, tag(page, 'supplement-submit'), 'supplement');
  assert.equal(supplement.citation, 'docks/1/2/2');
  assert.equal(supplement.source, 'alternative');
  result.adopted = {citation: supplement.citation, source: supplement.source};
  await tag(page, 'return-status', 'supplemented').waitFor({state: 'visible'});

  // The affected station commitment must be re-confirmed; the old conclusion
  // cannot be kept because the returned citation was superseded.
  monitor.stage('reconfirm');
  await tag(page, 'reconfirm', 'campus').click();
  await tag(page, 'complete').waitFor({state: 'visible'});
  assert.equal(await tag(page, 'complete').isDisabled(), false);
  await clickReceipt(page, tag(page, 'complete'), 'complete');
  await page.waitForFunction(step =>
    document.querySelector('[data-progress="' + step + '"]')?.textContent === '已完成', 'campus');

  // Back on the rework board, every gate is green and the successor issues.
  monitor.stage('reissue');
  await tap(page, 'rework');
  await tag(page, 'rework-view').waitFor({state: 'visible'});
  const reissue = tag(page, 'reissue');
  await reissue.waitFor({state: 'visible'});
  assert.equal(await reissue.isDisabled(), false);
  await tag(page, 'reissue-caption').fill('走读港城研学记录 · 复办后继册');
  const issued = await clickReceipt(page, reissue, 'reissue');
  assert.equal(issued.portfolio, 'P-002');
  await tag(page, 'view-successor', 'P-002').waitFor({state: 'visible'});

  // The successor view carries the traceability chain in the browser too.
  await tag(page, 'view-successor', 'P-002').click();
  const traceCard = tag(page, 'trace-return', returnId);
  await traceCard.waitFor({state: 'visible'});
  const traceText = await traceCard.textContent();
  assert.ok(traceText.includes('同学在午后交流各自读过的材料。'));
  assert.ok(traceText.includes('学生讨论使用靠窗桌，结束后归还材料。'));
  result.uiTraceVisible = true;

  // Independent API cross-check of scope, successor and frozen downloads.
  const board = await page.request.get(origin + '/api/rework').then(response => response.json());
  assert.equal(board.id, 'RW-001');
  assert.equal(board.status, 'issued');
  assert.equal(board.successor, 'P-002');
  result.scope = {
    affected: board.stations.filter(station => station.affected).map(station => station.id),
    retained: board.scope.retained,
  };
  assert.deepEqual(result.scope.affected, ['campus']);
  assert.deepEqual(result.scope.retained, ['opening', 'alumni']);
  const returnedItem = board.returns[0];
  assert.equal(returnedItem.original.citation, 'campus/1/2/1');
  assert.equal(returnedItem.adopted.citation, 'docks/1/2/2');
  assert.equal(returnedItem.adopted.source, 'alternative');
  result.originalQuote = returnedItem.original.quote;
  result.adoptedQuote = returnedItem.adopted.quote;

  const outline2 = await page.request.get(origin + '/api/portfolio?booklet=P-002').then(response => response.json());
  assert.equal(outline2.kind, 'successor');
  assert.equal(outline2.id, 'P-002');
  assert.equal(outline2.replaces, 'P-001');
  const campus2 = await page.request.get(origin + '/api/portfolio/campus?booklet=P-002')
    .then(response => response.json());
  result.successor = {
    id: outline2.id, replaces: outline2.replaces,
    campusCitations: campus2.notes.map(note => note.citation),
    trace: outline2.trace.map(item => ({
      id: item.id, citation: item.citation,
      adopted: item.adopted?.citation ?? null, source: item.adopted?.source ?? null,
    })),
  };
  assert.deepEqual(result.successor.campusCitations,
    ['campus/1/1/2', 'docks/1/2/1', 'docks/1/2/2']);

  const originalResponse = await page.request.get(origin + '/api/portfolio.txt');
  assert.equal(originalResponse.headers()['content-disposition'], 'attachment; filename="P-001.txt"');
  const originalText = await originalResponse.text();
  // The artifact downloaded before the return must be byte-identical to the
  // original booklet served after the whole rework round.
  assert.equal(originalText, originalArtifact);
  assert.ok(originalText.includes('同学在午后交流各自读过的材料。'));
  assert.ok(!originalText.includes('学生讨论使用靠窗桌'));
  const successorResponse = await page.request.get(origin + '/api/booklet/P-002.txt');
  assert.equal(successorResponse.status(), 200);
  assert.equal(successorResponse.headers()['content-disposition'], 'attachment; filename="P-002.txt"');
  const successorText = await successorResponse.text();
  assert.ok(successorText.includes(reason));
  assert.ok(successorText.includes('同学在午后交流各自读过的材料。'));
  assert.ok(successorText.includes('学生讨论使用靠窗桌，结束后归还材料。'));
  result.downloads = {
    originalFilename: 'P-001.txt', successorFilename: 'P-002.txt',
    originalFrozen: true, successorTraceable: true,
  };
  return result;
}

export async function trailScenario(page, monitor, origin) {
  const results = {};
  await page.goto(origin, {waitUntil: 'load'});
  await tag(page, 'seat', 'remote').waitFor({state: 'visible'});
  const initial = await monitor.capture();
  monitor.stage('enrolment');
  await tap(page, 'seat', 'remote');
  await tag(page, 'step', 'opening').waitFor({state: 'visible'});
  assert.equal(await tag(page, 'step', 'campus').isDisabled(), true);
  const premature = await page.evaluate(async () => (await fetch('/api/step/campus')).json());
  assert.equal(premature.error, 'needs_prerequisite');
  results.prerequisite = premature.error;

  monitor.stage('reading');
  await tap(page, 'step', 'opening');
  await read(page, 'docks/1/1');
  monitor.stage('first-note');
  results.recoveredRevision = await markWithLostReply(page);
  await tap(page, 'compose');
  await page.locator('textarea').fill('旧桌先用于门厅的临时服务。');
  await clickReceipt(page, page.getByRole('button', {name: '保存笔记'}), 'note');
  await finishStation(page, 'opening');

  monitor.stage('history');
  await tap(page, 'history');
  await tag(page, 'history-revision', '3').waitFor();
  await page.getByRole('button', {name: '前一版'}).click();
  await tag(page, 'history-revision', '2').waitFor();
  await tap(page, 'history-step', 'opening');
  await page.getByText('旧桌先用于门厅的临时服务。').waitFor();
  results.history = {revision: 2, stillCited: true};

  monitor.stage('comparison');
  await tap(page, 'step', 'campus');
  await tag(page, 'page', 'campus/1/3').waitFor();
  assert.equal(await tag(page, 'page', 'campus/1/3').isDisabled(), true);
  const forbidden = await page.evaluate(async () => (await fetch('/api/leaf/campus/1/3')).status);
  assert.equal(forbidden, 403);
  results.remoteRestricted = forbidden;
  await evidence(page, 'campus/1/2', 1, '午后交流侧重分享同学读到的材料。');
  assert.equal(await tag(page, 'complete').isDisabled(), true);
  await evidence(page, 'campus/1/1', 2, '校园投稿有独立的登记次序。');
  assert.equal(await tag(page, 'complete').isDisabled(), true);
  results.singleVolumeInsufficient = true;
  await evidence(page, 'docks/1/2', 1, '公共阅览室用晚间时段补充服务。');
  await finishStation(page, 'campus');

  monitor.stage('alumni');
  await tap(page, 'step', 'alumni');
  await evidence(page, 'alumni/1/1', 2, '整理时保留尚未完成的推论。');
  await finishStation(page, 'alumni');

  monitor.stage('portfolio');
  await tap(page, 'packet');
  await page.locator('input[name="caption"]').fill('走读港城研学记录');
  await clickReceipt(page, page.getByRole('button', {name: '签发完成册'}), 'issue');
  await tag(page, 'caption').waitFor();
  const outline = await page.request.get(origin + '/api/portfolio').then(response => response.json());
  const sections = [];
  for (const {id} of outline.stations) {
    const received = page.waitForResponse(item => item.url().endsWith('/api/portfolio/' + id));
    await tap(page, 'section', id);
    const reply = await received;
    sections.push(await reply.json());
    await page.getByRole('blockquote').last().waitFor();
  }
  const downloading = page.waitForEvent('download');
  await page.getByRole('link', {name: '下载完成册'}).click();
  const download = await downloading;
  const stream = await download.createReadStream();
  const parts = [];
  for await (const part of stream) parts.push(part);
  const artifact = Buffer.concat(parts).toString();
  assert.equal(download.suggestedFilename(), 'P-001.txt');
  assert.match(artifact, /TC-018 · 第1版 第1页 第1段/u);
  assert.match(artifact, /在整理旧稿时保留未完成的推论/u);
  results.download = {name: download.suggestedFilename(), notes: sections.flatMap(unit => unit.notes).length};
  results.packet = normalizePacket(outline, sections);
  results.rework = await reworkChapter(page, monitor, origin, artifact);
  const final = await monitor.capture();
  return {results, initial, final};
}
