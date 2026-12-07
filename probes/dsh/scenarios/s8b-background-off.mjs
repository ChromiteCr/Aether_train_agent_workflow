// 场景 8b：同样的剧本，但关掉 bash 的后台运行和超时转后台。
export { respond, drive } from './_background.mjs'
export const timeoutMs = 120_000
export const patch = `
- id: tool-bash
  config:
    enableRunInBackground: false
    promoteOnTimeout: false
`
