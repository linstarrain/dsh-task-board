# dsh-task-board

作者：芝士仓鼠鼠

给 [DSH（DeepSeek Harness）](https://github.com/deepseek-ai) 用的**独立悬浮任务看板小窗**：把一份任务 JSON 变成一块约 320×420 的小窗，可拖动、缩放、置顶、收起；不挤在 DSH 侧栏或会话里，主窗口只在侧栏留一个「📋 任务看板」小入口。

当前版本：**0.1.0**。

> 开发与实测环境：**Windows + DSH 桌面端 0.3.0-rc.3**。窗口助手用的是 PowerShell + Win32、窗口内核用 Edge / Chrome 的 `--app` 模式；其他系统未实测（没有窗口助手时看板页面仍可单独打开）。

## 怎么用

1. DSH 加载插件后，侧栏里会多一个 `📋 任务看板` 小按钮；点一下弹出独立小窗（已开着就唤起、聚焦）。
2. 小窗默认约 320×420，原生标题栏可拖动、四边可缩放；右上 `📌` 管置顶（默认开）、`⟳` 立即刷新、`▴` 收起成小条；位置、大小、置顶、收起状态都会记住。
3. 四组：**正在做 / 这两天 / 以后做 / 已完成**。点任务前面的方框 → 写回 JSON 并沉到底部「已完成」，左下出现「撤销」；点已完成里的方框 → 放回它原来所在的组。
4. 每条 hover 右侧有 `×`，点两下（第二下显示「删?」）才删除；删完也能撤销。底部输入框回车或点 `＋` 加到「这两天」。
5. 直接改任务 JSON（或别的程序写入），小窗约 1 秒内自动刷新，不会覆盖外部改动。

## 彩蛋与求 Star

- **小彩蛋**：打开看板时，**同一天最多中一次**（1/4 概率）会在底部冒一句小话；不弹窗、不发声、不挡输入。那一行点「不再显示」就永久关掉（几个插件共用开关 `dsh-egg:v1:off`）。
- **求 Star 小卡片**：只在**真的用起来之后**（加了一条 / 打勾 / 删了一条）提**至多一次**；卡片一亮就记住「已经提过」，刷新 / 重启不会再弹；点过「去点个 Star / 知道了」后写入 `dsh-star-prompt:v1:dsh-task-board` 和 `dsh-star-prompt:v1:shared`，装在一起的几个插件共用、以后都不再弹。

## 数据与状态

- 任务数据（唯一数据源，不另建副本）：默认 `$DSH_HOME/task-board/board.json`（`updated` + `groups[].items[]`，条目字段 `id/text/done`）。
- 小窗几何 / 置顶 / 原组记忆：`$DSH_HOME/task-board/state.json`；日志 `$DSH_HOME/task-board/debug.log`；临时浏览器配置 `$DSH_HOME/task-board/edge-profile/`。
- 以上运行数据都在 `.gitignore` 里排除，不会提交到仓库。

## 安装

> 前提：已安装 DSH 桌面端，并找到你的 profile 目录（默认 `$DSH_HOME/profiles/desktop/`，`$DSH_HOME` 默认是 `~/.dsh`）。

1. 把本仓库下载或克隆到任意目录，例如 `~/dsh-plugins/dsh-task-board`。
2. 编辑 profile 的 `package.json`：
   - 在 `dependencies` 里加入（路径换成你的实际目录）：
     ```json
     "dsh-task-board": "link:<你的插件目录绝对路径>"
     ```
   - 在 `dsh.profile.bundles` 数组里加入 `"dsh-task-board"`。
3. 让 profile 的 `node_modules` 里有一个 `dsh-task-board`：
   - 在 profile 目录运行 `npm install`；或者
   - 手动创建目录联接：
     - Windows：`mklink /J "node_modules\dsh-task-board" "<你的插件目录>"`
     - macOS / Linux：`ln -s "<你的插件目录>" node_modules/dsh-task-board`
4. **重启 DSH**，侧栏出现「📋 任务看板」按钮。

包里的 `cordis.patch.yml` 会自动插入插件，通常不需要在 profile 的 `cordis.patch.yml` 里重复写同 id 一条。想显式禁用时写：

```yaml
- id: dsh-task-board
  name: dsh-task-board
  disabled: true
```

**卸载**：删掉 profile `package.json` 里加的两处依赖 / bundle 及 `node_modules` 链接，重启 DSH。数据目录会保留，可自行删除。

## 环境变量

| 变量 | 作用 | 默认 |
| --- | --- | --- |
| `DSH_HOME` | DSH 主目录 | `~/.dsh` |
| `DSH_TASK_BOARD_DIR` | 状态 / 日志 / 浏览器配置目录 | `$DSH_HOME/task-board` |
| `DSH_TASK_BOARD_FILE` | 任务 JSON 路径 | `$DSH_HOME/task-board/board.json` |
| `DSH_TASK_BOARD_PORT` | 本机小窗服务起始端口（占用则顺延） | `38472` |
| `DSH_TASK_BOARD_BROWSER` | 指定 Edge / Chrome 可执行文件 | 自动找 |
| `DSH_TASK_BOARD_NO_HELPER` | `1` 时不起 Win32 窗口助手（只做无头排障） | 未设置 |

## 接口

- 本机回环 `http://127.0.0.1:38472/?t=<token>&wid=<窗口号>` 提供小窗页面与 `/api/board`、`/api/state`、`/api/toggle`、`/api/add`、`/api/delete`、`/api/restore`、`/api/moved`、`/api/action`、`/api/heartbeat`、`/api/closed`。
- DSH 同源桥接：`GET /dsh-task-board/info`、`POST /dsh-task-board/open`（侧栏按钮调用，让小窗唤起 / 聚焦）。

## 边界

- 不碰 DSH 本体 / `app.asar` / 语音插件；不改任何系统设置。
- 不自动弹窗：只有点侧栏入口或调用 `/open` 才弹。
- 外部程序直接写 JSON 时，若正好和窗口写撞车，按最后一次写入为准；窗口每次写前都会重读 JSON。

## 已知不足

- 只在 **Windows + DSH 0.3.0-rc.3** 上实测；窗口摆放、置顶、收起依赖 PowerShell 窗口助手，没装 PowerShell 或非 Windows 时只能手动在浏览器打开小窗页面。
- 默认只带四个标准组；外部写进 JSON 的其它分组会排在这四组后面显示。
- 任务条目的增删改会整份重写 JSON（先写临时文件再改名），没有多人同时写的锁。

## 许可

[MIT](./LICENSE)。随意使用、修改、再发布；欢迎 PR / issue。