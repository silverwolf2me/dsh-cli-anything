# CLI-Anything × DeepSeek Harness — 适配层

本文件由 `dsh-cli-anything` 插件随包提供，和上游 `HARNESS.md` 拼在一起构成完整技能正文。
**先读本文件，再按 HARNESS.md 的 7 个阶段执行。** 上游规程是为 Claude Code 写的，下面这一节是它在 DSH 里的等价映射。

---

## 1. 平台映射（Claude Code → DSH）

| 上游写法 | DSH 里怎么做 |
|---|---|
| `/cli-anything <path>` 斜杠命令 | 直接说「用 cli-anything 技能给 <路径> 造一个 CLI」，技能会被加载 |
| `bash` / `cygpath` | `ops_bash`（本机是 MSYS bash，**不是** WSL；`cwd` 用 `E:/...` 或 `/e/...`） |
| 读文件 / 写文件 | `read` / `write` / `edit` 工具，不要用 `cat`/`sed` 去读 |
| 搜索 | `grep` / `glob` 工具（比 shell `grep` 快且不会被忽略规则影响） |
| 长任务 | `run_in_background` + `job_output`，超过 120 秒一律后台跑 |
| 计划 | `todo_write` 跟踪 7 个阶段，避免中途丢阶段 |
| 测试 | `python -m pytest <包目录> -q`，Windows 下必须带 `PYTHONIOENCODING=utf-8` |
| 安装 | `python -m pip install -e .`（**不要**用裸 `pip`，多版本解释器会装错） |

**PowerShell 不参与**：本 profile 只有 `ops_bash`。要原生 Windows 语义就用 bash 里包一层 `powershell -NoProfile -Command "..."`。

---

## 2. 环境前提（开工前先查，别假设）

```bash
python --version                 # 需要 3.10+
python -m pip --version
python -c "import click, pytest" # 缺就先装
where <目标软件的 CLI 或 exe>     # 后端必须真实存在
```

缺依赖就**先报给用户**，不要「优雅降级」成假实现 —— 上游规程明确禁止 toy implementation。

---

## 3. 九条实战坑（来自两次真实构建，全部踩过）

### 3.1 undo 快照必须取"改前"
先写文件再备份 = 背的是改后字节，`undo` 等于没做。正确形状是三段式：

```python
backup = session.begin(output)      # 写之前
try:
    payload = op(...)               # 真正写
except Exception:
    session.abort(backup)           # 失败清掉临时备份
    raise
session.commit(op, output, backup, details)
```

**单测覆盖不到这个 bug**，必须靠 E2E：改文件 → undo → 断言字节完全还原。

### 3.2 空内容不能算成 1 个字符
多页拼接时 `"\n".join(chunks)` 的 `len()` 会把页分隔符算成内容：2 个空页返回 `chars: 1`。
内容长度要独立计算：`len(text.strip())`，别用 `len(text)`。

### 3.3 相对导入写成 `..`，不要写 `utils.xxx`
`from utils.backend import x` 在源码目录能跑，`pip install` 之后必崩。包内一律：

```python
from ..utils.backend import x      # 不是 from utils.backend
```

### 3.4 `cli_anything/` 不能有 `__init__.py`
它必须是 PEP 420 命名空间包，否则多个 harness 装在同一环境会互相顶掉。子包 `cli_anything/<sw>/` 才放 `__init__.py`。

### 3.5 Windows 编码三件套
- 子进程：`subprocess.run(..., encoding="utf-8", errors="replace")`
- 环境：跑之前设 `PYTHONIOENCODING=utf-8`
- 测试：断言里不要依赖 locale 默认编码

**中文路径一定要测**：`E:\自创软件\...` 这种路径会暴露引号与编码问题，别只拿 `C:\Temp` 测。

### 3.6 依赖缺席要显式失败
后端找不到时抛出带安装指令的异常（`shutil.which` 为空 → 报「装什么、怎么装」），
不要 return 一个空结果让上层以为成功。E2E 测试里也**不许 skip**：缺后端就该红。

### 3.7 就地覆盖会被后端拒绝（ffmpeg 类）
`ffmpeg` 输出到输入文件会直接报 `Output ... same as Input`。统一走：

```python
in_place = out.resolve() == src.resolve()
target = out.with_name(f"{out.stem}.tmp{out.suffix}") if in_place else out
run_backend(..., target)
if in_place: os.replace(target, out)     # 成功后原子替换
```

