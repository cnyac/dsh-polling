/** Agent-preset catalog helpers shared by the polling task surfaces. */

import type { IApiClient } from '@deepseek-ai/dsh-client-connection/client'

/** One healthy preset that can compose a newly created task session. */
export interface AgentPresetOption {
  readonly id: string
  readonly label: string
  readonly description?: string
  readonly isDefault: boolean
  /** User presets are locally authored; system presets ship with Harness. */
  readonly trust: 'system' | 'user'
}

/** Convert the live Harness roster into selectable options. */
export function presetOptionsFromRoster(
  presets: readonly {
    readonly id: string
    readonly trust: 'system' | 'user'
    readonly name?: string
    readonly description?: string
    readonly isDefault: boolean
    readonly broken?: string
  }[],
): readonly AgentPresetOption[] {
  return presets
    .filter(preset => preset.broken === undefined)
    .map(preset => ({
      id: preset.id,
      label: preset.name ?? preset.id,
      ...preset.description === undefined ? {} : { description: preset.description },
      isDefault: preset.isDefault,
      trust: preset.trust,
    }))
}

/** Load the live Harness preset roster. Best-effort: failures yield no options. */
export async function loadPresetOptions(api: IApiClient): Promise<readonly AgentPresetOption[]> {
  try {
    const response = await api.agentPresets.list({})
    if (!response.result.ok) return []
    return presetOptionsFromRoster(response.result.value.presets)
  } catch (error) {
    console.error('dsh-polling: agent preset catalog failed', error)
    return []
  }
}

/** Human label for a stored preset id, with a stable fallback. */
export function presetLabel(
  id: string | undefined,
  options: readonly AgentPresetOption[],
  legacyLabel: string,
): string {
  if (id === undefined) return legacyLabel
  return options.find(option => option.id === id)?.label ?? id
}
