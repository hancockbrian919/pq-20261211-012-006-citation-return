import {button, citation, element, renderedNotes} from './dom.js';
import {query} from './client.js';

const SOURCE_LABEL = {original: '原件页段', alternative: '该站允许的替代来源'};

function application(host, actions) {
  const caption = element('input', {name: 'caption', maxlength: 72, required: true});
  const submit = element('button', {type: 'submit'}, '签发完成册');
  const form = element('form', {class: 'packet'},
    element('h2', {}, '生成完成册'),
    element('p', {}, '完成册保留签发时各站的馆藏引文和笔记。签发后老师可对具体引文发起退回。'),
    element('label', {}, '完成册标题', caption),
    element('div', {class: 'actions'}, submit));
  form.addEventListener('submit', async event => {
    event.preventDefault();
    submit.disabled = true;
    try {
      await actions.submit('issue', {caption: caption.value});
    } finally {
      submit.disabled = false;
    }
  });
  host.replaceChildren(form);
  caption.focus();
}

function tracePanel(data) {
  const panel = element('section', {class: 'trace', 'data-trace': true});
  panel.append(element('h3', {}, '复办追溯 · 原册 ' + data.replaces + ' → 后继册 ' + data.id));
  for (const item of data.trace ?? []) {
    const card = element('article', {class: 'trace-card', 'data-trace-return': item.id},
      element('p', {class: 'citation'}, item.id + ' · ' + item.stepTitle + ' · 被退回引文 ' + item.citation),
      element('p', {}, '退回原因：' + item.reason),
      element('p', {class: 'citation'}, '当时引文 · ' + citation(item.original)),
      element('blockquote', {}, item.original.quote));
    if (item.adopted) {
      card.append(element('div', {class: 'rework-adopted'},
        element('p', {class: 'citation'}, '新采用出处（' +
          (SOURCE_LABEL[item.adopted.source] ?? '补证出处') + '）· ' + citation(item.adopted)),
        element('blockquote', {}, item.adopted.quote),
        element('p', {}, '补证笔记 · ' + item.adopted.explanation)));
    }
    panel.append(card);
  }
  return panel;
}

function returnForm(host, actions, stationId, note, trigger) {
  const reason = element('textarea', {
    name: 'return-reason', maxlength: 200, rows: 2, required: true,
    placeholder: '写明这条引文为何支撑不足…', 'data-return-reason': true,
  });
  const confirm = button('确认退回', async () => {
    if (reason.value.trim().length < 2) {
      reason.focus();
      return;
    }
    await actions.submit('return', {step: stationId, citation: note.citation, reason: reason.value});
  }, {'data-return-confirm': true});
  const cancel = button('取消', () => host.replaceChildren(trigger), {class: 'secondary'});
  const form = element('div', {class: 'return-form'}, reason,
    element('div', {class: 'actions'}, confirm, cancel));
  queueMicrotask(() => reason.focus());
  return form;
}

function noteActions(actions, state, stationId, note) {
  const wrap = element('div', {class: 'actions rework-note-actions'});
  const existing = state.rework?.returns?.find(item =>
    item.step === stationId && item.citation === note.citation);
  if (existing) {
    wrap.append(button('退回项 ' + existing.id + ' · 去补证',
      () => actions.openRework(existing.id),
      {class: 'secondary', 'data-rework-entry': existing.id}));
    return wrap;
  }
  const trigger = button('教师退回此引文', () => {
    wrap.replaceChildren(returnForm(wrap, actions, stationId, note, trigger));
  }, {class: 'secondary', 'data-return-citation': note.citation});
  wrap.append(trigger);
  return wrap;
}

async function outline(host, state, actions, bookletId) {
  const suffix = bookletId ? '?booklet=' + encodeURIComponent(bookletId) : '';
  const data = await query('portfolio' + suffix, {signal: actions.signal});
  if (actions.signal.aborted) return;
  const selected = element('div', {'aria-live': 'polite', 'data-section-detail': true});
  const view = element('div', {class: 'packet'},
    element('h2', {'data-caption': true}, data.caption),
    element('p', {}, data.mode + ' · 工作版 ' + data.from +
      (data.kind === 'successor' ? ' · 复办后继册' : ' · 原完成册（签发内容冻结）')));
  if (data.kind === 'successor') view.append(tracePanel(data));
  if (state.successor) {
    view.append(element('div', {class: 'actions booklet-switch'},
      button('原册 P-001', () => actions.openPacket('P-001'),
        {class: 'secondary', 'data-booklet': 'P-001', 'aria-pressed': String(data.id === 'P-001')}),
      button('后继册 ' + state.successor, () => actions.openPacket(state.successor),
        {class: 'secondary', 'data-booklet': state.successor,
          'aria-pressed': String(data.id === state.successor)})));
  }
  let serial = 0;
  async function showStation(station) {
    const request = ++serial;
    selected.textContent = '正在读取本节…';
    try {
      const unit = await query('portfolio/' + station + suffix, {signal: actions.signal});
      if (serial !== request || actions.signal.aborted) return;
      const actionsFor = data.kind === 'successor'
        ? null : note => noteActions(actions, state, station, note);
      selected.replaceChildren(element('h3', {}, unit.title), renderedNotes(unit.notes, actionsFor));
    } catch (error) {
      if (serial === request && !actions.signal.aborted) selected.textContent = error.message;
    }
  }
  view.append(element('div', {class: 'actions'}, ...data.stations.map(station =>
    button(station.title, () => showStation(station.id),
      {class: 'secondary', 'data-section': station.id}))), selected,
    element('div', {class: 'actions'}, element('a', {
      class: 'download',
      href: data.kind === 'successor' ? '/api/booklet/' + data.id + '.txt' : '/api/portfolio.txt',
    }, data.kind === 'successor' ? '下载后继册' : '下载完成册')));
  host.replaceChildren(view);
}

export async function portfolio(host, state, actions) {
  if (state.issued) await outline(host, state, actions, actions.initialBooklet ?? null);
  else application(host, actions);
}