失败路径要 `unlink(missing_ok=True)` 清掉临时文件。

### 3.8 静默截断是最危险的"成功"
请求 `--end 99` 但素材只有 2 秒，ffmpeg 会**成功**产出 2 秒的文件。对 agent 来说这是假成功。
写操作前先 probe 源时长，超界就报错并给出可用范围；返回体里带 `verified: true/false` 供上层判断。

### 3.9 临时文件要能自证清掉
concat 的播放列表、渲染的 tmp 文件，都用 `try/finally` 删；E2E 里断言「临时文件不存在」，
否则跑几十次会留下垃圾，还会让下一次运行读到脏数据。

---

## 4. 每个 harness 的验收清单

- [ ] `cli-anything-<sw> --help` 有命令组，且 `--json` 存在
- [ ] 每个写命令都有 `-o/--output`，失败时非零退出且 stderr 可读
- [ ] `--session` + `undo` 能逐字节还原（E2E 断言）
- [ ] 至少一条 E2E **真的调用后端**，并校验产物特征（魔数 / 时长 / 文件结构）
- [ ] 单元测试不依赖后端；E2E 不 skip
- [ ] `SKILL.md` 写在 `skills/cli-anything-<sw>/SKILL.md`，含 YAML frontmatter
- [ ] `README.md` 写清安装与最小示例
- [ ] 非 ASCII 路径跑通过一次

---

## 5. 交付与授权

- 生成的 CLI 归使用者所有；上游 `HARNESS.md` 与模板来自 [HKUDS/CLI-Anything](https://github.com/HKUDS/CLI-Anything)（Apache-2.0），对外分发时保留出处与 NOTICE。
- 本插件锁定了上游 commit（见 `cli_anything_status`）。上游有更新时用 `cli_anything_refresh` 拉新版本，不要手改缓存文件。
- 别把"上游文档 + 模板"整体复制成自己的仓库再号称原创 —— 这是许可证和信誉的双重问题。

---

## 6. 网络与镜像（拉不到规程时先看这里）

技能正文 = 本适配层（随包，永远在）+ 上游 `HARNESS.md`（首次使用联网拉一次，之后读本地缓存，**0 网络**）。

**拉取顺序**：`raw.githubusercontent.com` → `cdn.jsdelivr.net/gh`。任一源拿到整套文件即停；`cordis.patch.yml` 里的 `mirrors` 数组填了就整条替换默认链。

### 敲黑板：jsDelivr 对新 commit 有索引延迟

如果你（或用户）把锁定的 commit 换成**上游几十分钟内刚推的**那一个，会出现：

- `raw.githubusercontent.com` 能取到
- `cdn.jsdelivr.net` 还是 404（CDN 尚未索引该 commit）

此时工具会报 `every mirror failed for <sha>`。**这不是 pin 写错了，也不是插件坏了。**

正确处置，按成本从低到高：

1. **等 5–15 分钟后重试**（大多数情况这一步就够了）
2. 把 pin 换成稍老一点的 commit
3. 换一个**按需抓取**的代理镜像，例如 `https://ghproxy.net/https://raw.githubusercontent.com/{repo}/{commit}/{path}`，写进 `mirrors`
4. 网络整体不通时（超时 / DNS / `ENOTFOUND`）：让用户开代理，或只保留一个可达镜像

### 失败症状 → 原因

| 症状 | 多半是 |
|---|---|
| 所有源都 404 | commit 写错，**或该 commit 太新未被 CDN 索引** |
| 全部超时 / `fetch failed` | 到 GitHub 的网络不通（国内常见），需要代理或镜像 |
| 401 / 403 | 代理拦截、限流或鉴权页 |
| 拉下来的内容不像规程（缺 "Phase 1"） | 镜像返回了错误页，换镜像 |

### 拉取失败时不要做的事

- **不要删缓存**。旧缓存还能用：工具会返回 `ok:false` 并说明"本地仍有缓存，技能继续用旧版本"，这比没有规程强。
- **不要为了绕过网络问题重写技能正文**，也不要手改 `~/.dsh/plugins-data/dsh-cli-anything/` 里的文件 —— 下次 refresh 会覆盖。
- 缓存目录：`~/.dsh/plugins-data/dsh-cli-anything/`，`meta.json` 记着 `commit`、`source`（哪个镜像）、`fetchedAt`。
