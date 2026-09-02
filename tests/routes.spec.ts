import assert from 'node:assert/strict'
import test from 'node:test'
import { registerPollingRpc, registerPollingRpcLifecycle } from '../src/routes.ts'

test('missing connection fails loudly instead of silently dropping the web route', () => {
  const ctx = { get: () => undefined }
  assert.throws(
    () => registerPollingRpc(ctx as never, {} as never),
    /connection injection completed without a connection service/,
  )
})

test('connection lifecycle waits for the service and registers /polling once', async () => {
  const calls: Array<{ channel: string; label: string }> = []
  let disposerCalled = false
  const connection = {
    rpc: {
      handle: (channel: string) => {
        calls.push({ channel, label: '' })
        return async () => { disposerCalled = true }
      },
    },
  }
  const connectionCtx = {
    get: (name: string) => name === 'connection' ? connection : undefined,
    effect: (factory: () => () => Promise<void>, label: string) => {
      const disposer = factory()
      calls[0]!.label = label
      void disposer().then(() => undefined)
    },
  }
  const root = {
    inject: (services: string[], callback: (ctx: unknown) => void) => {
      assert.deepEqual(services, ['connection'])
      callback(connectionCtx)
    },
  }

  registerPollingRpcLifecycle(root as never, { list: async () => [] } as never)
  await Promise.resolve()
  assert.deepEqual(calls, [{ channel: '/polling', label: 'polling.rpc()' }])
  assert.equal(disposerCalled, true)
})
