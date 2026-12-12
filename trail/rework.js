import {readingPage} from '../collection/access.js';
import {order, stops, modes} from './course.js';
import {place, resolveEvidence} from '../portfolio/notes.js';
import {requireThat, text, integer} from './requirements.js';

export const REASON_MAX = 200;
const CITATION_RE = /^[a-z]+\/\d+\/\d+\/\d+$/u;

function snapshot(note) {
  return {
    citation: note.citation, book: note.book, version: note.version, page: note.page,
    paragraph: note.paragraph, accession: note.accession, title: note.title ?? null,
    quote: note.quote, explanation: note.explanation,
  };
}

export function issuedNote(booklet, stepId, citation) {
  const section = booklet?.sections?.find(item => item.id === stepId);
  return section?.notes?.find(note => note.citation === citation) ?? null;
}

/*
 * A return is anchored to one exact citation inside the frozen original
 * booklet. The owning station always enters the rework round. A later
 * station enters only when its issued commitment reused that same citation
 * (the returned evidence itself). Stations whose notes come from other
 * original pages stay retainable. Same-page/different-paragraph relations
 * are recorded as hints but do not suspend a commitment.
 */
export function planRework(booklet, stepId, citation) {
  const ownerIndex = order.indexOf(stepId);
  requireThat(ownerIndex >= 0, 'missing', '找不到研学点', 404);
  const target = issuedNote(booklet, stepId, citation);
  requireThat(target, 'missing_citation', '原完成册中没有这条引文', 404);
  const targetPage = place(target);
  const affected = [];
  const relations = [];
  for (const section of booklet.sections) {
    const index = order.indexOf(section.id);
    if (index < ownerIndex) continue;
    const exact = section.notes.filter(note => note.citation === citation);
    const samePage = section.notes.filter(note =>
      note.citation !== citation && place(note) === targetPage);
    if (section.id === stepId) {
      affected.push({step: section.id, role: 'owner', links: [{citation, kind: 'exact'}]});
    } else if (exact.length) {
      affected.push({
        step: section.id, role: 'downstream',
        links: exact.map(note => ({citation: note.citation, kind: 'exact'})),
      });
    }
    for (const note of [...exact, ...samePage]) {
      relations.push({
        step: section.id, citation: note.citation,
        kind: note.citation === citation ? 'exact' : 'page',
      });
    }
  }
  const affectedSteps = new Set(affected.map(item => item.step));
  return {affected, relations, retained: order.filter(id => !affectedSteps.has(id))};
}

function mergeScope(round, plan, returnId) {
  if (!round.scope) round.scope = {affected: [], retained: [...order], relations: []};
  for (const item of plan.affected) {
    let entry = round.scope.affected.find(candidate => candidate.step === item.step);
    if (!entry) {
      entry = {step: item.step, role: item.role, byReturn: []};
      round.scope.affected.push(entry);
    }
    for (const link of item.links) {
      if (!entry.byReturn.some(binding =>
        binding.returnId === returnId && binding.citation === link.citation)) {
        entry.byReturn.push({returnId, citation: link.citation, kind: link.kind});
      }
    }
  }
  const affectedSteps = new Set(round.scope.affected.map(item => item.step));
  round.scope.retained = order.filter(id => !affectedSteps.has(id));
  for (const relation of plan.relations) {
    if (!round.scope.relations.some(row =>
      row.returnId === returnId && row.step === relation.step && row.citation === relation.citation)) {
      round.scope.relations.push({returnId, ...relation});
    }
  }
}

export function openReturn(state, input, at) {
  const stepId = input.step;
  requireThat(typeof stepId === 'string' && Object.hasOwn(stops, stepId),
    'missing', '找不到研学点', 404);
  const reasonValue = input.reason ?? input.message ?? input.comment;
  const reason = text(reasonValue, '退回原因', REASON_MAX);
  const citation = input.citation ?? input.cite;
  requireThat(typeof citation === 'string' && CITATION_RE.test(citation),
    'invalid_citation', '引文定位无效', 400);
  requireThat(state.portfolio, 'no_portfolio', '完成册尚未签发，不能发起退回', 409);
  const original = issuedNote(state.portfolio, stepId, citation);
  requireThat(original, 'missing_citation', '退回的引文不在原完成册对应站点', 404);

  if (!state.rework || state.rework.status === 'issued') {
    const roundNumber = (state.roundSeq ?? 0) + 1;
    state.roundSeq = roundNumber;
    state.rework = {
      id: 'RW-' + String(roundNumber).padStart(3, '0'), round: roundNumber,
      status: 'active', openedAt: at, returns: [], scope: null, suspended: {}, successor: null,
    };
  }
  const round = state.rework;
  requireThat(!round.returns.some(item => item.step === stepId && item.citation === citation),
    'return_exists', '该引文已有进行中的退回项', 409);

  const plan = planRework(state.portfolio, stepId, citation);
  state.returnSeq = (state.returnSeq ?? 0) + 1;
  const id = 'RT-' + String(state.returnSeq).padStart(3, '0');
  const record = {
    id, round: round.id, step: stepId, citation, reason, at, status: 'open',
    original: snapshot(original), adopted: null, supplements: [],
  };
  round.returns.push(record);
  mergeScope(round, plan, id);

  for (const item of round.scope.affected) {
    const progress = state.progress[item.step];
    if (progress.done) {
      round.suspended[item.step] ??= structuredClone(progress.done);
      progress.done = null;
    }
  }
  return {return: id, round: round.id, scope: round.scope};
}

