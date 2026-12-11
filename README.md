# CLI-Anything for DeepSeek Harness

把**任意软件、开源项目或内部工具**变成 agent 能直接调用的命令行接口 —— 不用截图、不用点鼠标、不用等别人写 SDK。

这个插件把上游 [HKUDS/CLI-Anything](https://github.com/HKUDS/CLI-Anything) 的 **7 阶段构建规程**带进 DSH，
外面补了一层 DSH 适配：平台映射、环境前提、九条实战坑、验收清单。装上之后，你只要说一句
「用 cli-anything 给 `某个软件` 造个 CLI」，agent 就会读源码、设计命令组、写实现、写测试、生成技能文档。

> **English summary** — Brings the CLI-Anything 7-phase playbook into DSH as a runtime skill, plus a DSH
> adapter and nine pitfalls found in two real builds. The playbook is fetched at a pinned commit and
> cached, so the package ships the adapter (not a fork) and works offline after the first fetch.
> Requires DSH `>= 0.2.0`. Registers one skill (`cli-anything`) and two tools
> (`cli_anything_status`, `cli_anything_refresh`).

---

## 它解决什么问题

Agent 会推理，但**不会用真正的专业软件**：GIMP、Blender、LibreOffice、剪映、某台仪器自带的客户端。
现在的替代方案都有毛病：

| 现有做法 | 问题 |
|---|---|
| 截屏 + 点鼠标（GUI 自动化） | 分辨率/主题/弹窗一变就崩，慢，且不可复现 |
| 只用软件公开的 API | 大多数桌面软件根本没有 |
| 让 AI「重写一遍」这个软件 | 做出来是个玩具，90% 能力丢了 |

CLI-Anything 的路子是第四条：**给真实软件写一层结构化的命令行外壳**，agent 用命令驱动它，
渲染/导出仍然交给软件本体。这条路上最难的从来不是技术，而是**方法**——
先分析什么、命令组怎么切、测试要验到什么程度、什么样的失败是「假成功」。
这个插件把那段方法固化下来，并让 DSH 的 agent 每次都能照着走。

---

## 工作原理

### 组成

| 部件 | 是什么 | 在哪 |
|---|---|---|
| 技能 `cli-anything` | 技能正文 = **DSH 适配层** + **上游 7 阶段规程** | 运行时由 `ctx.skills.registerProvider` 提供 |
| 工具 `cli_anything_status` | 看锁定 commit、缓存状态、由哪个镜像提供、路径大小 | `lib/index.js` |
| 工具 `cli_anything_refresh` | 拉取上游新 commit，重建技能内容 | `lib/index.js` |
| 适配层 | 平台映射 / 环境前提 / 九条坑 / 验收清单 / 网络说明 | `lib/adapter.md`（随包，永远在） |
| 缓存 | 上游三份文档 + 元数据 | `~/.dsh/plugins-data/dsh-cli-anything/` |

### 一次调用的完整时间线

```
DSH 启动
  └─ apply()
       ├─ ctx.tools.register(cli_anything_status, cli_anything_refresh)
       ├─ ctx.skills.registerProvider('cli-anything')      ← 不阻塞启动
       └─ 缓存为空？ → 旁路预热一次（失败也不影响启动）

agent 调用 skill('cli-anything')
  └─ provider.get(candidate)
       └─ ensureDocs(cacheDir, PIN)
            ├─ 命中（commit 一致） → 直接读文件，0 网络
            └─ 未命中 → 镜像链逐个试（12s/请求）
                         ├─ 成功 → 三份文件原子写入 + meta.json
                         └─ 全失败且已有旧缓存 → 退回旧缓存并注明
  └─ 技能正文 = lib/adapter.md + HARNESS.md  ← 交给模型
       └─ agent 按 7 阶段在你指定的目录里造 CLI
```

### 为什么用「provider」而不是静态技能

静态技能必须在 `apply()` 里给出完整正文，那就意味着**把上游文档拷进包里**，从此和上游分家。
provider 允许 `list()` / `get()` 异步加载，于是可以：

- **pin 住一个 commit**，但你随时能 `cli_anything_refresh` 换到新的
- 首次加载才联网，**之后 0 网络**；断网时用旧缓存继续干活
- 插件包只有 16.5 kB，而不是把 36 KB 上游文档 + 模板打包进来

代价是第一次加载技能要等一次网络（约 1–2 秒），之后没有成本。

### 技能正文里到底有什么

**第一部分：DSH 适配层**（原创，`lib/adapter.md`）

| 小节 | 内容 |
|---|---|
| 平台映射 | Claude Code 的写法 → DSH 的等价物（`ops_bash` / 文件工具 / `todo_write` / 后台任务 / 测试命令） |
| 环境前提 | 开工前必须查的解释器、依赖、后端可执行文件 |
| **九条实战坑** | 见下表，全部来自真实构建 |
| 验收清单 | 一个 harness 算不算「做完了」的 8 条硬指标 |
| 网络与镜像 | 拉不到规程时怎么判断是 404 还是网络问题 |

**第二部分：上游 7 阶段规程**（`HARNESS.md`，Apache-2.0，按 pin 拉取）

| 阶段 | 产出 | 关键点 |
|---|---|---|
| 1 分析 | `<SOFTWARE>.md` | 找出真正的后端引擎、把 GUI 动作映射到 API、确认数据模型 |
| 2 设计 | 命令组设计 | 有状态 REPL / 一次性子命令（推荐两者都要）、`--json` 契约、状态放哪 |
| 3 实现 | `cli_anything/<sw>/` | 先数据层 → 探针命令 → 变更命令 → 后端绑定 → 渲染/导出 → session/undo → REPL |
| 4 规划 | `tests/TEST.md` | **先写测试计划再写代码**：单测清单 + E2E 场景 + 真实工作流 |
| 5 实现测试 | `test_core.py` / `test_full_e2e.py` | 单测不依赖后端；E2E **必须真的调后端**，缺后端是失败不是跳过 |
| 6.5 技能文档 | `skills/cli-anything-<sw>/SKILL.md` | 让别的 agent 能发现并使用你造的 CLI |
| 7 安装 | `pip install -e .` | PEP 420 命名空间包，多个 harness 共存互不冲突 |

### 九条实战坑

来自两次真实构建：`pypdf`（库型后端，22 个测试）与 `ffmpeg`（真后端型，21 个测试，含中文路径）。

| # | 坑 | 为什么危险 |
|---|---|---|
| 1 | undo 快照取在写入**之后** | 背下来的是改后状态，`undo` 等于没做；单测抓不到，只有 E2E 能抓 |
| 2 | 空内容算成 1 个字符 | `"\n".join(...)` 把页分隔符算进长度，报告 `chars: 1` |
| 3 | 相对导入写成 `from utils.x` | 源码目录能跑，`pip install` 后必崩 |
| 4 | `cli_anything/` 多放 `__init__.py` | 命名空间包被破坏，多个 harness 互相顶掉 |
| 5 | Windows 编码 | cp936 控制台 + 非 ASCII 路径 → 乱码或崩溃 |
| 6 | 依赖缺失时静默降级 | 返回空结果让上层以为成功，比报错更糟 |
| 7 | 输出到输入文件 | ffmpeg 直接拒绝；必须临时文件 + 原子替换 |
| 8 | **静默截断的假成功** | 请求 99 秒、素材只有 2 秒，ffmpeg 成功返回 2 秒 |
| 9 | 临时文件不收尾 | 跑几十次后留下垃圾，还让下一次读到脏数据 |

---

## 安装

需要 **DSH 0.2.0+**（`engines.dsh`；低于此版本会被插件管理器拒绝）。

```bash
# 从 npm（推荐）
dsh plugin add dsh-cli-anything

# 或直接从 GitHub
dsh plugin add github:silverwolf2me/dsh-cli-anything
```

装完重启 DSH。卸载：在 DSH 的 **Plugins** 页面移除本包，技能与工具会随之注销。

### 装完怎么确认

1. **Plugins 页面**：`CLI-Anything` 这一行是开启状态，有标题、描述和图标
2. **技能目录**：新会话里应该出现 `cli-anything`
3. **让 agent 自查**：说「跑一下 `cli_anything_status`」，输出里应有 `cached yes` 或提示首次会联网

---

## 使用

直接说人话：

> 用 cli-anything 技能给 `E:\某软件源码` 造一个 CLI，要能批量导出图片，并且带 `--json`。

agent 会：

1. 读源码，产出 `<SOFTWARE>.md`（引擎、意图→API 映射、数据模型）
2. 设计命令组（probe / mutate / export / session）
3. 实现 `cli_anything/<sw>/` 包与后端绑定
4. **先**写 `tests/TEST.md`，**再**写测试（单测 + 真后端 E2E）
5. 生成 `SKILL.md`，`pip install -e .` 装到 PATH
6. 用真实产物验证（魔数、时长、文件结构），并打印产物路径给你看

---

## 配置

改 `cordis.patch.yml`（或在 DSH 的设置界面里改插件 config）：

```yaml
- insert:
    - id: cli-anything
      name: 'dsh-cli-anything'
      config:
        commit: '34f519533bc175d2fe287ab8316b0dd99bb9cc43'   # 锁定上游 commit；留空=内置值
        cacheDir: ''                                          # 留空=~/.dsh/plugins-data/dsh-cli-anything
        mirrors:                                              # 填了就整条替换默认镜像链
          - 'https://ghproxy.net/https://raw.githubusercontent.com/{repo}/{commit}/{path}'
        register: true                                        # 是否注册技能
```

| 键 | 默认 | 说明 |
|---|---|---|
| `commit` | 内置 pin | 想跟上游最新就换；`cli_anything_refresh` 也能临时拉 |
| `cacheDir` | `~/.dsh/plugins-data/dsh-cli-anything` | 换目录后旧缓存不自动迁移 |
| `mirrors` | raw → jsDelivr → ghfast.top | 模板占位符 `{repo}` `{commit}` `{path}`；**非空即替换** |
| `register` | `true` | 关掉后只有工具可用，不注册技能 |

### 镜像与国内网络

默认按顺序试三个源，**任一个拿到整套文件就停**：

| # | 源 | 说明 |
|---|---|---|
| 1 | `raw.githubusercontent.com` | 官方源，国内常被墙 |
| 2 | `cdn.jsdelivr.net/gh` | GitHub 内容 CDN，多数网络可通 |
| 3 | `ghfast.top`（第三方加速代理） | 前两个都被 **连接重置** 时兜底；只转发公开文档的读取 |

结果记录在 `meta.json` 的 `source`，`cli_anything_status` 会显示 `served by` 是哪个域名。

第三个源是**第三方转发**，介意的话在 config 里写死前两个即可关掉：

```yaml
mirrors:
  - 'https://raw.githubusercontent.com/{repo}/{commit}/{path}'
  - 'https://cdn.jsdelivr.net/gh/{repo}@{commit}/{path}'
```

### 拉不到上游文档时会怎样

**技能不会消失。** 正文退化成只含内置适配层（约 7.6 KB：平台映射、环境前提、九条坑、验收清单），
上游 7 阶段规程留空并附一行提示。`cli_anything_status` 会显示 `cached no` 并给出重试方式。

这是 0.2.4 修掉的 bug：更早的版本在“无缓存 + 拉取失败”时会让技能从目录里整个消失，用户只看到
“技能不存在”，很难判断是网络问题。

> **jsDelivr 对新 commit 有索引延迟**：若把 pin 换成上游十几分钟内刚推的 commit，可能 raw 能取、
> jsDelivr 仍 404。这不是 pin 坏了 —— 等 5–15 分钟重试、锁稍老一点的 commit，或换成按需抓取的代理镜像。
> 旧缓存不受影响，技能照常可用。

---

## 网络与隐私

- **不收集任何数据**，没有遥测，没有 HTTP 路由，不接受外部请求
- **不需要任何凭据/token**（上游文档是公开的）
- 网络用途只有一处：首次（或换 commit 后）拉三份公开 markdown，约 40 KB
- 写入位置只有两处：缓存目录、以及 agent 造 CLI 时你自己指定的项目目录
- 后台只有一个**旁路预热**（缓存缺失时触发，失败静默，不阻塞启动）

---

## 已知限制

1. **上游会漂移**：规程是给 Claude Code 写的，适配层负责翻译；上游大改结构时需要跟进适配层
2. **首次要联网一次**：之后完全离线可用（旧缓存兜底）；**拉不到时技能仍在**，只是正文缩成适配层
3. **加载成本**：技能正文约 41k 字符（≈18–20k token），一次加载就是这个价；它省的是「反复翻上游文档」，
   不是单次成本。只在真要造 CLI 时加载
4. **效果取决于模型**：技能提供方法，实现质量仍取决于宿主模型与工具集
5. **产物依赖后端**：造出来的 CLI 需要目标机器装有对应软件（Blender / LibreOffice / ffmpeg…），插件不代装
6. **镜像有延迟**：刚推的 commit 在 CDN 上可能暂时取不到（见上）

---

## 与「CLI-Hub 客户端」类插件的分工

生态里有两类插件，别混：

| | hub 客户端类 | 本插件 |
|---|---|---|
| 解决的问题 | 别人**已经写好** CLI 了，怎么找到并安装 | **根本没有** CLI，怎么造一个 |
| 数据源 | 上游的 `registry.json`（现成 harness 清单） | 上游的 `HARNESS.md`（造的方法） |
| 典型用法 | 「列出能操作 GIMP 的 CLI 并安装」 | 「给这个没 CLI 的软件写一个」 |

两者互补：先找现成的，没有再自己造。

---

## 开发与发版

```bash
node --check lib/index.js          # 语法
npm pack --dry-run                 # 检查文件清单（应为 13 个文件）
```

改 pin：编辑 `lib/upstream.js` 的 `PINNED_COMMIT` → 本机 `dsh plugin` 重装验证 → 发版。

本机验证流程（已实测）：`plugin_manager install_bundle` 指向工作目录 → 技能与工具立即出现 →
`cli_anything_status` 显示缓存正常 → `cli_anything_refresh` 能重建 → 退出重进仍在。

发布命令（注意本机 npm registry 指向镜像源，需显式指定官方源）：

```bash
npm publish --registry=https://registry.npmjs.org/ --access public
```

---

## 授权与致谢

- 插件代码与适配层：**MIT**
- 上游 7 阶段规程与模板：来自 [HKUDS/CLI-Anything](https://github.com/HKUDS/CLI-Anything)，**Apache-2.0**，
  见 [`NOTICE`](NOTICE)；**不随包分发**，运行时按 pin 拉取并注明来源
- 图标：本项目原创
