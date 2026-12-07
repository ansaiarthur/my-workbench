/* 导航图标：只放本工作台用到的几个线性图标。
   为什么集中在这里：manifest 只存 icon key，图标实现属于「壳」，
   模块不该关心 SVG 细节，也不该各自内联一份。 */

const ICONS = {
  home: '<svg viewBox="0 0 24 24"><path d="M4 10.5 12 4l8 6.5V20a1 1 0 0 1-1 1h-4v-6h-6v6H5a1 1 0 0 1-1-1z"/></svg>',
  library: '<svg viewBox="0 0 24 24"><path d="M12 6c-2.5-1.6-5.3-1.8-8-1.2v13c2.7-.6 5.5-.4 8 1.2 2.5-1.6 5.3-1.8 8-1.2v-13c-2.7-.6-5.5-.4-8 1.2z"/><path d="M12 6v13"/></svg>',
  note: '<svg viewBox="0 0 24 24"><path d="M5 4h9l5 5v11a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z"/><path d="M14 4v5h5"/><path d="M8 13h7M8 16.5h5"/></svg>',
  task: '<svg viewBox="0 0 24 24"><path d="M4 7h3l1.5 1.5L11 6"/><path d="M4 13h3l1.5 1.5L11 12"/><path d="M14 7h6M14 13h6M14 19h6"/><path d="M4 19h3l1.5 1.5L11 18"/></svg>',
  gear: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3.2"/><path d="M12 3.5v2.2M12 18.3v2.2M3.5 12h2.2M18.3 12h2.2M6 6l1.6 1.6M16.4 16.4 18 18M18 6l-1.6 1.6M7.6 16.4 6 18"/></svg>'
};

export function iconSvg(name) {
  return ICONS[name] || ICONS.note;
}