function adoptEvidence(state, round, ret, entry, at, source) {
  const notes = state.progress[ret.step].notes;
  if (ret.adopted?.citation) delete notes[ret.adopted.citation];
  if (ret.citation !== entry.citation) delete notes[ret.citation];
  notes[entry.citation] = entry;

  const adopted = {...snapshot(entry), source, at};
  ret.supplements.push(adopted);
  ret.adopted = adopted;
  ret.status = 'supplemented';

  // The rejected occurrence is superseded in every live commitment that
  // reused the exact same citation; the frozen original booklet keeps it.
  for (const item of round.scope.affected) {
    if (item.step === ret.step) continue;
    const otherNotes = state.progress[item.step].notes;
    if (Object.hasOwn(otherNotes, ret.citation)) delete otherNotes[ret.citation];
  }
  // Evidence changed after a re-confirmation: commitments must be redone.
  for (const item of round.scope.affected) {
    const done = state.progress[item.step].done;
    if (done && done.reworkRound === round.id) state.progress[item.step].done = null;
  }
  return adopted;
}

export function submitSupplement(state, input, at) {
  const round = state.rework;
  requireThat(round && round.status === 'active', 'no_rework', '当前没有进行中的复办轮', 409);
  const returnId = input.returnId ?? input.return ?? input.id;
  const ret = round.returns.find(item => item.id === returnId);
  requireThat(ret, 'missing_return', '找不到退回项', 404);

  const activity = stops[ret.step];
  const {ref, found} = resolveEvidence(activity, input, state.mode);
  const paragraph = integer(input.paragraph, '段落', 1, found.paragraphs.length);
  const explanation = text(input.explanation, '研学笔记', 180);
  const citation = place(ref) + '/' + paragraph;
  const source = ret.original.book === ref.book &&
    ret.original.version === ref.version && ret.original.page === ref.page
    ? 'original' : 'alternative';
  requireThat(!(citation === ret.citation && explanation === ret.original.explanation),
    'supplement_unchanged', '补证不能原样保留被退回的结论，请更换页段或重写笔记', 409);

  const entry = {
    ...ref, paragraph, citation, quote: found.paragraphs[paragraph - 1],
    accession: found.accession, title: found.title, explanation,
    updated: at, supplementOf: ret.id,
  };
  adoptEvidence(state, round, ret, entry, at, source);
  return {return: ret.id, step: ret.step, citation, source};
}

/*
 * The ordinary note editor is another way to deliver the same round's
 * supplement: a note saved after the return in the returned station adopts
 * the open return (same original page is classified as the original item,
 * otherwise as an allowed alternative source). The unchanged-content rule
 * is already enforced by the note action itself.
 */
export function adoptNoteAfterRecord(state, stepId, citation, at) {
  const round = state.rework;
  if (!round || round.status !== 'active' || !round.scope) return null;
  const note = state.progress[stepId]?.notes[citation];
  if (!note) return null;
  const open = round.returns.filter(ret => ret.step === stepId && !ret.adopted);
  if (!open.length) return null;
  const ret = open.find(item =>
    item.original.book === note.book && item.original.version === note.version &&
    item.original.page === note.page) ?? open[0];
  if (citation === ret.citation && note.explanation === ret.original.explanation) return null;
  const source = ret.original.book === note.book &&
    ret.original.version === note.version && ret.original.page === note.page
    ? 'original' : 'alternative';
  const entry = {...note, supplementOf: ret.id};
  adoptEvidence(state, round, ret, entry, at, source);
  return {return: ret.id, citation, source, via: 'note'};
}

export function pendingReturnsForStep(state, stepId) {
  const round = state.rework;
  if (!round || round.status !== 'active' || !round.scope) return [];
  const entry = round.scope.affected.find(item => item.step === stepId);
  if (!entry) return [];
  const ids = new Set(entry.byReturn.map(binding => binding.returnId));
  return round.returns.filter(item => ids.has(item.id) && !item.adopted).map(item => item.id);
}

function publicAdopted(adopted) {
  if (!adopted) return null;
  return {
    citation: adopted.citation, book: adopted.book, version: adopted.version, page: adopted.page,
    paragraph: adopted.paragraph, accession: adopted.accession, quote: adopted.quote,
    explanation: adopted.explanation, source: adopted.source, at: adopted.at ?? null,
  };
}

