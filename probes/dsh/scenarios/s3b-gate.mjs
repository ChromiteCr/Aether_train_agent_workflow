// 场景 3b：用闸门拒绝到站后的调用，靠模型自己结束本轮。
import { makeDrive } from './_station-turn.mjs'
export { respond } from './_station-turn.mjs'
export const drive = makeDrive('gate')
