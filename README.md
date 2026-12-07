# Aether

![version](https://img.shields.io/badge/version-A0-blue)
![last commit](https://img.shields.io/github/last-commit/ChromiteCr/Aether_train_agent_workflow)
![commit activity](https://img.shields.io/github/commit-activity/m/ChromiteCr/Aether_train_agent_workflow)
![stars](https://img.shields.io/github/stars/ChromiteCr/Aether_train_agent_workflow)

用铁路调度代替聊天框的 Agent 操作台。

主界面是一张线网图。每条线路是一个 Agent 从当前状态开往目标的路线，中间站是它拆出的子目标，列车是正在运行的 Agent。你在图上看它走到了哪，并直接操作它：停车、发车、给新指令、退回到任意已到的站重做。

## 现状

A0：立项与规格。已有事件模式、驱动接口和设计文档，还没有界面。

第一个入口做成 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（dsh）的插件。A0 用一组探针实测了它的能力：按住和拒绝工具调用、每到一站强制结束一轮、叫停、分叉和连续分叉、并行会话的目录隔离，都能做到；也找出了几处要绕开的地方（后台任务、同一条回复里的多个调用）。探针用的是按剧本回答的假模型，真实模型还没有跑。结论在设计文档的最后一节。

设计文档：[docs/superpowers/specs/2026-12-07-aether-design.md](docs/superpowers/specs/2026-12-07-aether-design.md)

## 词汇

| 词 | 意思 |
|---|---|
| 线网 | 所有线路组成的图，也就是主界面 |
| 线路 | 一个 Agent 从起点到终点的路线 |
| 起点站 | 出发时的仓库状态 |
| 终点站 | 目标 |
| 车站 | Agent 拆出的一个子目标（它的一条 todo） |
| 列车 | 一个正在运行的 Agent |
| 红灯 | 放在某站的信号，车到站必须停，等你发车 |
| 进站 | 把一条线路的成果合入你的分支 |

## 目录

```
packages/core          事件模式与领域类型（纯逻辑，无 I/O）
packages/driver-api    驱动接口：内核与某一种 Agent 之间的契约
fixtures/              从真实运行录下的事件流，回放用
probes/dsh             dsh 能力探针（不属于工作区，单独安装）
docs/                  设计文档
```

## 开发

需要 Node 24.9 以上和 pnpm。

```bash
pnpm install
```

```bash
pnpm test
```

```bash
pnpm typecheck
```

## 版本记录

| 版本 | 日期 | 变更内容 | 类型 |
|------|------|----------|------|
| A0 | 2026-12-07 | 立项：工作区骨架、设计文档、事件模式（含权限边界）与驱动接口、dsh 能力探针及结论 | milestone |
