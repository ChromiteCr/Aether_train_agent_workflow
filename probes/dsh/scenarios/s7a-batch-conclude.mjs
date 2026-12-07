// 场景 7a：同一条回复里两个工具调用。只调用 concludeTurn()，同一条回复里的第二个调用照常放行。
import { makeDrive } from './_batch-turn.mjs'
export { respond } from './_batch-turn.mjs'
export const drive = makeDrive('conclude')
