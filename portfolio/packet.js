import {activeStop} from '../trail/progress.js';
import {order, modes, stops} from '../trail/course.js';
import {requireThat, text} from '../trail/requirements.js';

export function build(state, input, at) {
  requireThat(!activeStop(state), 'course_incomplete', '请完成全部研学点再生成完成册', 409);
  requireThat(!state.portfolio, 'already_issued', '本次路线已有完成册', 409);
  const caption = text(input.caption, '完成册标题', 72);
  const sections = order.map(id => {
    const data = state.progress[id];
    return {id, title: stops[id].title, finishedAt: data.done.at, sources: data.done.sources,
      notes: Object.values(data.notes)};
  });
  state.portfolio = structuredClone({
    id: 'P-001', caption, mode: modes[state.mode], at, from: state.revision, sections,
  });
  return {portfolio: state.portfolio.id};
}

export function outline(value) {
  const {id, caption, from, at, mode} = value;
  return {
    id, caption, from, at, mode,
    kind: value.kind ?? 'original', replaces: value.replaces ?? null,
    round: value.round ?? null,
    trace: Array.isArray(value.trace)
      ? value.trace.map(item => ({
        id: item.id, step: item.step, stepTitle: item.stepTitle, citation: item.citation,
        reason: item.reason, original: item.original, adopted: item.adopted ?? null,
      }))
      : null,
    stations: value.sections.map(section => ({
      id: section.id, title: section.title, sources: section.sources,
      notes: section.notes.length, finishedAt: section.finishedAt,
    })),
  };
}

export function section(value, id) {
  const found = value.sections.find(item => item.id === id);
  requireThat(found, 'missing', '完成册中没有这站', 404);
  return {packet: value.id, from: value.from, ...found};
}

export function downloadable(data) {
  const lines = [
    data.caption, data.id + ' · 工作版 ' + data.from, data.mode, '生成时间 ' + data.at,
  ];
  if (data.kind === 'successor' && Array.isArray(data.trace)) {
    lines.push('', '复办后继册：本册替换原完成册 ' + data.replaces +
      '，下列退回、原因与新采用出处与原册可相互追溯。');
    for (const item of data.trace) {
      const original = item.original ?? {};
      lines.push('', '退回 ' + item.id + ' · ' + item.stepTitle + ' · 被退回引文 ' + item.citation,
        '退回原因：' + item.reason,
        original.accession + ' · 第' + original.version + '版 第' + original.page +
          '页 第' + original.paragraph + '段',
        original.quote, '原笔记 · ' + original.explanation);
      if (item.adopted) {
        const adopted = item.adopted;
        lines.push('新采用出处（' + (adopted.source === 'original' ? '原件页段' : '该站允许的替代来源') + '）：' +
          adopted.accession + ' · 第' + adopted.version + '版 第' + adopted.page +
          '页 第' + adopted.paragraph + '段',
          adopted.quote, '补证笔记 · ' + adopted.explanation);
      }
    }
  }
  for (const unit of data.sections) {
    lines.push('', unit.title, '完成时间 ' + unit.finishedAt);
    for (const entry of unit.notes) {
      lines.push(entry.accession + ' · 第' + entry.version + '版 第' + entry.page +
        '页 第' + entry.paragraph + '段', entry.quote, '笔记 · ' + entry.explanation);
    }
  }
  return lines.join('\n') + '\n';
}
