/* AI 面板交互与提问（阶段 5.2a 从 reader.js 抽出）
   bindAIPane：右栏 AI 面板的事件委托（发送/停止/清空/技能/引用跳转/存为笔记或摘录/会话管理/回车发送）；
   askAI：把问题（+可选选区/技能）交给 ai.js 的 sendQuestion，维护 state.chat 的流式消息与引用。
   注意：bindAIPane 的会话操作需要重渲染左右栏 —— 由调用方（panes.js）注入 refreshPanes，
   避免 aiPane ↔ panes 循环依赖。 */
import { state, data } from '../state.js';
import { $, toast } from '../../../lib/ui.js';
import { friendlyError } from '../../../lib/llmClient.js';
import {
  renderChat, refreshSessions, ensureSkills, sendQuestion, saveCurrentSession, loadSession, newSession, saveAnswer,
  saveLearningMaterial, refreshAiContextPanel
} from '../ai.js';
import { openPracticeFromAnswer } from '../guideUI.js';
import { rs } from './readerState.js';

export function bindAIPane(el, { refreshPanes } = {}) {
  el.onclick = async e => {
    const t = e.target.closest('[data-act]'); if (!t) return;
    const act = t.dataset.act;
    if (act === 'chat-send') {
      const q = $('#chatText')?.value.trim();
      if (q) { await askAI(q, state.__pendingSelection || ''); state.__pendingSelection = ''; refreshAiContextPanel(); }
    }
    else if (act === 'chat-stop') { state.abort?.abort(); state.streaming = false; }
    else if (act === 'chat-clear') { await newSession(); renderChat(); }
    else if (act === 'skill-run') {
      const skills = await ensureSkills(), sk = skills.find(s => s.id === t.dataset.id);
      if (sk && sk.enabled === false) { toast(`「${sk.name}」已关闭，可在技能页重新启用`, 'warn'); return; }
      const q = $('#chatText')?.value.trim() || '';
      /* 模板里带 {{context}} 的技能靠当前章节上下文就能跑；都不带的（如阅读向导）空跑没意义，提示用户 */
      const tpl = String(sk?.user || '');
      if (!q && !state.pending?.text && !tpl.includes('{{context}}')) { toast('先在输入框写一句问题，或选中一段文字再点技能', 'warn'); return; }
      if (sk) await askAI(q, state.pending?.text || '', sk);
    }
    else if (act === 'cite') {
      const n = +t.dataset.n, c = rs.currentCitations[n - 1];
      if (c) { await state.view?.goTo(c.href || c.cfi); toast('已跳到依据所在章节', 'ok'); }
    }
    else if (act === 'answer-note' || act === 'answer-excerpt') {
      const last = [...state.chat].reverse().find(m => m.role === 'ai');
      if (last) await saveAnswer(act === 'answer-excerpt' ? 'excerpt' : 'note', last.content);
    }
    else if (act === 'answer-material') {
      /* 阶段 1：保存为学习素材 = 收藏（不自动建待复习卡片），来源标「AI 延伸讨论」 */
      const last = [...state.chat].reverse().find(m => m.role === 'ai');
      if (last?.content) await saveLearningMaterial(last);
    }
    else if (act === 'answer-practice') {
      /* 阶段 1：转为理解练习 = 请用户用自己的话解释刚才的讨论（复用「引导」Tab 的作答/反馈流程） */
      const last = [...state.chat].reverse().find(m => m.role === 'ai');
      if (!last?.content) return;
      const i = state.chat.indexOf(last);
      let prevUser = '';
      for (let k = i - 1; k >= 0; k--) {
        if (state.chat[k]?.role === 'user') { prevUser = state.chat[k].content || ''; break; }
      }
      openPracticeFromAnswer({ question: prevUser, answer: last.content });
      state.rightTab = 'guide';
      state.rightOpen = true;
      if (state.ui.reading === 'focus') { state.ui.reading = 'compare'; state.focus = false; document.body.classList.remove('focus-mode'); }
      await refreshPanes?.();
    }
    else if (act === 'session-new') { await newSession(); await refreshSessions(); refreshPanes?.(); }
    else if (act === 'session-del') {
      if (state.sessionId) { await data.deleteSession(state.sessionId); state.sessionId = null; state.chat = []; await refreshSessions(); refreshPanes?.(); }
    } else if (act === 'session-rename') {
      const name = prompt('会话名称', '新对话');
      if (name && state.sessionId) { const s = (await data.sessions(state.bookId)).find(x => x.id === state.sessionId); if (s) { s.name = name; await data.saveSession(s); await refreshSessions(); refreshPanes?.(); } }
    }
  };
  el.onchange = async e => {
    if (e.target.id === 'sessionPick' && e.target.value) { await loadSession(e.target.value); renderChat(); }
  };
  /* 回车发送，Shift+回车换行；中文输入法组合中不触发 */
  el.onkeydown = e => {
    if (e.target.id !== 'chatText') return;
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      document.getElementById('sendBtn')?.click();
    }
  };
}

