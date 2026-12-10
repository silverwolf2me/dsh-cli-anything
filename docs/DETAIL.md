# CLI-Anything

![cli-anything](preview.svg)

把任意软件或代码库变成 agent 能用的 CLI。

## 技能：`cli-anything`

上游 7 阶段规程（锁定 commit）+ DSH 适配层。

| 阶段 | 产出 |
|---|---|
| 1 分析 | `<SW>.md`：引擎、意图→API 映射、数据模型 |
| 2 设计 | 命令组、状态模型、`--json` 契约 |
| 3 实现 | `cli_anything/<sw>/` 包 + 后端绑定 |
| 4 规划 | `tests/TEST.md` |
| 5 测试 | 单测 + 真实后端 E2E（不 skip） |
| 6.5 技能 | `skills/cli-anything-<sw>/SKILL.md` |
| 7 安装 | `pip install -e .` 装到 PATH |

## 工具

- `cli_anything_status` — 锁定 commit、缓存状态、路径大小
- `cli_anything_refresh` — 拉上游新 commit，重建技能

## 缓存

`~/.dsh/plugins-data/dsh-cli-anything/`：`HARNESS.md`、`QUICKSTART.md`、`CONTRIBUTING.md`、`meta.json`。
离线时退回旧缓存。
