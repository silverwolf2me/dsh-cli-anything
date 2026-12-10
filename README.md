# CLI-Anything for DSH

把一个软件、一个开源项目或一个内部工具，变成 agent 能直接调用的命令行接口。

## 安装

需要 DeepSeek Harness **0.2.0+**（`engines.dsh`）。

```bash
# 从 npm
dsh plugin add dsh-cli-anything

# 或直接从 GitHub
dsh plugin add github:silverwolf2me/dsh-cli-anything
```

装完重启 DSH，技能 `cli-anything` 与两个工具即刻可用；卸载时在 DSH 的 Plugins 页面移除本包即可，技能与工具会随之注销。

> 首次加载技能需要联网一次（按镜像链拉取上游规程）；之后全部走本地缓存，不再联网。

## 装上之后你得到什么

**一个技能：`cli-anything`**
它装的是上游 [HKUDS/CLI-Anything](https://github.com/HKUDS/CLI-Anything) 的 7 阶段规程
（读源码 → 设计命令组 → 实现 → 写测试 → 生成 SKILL.md），锁定在某个 commit，
外面包了一层 DSH 适配：平台映射、环境前提、九条实战坑、验收清单。

**两个工具：**

| 工具 | 作用 |
|---|---|
| `cli_anything_status` | 锁定的是哪个 commit、缓存有没有、路径与大小 |
| `cli_anything_refresh` | 拉取上游更新的 commit，重建技能内容 |

## 怎么用

直接说：

> 用 cli-anything 技能给 `E:\某软件源码` 造一个 CLI，要能批量导出。

技能会被加载，agent 按 7 个阶段干活：分析、设计、实现、写 TEST.md、写测试、生成 SKILL.md、装到 PATH。

## 为什么不是把上游文档打进包里

上游几乎每天在改。插件只存一个 commit 指针 + 缓存：
- 首次使用按 commit 拉取，之后走本地缓存（**之后每次调用都不联网**）
- 离线也能用（有旧缓存就退回旧缓存）
- 想跟新版：`cli_anything_refresh`，不用等插件发版

### 镜像回退（国内网络）

默认按顺序试两个源，**任意一个拿到整套文件就停**：

1. `https://raw.githubusercontent.com/{repo}/{commit}/{path}` —— 官方源，国内常被墙
2. `https://cdn.jsdelivr.net/gh/{repo}@{commit}/{path}` —— GitHub 内容 CDN，国内一般可通

拉取结果记在 `meta.json` 的 `source` 字段，`cli_anything_status` 会显示 `served by` 是哪个域名。
要换成自己的镜像，在 `cordis.patch.yml` 里给 `mirrors` 数组（**填了就替代默认链**）：

```yaml
mirrors:
  - 'https://ghproxy.net/https://raw.githubusercontent.com/{repo}/{commit}/{path}'
  - 'https://raw.githubusercontent.com/{repo}/{commit}/{path}'
```

模板占位符：`{repo}`、`{commit}`、`{path}`。四个镜像全失败时会报出每个 URL 的错误原因。

> **注意（也写进了技能正文）**：jsDelivr 对新 commit 有索引延迟——若把 pin 换成上游刚推十几分钟的 commit，
> 可能出现"raw 能取、jsDelivr 404"，此时 `cli_anything_refresh` 会报 `every mirror failed`。
> 这不是 pin 写坏了：等 5–15 分钟重试、锁一个稍老的 commit，或换按需抓取的代理镜像。旧缓存不受影响，技能照常可用。

## 九条实战坑（技能里也写了）

都来自两次真实构建（pypdf 库型、ffmpeg 后端型），不是抄来的清单：
undo 快照取错时点、空内容被算成 1 字符、相对导入写错层、命名空间包多放 `__init__.py`、
Windows 编码、依赖缺席要显式报错、就地覆盖被后端拒绝、静默截断的假成功、临时文件不收尾。

## 已知限制

- 生成出来的 CLI **依赖目标机器上的后端**（Blender / LibreOffice / ffmpeg…），插件不代装
- 上游规程是为 Claude Code 写的，本插件做了 DSH 映射；上游改结构后适配层可能要跟进
- 第一次使用需要网络；缓存目录 `~/.dsh/plugins-data/dsh-cli-anything`

## 授权

插件代码 MIT。上游规程与模板来自 HKUDS/CLI-Anything（Apache-2.0），见 `NOTICE`。
