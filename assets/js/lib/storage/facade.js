/* 图书馆存储层 · 适配器选择与对外门面（阶段 5.2d 从 lib/storage.js 抽出）
   ────────────────────────────────────────────────────────────────
   pickAdapter()：
     · 探针页（location.pathname 含 /tools/probes/）或 mw.data.mode === 'idb' → IndexedDBAdapter
       （回滚路径 / 探针不参与自动迁移，避免污染下一个探针的基线）；
     · 否则尝试 ServerAdapter.init()（旧 IndexedDB → 服务端按 id 合并接管，见 migrateFromIdb.js）
       → 成功后 setDataMode('server') 并返回 ServerAdapter；
       → 失败（服务端不可用等）回退 IndexedDBAdapter（不写 mode，下次加载会再试）。
   storage：按 IndexedDBAdapter 的方法名自动生成 facade，保证两种实现的方法集合永远一致——
     手抄 30 个方法名迟早漏一个，而漏掉的那个只会在特定操作时才炸。
     所以 **新增方法必须两个适配器都加**（否则运行时 `a[m]` 不存在）。
   额外属性：storage.closeIdb（释放旧数据前关闭本页 IDB 连接）、storage.activeAdapter（诊断用）。
   本文件由 lib/storage.js（入口）re-export `{ storage }`；mock 该入口的测试/探针不受影响。 */
import { isIdbMode, isProbePage, setDataMode } from '../runtimeMode.js';
import { closeIdb } from './idbCore.js';
import { IndexedDBAdapter } from './idbAdapter.js';
import { ServerAdapter } from './serverAdapter.js';

let activePromise = null;
function pickAdapter() {
  if (activePromise) return activePromise;
  activePromise = (async () => {
    if (isProbePage() || isIdbMode()) return IndexedDBAdapter;
    try {
      await ServerAdapter.init();
      setDataMode('server');
      return ServerAdapter;
    } catch (e) {
      console.warn('图书馆数据服务不可用，回退到浏览器本地库：', e && e.message || e);
      return IndexedDBAdapter;
    }
  })();
  return activePromise;
}

/* 按 IndexedDBAdapter 的方法名自动生成 facade，保证两种实现的方法集合永远一致——
   手抄 30 个方法名迟早漏一个，而漏掉的那个只会在特定操作时才炸。 */
const METHODS = Object.keys(IndexedDBAdapter).filter(k => typeof IndexedDBAdapter[k] === 'function');
export const storage = {};
for (const m of METHODS) {
  storage[m] = (...args) => pickAdapter().then(a => a[m](...args));
}
/* 释放旧数据用：关闭缓存的 IndexedDB 连接。不关的话 deleteDatabase 会被本页面自己阻塞。 */
storage.closeIdb = async () => { await closeIdb(); };

/* 给探针/诊断用：当前实际选中的适配器名。不参与业务逻辑。 */
storage.activeAdapter = async () => (await pickAdapter()).name;
