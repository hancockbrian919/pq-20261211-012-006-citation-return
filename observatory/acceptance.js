import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {chromium} from 'playwright-core';
import {sessions} from '../local/sessions.js';
import {server} from '../local/server.js';
import {instrument, layoutScore, stageTotals, waterfall} from './monitor.js';
import {trailScenario} from './scenario.js';

const viewport = {width: 390, height: 820};
const conditions = {
  cpu: 3,
  network: {latency: 65, downloadThroughput: 220_000, uploadThroughput: 95_000},
};

async function run(browser, variant) {
  const store = sessions(':memory:');
  const running = server(store, resolve('dist', variant));
  running.listen(0, '127.0.0.1');
  await once(running, 'listening');
  const origin = 'http://127.0.0.1:' + running.address().port;
  const context = await browser.newContext({viewport, isMobile: true, hasTouch: true, acceptDownloads: true});
  try {
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const monitor = await instrument(context, page, origin, conditions);
    const scenario = await trailScenario(page, monitor, origin);
    assert.deepEqual(errors, []);
    assert.equal(scenario.final.client.width, viewport.width);
    assert.equal(scenario.final.client.scrollWidth, viewport.width);
    return scenario;
  } finally {
    await context.close();
    await new Promise((resolve, reject) => running.close(error => error ? reject(error) : resolve()));
    store.close();
  }
}

function verifyStages(scenario, variant, manifest) {
  const {initial, final} = scenario;
  const chunks = manifest[variant].filter(entry => entry.path !== 'main.js');
  const requests = initial.requests;
  const seen = path => requests.some(request => request.path === path);
  assert.ok(seen('/main.js'));
  assert.ok(seen('/api/trail'));
  assert.ok(requests.every(request => !['transcript', 'facsimile', 'portfolio'].includes(request.type)));
  assert.ok(chunks.every(chunk => !seen('/' + chunk.path)));
  assert.ok(final.requests.some(row => row.stage === 'reading' && row.type === 'transcript' && row.status === 200));
  assert.ok(final.requests.some(row => row.stage === 'reading' && row.type === 'facsimile' && row.status === 200));
  for (const [prefix, stage] of [['reader', 'reading'], ['editor', 'first-note'], ['packet-view', 'portfolio'], ['history', 'history']]) {
    if (variant === 'single') continue;
    const chain = chunks.find(chunk => chunk.modules.includes('viewer/' + prefix + '.js'));
    assert.ok(chain, prefix + ' 应有独立入口');
    assert.ok(final.requests.find(row => row.path === '/' + chain.path && row.stage === stage), stage);
  }
  return {
    initial: stageTotals(initial.requests).initial,
    stages: stageTotals(final.requests),
    timings: {start: initial.times, completed: final.times, paints: initial.client.paints},
    layout: {width: final.client.width, score: layoutScore(final.client.shifts)},
    outcomes: scenario.results,
    requests: waterfall(final.requests),
  };
}

function verifyRework(scenario, variant, manifest) {
  const rework = scenario.results.rework;
  assert.ok(rework, '复办章节应产出核对结果');
  assert.deepEqual(rework.scope.affected, ['campus']);
  assert.deepEqual(rework.scope.retained, ['opening', 'alumni']);
  assert.deepEqual(rework.adopted, {citation: 'docks/1/2/2', source: 'alternative'});
  assert.deepEqual(rework.successor.campusCitations,
    ['campus/1/1/2', 'docks/1/2/1', 'docks/1/2/2']);
  assert.equal(rework.downloads.originalFrozen, true);
  assert.equal(rework.downloads.successorTraceable, true);
  const entryChunk = manifest[variant].find(chunk => chunk.modules.includes('viewer/rework.js'));
  if (variant === 'single') {
    assert.ok(manifest.single[0].modules.includes('viewer/rework.js'));
    return {variant, delivery: 'inlined', chunk: null, wireBytes: 0, budgetBytes: 12000};
  }
  assert.ok(entryChunk, '拆包构建应有 rework 独立入口');
  const row = scenario.final.requests.find(request => request.path === '/' + entryChunk.path);
  assert.ok(row, '移动拆包应实际加载 rework 分块');
  assert.equal(row.stage, 'rework-entry');
  const entryJs = scenario.final.requests.filter(request =>
    request.stage === 'rework-entry' && request.type === 'javascript');
  const entryJsBytes = entryJs.reduce((sum, request) => sum + request.wireBytes, 0);
  assert.ok(entryJsBytes <= 12000,
    '复办入口新增 JavaScript 实际传输 ' + entryJsBytes + ' 字节，超过 12000');
  const entryLeafMedia = scenario.final.requests.some(request =>
    request.stage === 'rework-entry' &&
    (request.type === 'transcript' || request.type === 'facsimile'));
  assert.equal(entryLeafMedia, false, '复办入口阶段不应传输引文正文或影印');
  return {
    variant, delivery: 'chunk', chunk: entryChunk.path,
    chunkBytes: entryChunk.bytes, chunkWireBytes: row.wireBytes,
    entryJsBytes, budgetBytes: 12000, withinBudget: entryJsBytes <= 12000,
  };
}

const manifest = JSON.parse(await readFile('dist/manifest.json', 'utf8'));
const browser = await chromium.launch({args: ['--no-sandbox', '--disable-dev-shm-usage']});
try {
  const singleScenario = await run(browser, 'single');
  const single = verifyStages(singleScenario, 'single', manifest);
  const singleRework = verifyRework(singleScenario, 'single', manifest);
  const splitScenario = await run(browser, 'split');
  const split = verifyStages(splitScenario, 'split', manifest);
  const splitRework = verifyRework(splitScenario, 'split', manifest);
  assert.deepEqual(split.outcomes, single.outcomes);
  assert.ok(split.initial.categories.javascript.bytes < single.initial.categories.javascript.bytes * .7);
  assert.ok(split.layout.score <= .1 && single.layout.score <= .1);
  const report = {browser: browser.version(), viewport, conditions, single, split, rework: {single: singleRework, split: splitRework}};
  if (process.env.TRAIL_REPORT_DIR) {
    const output = resolve(process.env.TRAIL_REPORT_DIR);
    await mkdir(output, {recursive: true});
    await writeFile(resolve(output, 'comparison.json'), JSON.stringify(report, null, 2) + '\n');
  }
  const {requests: singleRequests, ...singleSummary} = single;
  const {requests: splitRequests, ...splitSummary} = split;
  console.log(JSON.stringify({
    ...report, single: singleSummary, split: splitSummary,
    observedRequests: {single: singleRequests.length, split: splitRequests.length},
  }, null, 2));
} finally {
  await browser.close();
}
