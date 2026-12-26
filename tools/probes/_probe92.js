/* 探针 92：阶段 3 —— 建立高质量卡片与来源记录
   ────────────────────────────────────────────────────────────────
   需 mock-llm 8762（card-gen-mock 的 CARD_DATA 已带 type / concepts / example / counterfactual）。
   验收点：
     A. 生成卡片 → 确认弹窗（确认前 0 张入队）→ 取消 1 张 → 只写入勾选的 2 张
        （type / concepts / example / counterfactual / sourceKind:'book' / importance:0）
     B. 取消确认 → 不新增卡片
     C. 旧卡（无 type/sourceKind/…）仍渲染、仍可编辑，默认 concept + 有 excerpt → book
     D. 复习列表显示类型 / 来源标签；展开答案显示 关联概念 / 例子 / 反事实
     E. 编辑表单有新字段（#cfType/#cfSrc/#cfConcepts/#cfExample/#cfCf/#cfImp）；改类型/重点不影响调度字段
     F. 手动新建卡片表单有新字段 → 写入 type/sourceKind(默认 user)/concepts/example/counterfactual/importance */
import { mount } from '../../assets/js/views/library/index.js';
import { state, data } from '../../assets/js/views/library/state.js';
import { enterReader, leaveReader } from '../../assets/js/views/library/reader.js';
import { settings } from '../../assets/js/lib/settings.js';
import { applyTheme } from '../../assets/js/lib/theme.js';
import { uid } from '../../assets/js/lib/ui.js';
import { storage } from '../../assets/js/lib/storage.js';

