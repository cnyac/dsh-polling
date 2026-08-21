/**
 * Polling tasks management page contributed as its own Plugins settings tab.
 * @module dsh-polling/client
 */

import { useCallback, useEffect, useMemo, useState } from 'react'
import type { ClientConnectionRpc, IApiClient, RpcResult } from '@deepseek-ai/dsh-client-connection/client'
import type { ModelProviderGroup } from '@deepseek-ai/dsh-client-connection/client'
import {
  IconChevronLeftOutline14,
  IconEditOutline16,
  IconEllipsisOutline16,
  IconPauseOutline16,
  IconPlayOutline16,
  IconSearchOutline16,
  IconTrashOutline16,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import { ScheduleBuilder, summarizeCron } from './ScheduleBuilder.tsx'
import { loadModelGroups, modelOptions, selectedProviderOf } from './model-catalog.ts'
import { loadPresetOptions, presetLabel, type AgentPresetOption } from './preset-catalog.ts'
import { NS } from './locales.ts'
import css from './TasksSettingsTab.module.css'

export interface ClientTaskView {
  readonly id: string
  readonly sessionId: string
  readonly name: string
  readonly cron: string
  readonly timeZone?: string
  readonly provider?: string
  readonly model?: string
  readonly description: string
  readonly prompt: string
  readonly agentPreset?: string
  readonly enabled: boolean
  readonly createdAt: string
  readonly updatedAt: string
  readonly lastRunAt?: string
  readonly lastRunOutcome?: 'ok' | 'failed' | 'aborted' | 'skipped'
  readonly nextRunAt?: string
}

export interface ClientTaskInput {
  readonly name: string
  readonly cron: string
  readonly description?: string
  readonly prompt: string
  readonly agentPreset?: string
  readonly timeZone?: string
  readonly provider?: string
  readonly model?: string
  readonly enabled?: boolean
}

export interface ClientTaskPatch {
  readonly name?: string
  readonly cron?: string
  readonly description?: string
  readonly prompt?: string
  readonly agentPreset?: string
  readonly timeZone?: string
  readonly provider?: string
  readonly model?: string
  readonly enabled?: boolean
}

export interface TasksSettingsTabInjected {
  readonly rpc: ClientConnectionRpc
  readonly api: IApiClient
}

export type TasksSettingsTabProps =
  PropsRuntime<'settings.plugins.tab'>
  & PropsLocale<typeof NS>
  & TasksSettingsTabInjected

const NO_TASKS: readonly ClientTaskView[] = []

function formatTime(iso: string | undefined): string {
  if (iso === undefined) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return date.toLocaleString()
}

function dotState(task: ClientTaskView): 'active' | 'paused' | 'error' | 'warning' {
  if (!task.enabled) return 'paused'
  if (task.lastRunOutcome === 'failed') return 'error'
  if (task.lastRunOutcome === 'skipped') return 'warning'
  return 'active'
}

function emptyDraft(): Draft {
  return {
    name: '',
    cron: '*/30 9-18 * * *',
    description: '',
    prompt: '',
    agentPreset: '',
    model: '',
    enabled: true,
  }
}

interface Draft {
  name: string
  cron: string
  description: string
  prompt: string
  agentPreset: string
  model: string
  enabled: boolean
}

function optionalTrim(value: string): string | undefined {
  const trimmed = value.trim()
  return trimmed === '' ? undefined : trimmed
}

export function TasksSettingsTab({ t, rpc, api }: TasksSettingsTabProps) {
  const [tasks, setTasks] = useState<readonly ClientTaskView[]>(NO_TASKS)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | undefined>()
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | undefined>()
  const [error, setError] = useState<string | undefined>()
  const [editing, setEditing] = useState<ClientTaskView | 'new' | null>(null)
  const [draft, setDraft] = useState<Draft>(emptyDraft)
  const [scheduleOpen, setScheduleOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [menuTaskId, setMenuTaskId] = useState<string | undefined>()
  const [modelGroups, setModelGroups] = useState<readonly ModelProviderGroup[]>([])
  const [presetOptions, setPresetOptions] = useState<readonly AgentPresetOption[]>([])

  useEffect(() => {
    let cancelled = false
    void loadModelGroups(api).then(groups => {
      if (!cancelled) setModelGroups(groups)
    })
    return () => { cancelled = true }
  }, [api])

  useEffect(() => {
    let cancelled = false
    void loadPresetOptions(api).then(options => {
      if (!cancelled) setPresetOptions(options)
    })
    return () => { cancelled = true }
  }, [api])

  const refresh = useCallback(async (): Promise<void> => {
    try {
      const result = await rpc.call('/polling', 'tasks/list', null)
      if (!result.ok) {
        setLoadError(`${t('error.rpc')} (${JSON.stringify(result.error)})`)
        return
      }
      const value = result.value as unknown
      if (Array.isArray(value)) {
        setTasks(value as ClientTaskView[])
        setLoadError(undefined)
      } else {
        setLoadError(String((value as { code?: string })?.code ?? 'unexpected response'))
      }
    } catch (callError: unknown) {
      console.error('dsh-polling: task list failed', callError)
      setLoadError(callError instanceof Error ? callError.message : String(callError))
    } finally {
      setLoading(false)
    }
  }, [rpc, t])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const call = useCallback(
    async <T,>(endpoint: string, payload: unknown): Promise<T | undefined> => {
      setBusy(true)
      try {
        const result: RpcResult<unknown> = await rpc.call('/polling', endpoint, payload)
        if (!result.ok) {
          setError(t('error.rpc'))
          return undefined
        }
        return result.value as T
      } catch (callError: unknown) {
        setError(callError instanceof Error ? callError.message : String(callError))
        return undefined
      } finally {
        setBusy(false)
      }
    },
    [rpc, t],
  )

  const runAction = async (
    action: () => Promise<unknown>,
    successNotice: string,
  ): Promise<boolean> => {
    setError(undefined)
    setNotice(undefined)
    const value = await action()
    if (value === undefined) return false
    if (typeof value === 'object' && value !== null && 'code' in value) {
      setError(t('editor.error', { message: String((value as { message?: string }).message ?? '') }))
      return false
    }
    setNotice(successNotice)
    await refresh()
    return true
  }

  const create = async (): Promise<void> => {
    const model = optionalTrim(draft.model)
    const provider = model === undefined ? undefined : selectedProviderOf(model, modelGroups)
    const input: ClientTaskInput = {
      name: draft.name.trim(),
      cron: draft.cron.trim(),
      description: draft.description.trim(),
      prompt: draft.prompt.trim(),
      ...(optionalTrim(draft.agentPreset) === undefined ? {} : { agentPreset: draft.agentPreset.trim() }),
      ...(provider === undefined ? {} : { provider }),
      ...(model === undefined ? {} : { model }),
      enabled: draft.enabled,
    }
    if (await runAction(() => call('tasks/create', input), t('editor.saved'))) setEditing(null)
  }

  const update = async (): Promise<void> => {
    if (editing === null || editing === 'new') return
    const model = optionalTrim(draft.model)
    const provider = model === undefined ? undefined : selectedProviderOf(model, modelGroups)
    const patch: ClientTaskPatch = {
      name: draft.name.trim(),
      cron: draft.cron.trim(),
      description: draft.description.trim(),
      prompt: draft.prompt.trim(),
      ...(optionalTrim(draft.agentPreset) === undefined ? {} : { agentPreset: draft.agentPreset.trim() }),
      ...(provider === undefined ? {} : { provider }),
      ...(model === undefined ? {} : { model }),
      enabled: draft.enabled,
    }
    if (await runAction(() => call('tasks/update', { id: editing.id, patch }), t('editor.saved'))) {
      setEditing(null)
    }
  }

  const toggleEnabled = async (task: ClientTaskView): Promise<void> => {
    setMenuTaskId(undefined)
    await runAction(
      () => call('tasks/update', { id: task.id, patch: { enabled: !task.enabled } }),
      t('editor.saved'),
    )
  }

  const runNow = async (task: ClientTaskView): Promise<void> => {
    await runAction(() => call('tasks/trigger', { id: task.id }), t('trigger.started'))
  }

  const removeTask = async (task: ClientTaskView): Promise<void> => {
    setMenuTaskId(undefined)
    if (!window.confirm(t('delete.confirm', { name: task.name }))) return
    await runAction(() => call('tasks/delete', { id: task.id }), t('delete.done'))
  }

  const startEdit = async (task: ClientTaskView): Promise<void> => {
    setError(undefined)
    setNotice(undefined)
    setMenuTaskId(undefined)
    const freshPresetOptions = await loadPresetOptions(api)
    setPresetOptions(freshPresetOptions)
    setDraft({
      name: task.name,
      cron: task.cron,
      description: task.description,
      prompt: task.prompt,
      agentPreset: task.agentPreset
        ?? freshPresetOptions.find(option => option.isDefault)?.id
        ?? freshPresetOptions[0]?.id
        ?? '',
      model: task.model ?? '',
      enabled: task.enabled,
    })
    setScheduleOpen(false)
    setEditing(task)
  }

  const startNew = async (): Promise<void> => {
    setError(undefined)
    setNotice(undefined)
    setMenuTaskId(undefined)
    const freshPresetOptions = await loadPresetOptions(api)
    setPresetOptions(freshPresetOptions)
    const nextDraft = emptyDraft()
    const defaultPreset = freshPresetOptions.find(option => option.isDefault)
    setDraft({ ...nextDraft, agentPreset: defaultPreset?.id ?? freshPresetOptions[0]?.id ?? '' })
    setScheduleOpen(true)
    setEditing('new')
  }

  const save = (): void => {
    setError(undefined)
    void (editing === 'new' ? create() : update())
  }

  const normalizedQuery = query.trim().toLocaleLowerCase()
  const filteredTasks = useMemo(() => {
    if (normalizedQuery === '') return tasks
    return tasks.filter((task) => {
      const mode = presetLabel(task.agentPreset, presetOptions, t('editor.modeLegacy'))
      return [task.name, task.description, mode, task.model ?? '']
        .some(value => value.toLocaleLowerCase().includes(normalizedQuery))
    })
  }, [normalizedQuery, presetOptions, t, tasks])
  const enabledCount = tasks.filter(task => task.enabled).length
  const systemPresets = presetOptions.filter(option => option.trust === 'system')
  const userPresets = presetOptions.filter(option => option.trust === 'user')

  if (editing !== null) {
    const existingTask = editing === 'new' ? undefined : editing
    const scheduleChanged = existingTask !== undefined && existingTask.cron !== draft.cron
    return (
      <div className={css.page}>
        <div className={css.editorHeader}>
          <button type="button" className={css.backButton} onClick={() => setEditing(null)}>
            <IconChevronLeftOutline14 aria-hidden="true" />
            {t('editor.back')}
          </button>
          <h3>{editing === 'new' ? t('editor.newTitle') : t('editor.title')}</h3>
        </div>

        {error !== undefined ? <div className={css.error} role="alert">{error}</div> : null}

        <section className={css.formSection}>
          <h4>{t('editor.section.basic')}</h4>
          <div className={css.formGrid}>
            <label className={`${css.field} ${css.full}`}>
              <span>{t('editor.name')}</span>
              <input value={draft.name} onChange={event => setDraft({ ...draft, name: event.target.value })} />
            </label>
            <label className={`${css.field} ${css.full}`}>
              <span>{t('editor.description')}</span>
              <input value={draft.description} onChange={event => setDraft({ ...draft, description: event.target.value })} />
            </label>
          </div>
        </section>

        <section className={css.formSection}>
          <h4>{t('editor.section.execution')}</h4>
          <div className={css.formGrid}>
            <div className={`${css.field} ${css.full}`}>
              <span>{t('editor.schedule')}</span>
              <div className={css.scheduleSummary}>
                <div>
                  <strong>{summarizeCron(draft.cron, t)}</strong>
                  <small>
                    {existingTask?.nextRunAt !== undefined && !scheduleChanged
                      ? t('task.nextRun', { time: formatTime(existingTask.nextRunAt) })
                      : t('schedule.nextAfterSave')}
                  </small>
                </div>
                <button type="button" className={css.ghostButton} onClick={() => setScheduleOpen(value => !value)}>
                  {scheduleOpen ? t('schedule.done') : t('schedule.change')}
                </button>
              </div>
              {scheduleOpen
                ? (
                  <div className={css.scheduleEditor}>
                    <ScheduleBuilder value={draft.cron} t={t} onChange={cron => setDraft({ ...draft, cron })} />
                  </div>
                )
                : null}
            </div>

            <label className={css.field}>
              <span>{t('editor.mode')}</span>
              <select value={draft.agentPreset} onChange={event => setDraft({ ...draft, agentPreset: event.target.value })}>
                {editing !== 'new' && draft.agentPreset === ''
                  ? <option value="">{t('editor.modeLegacy')}</option>
                  : null}
                {editing !== 'new' && draft.agentPreset !== '' && !presetOptions.some(option => option.id === draft.agentPreset)
                  ? <option value={draft.agentPreset}>{draft.agentPreset}</option>
                  : null}
                {systemPresets.length > 0
                  ? (
                    <optgroup label={t('editor.modeSystem')}>
                      {systemPresets.map(option => (
                        <option key={option.id} value={option.id} title={option.description}>
                          {option.label}{option.isDefault ? ` · ${t('editor.modeDefault')}` : ''}
                        </option>
                      ))}
                    </optgroup>
                  )
                  : null}
                {userPresets.length > 0
                  ? (
                    <optgroup label={t('editor.modeUser')}>
                      {userPresets.map(option => (
                        <option key={option.id} value={option.id} title={option.description}>
                          {option.label}{option.isDefault ? ` · ${t('editor.modeDefault')}` : ''}
                        </option>
                      ))}
                    </optgroup>
                  )
                  : null}
              </select>
              <small>{t('editor.modeRefreshHint')}</small>
            </label>

            <label className={css.field}>
              <span>{t('editor.model')}</span>
              <select value={draft.model} onChange={event => setDraft({ ...draft, model: event.target.value })}>
                <option value="">{t('editor.modelDefault')}</option>
                {modelOptions(modelGroups).map(option => (
                  <option key={`${option.provider}/${option.model}`} value={option.model}>{option.label}</option>
                ))}
              </select>
              <small>{t('editor.modelHint')}</small>
            </label>
          </div>
          {editing !== 'new' ? <p className={css.modeNotice}>{t('editor.modeSwitchHint')}</p> : null}
        </section>

        <section className={css.formSection}>
          <h4>{t('editor.section.content')}</h4>
          <label className={css.field}>
            <span>{t('editor.prompt')}</span>
            <textarea className={css.prompt} value={draft.prompt} onChange={event => setDraft({ ...draft, prompt: event.target.value })} />
          </label>
        </section>

        <section className={css.formSection}>
          <label className={css.toggleLine}>
            <span className={css.toggleCopy}>
              <strong>{t('editor.enabled')}</strong>
              <small>{t('editor.enabledHint')}</small>
            </span>
            <input
              className={css.visuallyHidden}
              type="checkbox"
              checked={draft.enabled}
              onChange={event => setDraft({ ...draft, enabled: event.target.checked })}
            />
            <span className={css.toggle} data-checked={draft.enabled ? 'true' : undefined} aria-hidden="true" />
          </label>
        </section>

        <div className={css.formActions}>
          <button type="button" className={css.ghostButton} disabled={busy} onClick={() => setEditing(null)}>{t('editor.cancel')}</button>
          <button type="button" className={css.primaryButton} disabled={busy} onClick={save}>{t('editor.save')}</button>
        </div>
      </div>
    )
  }

  return (
    <div className={css.page}>
      <div className={css.pageHeader}>
        <div>
          <h2>{t('card.title')}</h2>
          <p>{t('page.description')}</p>
        </div>
        <button type="button" className={css.primaryButton} onClick={() => void startNew()}>{t('menu.new')}</button>
      </div>

      {notice !== undefined ? <div className={css.notice} role="status">{notice}</div> : null}
      {error !== undefined ? <div className={css.error} role="alert">{error}</div> : null}

      <div className={css.toolbar}>
        <label className={css.search}>
          <IconSearchOutline16 aria-hidden="true" />
          <span className={css.visuallyHidden}>{t('page.search')}</span>
          <input type="search" value={query} placeholder={t('page.search')} onChange={event => setQuery(event.currentTarget.value)} />
        </label>
        <span className={css.count}>{t('page.count', { total: tasks.length, enabled: enabledCount })}</span>
      </div>

      {loading ? <p className={css.status}>{t('page.loading')}</p> : null}
      {loadError !== undefined
        ? (
          <div className={css.failure}>
            <p role="alert">{loadError}</p>
            <button type="button" className={css.ghostButton} onClick={() => { setLoading(true); void refresh() }}>{t('page.retry')}</button>
          </div>
        )
        : null}

      {!loading && loadError === undefined && tasks.length === 0
        ? (
          <div className={css.emptyState}>
            <strong>{t('task.emptyTitle')}</strong>
            <p>{t('task.empty')}</p>
            <button type="button" className={css.primaryButton} onClick={() => void startNew()}>{t('menu.new')}</button>
          </div>
        )
        : null}

      {!loading && loadError === undefined && tasks.length > 0 && filteredTasks.length === 0
        ? <p className={css.status}>{t('page.emptySearch')}</p>
        : null}

      {filteredTasks.length > 0
        ? (
          <ul className={css.taskList}>
            {filteredTasks.map((task) => {
              const modeOption = presetOptions.find(option => option.id === task.agentPreset)
              const mode = presetLabel(task.agentPreset, presetOptions, t('editor.modeLegacy'))
              const menuOpen = menuTaskId === task.id
              return (
                <li key={task.id} className={css.taskRow}>
                  <div className={css.taskMain}>
                    <div className={css.taskNameLine}>
                      <span className={css.stateDot} data-state={dotState(task)} aria-hidden="true" />
                      <span className={css.taskName} title={task.name}>{task.name}</span>
                    </div>
                    <div className={css.taskMeta}>{summarizeCron(task.cron, t)}</div>
                  </div>

                  <div className={css.taskTiming}>
                    <strong>
                      {!task.enabled
                        ? t('task.status.disabled')
                        : task.nextRunAt === undefined
                          ? t('task.nextUnknown')
                          : formatTime(task.nextRunAt)}
                    </strong>
                    <span>
                      {task.enabled ? t('task.nextLabel') : t('task.noNextRun')}
                      <span className={css.modeTag} data-custom={modeOption?.trust === 'user' ? 'true' : undefined}>
                        {mode}{modeOption?.trust === 'user' ? ` · ${t('editor.modeUserShort')}` : ''}
                      </span>
                    </span>
                  </div>

                  <div
                    className={css.rowActions}
                    onBlur={(event) => {
                      if (!event.currentTarget.contains(event.relatedTarget)) setMenuTaskId(undefined)
                    }}
                  >
                    <button type="button" className={css.actionButton} disabled={busy} onClick={() => void runNow(task)}>
                      <IconPlayOutline16 aria-hidden="true" />{t('menu.triggerShort')}
                    </button>
                    <button type="button" className={css.actionButton} disabled={busy} onClick={() => void startEdit(task)}>
                      <IconEditOutline16 aria-hidden="true" />{t('menu.editShort')}
                    </button>
                    <button
                      type="button"
                      className={css.moreButton}
                      aria-label={t('menu.more', { name: task.name })}
                      aria-haspopup="menu"
                      aria-expanded={menuOpen}
                      disabled={busy}
                      onClick={() => setMenuTaskId(current => current === task.id ? undefined : task.id)}
                    >
                      <IconEllipsisOutline16 aria-hidden="true" />
                    </button>
                    {menuOpen
                      ? (
                        <div className={css.moreMenu} role="menu">
                          <button type="button" role="menuitem" onClick={() => void toggleEnabled(task)}>
                            {task.enabled ? <IconPauseOutline16 aria-hidden="true" /> : <IconPlayOutline16 aria-hidden="true" />}
                            {task.enabled ? t('menu.toggle.disable') : t('menu.toggle.enable')}
                          </button>
                          <button type="button" role="menuitem" className={css.danger} onClick={() => void removeTask(task)}>
                            <IconTrashOutline16 aria-hidden="true" />{t('menu.delete')}
                          </button>
                        </div>
                      )
                      : null}
                  </div>
                </li>
              )
            })}
          </ul>
        )
        : null}
    </div>
  )
}
