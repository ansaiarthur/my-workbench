/* 随手记模块 manifest */
export default {
  key: 'notes',
  title: '随手记',
  sub: '本地灵感便签 · 离线保存',
  icon: 'note',
  version: '1.0.0',
  schemaVersion: 1,   // 随手记 DB v1（notes store）
  group: '工作区',
  order: 30,
  status: 'ready',
  /* 随手记内容区已有完整大标题，顶栏不再重复（第四轮用户要求） */
  hideTopbarTitle: true,
  /* 随手记有自己的模块内搜索，不接全局搜索 */
  globalSearch: false
};
