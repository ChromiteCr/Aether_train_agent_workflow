// 场景 0：让模型只回一句话，目的是看 dsh 发给模型的请求长什么样，
// 尤其是工具清单和 todo 工具的参数。

export function respond() {
  return { text: '收到。' }
}

export async function drive(api, findings) {
  const [cwd] = JSON.parse(process.env.AETHER_PROBE_WORKDIRS)
  const { agent } = await api.createAgent(cwd)
  findings.agentKeys = Object.keys(agent)
  findings.sessionKeys = Object.keys(agent.session)
  findings.sessionProto = Object.getOwnPropertyNames(Object.getPrototypeOf(agent.session))
  api.send(agent, '你好')
  await agent.whenIdle()
  findings.status = agent.status
  findings.sessionSeq = agent.session.seq
  findings.eventTypes = api.eventsOf(agent).map((event) => event.type)
}