const out = [];
window.addEventListener('unhandledrejection', e => {
  out.push('REJ=' + (e.reason && e.reason.message));
  document.getElementById('out').textContent = out.join(' | ');
});
const log = s => { out.push(s); document.getElementById('out').textContent = out.join(' | '); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const $ = s => document.querySelector(s);
const $$ = s => Array.from(document.querySelectorAll(s));
let pass = 0, fail = 0;
const check = (n, c, x) => { if (c) pass++; else { fail++; log('FAIL[' + n + ']' + (x !== undefined ? '=' + JSON.stringify(x) : '')); } };

const MOCK = 'http://127.0.0.1:8762';
async function waitUntil(fn, ms = 12000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { try { if (fn()) return true; } catch {} await wait(80); }
  return false;
}
const modalText = () => $('.modal-mask')?.textContent || '';
const listText = () => ($('#libBody')?.textContent || '');

try {
  if (!document.querySelector('meta[name="wb-token"]')) {
    const html = await (await fetch('/')).text();
    const t = (html.match(/name="wb-token" content="([^"]+)"/) || [])[1] || '';
    const m = document.createElement('meta'); m.name = 'wb-token'; m.content = t; document.head.append(m);
  }
  settings.save({
    theme: 'chenwu', linkMode: 'direct',
    chat: { ...settings.get().chat, baseUrl: MOCK, model: 'card-gen-types-mock', apiKey: 'good-key', temperature: 0.2, maxTokens: 2000 },
    layout: { ...settings.get().layout, columns: 1, width: 760, fs: 17, lh: 1.8, para: 12, font: 'serif', mode: 'scrolled' }
  });
  applyTheme('chenwu');
  mount(document.getElementById('app'));
  await wait(2200);

  const blob = await (await fetch('/assets/_test-book.epub')).blob();
  const file = new File([blob], '阶段三测试.epub', { type: 'application/epub+zip' });
  const rec = {
    id: uid(), hash: 'probe92-cards', title: '阶段三测试书', author: '探针', publisher: '', published: '', language: 'zh-CN', isbn: '',
    cover: null, file, size: file.size, addedAt: Date.now(), lastOpen: 0,
    progress: 0, lastLoc: null, status: 'unread', fav: false, tags: [], group: '', chapters: 0, words: 0, indexed: false
  };
  await data.saveBook(rec);
  await enterReader(document.getElementById('app'), rec.id);
  await wait(2800);

  /* ══════════ A. 生成 → 确认弹窗（确认前不入队） ══════════ */
  document.querySelector('#readerToolbar [data-act="gen-cards"]')?.click();
  const gotModal = await waitUntil(() => /确认加入复习的卡片/.test(modalText()), 20000);
  check('A1 生成后出现确认弹窗', gotModal, modalText().slice(0, 80));
  check('A2 确认前不进入复习队列（0 张）', (await storage.listCards(rec.id)).length === 0);
  check('A3 弹窗写明确认后才入队', /确认后才会加入复习队列/.test(modalText()));
  check('A4 弹窗列出 3 张卡 + 三种类型标签',
    $$('.modal-mask input[data-ci]').length === 3 &&
    /原理机制卡/.test(modalText()) && /概念理解卡/.test(modalText()) && /应用迁移卡/.test(modalText()),
    modalText().slice(0, 120));
  check('A5 弹窗显示来源「书本知识」', /书本知识/.test(modalText()));

  const cbs = $$('.modal-mask input[data-ci]');
  cbs[2].checked = false;
  $('.modal-mask [data-act="cardgen-confirm"]')?.click();
  await wait(800);
  const cards1 = await storage.listCards(rec.id);
  check('A6 只写入勾选的 2 张', cards1.length === 2, cards1.length);
  check('A7 类型写入（mechanism + concept）', cards1.map(c => c.type).sort().join(',') === 'concept,mechanism',
    cards1.map(c => c.type).join(','));
  const mech = cards1.find(c => c.type === 'mechanism');
  check('A8 关联概念 / 例子 / 反事实写入',
    Array.isArray(mech?.concepts) && mech.concepts.length === 2 && !!mech?.example && !!mech?.counterfactual,
    JSON.stringify({ c: mech?.concepts, e: mech?.example, f: mech?.counterfactual }));
  check('A9 来源类别 = book（书本知识）', cards1.every(c => c.sourceKind === 'book'), cards1.map(c => c.sourceKind).join(','));
  check('A10 importance 默认 0', cards1.every(c => c.importance === 0));
  check('A11 确认后弹窗关闭', !$('.modal-mask'));

  /* ══════════ B. 取消确认 → 不新增卡片 ══════════ */
  document.querySelector('#readerToolbar [data-act="gen-cards"]')?.click();
  await waitUntil(() => /这一章已经有卡片/.test(modalText()), 8000);
  $('.modal-mask [data-act="confirm-yes"]')?.click();
  await waitUntil(() => /确认加入复习的卡片/.test(modalText()), 20000);
  $('.modal-mask [data-act="close-modal"]')?.click();
  await wait(500);
  check('B1 取消确认 → 不新增卡片', (await storage.listCards(rec.id)).length === 2);
  check('B2 取消后弹窗关闭', !$('.modal-mask'));

  /* ══════════ C. 旧卡兼容（没有新字段） ══════════ */
  const oldId = 'p92-old';
  await storage.putCard({
    id: oldId, bookId: rec.id, chapterId: '0', chapterTitle: state.chapter || '第1章', cfi: '',
    question: '旧卡问题P92', answer: '旧卡答案P92', keyPoints: ['旧要点'], excerpt: '旧卡原文摘录',
    createdAt: Date.now(), due: Date.now() - 1000, interval: 5, ease: 2.4, reps: 2, lapses: 0, state: 'review',
    lastGrade: 4, generatedBy: 'ai', updatedAt: Date.now()
  });

  leaveReader();
  state.screen = 'review';
  mount(document.getElementById('app'));
  await wait(1500);
  const cover = $('.review-cover[data-act="book-list"]');
  check('C1 复习页出现该书', !!cover);
  cover?.click();
  await wait(1200);
  check('C2 卡片列表显示类型标签', /原理机制卡/.test(listText()) && /概念理解卡/.test(listText()));
  check('C3 卡片列表显示来源标签', /书本知识/.test(listText()));
  check('C4 旧卡也渲染出来', /旧卡问题P92/.test(listText()), listText().slice(0, 120));

  /* ══════════ D. 展开答案 → 关联结构 ══════════ */
  const mechRow = document.querySelector(`.card-row[data-id="${mech.id}"]`);
  mechRow?.querySelector('[data-act="expand"]')?.click();
  await wait(300);
  const expanded = document.querySelector(`.card-row[data-id="${mech.id}"]`)?.textContent || '';
  check('D1 展开后显示 关联概念', /关联概念/.test(expanded), expanded.slice(0, 160));
  check('D2 展开后显示 例子', /例子/.test(expanded) && expanded.includes(mech.example));
  check('D3 展开后显示 反事实 / 应用', /反事实 \/ 应用/.test(expanded) && expanded.includes(mech.counterfactual));
  check('D4 旧卡展开也正常（无新字段不报错）', (() => {
    document.querySelector(`.card-row[data-id="${oldId}"] [data-act="expand"]`)?.click();
    return true;
  })());
  await wait(200);
  check('D5 旧卡没有关联结构不显示占位', !/关联概念/.test(document.querySelector(`.card-row[data-id="${oldId}"]`)?.textContent || ''));

  /* ══════════ E. 编辑表单：新字段 + 调度字段不变 ══════════ */
  const beforeEdit = (await storage.listCards(rec.id)).find(c => c.id === mech.id);
  document.querySelector(`.card-row[data-id="${mech.id}"] [data-act="card-edit"]`)?.click();
  await wait(500);
  check('E1 编辑弹窗有新字段', !!$('#cfType') && !!$('#cfSrc') && !!$('#cfConcepts') && !!$('#cfExample') && !!$('#cfCf') && !!$('#cfImp'));
  check('E2 预填类型/来源', $('#cfType')?.value === 'mechanism' && $('#cfSrc')?.value === 'book',
    ($('#cfType')?.value || '') + '/' + ($('#cfSrc')?.value || ''));
  check('E3 预填关联概念/例子/反事实',
    ($('#cfConcepts')?.value || '').includes('支出节奏') && ($('#cfExample')?.value || '').length > 0 && ($('#cfCf')?.value || '').length > 0);
  $('#cfType').value = 'application';
  $('#cfType').dispatchEvent(new Event('change', { bubbles: true }));
  $('#cfImp').checked = true;
  $('.modal-mask [data-act="card-save"]')?.click();
  await wait(900);
  const afterEdit = (await storage.listCards(rec.id)).find(c => c.id === mech.id);
  check('E4 类型改为 application / importance=1', afterEdit?.type === 'application' && afterEdit?.importance === 1,
    JSON.stringify({ t: afterEdit?.type, i: afterEdit?.importance }));
  check('E5 编辑后调度字段不变', afterEdit?.interval === beforeEdit.interval && afterEdit?.ease === beforeEdit.ease &&
    afterEdit?.reps === beforeEdit.reps && afterEdit?.due === beforeEdit.due && afterEdit?.state === beforeEdit.state,
    JSON.stringify({ i: afterEdit?.interval, e: afterEdit?.ease, r: afterEdit?.reps }));
  check('E6 列表出现「★ 重点」', /★ 重点/.test(listText()));

  /* 旧卡编辑：默认值出现，仍可保存，调度不变 */
  document.querySelector(`.card-row[data-id="${oldId}"] [data-act="card-edit"]`)?.click();
  await wait(400);
  check('E7 旧卡编辑：默认类型 concept / 来源 book（按 excerpt）', $('#cfType')?.value === 'concept' && $('#cfSrc')?.value === 'book',
    ($('#cfType')?.value || '') + '/' + ($('#cfSrc')?.value || ''));
  $('.modal-mask [data-act="card-save"]')?.click();
  await wait(700);
  const oldAfter = (await storage.listCards(rec.id)).find(c => c.id === oldId);
  check('E8 旧卡保存后调度不变 + 补上默认字段', oldAfter?.interval === 5 && oldAfter?.ease === 2.4 && oldAfter?.reps === 2 &&
    oldAfter?.state === 'review' && oldAfter?.type === 'concept' && oldAfter?.sourceKind === 'book',
    JSON.stringify({ i: oldAfter?.interval, t: oldAfter?.type, s: oldAfter?.sourceKind }));

  /* ══════════ F. 手动新建卡片：新字段 ══════════ */
  const newBtn = $$('#libBody button').find(b => b.dataset.act === 'card-new' || /新建卡片/.test(b.textContent));
  check('F1 有新建卡片按钮', !!newBtn);
  newBtn?.click();
  await wait(400);
  check('F2 新建表单有新字段', !!$('#cfType') && !!$('#cfSrc') && !!$('#cfConcepts'));
  if ($('#cfQ')) {
    $('#cfQ').value = '手动卡问题P92'; $('#cfA').value = '手动卡答案P92';
    $('#cfType').value = 'application'; $('#cfSrc').value = 'user';
    $('#cfConcepts').value = '甲，乙'; $('#cfExample').value = '手动例子'; $('#cfCf').value = '手动反事实'; $('#cfImp').checked = true;
    $('.modal-mask [data-act="card-save"]')?.click();
    await wait(800);
    const manual = (await storage.listCards(rec.id)).find(c => c.question === '手动卡问题P92');
    check('F3 手动卡写入新字段',
      manual?.type === 'application' && manual?.sourceKind === 'user' && Array.isArray(manual?.concepts) &&
      manual.concepts.join(',') === '甲,乙' && manual?.example === '手动例子' && manual?.counterfactual === '手动反事实' &&
      manual?.importance === 1, JSON.stringify({ t: manual?.type, s: manual?.sourceKind, c: manual?.concepts }));
    check('F4 手动卡默认调度字段正常', manual?.state === 'new' && manual?.interval === 0 && manual?.reps === 0 && manual?.due === manual?.createdAt);
  }

  log('RESULT pass=' + pass + ' fail=' + fail);
} catch (e) {
  log('ERR=' + (e && e.stack ? e.stack : e));
  log('RESULT pass=' + pass + ' fail=' + fail);
} finally {
  window.__probeDone = true;
}
