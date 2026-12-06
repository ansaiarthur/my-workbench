/* 探针 58b 入口：先加载真实 app.js，再跑断言
   为什么拆成两个文件：CSP 是 script-src 'self'（不含 'unsafe-inline'），
   内联 <script type="module"> 会被静默禁用，探针根本不会执行。
   项目踩过这个坑（ui.js 的注释里也记着），这里必须走外部文件。 */
await import('/assets/js/app.js');
await import('/tools/probes/_probe58b.js');
