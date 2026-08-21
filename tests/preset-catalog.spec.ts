import assert from 'node:assert/strict'
import test from 'node:test'
import { presetOptionsFromRoster } from '../src/client/preset-catalog.ts'

test('preset catalog includes healthy user-authored modes', () => {
  const options = presetOptionsFromRoster([
    { id: 'standard', trust: 'system', name: '标准模式', isDefault: true },
    { id: 'reviewer', trust: 'user', name: '审稿模式', isDefault: false },
    { id: 'broken-local', trust: 'user', isDefault: false, broken: 'missing plugin' },
  ])

  assert.deepEqual(options, [
    { id: 'standard', trust: 'system', label: '标准模式', isDefault: true },
    { id: 'reviewer', trust: 'user', label: '审稿模式', isDefault: false },
  ])
})
