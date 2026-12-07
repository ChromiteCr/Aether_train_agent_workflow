# dsh 能力探针

A0 用来回答"dsh 能不能支撑 Aether 的列车操作"的一组实验。结论写在
[设计文档](../../docs/superpowers/specs/2026-12-07-aether-design.md)的最后一节。

这里不属于仓库的 pnpm 工作区，要单独安装。dsh 锁定在 0.2.2-rc.5。

```bash
pnpm install
```

```bash
node run.mjs s1-shapes
```

## 它怎么跑

`run.mjs` 做三件事：在本进程里起一个按剧本回答的假模型（`fake-model.mjs`）；用一个隔离的
dsh 主目录（`.home/`，不碰 `~/.dsh`）启动 dsh，配置只有基础层加 `probe.patch.yml`；
dsh 里的探针插件（`plugin/probe.ts`）加载场景文件并驱动会话。

一个场景是 `scenarios/` 下的一个文件，导出两样东西：`respond` 是模型这一侧的剧本，
`drive` 是驾驶这一侧。产物在 `.tmp/<场景名>/`：

| 文件 | 内容 |
|---|---|
| `findings.json` | 场景自己记下的结论 |
| `events.jsonl` | dsh 里看到的全部事件 |
| `requests.jsonl` | dsh 发给模型的每一次请求，以及假模型的回答 |
| `dsh.log` | dsh 的标准输出和错误输出 |

不需要 API 密钥，不访问外网：模型是本机的假模型，配置层关掉了 dsh 的遥测和会话日志上传。

## 场景

| 场景 | 回答的问题 |
|---|---|
| `s0-tools` | dsh 发给模型的请求长什么样，工具清单里有什么 |
| `s1-shapes` | 会话事件、todo 更新、文件写入、命令行调用的形状 |
| `s2-gate` | 按住一次调用 75 秒再放行；拒绝一次调用；两种情形下叫停。约需两分钟 |
| `s3a-conclude` | 面对不肯停的模型，用 `exec.concludeTurn()` 强制每站一轮 |
| `s3b-gate` | 同上，改用闸门拒绝到站后的调用 |
| `s4-inject-fork` | 静止时注入、一轮中途转向、在轮次边界和中间分叉、分叉时换目录 |
| `s5-concurrent` | 两个会话同时跑在不同目录，互相越界写文件 |
| `s6-fixture` | 录一条完整线路，产出 `fixtures/` 里的回放素材 |
