// 跑一个探针场景：node run.mjs <场景名>
//
// 一个场景是 scenarios/<名字>.mjs，导出两样东西：
//   respond(request)      模型这一侧的剧本，在本进程的假模型里执行
//   drive(api, findings)  驾驶这一侧，在 dsh 进程里由探针插件执行
// 还可以导出 workdirs、timeoutMs、env、patch（追加到配置层末尾的 YAML）。
// 结果写到 .tmp/<名字>/：events.jsonl（dsh 里看到的事件）、requests.jsonl
// （dsh 发给模型的请求）、findings.json（场景自己记下的结论）、dsh.log。

import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { startFakeModel } from './fake-model.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const scenarioName = process.argv[2]
if (!scenarioName) {
  console.error('用法：node run.mjs <场景名>')
  process.exit(2)
}

const scenarioFile = path.join(here, 'scenarios', `${scenarioName}.mjs`)
const scenario = await import(pathToFileURL(scenarioFile).href)

const out = path.join(here, '.tmp', scenarioName)
fs.rmSync(out, { recursive: true, force: true })
fs.mkdirSync(out, { recursive: true })

// 隔离的 dsh 主目录：不读也不写用户自己的 ~/.dsh。
const home = path.join(here, '.home')
// dsh 把会话存在主目录里，会话 id 在整个主目录内不能重复。每次从空的开始，场景才能重跑。
for (const stale of ['sessions', 'storages']) fs.rmSync(path.join(home, stale), { recursive: true, force: true })
const profile = path.join(home, 'profiles', 'probe')
fs.mkdirSync(profile, { recursive: true })
fs.writeFileSync(
  path.join(profile, 'package.json'),
  JSON.stringify(
    { name: 'dsh-profile-probe', private: true, dependencies: {}, dsh: { profile: { bundles: ['@deepseek-ai/dsh-base'] } } },
    null,
    2,
  ),
)
if (!fs.existsSync(path.join(profile, 'cordis.patch.yml'))) fs.writeFileSync(path.join(profile, 'cordis.patch.yml'), '[]\n')

// 场景可以要一个或多个临时工作目录。
const workdirs = (scenario.workdirs ?? ['work']).map((name) => {
  const dir = path.join(out, name)
  fs.mkdirSync(dir, { recursive: true })
  return fs.realpathSync(dir)
})

const model = await startFakeModel({
  respond: scenario.respond,
  logFile: path.join(out, 'requests.jsonl'),
})

// 插件行的 name 必须是字面量的绝对路径，所以从模板生成一份实际使用的配置层。
const patchFile = path.join(out, 'probe.patch.yml')
fs.writeFileSync(
  patchFile,
  fs
    .readFileSync(path.join(here, 'probe.patch.yml'), 'utf8')
    .replace('__AETHER_PROBE_PLUGIN__', path.join(here, 'plugin', 'probe.ts')) +
    // 场景可以再追加几行自己的配置，例如关掉某个工具的某项能力。
    (scenario.patch ? `\n# —— 场景 ${scenarioName} 追加 ——\n${scenario.patch.trim()}\n` : ''),
)

const child = spawn(
  path.join(here, 'node_modules', '.bin', 'dsh'),
  ['probe', '--patch', patchFile],
  {
    cwd: workdirs[0],
    env: {
      ...process.env,
      DSH_HOME: home,
      DSH_TELEMETRY_MODE: 'DISABLED',
      DSH_TELEMETRY_DISABLED: '1',
      NO_PROXY: '127.0.0.1,localhost',
      no_proxy: '127.0.0.1,localhost',
      AETHER_FAKE_URL: model.url,
      AETHER_FAKE_KEY: 'not-a-real-key',
      AETHER_PROBE_SCENARIO: scenarioFile,
      AETHER_PROBE_OUT: out,
      AETHER_PROBE_WORKDIRS: JSON.stringify(workdirs),
      ...(scenario.env ?? {}),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  },
)
const log = fs.createWriteStream(path.join(out, 'dsh.log'))
child.stdout.pipe(log)
child.stderr.pipe(log)

const timeoutMs = scenario.timeoutMs ?? 60_000
const timer = setTimeout(() => {
  console.error(`场景 ${scenarioName} 超过 ${timeoutMs}ms，强行结束`)
  child.kill('SIGKILL')
}, timeoutMs)

const code = await new Promise((resolve) => child.on('exit', (exitCode, signal) => resolve(exitCode ?? signal)))
clearTimeout(timer)
await model.close()

const findingsFile = path.join(out, 'findings.json')
console.log(`场景 ${scenarioName}：dsh 退出 ${code}，模型请求 ${model.requests.length} 次`)
if (fs.existsSync(findingsFile)) console.log(fs.readFileSync(findingsFile, 'utf8'))
else console.log('没有 findings.json，见', path.join(out, 'dsh.log'))
process.exit(code === 0 ? 0 : 1)
