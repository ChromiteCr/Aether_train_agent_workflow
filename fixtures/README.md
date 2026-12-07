# 回放素材

从真实运行里录下来的事件流，给假驱动回放和契约测试用。

| 文件 | 来源 |
|---|---|
| `dsh-0.2.2-rc.5/single-line.session.jsonl` | `probes/dsh` 的场景 `s6-fixture`：dsh 0.2.2-rc.5 接本地假模型跑出的一条完整线路，四站四轮。一行一个 dsh 会话事件，原样保留，只把工作目录换成了 `/workspace`。 |

模型的回答是剧本，事件是 dsh 真实产生的。重新录制：

```bash
cd probes/dsh && pnpm install && node run.mjs s6-fixture
```

产物在 `probes/dsh/.tmp/s6-fixture/session.jsonl`。
