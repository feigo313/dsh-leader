import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** 插件自身的源码：入口、客户端、lib/ 下全部模块。 */
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const SOURCES = [
  'index.js',
  'client.js',
  ...readdirSync(join(ROOT, 'lib'))
    .filter((name) => name.endsWith('.js'))
    .map((name) => 'lib/' + name),
]

const read = (file) => readFileSync(join(ROOT, file), 'utf8')

test('插件源码永不调用官方团队开关 setEnabled', () => {
  for (const file of SOURCES) {
    assert.equal(/\.setEnabled\s*\(/.test(read(file)), false, file + ' 不得调用 .setEnabled(...)')
  }
})

test('客户端不再依赖 remote.agentTeams：既不读也不写', () => {
  const client = read('client.js')
  assert.equal(/remote\.agentTeams/.test(client), false)
  assert.equal(/agentTeams\s*\.\s*set/.test(client), false)
})

test('HTTP /session 只读 runtime.teamMode，不写官方开关', () => {
  const api = read('lib/http-api.js')
  assert.match(api, /runtime\.teamMode\(sessionId\)/)
  assert.match(api, /teamMode: teamModeOf\(sessionId\)/)
  assert.equal(/\.setEnabled\s*\(/.test(api), false)
})
