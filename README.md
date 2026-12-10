# CLI-Anything for DSH

把一个软件、一个开源项目或一个内部工具，变成 agent 能直接调用的命令行接口。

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
- 首次使用按 commit 拉取（raw.githubusercontent.com），之后走本地缓存
- 离线也能用（有旧缓存就退回旧缓存）
- 想跟新版：`cli_anything_refresh`，不用等插件发版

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
