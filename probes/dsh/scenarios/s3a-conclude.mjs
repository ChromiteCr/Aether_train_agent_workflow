// 场景 3a：用 exec.concludeTurn() 强制"每站一轮"。
import { makeDrive } from './_station-turn.mjs'
export { respond } from './_station-turn.mjs'
export const drive = makeDrive('conclude')
