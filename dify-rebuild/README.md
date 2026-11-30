# Career Radar · Dify 重构

目前可以跑职位筛选样例。工作台使用十条虚构卡片，以来源网址去重，再将编号和必要字段送到筛选工作流。清单和原始链接保存在本机 SQLite。

## 本机运行

在本目录使用 Node.js 22.13 或更新版本运行以下命令。

```powershell
npm test
npm run workflow
npm start
```

打开 [本机工作台](http://127.0.0.1:4328)。点击“筛选十条样例”应看到九条职位，其中一条因资料不足待判断。点击“模拟模型失败”会打开独立的失败演示工作区，九条中有七条待判断。运行数据在 `.data/`，停止工作台用 Ctrl+C。

## 接入 Dify

1. 在目标 Dify Studio 导入 `.data/screening-demo.yml`。它采用 YAML 兼容的 JSON 表示。测试表单可从 `.data/studio-normal.json` 和 `.data/studio-failure.json` 复制输入。演示工作流使用模拟模型节点，可验证画布的结构、变量和发布链接。
2. 发布工作流，从该应用的 API 页面创建密钥。在启动工作台的终端中设置 `DIFY_BASE_URL` 为该实例的 API 根地址（含 `/v1`），设置 `DIFY_APP_KEY`，然后运行 `npm start`。
3. 工作台标题应显示“Dify 工作流”。筛选后应有九条职位。Dify 接口独立使用 `.data/dify.sqlite`。
4. 连接真实模型时，将 `DIFY_MODEL_PROVIDER`、`DIFY_MODEL_NAME` 设为目标 Studio 使用的值。若依赖插件，可设置 `DIFY_MODEL_PLUGIN` 为目标实例导出中的插件标识。再次运行 `npm run workflow`，导入生成的 `.data/screening-model.yml`，选择已配置的模型后试跑及发布。可以从目标模型工作流的实际导出核对模型参数及插件版本。

兼容性以目标 Dify Studio 的实际导入和已发布接口试跑为准。

## 本机已验证的实例

Dify 1.20.0 的单机实例使用 [Studio](http://127.0.0.1:4329/apps)。部署文件位于 `.data/dify-1.20.0/docker`。采用 `workflow/compose.local.yml` 覆盖配置，将 Dify 入口限制到回环地址并关闭容器自动重启。

如果本机已准备 `.data/dify-local.env`，可直接使用已发布的样例工作流。

```powershell
node --env-file=.data/dify-local.env src/server.js
```

使用本机 Ollama 的 `qwen3.5:9b` 时，使用另一份环境文件。两个工作流的样例各自保存状态。

```powershell
node --env-file=.data/dify-model.env src/server.js
```

已用真实的 Dify API 和本机模型验证十条固定卡片写成九条职位，复跑仍为九条。首个工作台请求耗时 8.7 秒，包含 Dify 和 SQLite。本次样例覆盖操作链路，筛选质量留待人工标签数据评测。环境文件含应用密钥，Studio 的本机账号资料位于忽略跟踪的 `.data/local-admin.json`。

## 新加坡、中国大陆与香港

在当前仓库可复用上一级已经安装的 Electron、JSZip 和 entities。在本子项目目录运行以下命令，从本机 Dify 发起真实筛选。

```powershell
npm run desktop -- --env=.data/dify-model.env
```

从“招聘渠道”选择站点，填目标岗位和已核对的脱敏简历，然后逐页读取。每站有独立的浏览器会话和 SQLite 检查点。每页先保存，再送一批最多 12 条给 Dify。其余卡片可点击“筛选待判断职位”继续处理。遇到登录或验证时，在来源窗口由本人操作，再重试当前页。关闭并重开后从保存的页继续。无限滚动的部分页在重开后可能重新浏览该页，已存职位会去重。

“三地清单”可查看全部、投递清单或各筛选状态。合并时按原帖去重，保留来源。工作台和 Excel 使用同一套排名。Excel 包含“投递清单”“职位”“搜索覆盖”，记录各自的已读页数和继续位置。若需开启独立搜索，可在启动前为 `CAREER_RADAR_DIFY_WORKSPACE` 设新值。使用 `npm run desktop` 可在无 Dify 的本机模式读取和导出。工作台标题显示“Dify 工作流”才表示已连接 Dify。

目录提供 18 个自动读取入口和 9 个手动搜索入口。MyCareersFuture 按现版规则在用户确认新加坡公民或永久居民资格后才搜索。站点的可读状态以当前会话为准。来源目录、浏览器读卡、职业分类及排名规则从旧版移植到 `modules/`，新工作台运行时从自身目录加载这些文件。

[三地实站验收记录](docs/markets-verification-2026-11-29.md)逐站列出了读取、续搜与登录状态。

导出的 Excel 文件含可点击的招聘原帖和搜索覆盖表。工作台只在站点确认结果结束时标记已完成。2026-11-29 实站验收使用虚构的 Travel Consultant 简历，读到 3 页 90 条唯一职位。关闭并重启工作台后直接从第 3 页续搜，导出覆盖记录指向第 4 页。筛选结果是 50 条匹配、28 条排除、12 条待人工判断。28 条排除中，固定规则和模型各排除 14 条。登录中断和末页判定使用回归样例验证。

## 申请助手（模拟）

如已配置本机申请草稿工作流，在本子项目目录启动桌面工作台。

```powershell
npm run desktop -- --env=.data/dify-model.env --env=.data/dify-applications.env
```

进入“申请助手”，选择中英文内置表单之一。读取后可以生成草稿、按题核对依据并采用草稿，或填入本人答案。必填题需回答，可选题由本人决定是否跳过。全部处理后打开“逐份审阅本申请”，核对当前答案并确认。确认只记录本机模拟状态。模拟附件有 A、B 两个选项，用于验收换附件后旧审阅失效。

Dify 只收到适合起草的职业问题和虚构职业事实，姓名和邮箱由本机对应题型。声明、同意项、自愿披露及附件由本人处理。未配置申请草稿工作流时也可读取、填写及确认模拟表单。

[申请助手模拟验收](docs/applications-verification-2026-11-29.md)

[真实快照与留出样例离线验收](docs/offline-forms-verification-2026-11-29.md)
