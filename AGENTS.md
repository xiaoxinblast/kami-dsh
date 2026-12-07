# AGENTS.md

面向在本仓库工作的编码 agent。产品说明见 `README.md`，运行方式、数据目录、业务流程与验收记录见 `docs/DSH.md`。默认使用简体中文沟通和写文档。

## 项目形态

Kami DSH 是日语→简体中文本地化工作台，作为 DSH 插件（`kami-dsh`）和 `kami-translator` 预设运行，不是独立 Web 应用。

- 业务入口运行在 DSH Host 进程内：`dsh/workbench.mjs` 把页面或工具操作分发给 `server.mjs` 中复用的 `/api` 路由。日常使用不启动独立 Kami HTTP 服务、不连接 Directus、不依赖 Docker。
- 正式存储是 SQLite，位于 `$DSH_HOME/kami-dsh/<profile>/kami.sqlite`。工作区文件是原文与导出目标，不复制进数据目录。
- 纯 ESM JavaScript（`.mjs` / `.js`），无 TypeScript、无构建步骤。Node.js 版本要求以 `package.json` 的 `engines` 为准。
- DSH SDK 不随包安装：`@deepseek-ai/dsh-*` 均为可选 peer，由运行中的 DSH 提供。

## 目录与职责

| 路径 | 职责 |
| --- | --- |
| `dsh/` | DSH 集成：Host 入口 `index.mjs`、预设工具 `agent.mjs`、右侧工作台 UI `client.js`、操作分发 `workbench.mjs`、工作区文件服务 `workspace-files.mjs`、Remote 桥接 `ui-bridge.mjs` |
| `src/` | 可复用业务逻辑：翻译、QA、术语与 TM、学习、评测、SQLite 存储、格式解析等 |
| `server.mjs` | 历史 HTTP 服务与业务实现。embedded 模式（正常 DSH 运行）不执行 `listen`，路由被进程内调用 |
| `public/` | 旧服务版工作台前端，仅非 embedded 的历史服务会静态提供。`batch-status.js` 仍被 `server.mjs` 导入并随包发布 |
| `tests/` | `node:test` 用例、fixtures 与 helpers |
| `scripts/` | 打包检查、迁移、兼容性 CI 辅助 |
| `docs/` | `DSH.md` 主文档、`compatibility-ci.md` 兼容流程、`KAMI-UPSTREAM.md` 上游说明 |
| `locale/` | 插件标题与描述的 zh/en 元数据，不是工作台 UI 文案表 |

`dsh/client.js` 是工作台 UI 的发布物，直接编辑；仓库没有生成它的构建脚本。UI 中文文案写在该文件内，英文映射在同文件的 `words` 对象中，新增或修改文案时同步维护。

## 常用命令

```bash
npm ci
npm test
node --import ./tests/setup-env.mjs --test tests/<name>.test.mjs   # 单文件
npm test -- --test-concurrency=1 --test-timeout=120000             # 与 CI 一致
npm run test:compatibility
npm run dsh:check
npm pack --dry-run
```

- `npm start` 等价于 `npm run dsh:check`，不是启动服务器。
- `npm run dev` 只 watch 三个核心测试文件，不覆盖全量。
- 跳过的用例不算验证通过。默认运行会跳过需要浏览器、DSH SDK、Directus 或验收环境的用例。
- 提交前至少运行 `npm run dsh:check` 和受影响的测试文件；跨文件行为改动运行 `npm test`。

## 测试环境

- 浏览器用例：设置 `KAMI_BROWSER_TEST_MODULE`（playwright-core 路径）和 `KAMI_REACT_DIRECTORY`，未设置时整条用例跳过。
- DSH SDK 用例：`DSH_TEST_LLM_MODULE` 指向同版本 SDK 的 `lib/index.js` 文件 URL。
- Directus 集成：`KAMI_STORE=directus`；部分 API 端到端还需 `KAMI_API_E2E=1`。
- 验收用例：`KAMI_ACCEPTANCE=1`，会写项目数据，只在明确需要时运行。
- 模型协议由 `tests/setup-env.mjs` 默认设为 `openai`，不要依赖本机 `data/runtime/provider.json` 的用户配置。
- 测试使用临时目录和隔离数据库，不读写真实 `$DSH_HOME` 数据。

## 代码约定

