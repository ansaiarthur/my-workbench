/* 章节结束判定纯函数单测
   node assets/js/views/library/study/chapterEnd.test.mjs
   重点覆盖 P2：章内进度 sectionFraction 替代整书 fraction 后的两类回归。 */
import { onChapterRelocate, resetChapterEndState } from './chapterEnd.js';

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) pass++;
  else { fail++; console.log('FAIL[' + name + ']' + (extra !== undefined ? ' =' + JSON.stringify(extra) : '')); }
};
const settingsFor = strategy => ({ study: { trigger: { strategy } } });
const run = ctx => {
  resetChapterEndState();
  return onChapterRelocate(ctx);
};

/* 旧行为：没有 sectionFraction 时回退整书进度，现有调用不破坏 */
ok('legacy-next-chapter', run({
  prevIndex: 0, currIndex: 1, prevFraction: 0.9, settings: settingsFor('nextChapter')
}).ended === true);

/* P2 假阳性：短书后段整书 fraction 0.9，但上一章只看了一页（章内 0.1）→ 不触发 */
ok('short-book-section-fraction', run({
  prevIndex: 2, currIndex: 3, prevFraction: 0.9, prevSectionFraction: 0.1,
  settings: settingsFor('nextChapter')
}).ended === false);

/* P2 假阴性：目录跳到整书 60%，上一章实际已读到章末（章内 0.92）→ 应触发 */
ok('jump-chapter-section-fraction', run({
  prevIndex: 4, currIndex: 9, prevFraction: 0.6, prevSectionFraction: 0.92,
  settings: settingsFor('nextChapter')
}).ended === true);

/* 往回翻不触发 */
ok('backward', run({
  prevIndex: 3, currIndex: 2, prevFraction: 0.9, prevSectionFraction: 0.99,
  settings: settingsFor('nextChapter')
}).ended === false);

/* 同一章只触发一次；往回翻后重置去重，可再次触发 */
resetChapterEndState();
const first = onChapterRelocate({ prevIndex: 0, currIndex: 1, prevSectionFraction: 0.99, settings: settingsFor('nextChapter') });
const duplicate = onChapterRelocate({ prevIndex: 0, currIndex: 1, prevSectionFraction: 0.99, settings: settingsFor('nextChapter') });
const back = onChapterRelocate({ prevIndex: 1, currIndex: 0, prevFraction: 0.1, settings: settingsFor('nextChapter') });
const again = onChapterRelocate({ prevIndex: 0, currIndex: 1, prevSectionFraction: 0.99, settings: settingsFor('nextChapter') });
ok('dedupe-first', first.ended === true && first.chapterIndex === 0);
ok('dedupe-duplicate-suppressed', duplicate.ended === false && duplicate.chapterIndex === 0);
ok('dedupe-backward-no-trigger', back.ended === false);
ok('dedupe-after-backward', again.ended === true); // 往回翻已清去重标记，可重新触发

/* progressDone：章内进度 95% 以上 */
ok('progress-done-yes', run({
  prevIndex: 1, currIndex: 2, prevSectionFraction: 0.96, settings: settingsFor('progressDone')
}).ended === true);
ok('progress-done-no', run({
  prevIndex: 1, currIndex: 2, prevSectionFraction: 0.8, settings: settingsFor('progressDone')
}).ended === false);

/* dwellTime：必须显式开启并达到 ms */
const dwellOn = settingsFor('dwellTime');
dwellOn.study.trigger.dwellTime = { enabled: true, ms: 90000 };
ok('dwell-yes', run({ prevIndex: 0, currIndex: 1, prevDwellMs: 90001, settings: dwellOn }).ended === true);
ok('dwell-no', run({ prevIndex: 0, currIndex: 1, prevDwellMs: 89999, settings: dwellOn }).ended === false);
const dwellOff = settingsFor('dwellTime');
dwellOff.study.trigger.dwellTime = { enabled: false, ms: 1 };
ok('dwell-disabled', run({ prevIndex: 0, currIndex: 1, prevDwellMs: 99999, settings: dwellOff }).ended === false);

/* 缺失 / 越界 sectionFraction 的归一化 */
ok('fraction-clamp', run({
  prevIndex: 0, currIndex: 1, prevSectionFraction: 2, settings: settingsFor('nextChapter')
}).ended === true);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