export function reworkView(state) {
  const round = state.rework;
  if (!round) return null;
  return {
    id: round.id, round: round.round, status: round.status, openedAt: round.openedAt,
    successor: round.successor,
    scope: round.scope ? {
      affected: round.scope.affected.map(item => ({
        step: item.step, role: item.role,
        returns: item.byReturn.map(binding => binding.returnId),
      })),
      retained: round.scope.retained,
      relations: round.scope.relations,
    } : null,
    returns: round.returns.map(ret => ({
      id: ret.id, step: ret.step, stepTitle: stops[ret.step].title,
      citation: ret.citation, reason: ret.reason, at: ret.at, status: ret.status,
      original: ret.original, adopted: publicAdopted(ret.adopted),
    })),
    stations: order.map(id => {
      const progress = state.progress[id];
      const entry = round.scope?.affected.find(item => item.step === id);
      const cited = Object.values(progress.notes);
      return {
        id, title: stops[id].title, affected: Boolean(entry), role: entry?.role ?? null,
        done: Boolean(progress.done),
        reconfirmed: Boolean(progress.done && progress.done.reworkRound === round.id),
        entries: cited.length, sources: [...new Set(cited.map(note => note.book))],
      };
    }),
    ready: round.status === 'active' &&
      round.returns.every(ret => Boolean(ret.adopted)) &&
      round.scope.affected.every(item =>
        state.progress[item.step].done?.reworkRound === round.id),
  };
}

export function returnDetail(state, returnId) {
  const round = state.rework;
  const ret = round?.returns.find(item => item.id === returnId);
  if (!ret) return null;
  return {
    id: ret.id, round: round.id, status: ret.status, step: ret.step,
    stepTitle: stops[ret.step].title,
    activity: {
      id: ret.step, title: stops[ret.step].title, theme: stops[ret.step].theme,
      instructions: stops[ret.step].instructions, required: stops[ret.step].required,
      sources: stops[ret.step].sources,
    },
    reason: ret.reason, at: ret.at, citation: ret.citation,
    original: ret.original, adopted: publicAdopted(ret.adopted),
    mode: state.mode,
  };
}

export function buildSuccessor(state, input, at) {
  const round = state.rework;
  requireThat(round && round.status === 'active', 'no_rework', '没有可签发的复办轮', 409);
  const blockers = [];
  for (const ret of round.returns) {
    if (!ret.adopted) {
      blockers.push({returnId: ret.id, reason: 'missing_supplement'});
      continue;
    }
    const page = readingPage(ret.adopted.book, ret.adopted.version, ret.adopted.page, state.mode);
    if (!page) blockers.push({returnId: ret.id, reason: 'source_unavailable'});
    else if (!Number.isSafeInteger(ret.adopted.paragraph) ||
      ret.adopted.paragraph < 1 || ret.adopted.paragraph > page.paragraphs.length) {
      blockers.push({returnId: ret.id, reason: 'paragraph_unavailable'});
    }
  }
  for (const item of round.scope.affected) {
    const done = state.progress[item.step].done;
    if (!done || done.reworkRound !== round.id) {
      blockers.push({step: item.step, reason: 'commitment_not_reconfirmed'});
    }
  }
  requireThat(blockers.length === 0, 'rework_not_ready',
    '补证或受影响的完成承诺尚未完成，不能签发后继册', 409, {blockers});

  let caption = state.portfolio.caption + ' · 复办后继册';
  if (typeof input.caption === 'string' && input.caption.trim()) {
    caption = text(input.caption, '后继册标题', 72);
  }
  state.portfolioSeq = (state.portfolioSeq ?? 1) + 1;
  const id = 'P-' + String(state.portfolioSeq).padStart(3, '0');
  const sections = order.map(stepId => {
    const data = state.progress[stepId];
    const frozen = state.portfolio.sections.find(section => section.id === stepId);
    return {
      id: stepId, title: stops[stepId].title,
      finishedAt: data.done?.at ?? frozen.finishedAt,
      sources: data.done?.sources ?? frozen.sources,
      notes: Object.values(data.notes),
    };
  });
  const booklet = structuredClone({
    id, kind: 'successor', caption, mode: modes[state.mode], at, from: state.revision,
    replaces: state.portfolio.id, round: round.id,
    trace: round.returns.map(ret => ({
      id: ret.id, step: ret.step, stepTitle: stops[ret.step].title,
      citation: ret.citation, reason: ret.reason, at: ret.at,
      original: ret.original, adopted: publicAdopted(ret.adopted),
    })),
    sections,
  });
  state.successors = [...(state.successors ?? []), booklet];
  state.successor = id;
  round.status = 'issued';
  round.issuedAt = at;
  round.successor = id;
  return {portfolio: id, successor: id, replaces: state.portfolio.id};
}

export function resolveBooklet(state, id) {
  if (!id || id === state.portfolio?.id) return state.portfolio ?? null;
  return (state.successors ?? []).find(booklet => booklet.id === id) ?? null;
}
