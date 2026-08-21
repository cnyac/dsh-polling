/**
 * Session-header polling task action: rendered only for sessions that belong
 * to a polling task. Opens a menu with task management (edit elements, run
 * now, enable/disable, delete) and an inline element editor.
 * @module dsh-polling/client
 */

import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react'
import type { ClientConnectionRpc, IApiClient, RpcResult } from '@deepseek-ai/dsh-client-connection/client'
import type { ModelProviderGroup } from '@deepseek-ai/dsh-client-connection/client'
import type { PropsLocale, PropsRuntime, TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import {
  IconChevronLeftOutline14,
  IconEditOutline16,
  IconEllipsisOutline16,
  IconPauseOutline16,
  IconPlayOutline16,
  IconTrashOutline16,
  StateDot,
  type StateDotState,
} from '@deepseek-ai/dsh-client-ui-primitives'
import { ScheduleBuilder, summarizeCron } from './ScheduleBuilder.tsx'
import { loadModelGroups, modelOptions, selectedProviderOf } from './model-catalog.ts'
import { loadPresetOptions, presetLabel, type AgentPresetOption } from './preset-catalog.ts'
import { NS } from './locales.ts'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import css from './TaskAction.module.css'

/** Wire task view (subset the client needs). */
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

/** Wire task input for create/update. */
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

/** Injected share: the connection RPC client for the `/polling` channel. */
export interface TaskActionInjected {
  readonly rpc: ClientConnectionRpc
  /** Full connection API client (for the model catalog). */
  readonly api: IApiClient
}

/** Full props for the session-header polling action. */
export type TaskActionProps =
  PropsRuntime<'conversation.session.header.actions'>
  & PropsLocale<typeof NS>
  & TaskActionInjected

/** Dot semantics for the task row. */
function dotState(task: ClientTaskView): StateDotState {
  if (!task.enabled) return 'done'
  if (task.lastRunOutcome === 'failed') return 'error'
  return 'ongoing'
}

/** Status line for the task row. */
function statusLine(task: ClientTaskView, t: TranslateNS<typeof NS>): string {
  if (!task.enabled) return t('task.status.disabled')
  if (task.lastRunOutcome === 'failed') return t('task.status.failed')
  return t('task.status.enabled')
}

/** Format an RFC 3339 instant for display (local time, compact). */
function formatTime(iso: string | undefined): string {
  if (iso === undefined) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return date.toLocaleString()
}

/**
 * Session-header entry point for the polling task of the current session.
 * Renders nothing at all for ordinary sessions.
 * @param props - runtime slot currency, the translator, and the RPC client.
 * @returns the trigger and its menu, or null when the session is not a task.
 */
export function TaskAction({ sessionId, rpc, api, t }: TaskActionProps) {
  const [task, setTask] = useState<ClientTaskView | undefined | null>(null)
  const [loadError, setLoadError] = useState<string | undefined>()
  const [open, setOpen] = useState(false)
  const [editing, setEditing] = useState(false)
  const [scheduleOpen, setScheduleOpen] = useState(false)
  const [moreOpen, setMoreOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | undefined>()
  const [error, setError] = useState<string | undefined>()
  const [modelGroups, setModelGroups] = useState<readonly ModelProviderGroup[]>([])
  const [presetOptions, setPresetOptions] = useState<readonly AgentPresetOption[]>([])
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)

  // Draft fields for the editor (initialized when editing opens).
  const [draftName, setDraftName] = useState('')
  const [draftCron, setDraftCron] = useState('')
  const [draftDescription, setDraftDescription] = useState('')
  const [draftPrompt, setDraftPrompt] = useState('')
  const [draftAgentPreset, setDraftAgentPreset] = useState('')
  const [draftModel, setDraftModel] = useState('')
  const [draftEnabled, setDraftEnabled] = useState(true)

  /** Load the provider-grouped model catalog once for the editor dropdown. */
  useEffect(() => {
    let cancelled = false
    void loadModelGroups(api).then(groups => {
      if (!cancelled) setModelGroups(groups)
    })
    return () => { cancelled = true }
  }, [api])

  /** Load display metadata for the task's agent mode. */
  useEffect(() => {
    let cancelled = false
    void loadPresetOptions(api).then(options => {
      if (!cancelled) setPresetOptions(options)
    })
    return () => { cancelled = true }
  }, [api])

  /** Resolve the task that owns `sessionId`, caching the lookup per session. */
  const loadTask = useCallback(async (target: string): Promise<void> => {
    try {
      const result = await rpc.call('/polling', 'tasks/list', null)
      if (!result.ok) {
        setTask(null)
        setLoadError(t('error.rpc'))
        return
      }
      const tasks = (result.value as unknown as ClientTaskView[] | { code?: string }) ?? []
      if (Array.isArray(tasks)) {
        setTask(tasks.find(candidate => candidate.sessionId === target) ?? null)
        setLoadError(undefined)
      } else {
        setTask(null)
        setLoadError(String((tasks as { code?: string }).code ?? 'unexpected response'))
      }
    } catch (error: unknown) {
      // Never fail silently: a transient RPC failure must not hide the entry.
      console.error('dsh-polling: task lookup failed', error)
      setTask(null)
      setLoadError(error instanceof Error ? error.message : String(error))
    }
  }, [rpc, t])

  useEffect(() => {
    let cancelled = false
    void loadTask(sessionId).then(() => {
      if (cancelled) return
      // fallthrough: state already set inside loadTask
    })
    return () => { cancelled = true }
  }, [sessionId, loadTask])

  const call = useCallback(
    async <T,>(endpoint: string, payload: unknown): Promise<T | undefined> => {
      const result: RpcResult<unknown> = await rpc.call('/polling', endpoint, payload)
      if (!result.ok) {
        setError(t('error.rpc'))
        return undefined
      }
      return result.value as T
    },
    [rpc, t],
  )

  const close = useCallback(() => {
    setOpen(false)
    setEditing(false)
    setScheduleOpen(false)
    setMoreOpen(false)
    setNotice(undefined)
    setError(undefined)
    triggerRef.current?.focus()
  }, [])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent): void => {
      if (rootRef.current?.contains(event.target as Node)) return
      setOpen(false)
      setEditing(false)
      setScheduleOpen(false)
      setMoreOpen(false)
      setNotice(undefined)
      setError(undefined)
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [open])

  const refresh = useCallback(async (): Promise<void> => {
    await loadTask(sessionId)
  }, [sessionId, loadTask])

  const runNow = async (): Promise<void> => {
    if (task === undefined || task === null) return
    setBusy(true)
    try {
      const value = await call<{ outcome?: string; code?: string }>('tasks/trigger', { id: task.id })
      setNotice(value?.code === undefined ? t('trigger.started') : t('trigger.failed'))
      await refresh()
    } finally {
      setBusy(false)
    }
  }

  const toggleEnabled = async (): Promise<void> => {
    if (task === undefined || task === null) return
    setBusy(true)
    try {
      await call('tasks/update', { id: task.id, patch: { enabled: !task.enabled } })
      await refresh()
    } finally {
      setBusy(false)
    }
  }

  const removeTask = async (): Promise<void> => {
    if (task === undefined || task === null) return
    if (!window.confirm(t('delete.confirm', { name: task.name }))) return
    setBusy(true)
    try {
      const value = await call<{ deleted?: boolean; code?: string }>('tasks/delete', { id: task.id })
      if (value?.deleted === true) setNotice(t('delete.done'))
      close()
    } finally {
      setBusy(false)
    }
  }

  const startEditing = async (): Promise<void> => {
    if (task === undefined || task === null) return
    const freshPresetOptions = await loadPresetOptions(api)
    setPresetOptions(freshPresetOptions)
    setDraftName(task.name)
    setDraftCron(task.cron)
    setDraftDescription(task.description)
    setDraftPrompt(task.prompt)
    setDraftAgentPreset(
      task.agentPreset
        ?? freshPresetOptions.find(option => option.isDefault)?.id
        ?? freshPresetOptions[0]?.id
        ?? '',
    )
    setDraftModel(task.model ?? '')
    setDraftEnabled(task.enabled)
    setError(undefined)
    setMoreOpen(false)
    setScheduleOpen(false)
    setEditing(true)
  }

  const save = async (): Promise<void> => {
    if (task === undefined || task === null) return
    setBusy(true)
    try {
      const model = draftModel.trim()
      const provider = model === '' ? undefined : selectedProviderOf(model, modelGroups)
      const patch: ClientTaskPatch = {
        name: draftName.trim(),
        cron: draftCron.trim(),
        description: draftDescription.trim(),
        prompt: draftPrompt.trim(),
        ...(draftAgentPreset.trim() === '' ? {} : { agentPreset: draftAgentPreset.trim() }),
        ...(provider === undefined ? {} : { provider }),
        ...(model === '' ? {} : { model }),
        enabled: draftEnabled,
      }
      const value = await call<{ code?: string; message?: string }>('tasks/update', { id: task.id, patch })
      if (value !== undefined && 'code' in (value as object)) {
        setError(t('editor.error', { message: (value as { message?: string }).message ?? '' }))
        return
      }
      setNotice(t('editor.saved'))
      setEditing(false)
      setScheduleOpen(false)
      await refresh()
    } finally {
      setBusy(false)
    }
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== 'Escape' || !open) return
    event.preventDefault()
    close()
  }

  // Render the entry while loading, with an error state when the lookup
  // failed, and for task sessions. Ordinary sessions (no task, no error)
  // never grow this control.
  if (task === undefined) return null
  if (task === null && loadError === undefined) return null
  const taskMissing = task === null
  const scheduleChanged = task !== null && draftCron !== task.cron
  const systemPresets = presetOptions.filter(option => option.trust === 'system')
  const userPresets = presetOptions.filter(option => option.trust === 'user')

  return (
    <div ref={rootRef} className={css.root} onKeyDown={onKeyDown}>
      <button
        ref={triggerRef}
        type="button"
        className={css.trigger}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={t('action.aria')}
        title={loadError}
        onClick={() => {
          if (open) close()
          else setOpen(true)
        }}
      >
        <StateDot state={taskMissing ? 'warning' : dotState(task)} className={css.triggerDot} />
        <span className={css.triggerLabel}>{t('action.label')}</span>
      </button>
      {open
        ? (
          <div className={css.menu} role="dialog" aria-label={t('action.label')}>
            {loadError !== undefined
              ? (
                <div className={css.messageState}>
                  <strong>{t('error.rpc')}</strong>
                  <p>{loadError}</p>
                  <button type="button" className={css.secondaryButton} onClick={() => void loadTask(sessionId)}>
                    {t('page.retry')}
                  </button>
                </div>
              )
              : taskMissing
                ? (
                  <div className={css.messageState}>
                    <strong>{t('error.load')}</strong>
                  </div>
                )
                : editing
                  ? (
                    <div className={css.editor}>
                      <div className={css.editorHeader}>
                        <button
                          type="button"
                          className={css.backButton}
                          onClick={() => { setEditing(false); setScheduleOpen(false); setError(undefined) }}
                        >
                          <IconChevronLeftOutline14 aria-hidden="true" />
                          {t('editor.backShort')}
                        </button>
                        <strong>{t('editor.title')}</strong>
                      </div>

                      <div className={css.editorBody}>
                        <label className={css.field}>
                          <span>{t('editor.name')}</span>
                          <input value={draftName} onChange={event => setDraftName(event.target.value)} />
                        </label>
                        <label className={css.field}>
                          <span>{t('editor.description')}</span>
                          <textarea value={draftDescription} onChange={event => setDraftDescription(event.target.value)} />
                        </label>

                        <div className={css.field}>
                          <span>{t('editor.schedule')}</span>
                          <div className={css.scheduleSummary}>
                            <div>
                              <strong>{summarizeCron(draftCron, t)}</strong>
                              <small>
                                {task.nextRunAt !== undefined && !scheduleChanged
                                  ? t('task.nextRun', { time: formatTime(task.nextRunAt) })
                                  : t('schedule.nextAfterSave')}
                              </small>
                            </div>
                            <button type="button" className={css.textButton} onClick={() => setScheduleOpen(value => !value)}>
                              {scheduleOpen ? t('schedule.done') : t('schedule.change')}
                            </button>
                          </div>
                          {scheduleOpen
                            ? (
                              <div className={css.scheduleEditor}>
                                <ScheduleBuilder value={draftCron} t={t} onChange={cron => setDraftCron(cron)} />
                              </div>
                            )
                            : null}
                        </div>

                        <div className={css.fieldGrid}>
                          <label className={css.field}>
                            <span>{t('editor.mode')}</span>
                            <select value={draftAgentPreset} onChange={event => setDraftAgentPreset(event.target.value)}>
                              {draftAgentPreset === '' ? <option value="">{t('editor.modeLegacy')}</option> : null}
                              {draftAgentPreset !== '' && !presetOptions.some(option => option.id === draftAgentPreset)
                                ? <option value={draftAgentPreset}>{draftAgentPreset}</option>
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
                          </label>
                          <label className={css.field}>
                            <span>{t('editor.model')}</span>
                            <select value={draftModel} onChange={event => setDraftModel(event.target.value)}>
                              <option value="">{t('editor.modelDefault')}</option>
                              {modelOptions(modelGroups).map(option => (
                                <option key={`${option.provider}/${option.model}`} value={option.model}>{option.label}</option>
                              ))}
                            </select>
                          </label>
                        </div>
                        <p className={css.modeHint}>{t('editor.modeSwitchHint')}</p>

                        <label className={css.field}>
                          <span>{t('editor.prompt')}</span>
                          <textarea className={css.prompt} value={draftPrompt} onChange={event => setDraftPrompt(event.target.value)} />
                        </label>

                        <label className={css.toggleLine}>
                          <span>
                            <strong>{t('editor.enabled')}</strong>
                            <small>{t('editor.enabledHint')}</small>
                          </span>
                          <input
                            className={css.visuallyHidden}
                            type="checkbox"
                            checked={draftEnabled}
                            onChange={event => setDraftEnabled(event.target.checked)}
                          />
                          <span className={css.toggle} data-checked={draftEnabled ? 'true' : undefined} aria-hidden="true" />
                        </label>
                        {error !== undefined ? <div className={css.error} role="alert">{error}</div> : null}
                      </div>

                      <div className={css.editorActions}>
                        <button type="button" className={css.secondaryButton} disabled={busy} onClick={() => setEditing(false)}>
                          {t('editor.cancel')}
                        </button>
                        <button type="button" className={css.primaryButton} disabled={busy} onClick={() => void save()}>
                          {t('editor.save')}
                        </button>
                      </div>
                    </div>
                  )
                  : (
                    <div className={css.summary}>
                      <div className={css.summaryHeader}>
                        <div className={css.titleGroup}>
                          <strong className={css.name} title={task.name}>{task.name}</strong>
                          <span className={css.status}>
                            <StateDot state={dotState(task)} />
                            {statusLine(task, t)}
                          </span>
                        </div>
                      </div>

                      <div className={css.scheduleCard}>
                        <span>{t('editor.schedule')}</span>
                        <strong>{summarizeCron(task.cron, t)}</strong>
                        <small>
                          {task.enabled
                            ? task.nextRunAt === undefined
                              ? t('task.nextUnknown')
                              : t('task.nextRun', { time: formatTime(task.nextRunAt) })
                            : t('task.noNextRun')}
                        </small>
                      </div>

                      <div className={css.details}>
                        <div>
                          <span>{t('editor.mode')}</span>
                          <strong>{presetLabel(task.agentPreset, presetOptions, t('editor.modeLegacy'))}</strong>
                        </div>
                        <div>
                          <span>{t('task.lastRun', { time: '' }).trim()}</span>
                          <strong>{task.lastRunAt !== undefined ? formatTime(task.lastRunAt) : t('task.neverRun')}</strong>
                        </div>
                      </div>

                      {notice !== undefined ? <div className={css.notice} role="status">{notice}</div> : null}
                      {error !== undefined ? <div className={css.error} role="alert">{error}</div> : null}

                      <div className={css.summaryActions}>
                        <button type="button" className={css.primaryButton} disabled={busy} onClick={() => void runNow()}>
                          <IconPlayOutline16 aria-hidden="true" />
                          {t('menu.trigger')}
                        </button>
                        <button type="button" className={css.secondaryButton} disabled={busy} onClick={() => void startEditing()}>
                          <IconEditOutline16 aria-hidden="true" />
                          {t('menu.editShort')}
                        </button>
                        <button
                          type="button"
                          className={css.moreButton}
                          aria-label={t('menu.more', { name: task.name })}
                          aria-haspopup="menu"
                          aria-expanded={moreOpen}
                          disabled={busy}
                          onClick={() => setMoreOpen(value => !value)}
                        >
                          <IconEllipsisOutline16 aria-hidden="true" />
                        </button>
                        {moreOpen
                          ? (
                            <div className={css.moreMenu} role="menu">
                              <button type="button" role="menuitem" onClick={() => { setMoreOpen(false); void toggleEnabled() }}>
                                {task.enabled
                                  ? <IconPauseOutline16 aria-hidden="true" />
                                  : <IconPlayOutline16 aria-hidden="true" />}
                                {task.enabled ? t('menu.toggle.disable') : t('menu.toggle.enable')}
                              </button>
                              <button type="button" role="menuitem" className={css.danger} onClick={() => void removeTask()}>
                                <IconTrashOutline16 aria-hidden="true" />
                                {t('menu.delete')}
                              </button>
                            </div>
                          )
                          : null}
                      </div>
                    </div>
                  )}
          </div>
        )
        : null}
    </div>
  )
}
