import type { DeviceProfile } from '../../../sdk/types'
import { AMBIENCE_CAVEAT, NEVER_COMPENSATE } from '../../../sdk/shared/aiPromptText'
import { slotIcon } from '../../../sdk/shared/slotIcon'
import { EMPTY, PRESET_COUNT, PRESET_NAME_LENGTH, PRESET_VOLUME, SLOTS } from './protocol/constants'
import { coalesceKey, MatriboxDevice } from './device'

const PROMPT_NOTES = `This pedal has a free chain of at most 12 blocks. The app shows it as fixed modules, each accepting one category: DYN and DYN2 (compressor, boost, gate, acoustic sim), WAH, FX (pitch, octave, filter), DRV and DRV2 (overdrive, distortion, fuzz), AMP (amp models; "Clone" entries are NAM/amp captures), CAB (cabinets; "User IR" entries are the user's impulse responses), EQ, MOD and MOD2, DLY and DLY2, RVB and RVB2, LOOP (FX loop, send, return), VOL2 (a volume or utility block inside the chain). VOL is the overall level of the preset: always on, always last, not a block of the chain; its only parameter is the volume. EXT and EXT2 accept any category: use them only when the module for that category is already taken.

An unused module holds "(vazio)", which means "empty": it has no block, so toggling it or setting its parameters does nothing. Use select_effect first; that adds the block to the chain, turns it on and loads its default values, so call set_parameter after it. Selecting "(vazio)" removes the block. Never have more than 12 non-empty modules; prefer the fewest blocks that give the tone, because every block costs CPU and an overloaded pedal bypasses the chain.

A full rig capture in AMP already includes its cabinet: leave CAB off for those. Otherwise always use an AMP together with a CAB. Keep a LOOP block (RTN, SND) that the preset already has.

When a time or rate parameter has a Sync switch turned on, the pedal follows the tempo; setting the time turns Sync off. Many model names are nicknames; the summary says which real gear a model is based on. Explain choices in simple words, naming the real gear. Edits are live but not stored until save_preset, which overwrites the chosen preset (name up to 16 plain ASCII characters): never save unless the user asks.`

const EQ_BANDS = `## Real EQ bands
The EQ module has several models whose parameters are named after their band center (for example 1kHz). Read them with get_effect_details and pick the model whose bands fall near the measured delta.`

const CATEGORY_MAP = `## From glossary categories to this pedal's modules
- gain, clipping_type: DRV/DRV2, AMP gain, boosts in DYN
- tone_stack: AMP bass/middle/treble/presence
- cab: CAB
- eq: EQ; the tone knob of a DRV for a broad tilt before the amp
- compressor: DYN (COMP 1-3) · gate: DYN (Gate 1-3), only for an audible noise problem
- wah_filter: WAH, FX (Filter)
- modulation: MOD/MOD2 · pitch: FX
- delay: DLY/DLY2 · reverb: RVB/RVB2
- level: the VOL module (preset volume) and each effect's level knob; never chase a level delta as tone
Priority: amp + cab, then gain staging, then EQ, then dynamics, then filters, then ambience (MOD, DLY, RVB).
${NEVER_COMPENSATE}

${AMBIENCE_CAVEAT}`

export function createProfile(device = new MatriboxDevice()): DeviceProfile {
  return {
    id: 'matribox2-waveod',
    name: 'Matribox II Pro (waveod)',
    // O nome da porta é o do USB da pedaleira, que o firmware mantém ("Matribox II PRO MIDI").
    portHint: /matribox\s*(ii|2)|qme-?\s*200/i,
    badge: 'experimental',
    slots: [...SLOTS, PRESET_VOLUME].map((s) => ({ id: s.id, label: s.label, color: s.color, icon: slotIcon(s.label, s.color) })),
    // Numeração da pedaleira: 01A, 01B, 01C, 01D, 02A...
    presetLabel: (n) => `${String(Math.floor((n - 1) / 4) + 1).padStart(2, '0')}${'ABCD'[(n - 1) % 4]}`,
    minPreset: 1,
    maxPreset: PRESET_COUNT,
    presetNameLength: PRESET_NAME_LENGTH,
    capabilities: { reorder: true, presetFiles: false, fractionalParams: true, selectEffectEnables: true, savePreset: true, ai: true, presetLibrary: false, reamp: false },
    ai: {
      deviceName: 'Sonicake Matribox II Pro (waveod firmware)',
      ampSlot: 'AMP',
      cabSlot: 'CAB',
      catalogSlots: ['AMP', 'CAB', 'DRV'],
      promptNotes: PROMPT_NOTES,
      fineTuning: { eqBands: EQ_BANDS, categoryMap: CATEGORY_MAP, audioDevicePrefixes: ['matribox', 'sonicake'] },
    },
    // O volume do preset é um módulo, no lugar da barra solta do editor.
    alwaysOnSlots: [PRESET_VOLUME.id],
    fixedSlots: [PRESET_VOLUME.id],
    sendGapMs: 30,
    // Trocar o modelo remonta a cadeia: folga antes do "ligar" que vem junto.
    intraCommandGapMs: 60,
    coalesceKey,
    enabledAfterSelectEffect: (effect) => effect.effectCode !== EMPTY,
    getEffects: device.catalog.getEffects,
    findEffect: device.catalog.findEffect,
    setEffectNames: () => {},
    commands: {
      toggleSlot: device.toggleSlot,
      selectPreset: device.selectPreset,
      selectEffect: device.selectEffect,
      setParameter: (slotId, _slot, index, value) => device.setParameter(slotId, index, value),
      moveChain: device.moveChain,
      savePreset: device.savePreset,
    },
    sync: device.sync,
    parseIncoming: device.parseIncoming,
  }
}

/** Ponto de entrada do plugin (API 1): o app chama a cada carga e recarga. */
export default function createProfiles(): DeviceProfile[] {
  return [createProfile()]
}
