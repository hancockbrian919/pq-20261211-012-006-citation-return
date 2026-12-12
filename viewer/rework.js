import {button, element, citation} from './dom.js';
import {leafPath, query} from './client.js';

const SOURCE_LABEL = {original: '原件页段', alternative: '该站允许的替代来源'};

function chip(label, kind) {
  return element('span', {class: 'chip ' + kind, 'data-return-chip': true}, label);
}

export async function rework(host, ctx) {
  const {signal, submit, guard, openStep, openPacket} = ctx;
  let deepReturn = ctx.initialReturn ?? null;
  let current = null;
  let selection = null;

  const root = element('div', {class: 'packet rework', 'data-rework-view': true, 'aria-live': 'polite'});
  const board = element('div', {class: 'rework-board'});
  root.append(element('h2', {}, '退回复办'),
    element('p', {}, '原完成册保持签发内容；按退回项补交补证，受影响承诺重新认定后签发后继册。'), board);
  host.replaceChildren(root);

  async function load() {
    const data = await query('rework', {signal});
    if (signal.aborted) return;
    current = data;
    render();
  }

  function render() {
    board.replaceChildren();
    if (!current) {
      board.append(element('p', {}, '当前没有退回复办项。'));
      return;
    }
    const obligations = element('section', {class: 'rework-group'});
    obligations.append(element('h3', {}, '须补交的原引文 · ' + current.returns.length + ' 项'));
    for (const ret of current.returns) obligations.append(returnCard(ret));
    board.append(obligations);

    const affected = current.stations.filter(station => station.affected);
    const dependencies = element('section', {class: 'rework-group'});
    dependencies.append(element('h3', {}, '等待重新认定的依赖项 · ' + affected.length + ' 站'));
    if (!affected.length) dependencies.append(element('p', {}, '没有依据被退回证据的后续活动。'));
    for (const station of affected) dependencies.append(stationRow(station));
    board.append(dependencies);

    const kept = current.stations.filter(station => !station.affected);
    const retained = element('section', {class: 'rework-group'});
    retained.append(element('h3', {}, '可以保留的已办成果 · ' + kept.length + ' 站'));
    retained.append(element('ul', {class: 'rework-kept'},
      ...kept.map(station => element('li', {}, station.title + '：' + station.entries +
        ' 条引文、' + station.sources.length + ' 种馆藏，成果保留。'))));
    board.append(retained);
    board.append(issuePanel());

    if (deepReturn) {
      const id = deepReturn;
      deepReturn = null;
      void guard(() => openForm(id));
    }
  }

  function returnCard(ret) {
    const card = element('article', {
      class: 'rework-card', 'data-return-card': ret.id, 'data-return-status': ret.status,
    });
    card.append(
      element('p', {class: 'citation'}, ret.id + ' · ' + ret.stepTitle + ' · ' + citation(ret.original)),
      element('blockquote', {'data-return-quote': true}, ret.original.quote),
      element('p', {class: 'rework-reason'}, '退回原因：' + ret.reason),
      chip(ret.status === 'supplemented' ? '已补交补证' : '待补交补证', ret.status === 'supplemented' ? 'ok' : 'open'));
    if (ret.adopted) {
      card.append(element('div', {class: 'rework-adopted'},
        element('p', {class: 'citation'}, '新采用 · ' + (SOURCE_LABEL[ret.adopted.source] ?? '补证出处') +
          ' · ' + citation(ret.adopted)),
        element('blockquote', {}, ret.adopted.quote),
        element('p', {}, '补证笔记 · ' + ret.adopted.explanation)));
    }
    card.append(element('div', {class: 'actions'},
      button(ret.adopted ? '修改补证' : '补交补证', () => void guard(() => openForm(ret.id)),
        {class: 'secondary', 'data-supplement-open': ret.id})));
    card.append(element('div', {class: 'supplement-form-host', 'data-supplement-form-host': ret.id}));
    return card;
  }

  function stationRow(station) {
    const row = element('div', {class: 'rework-station', 'data-rework-station': station.id});
    row.append(element('p', {}, station.title + ' · ' +
      (station.reconfirmed ? '已按本轮证据重新认定' : '等待重新认定')));
    if (station.reconfirmed) {
      row.append(element('p', {class: 'citation'}, '完成承诺已重新确认，' + station.sources.length + ' 种馆藏证据在案。'));
    } else {
      row.append(element('div', {class: 'actions'},
        button('进入本站重新认定', () => openStep(station.id), {class: 'secondary', 'data-reconfirm': station.id})));
    }
    return row;
  }

  function issuePanel() {
    const panel = element('section', {class: 'rework-issue', 'data-reissue-panel': true});
    if (current.status === 'issued') {
      panel.append(element('h3', {}, '后继册已签发 · ' + current.successor),
        element('p', {}, '后继册追溯原册、退回原因与新采用出处；原册下载内容不变。'),
        element('div', {class: 'actions'},
          button('查看后继册', () => openPacket?.(current.successor),
            {class: 'secondary', 'data-view-successor': current.successor})));
      return panel;
    }
    const caption = element('input', {
      name: 'reissue-caption', maxlength: '72', placeholder: '后继册标题（可留空）',
      'data-reissue-caption': true,
    });
    const go = button('签发后继册', async () => {
      if (await submit('reissue', {caption: caption.value})) await load();
    }, {'data-reissue': true, disabled: !current.ready});
    panel.append(element('h3', {}, '重新签发前核对'),
      element('p', {}, current.ready
        ? '退回项均已补证，受影响承诺均已重新认定，可以检查出处资格后签发。'
        : '还有退回项未补证，或受影响站点尚未重新认定；不能保留旧结论跳过。'),
      element('label', {}, '后继册标题', caption),
      element('div', {class: 'actions'}, go));
    return panel;
  }

  async function openForm(returnId) {
    const ret = current?.returns.find(item => item.id === returnId);
    const host = board.querySelector('[data-supplement-form-host="' + returnId + '"]');
    if (!ret || !host) return;
    host.replaceChildren(element('p', {}, '正在打开补证入口…'));
    const stepData = await query('step/' + ret.step, {signal});
    if (signal.aborted) return;
    const pages = stepData.volumes.flatMap(volume =>
      volume.leaves.map(leaf => ({book: volume.id, version: volume.version, leaf})));
    selection = null;

    const paragraph = element('select', {'data-supp-paragraph': true, disabled: true},
      element('option', {value: ''}, '先选择原页'));
    const quote = element('blockquote', {'data-supp-quote': true}, '选择原页后显示该段原文。');
    paragraph.addEventListener('change', () => {
      if (selection && paragraph.value) quote.textContent = selection.paragraphs[Number(paragraph.value) - 1];
    });
    const explanation = element('textarea', {
      name: 'supplement-explanation', maxlength: '180', rows: 3, required: true,
      placeholder: '写明这条补证怎样支撑该站结论…', 'data-supp-explanation': true,
    });
    explanation.value = ret.adopted?.explanation ?? '';

    async function choosePage(ref) {
      const data = await query(leafPath(ref), {signal});
      if (signal.aborted) return;
      selection = {ref, paragraphs: data.paragraphs};
      paragraph.replaceChildren(...data.paragraphs.map((_, index) =>
        element('option', {value: String(index + 1)}, '第 ' + (index + 1) + ' 段')));
      paragraph.disabled = false;
      const preferred = ret.adopted && ret.adopted.book === ref.book &&
        ret.adopted.version === ref.version && ret.adopted.page === ref.page
        ? ret.adopted.paragraph : ret.original.paragraph;
      paragraph.value = String(Math.min(preferred, data.paragraphs.length));
      quote.textContent = data.paragraphs[Number(paragraph.value) - 1];
    }

    const pageButtons = element('div', {class: 'actions supp-pages'},
      ...pages.map(({book, version, leaf}) => {
        const ref = {book, version, page: leaf.number};
        return button(leaf.number + ' · ' + leaf.title + (leaf.available ? '' : '（仅到馆）'),
          () => void guard(() => choosePage(ref)),
          {class: 'secondary', disabled: !leaf.available,
            'data-supp-page': book + '/' + version + '/' + leaf.number});
      }));

    const form = element('form', {class: 'editor supplement-form', 'data-supplement-form': returnId},
      element('h3', {}, '为 ' + ret.id + ' 补交补证'),
      element('p', {class: 'citation'}, '可重选原件页段，或选择本站允许的替代来源。'),
      pageButtons,
      element('label', {}, '原文段落', paragraph), quote,
      element('label', {}, '补证笔记', explanation),
      element('div', {class: 'actions'},
        element('button', {type: 'submit', 'data-supplement-submit': true}, '提交补证'),
        button('收起', () => host.replaceChildren(), {class: 'secondary'})));
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (!selection || !paragraph.value) return;
      const payload = {
        returnId: ret.id, step: ret.step, book: selection.ref.book,
        version: selection.ref.version, page: selection.ref.page,
        paragraph: Number(paragraph.value), explanation: explanation.value,
      };
      if (await submit('supplement', payload)) await load();
    });
    host.replaceChildren(form);
    explanation.focus();
  }

  await load();
}
