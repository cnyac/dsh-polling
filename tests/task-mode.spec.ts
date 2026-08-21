import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createTaskRecord, PollingTaskId, validateTaskInput, validateTaskPatch } from '../src/domain.ts'
import { readStore, writeStore } from '../src/store.ts'
import { TaskService } from '../src/task-service.ts'
import { PollingService } from '../src/service.ts'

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

test('task registry atomically replaces the session when mode changes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-polling-switch-'))
  const file = join(dir, 'tasks.json')
  try {
    const input = validateTaskInput({ ...BASE_INPUT, agentPreset: 'standard' })
    assert.ok(!('code' in input))
    const id = PollingTaskId('task-switch')
    const task = createTaskRecord(id, 'session-old' as never, input, '2026-08-21T00:00:00.000Z')
    const tasks = new TaskService(file)
    await tasks.init()
    await tasks.create(task)

    const patch = validateTaskPatch({ agentPreset: '  code  ' })
    assert.ok(!('code' in patch))
    const updated = await tasks.update(id, patch, 'session-new' as never)
    assert.ok(!('code' in updated))
    assert.equal(updated.agentPreset, 'code')
    assert.equal(updated.sessionId, 'session-new')

    const stored = await readStore(file)
    assert.equal(stored.tasks[0]?.agentPreset, 'code')
    assert.equal(stored.tasks[0]?.sessionId, 'session-new')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('editing mode moves future runs to a fresh session and keeps old history', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-polling-service-switch-'))
  try {
    const tasks = new TaskService(join(dir, 'tasks.json'))
    await tasks.init()
    const input = validateTaskInput({ ...BASE_INPUT, agentPreset: 'standard' })
    assert.ok(!('code' in input))
    const id = PollingTaskId('task-service-switch')
    await tasks.create(createTaskRecord(id, 'session-old' as never, input, '2026-08-21T00:00:00.000Z'))

    const attached: string[] = []
    const titles: string[] = []
    let createdSession = ''
    let drives = 0
    const workspace = {
      id: 'workspace-polling',
      attachSession: async (sessionId: string) => { attached.push(sessionId) },
      detachSession: async () => undefined,
    }
    const previousAgent = { status: 'idle', session: { id: 'session-old' } }
    const ctx = {
      agents: {
        get: (sessionId: string) => sessionId === 'session-old' ? previousAgent : undefined,
        create: async (options: { sessionId: string; setup?: (ctx: unknown) => Promise<void> }) => {
          createdSession = options.sessionId
          await options.setup?.({})
          return {
            agent: { status: 'idle', session: { id: options.sessionId } },
            dispose: async () => undefined,
          }
        },
      },
      get: (name: string) => ({
        agentPresets: {
          resolve: async (preset?: string) => ({ id: preset ?? 'standard' }),
          mount: async () => undefined,
        },
        workspaceRegistry: {
          resolveByPath: async () => workspace,
        },
        sessionTitle: {
          rename: (_session: unknown, title: string) => { titles.push(title) },
        },
      } as Record<string, unknown>)[name],
      logger: { warn: () => undefined },
    }
    const scheduler = { requestDrive: () => { drives++ } }
    const service = new PollingService(ctx as never, tasks, scheduler as never, dir, false)

    const result = await service.update(id, { agentPreset: 'code' })
    assert.ok(!('code' in result))
    assert.equal(result.agentPreset, 'code')
    assert.equal(result.sessionId, createdSession)
    assert.notEqual(createdSession, 'session-old')
    assert.deepEqual(attached, [createdSession])
    assert.deepEqual(titles, ['日报', '日报 · 模式切换前历史'])
    assert.equal(drives, 1)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('editing mode is rejected while the task is running', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-polling-service-running-'))
  try {
    const tasks = new TaskService(join(dir, 'tasks.json'))
    await tasks.init()
    const input = validateTaskInput({ ...BASE_INPUT, agentPreset: 'standard' })
    assert.ok(!('code' in input))
    const id = PollingTaskId('task-service-running')
    await tasks.create(createTaskRecord(id, 'session-running' as never, input, '2026-08-21T00:00:00.000Z'))
    let creates = 0
    const ctx = {
      agents: {
        get: () => ({ status: 'running', session: { id: 'session-running' } }),
        create: async () => { creates++; throw new Error('must not create') },
      },
      get: () => undefined,
      logger: { warn: () => undefined },
    }
    const service = new PollingService(ctx as never, tasks, { requestDrive: () => undefined } as never, dir, false)
    const result = await service.update(id, { agentPreset: 'minimal' })
    assert.ok('code' in result)
    assert.equal(result.code, 'task_running')
    assert.equal(creates, 0)
    assert.equal(tasks.get(id)?.sessionId, 'session-running')
    assert.equal(tasks.get(id)?.agentPreset, 'standard')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