export async function askAI(question, selection = '', skill = null) {
  if (state.streaming) { toast('上一条回答还在输出，请稍候或点「中断」', 'warn'); return; }
  const shown = question || (skill ? skill.name : '就选段提问');
  const userMsg = { role: 'user', content: shown };
  state.chat.push(userMsg);
  if (selection) state.chat.push({ role: 'notice', content: `本轮附带：选中段落（${selection.length} 字）` });
  const notice = { role: 'notice', content: '' };
  notice.content = '正在思考…';
  state.chat.push(notice);
  renderChat();
  const aiMsg = { role: 'ai', content: '', citations: [], mode: '' };
  state.chat.push(aiMsg);
  state.streaming = true;
  const send = $('#sendBtn'), stop = $('#stopBtn');
  if (send) send.hidden = true; if (stop) stop.hidden = false;
  try {
    const res = await sendQuestion({
      question, selection, skill,
      onMeta: ({ citations, mode, count, agent, toolsUnsupported, context }) => {
        rs.currentCitations = citations;
        if (context) { userMsg.context = context; aiMsg.context = context; }
        notice.content = toolsUnsupported
          ? '模型不支持工具调用，已退回直接回答（仍可正常聊天）'
          : agent
            ? 'Agent 模式：模型可自行决定读章节或联网搜索'
            : '本次会把你的问题直接发送到你配置的模型端点（不检索书籍）';
        aiMsg.citations = citations;
        renderChat();
      },
      onStep: step => {
        const r = step?.result || {};
        if (step?.type === 'tool-start') {
          notice.content = step.name === 'read_chapter'
            ? `正在读取第 ${(Number(step.args?.index) || 0) + 1} 章…`
            : step.name === 'web_search'
              ? `正在联网搜索「${step.args?.query || ''}」…`
              : step.name === 'web_fetch'
                ? '正在读取网页正文…'
                : '正在调用工具…';
        } else if (step?.type === 'tool-done') {
          if (step.name === 'read_chapter') {
            notice.content = r.error
              ? `读取章节失败（${r.error}），继续用已有信息回答`
              : `已读取「${r.title || '章节'}」${r.chars || 0} 字${r.truncated ? '（截断）' : ''}，继续思考…`;
          } else if (step.name === 'web_fetch') {
            notice.content = r.ok === false
              ? `读取网页失败（${r.error}），继续用已有信息回答`
              : `已读取网页「${r.title || '未命名'}」${r.chars || 0} 字，继续思考…`;
          } else {
            notice.content = r.ok === false
              ? `联网搜索失败（${r.error}），继续用已有信息回答`
              : `已搜到 ${r.items?.length || 0} 条（${r.provider || '搜索'}），继续思考…`;
          }
        }
        renderChat();
      },
      onDelta: (_c, full) => { aiMsg.content = full; renderChat(); }
    });
    aiMsg.content = res.text || '（没有返回内容）';
    aiMsg.mode = res.mode || '';
    if (res.context) { userMsg.context = res.context; aiMsg.context = res.context; }
  } catch (err) {
    /* 中断要保留已经流出来的半截回答，直接盖成提示会把用户想看的内容弄丢 */
    const partial = aiMsg.content || '';
    /* 上游（模型服务）的原始错误要露出来，否则「请求被拒绝」这类兜底文案没法定位问题 */
    const detail = err?.detail && err?.kind !== 'network' ? `\n\n上游信息：${String(err.detail).slice(0, 200)}` : '';
    aiMsg.content = err?.name === 'AbortError'
      ? (partial ? partial + '\n\n（已中断）' : '已中断本次回答。')
      : `⚠ ${friendlyError(err)}${detail}`;
    aiMsg.mode = '';
  } finally {
    state.streaming = false;
    if (send) send.hidden = false; if (stop) stop.hidden = true;
    const ta = $('#chatText'); if (ta) ta.value = '';
    renderChat();
    await saveCurrentSession();
    await refreshSessions();
  }
}
