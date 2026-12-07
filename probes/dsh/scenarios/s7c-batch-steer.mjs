// 场景 7c：同一条回复里两个工具调用。在 7b 的基础上，到站的同一步里再送入一条中途指令。
import { makeDrive } from './_batch-turn.mjs'
export { respond } from './_batch-turn.mjs'
export const drive = makeDrive('steer')
