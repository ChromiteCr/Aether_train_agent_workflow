// 场景 7b：同一条回复里两个工具调用。调用 concludeTurn() 之后，拒绝直到这一轮结束前的所有调用。
import { makeDrive } from './_batch-turn.mjs'
export { respond } from './_batch-turn.mjs'
export const drive = makeDrive('deny')
