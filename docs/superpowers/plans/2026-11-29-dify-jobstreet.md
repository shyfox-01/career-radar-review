# JobStreet Singapore 实施计划

基于[全量重构设计](../specs/2026-11-29-career-radar-dify-design.md)，本阶段增加真实来源、逐页续搜及 XLSX 导出。

- [x] 在 `dify-rebuild/src/jobstreet.js` 实现站点路径、DOM 卡片、末页证据、阻塞和登录状态。
- [x] 用 `dify-rebuild/src/desktop.js` 提供独立 Electron 会话，工作台每次只读一页，SQLite 一次事务写入原始职位及续页位置。读取失败时重试同一页。Dify 按小批量判断已入库的职位。
- [x] 工作台列出读取进度、来源及职位。导出含职位和搜索覆盖的 Excel，按原 URL 生成可点链接。
- [x] 验证断点样例、实站前 3 页、重开后从第 3 页继续、导出及内容回读。实站看到 161 条结果，样本保存 90 条唯一职位，下一次从第 4 页继续。登录中断和末页判定使用回归样例验证。
