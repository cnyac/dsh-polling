import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createTaskRecord, PollingTaskId, validateTaskInput } from '../src/domain.ts'
import { readStore, writeStore } from '../src/store.ts'

const BASE_INPUT = {
  name: '日报',
  cron: '0 9 * * *',
  prompt: '生成日报',
}

test('selected agent mode is canonicalized and stored on the task', () => {
  const validated = validateTaskInput({ ...BASE_INPUT, agentPreset: '  creative  ' })
  assert.ok(!('code' in validated))
  const task = createTaskRecord(
    PollingTaskId('task-1'),
    'session-1' as never,
    validated,
    '2026-08-21T00:00:00.000Z',
  )
  assert.equal(task.agentPreset, 'creative')
})

test('blank mode keeps deployment-default behavior', () => {
  const validated = validateTaskInput({ ...BASE_INPUT, agentPreset: '  ' })
  assert.ok(!('code' in validated))
  assert.equal(validated.agentPreset, undefined)
})

test('task store round-trips a mode and still accepts legacy tasks', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-polling-mode-'))
  const file = join(dir, 'tasks.json')
  try {
    const validated = validateTaskInput({ ...BASE_INPUT, agentPreset: 'ptc' })
    assert.ok(!('code' in validated))
    const task = createTaskRecord(
      PollingTaskId('task-2'),
      'session-2' as never,
      validated,
      '2026-08-21T00:00:00.000Z',
    )
    await writeStore(file, { version: 1, tasks: [task] })
    assert.equal((await readStore(file)).tasks[0]?.agentPreset, 'ptc')

    const legacy = JSON.parse(await readFile(file, 'utf8')) as { tasks: Array<Record<string, unknown>> }
    delete legacy.tasks[0]?.agentPreset
    await writeStore(file, legacy as never)
    assert.equal((await readStore(file)).tasks[0]?.agentPreset, undefined)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