- 匹配现有风格：双引号、分号、2 空格缩进、`node:` 前缀、ESM 具名导出。仓库没有 lint/format 配置，改动保持局部一致。
- 标识符与内部字段用英文；用户可见文案、注释和测试名沿用简体中文。
- 优先复用 `src/` 已有能力；DSH 适配放 `dsh/`，业务逻辑不要堆进 UI 或适配层。不要为单次改动新增抽象层。
- 依赖固定为精确版本（见 `package.json` 与 lockfile）。新增依赖先说明必要性，更新锁文件后提交；不要引入 TypeScript、打包器或前端框架。
- 新增或调整 `@deepseek-ai/*` 导入时，同步在 `package.json` 的 `peerDependencies` 和 `peerDependenciesMeta` 中登记为可选 peer；`scripts/check-bundle.mjs` 会对它检查的入口文件强制这一点，其他入口也按同样约定登记。
- 新增要随包发布的文件时检查 `package.json` 的 `files` 白名单，并用 `npm pack --dry-run` 核对。
- 文档默认中文。README 放概览与入口，细节更新到 `docs/DSH.md`；兼容性变更同步 `docs/compatibility-ci.md` 和对应版本记录。

## 不可破坏的约束

- **业务入口**：页面与 agent 都通过 `dsh/workbench.mjs` 的 `assertOperation` 分发。只允许 `/api/` 操作并拒绝越界路径；非人类调用只能读或执行白名单操作，批准、正式采纳、激活、删除等必须由用户发起（工作台或 `/kami` 命令），模型工具不能执行。不要放宽这些检查。
- **工作区边界**：`workspace-files.mjs` 只接受工作区内的相对路径，拒绝绝对路径、`..` 和逃逸链接。不要绕过它直接读写文件。
- **原件只读**：关联术语、TM、指南和参考资料不移动、不改写原件；导出默认不覆盖已有同名文件，只有用户在工作台确认后才可以覆盖非原件文件。已关联资源原件、本批次原文和 `.kami/` 配置任何情况下都不覆盖，Agent 工具只能报告同名冲突。派生编译产物写到 `.kami/compiled/`。
- **人机分工**：机器稿不能当作人工终稿；学习版本必须由用户激活；不要把自动结果写入正式资产库。
- **模型与密钥**：模型调用经过 DSH 模型服务。Kami 任务模型默认跟随 DSH 会话模型，用户可在工作台单独指定并保存到本机 `runtime/model-route.json`；不得另存 API Key。不要把 API Key 写入源码、日志、测试或提交内容；历史服务版的 DPAPI 密钥文件（`data/runtime/*.dpapi`）同样不提交。
- **运行方式**：不修改 `app.asar` 或 `node_modules`，插件安装与更新走 DSH 插件管理；不启动独立后端，不通过网络、浏览器或 shell 绕过业务工具。
- **兼容窗口**：`engines.dsh` 与全部 DSH peer（当前 10 个）的范围必须一致。当前 `>=0.2.2-rc.2 <0.2.3-0` 不要单方面放宽；扩大范围需要真实启动与回归证据，并同步测试、`docs/compatibility-ci.md` 和 `docs/DSH.md`。
- **版本同步**：改 `package.json` 版本时同步 `package-lock.json`；`tests/dsh-runtime-compatibility.test.mjs` 会断言两者一致。
- **本地产物**：`data/`、`.cache/`、`tmp/`、`outputs/`、`output/`、`.playwright-mcp/` 和 `directus/.env` 等不提交；`outputs/` 只放用户需要保留的交付物。

## UI 改动

- 工作台 UI 在 `dsh/client.js`，沿用现有 DSH 主题变量与组件风格，同时检查宽窄布局。
- 改 UI 必须真实渲染并查看截图确认，不能只靠单测、DOM 断言或代码推断；有条件时在真实 DSH 中验收。
- 页面与 agent 必须调用同一业务操作，不要把业务逻辑复制到页面侧。

## 完成标准

- 改动可追溯到请求，diff 不夹带无关格式化、重构或死代码清理。
- 新增或修复行为有测试覆盖；相关测试通过，跳过项说明原因而不是当作通过。
- 受影响文档已更新；版本、锁文件和兼容范围如需变更已同步。
- 报告结果时区分“已验证”和“未验证”：没有运行的测试、没有截图确认的 UI、没有复现的环境问题都要明说。
