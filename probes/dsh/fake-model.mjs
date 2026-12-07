// 本地假模型：一个按剧本回答的 OpenAI 兼容接口（/chat/completions）。
// 用来让 dsh 跑可重复、不花钱的脚本化会话。只绑定 127.0.0.1。
//
// respond(request) 收到 { messages, tools, model, body }，返回
//   { text?: string, toolCalls?: [{ name, args }] }
// 没有状态：剧本应当只根据 messages 决定回答，这样重试和分叉都能得到正确结果。

import http from 'node:http'
import fs from 'node:fs'

let callSeq = 0

function chunk(model, delta, finishReason = null, usage) {
  return {
    id: 'chatcmpl-fake',
    object: 'chat.completion.chunk',
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{ index: 0, delta, finish_reason: finishReason }],
    ...(usage ? { usage } : {}),
  }
}

export function startFakeModel({ respond, logFile, port = 0 }) {
  const requests = []
  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url.endsWith('/models')) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ object: 'list', data: [{ id: 'fake-model', object: 'model' }] }))
      return
    }
    if (req.method !== 'POST' || !req.url.endsWith('/chat/completions')) {
      if (logFile) fs.appendFileSync(logFile, JSON.stringify({ unexpected: `${req.method} ${req.url}` }) + '\n')
      res.writeHead(404, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { message: `fake model: no route ${req.method} ${req.url}` } }))
      return
    }
    let raw = ''
    req.on('data', (part) => (raw += part))
    req.on('end', async () => {
      const body = JSON.parse(raw)
      const record = { at: Date.now(), url: req.url, body }
      requests.push(record)
      let answer
      try {
        answer = await respond({ messages: body.messages ?? [], tools: body.tools ?? [], model: body.model, body })
      } catch (error) {
        answer = { text: `fake model script error: ${error.message}` }
      }
      record.answer = answer
      if (logFile) fs.appendFileSync(logFile, JSON.stringify(record) + '\n')

      const toolCalls = (answer.toolCalls ?? []).map((call, index) => ({
        index,
        id: `call_${++callSeq}`,
        type: 'function',
        function: { name: call.name, arguments: JSON.stringify(call.args ?? {}) },
      }))
      const finish = toolCalls.length > 0 ? 'tool_calls' : 'stop'
      const usage = { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 }
      const model = body.model ?? 'fake-model'

      if (!body.stream) {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({
            id: 'chatcmpl-fake',
            object: 'chat.completion',
            created: Math.floor(Date.now() / 1000),
            model,
            choices: [
              {
                index: 0,
                message: {
                  role: 'assistant',
                  content: answer.text ?? null,
                  ...(toolCalls.length ? { tool_calls: toolCalls.map(({ index: _i, ...rest }) => rest) } : {}),
                },
                finish_reason: finish,
              },
            ],
            usage,
          }),
        )
        return
      }

      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
      })
      const send = (payload) => res.write(`data: ${JSON.stringify(payload)}\n\n`)
      send(chunk(model, { role: 'assistant', content: '' }))
      if (answer.text) send(chunk(model, { content: answer.text }))
      for (const call of toolCalls) send(chunk(model, { tool_calls: [call] }))
      send(chunk(model, {}, finish, usage))
      res.write('data: [DONE]\n\n')
      res.end()
    })
  })

  return new Promise((resolve) => {
    server.listen(port, '127.0.0.1', () => {
      const { port: actual } = server.address()
      resolve({
        url: `http://127.0.0.1:${actual}/v1`,
        requests,
        close: () => new Promise((done) => server.close(done)),
      })
    })
  })
}

/** 这段对话里助手已经说过几次话。剧本常用它决定"现在演到第几步"。 */
export function assistantTurns(messages) {
  return messages.filter((message) => message.role === 'assistant').length
}

/** 最后一条用户消息的文字。 */
export function lastUserText(messages) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]
    if (message.role !== 'user') continue
    if (typeof message.content === 'string') return message.content
    if (Array.isArray(message.content)) {
      return message.content.map((part) => (typeof part === 'string' ? part : (part.text ?? ''))).join('')
    }
  }
  return ''
}
