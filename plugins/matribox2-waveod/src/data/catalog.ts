import type { EffectDef, EffectParameterDef } from '../../../../sdk/types'
import raw from './effects.json'
import { BASED_ON } from './basedOn'
import { codeOfId, EMPTY, MENU_NAMES, PRESET_VOLUME, SLOTS } from '../protocol/constants'

/** `[posição do knob, nome, min, max, passo, padrão, flags de sincronismo, unidade?, opções?]`, na ordem da biblioteca. */
type RawParam = [number, string, number, number, number, number, number, string?, string[]?]
type RawEffect = [menu: number, id: number, name: string, type: string, params: RawParam[]]

export interface VxEffect extends EffectDef {
  menu: number
  /** Por parâmetro (`index`): a posição dele no vetor de knobs do bloco. */
  knobs: number[]
  /** Por parâmetro de tempo: o `index` da chave Sync que o controla. */
  syncOf: Record<number, number>
  /** Faixas e nomes conhecidos? Um efeito que só o pedal tem começa sem parâmetros. */
  known: boolean
}

export interface LiveParam {
  index: number
  knob: number
  synced: boolean
  min: number
  max: number
  step: number
  def: number
  value: number
  name: string
  text: string
  options: string[]
}

/** Tira o ruído do float32 (0.10000000149 → 0.1). */
export const clean = (v: number) => Number(v.toPrecision(6))

function toParameter(index: number, name: string, min: number, max: number, step: number, def: number, unit?: string, options?: string[]): EffectParameterDef {
  if (options?.length) {
    if (options.length === 2 && options[0] === 'Off' && options[1] === 'On' && min === 0) return { name, type: 'toggle', index, default: def >= 1 }
    const list = options.slice(0, max - min + 1)
    return {
      name,
      type: 'dropdown',
      index,
      options: list,
      optionValues: list.map((_, i) => min + i),
      default: list[Math.min(list.length - 1, Math.max(0, Math.round(def - min)))],
    }
  }
  return { name, type: 'slider', index, min, max, step: step > 0 ? step : 1, default: def, ...(unit ? { unit } : {}) }
}

function describe(name: string) {
  const based = BASED_ON[name]
  return based ? { summary: `Based on: ${based}`, description: `Inspirado em: ${based}` } : {}
}

function fromRaw([menu, id, name, type, params]: RawEffect): VxEffect {
  const syncOf: Record<number, number> = {}
  // flags 0x1N: o valor segue a chave de sincronismo do parâmetro N
  params.forEach((p, k) => {
    if ((p[6] & 0xf0) === 0x10) syncOf[k] = p[6] & 15
  })
  return {
    menu,
    effectCode: codeOfId(id),
    name,
    group: groupOf(menu, type),
    ...describe(name),
    parameters: params.map((p, k) => toParameter(k, p[1], p[2], p[3], p[4], p[5], p[7], p[8])),
    knobs: params.map((p) => p[0]),
    syncOf,
    known: true,
  }
}

const groupOf = (menu: number, type: string) => (type && !['All', '/', '-'].includes(type) && type !== MENU_NAMES[menu] ? `${MENU_NAMES[menu]} · ${type}` : MENU_NAMES[menu])

const emptyEffect = (): VxEffect => ({
  menu: -1,
  effectCode: EMPTY,
  name: '(vazio)',
  description: 'Sem bloco neste módulo. Escolher isto tira o bloco da cadeia.',
  summary: 'Empty module: no block in the chain. Selecting it removes the block.',
  parameters: [],
  knobs: [],
  syncOf: {},
  known: true,
})

const presetVolumeEffect = (): VxEffect => ({
  menu: -1,
  effectCode: PRESET_VOLUME.effectCode,
  name: 'Volume do preset',
  description: 'O volume geral deste preset, no fim da cadeia.',
  summary: 'Overall output level of the preset. Always on, always last.',
  parameters: [{ name: 'Volume', type: 'slider', index: 0, min: 0, max: 100, step: 1, default: 50 }],
  knobs: [0],
  syncOf: {},
  known: true,
})

export interface ListedEffect {
  menu: number
  id: number
  name: string
  type: string
  /** O módulo do efeito não está instalado no pedal. */
  missing: boolean
}

export class Catalog {
  private byId = new Map<number, VxEffect>()
  private bySlot = new Map<string, VxEffect[]>()
  private readonly empty = emptyEffect()

  constructor() {
    this.bySlot.set(PRESET_VOLUME.id, [presetVolumeEffect()])
    this.load((raw as unknown as RawEffect[]).map(fromRaw))
  }

  private load(effects: VxEffect[]) {
    this.byId = new Map(effects.map((e) => [e.effectCode, e]))
    for (const slot of SLOTS) {
      const list = [this.empty, ...slot.menus.flatMap((menu) => effects.filter((e) => e.menu === menu))]
      // A mesma lista é reaproveitada: o app pode ter guardado a referência.
      const current = this.bySlot.get(slot.id)
      if (current) current.splice(0, current.length, ...list)
      else this.bySlot.set(slot.id, list)
    }
  }

  getEffects = (slotId: string): VxEffect[] | undefined => this.bySlot.get(slotId)

  findEffect = (slotId: string, code: number): VxEffect | undefined => this.bySlot.get(slotId)?.find((e) => e.effectCode === code)

  get(id: number): VxEffect | undefined {
    return this.byId.get(id)
  }

  /** Troca a lista de fábrica pela que o pedal informou: nomes dele, efeitos a mais e a menos. */
  applyList(listed: ListedEffect[]) {
    const effects = listed
      .filter((l) => !l.missing)
      .map((l): VxEffect => {
        const known = this.byId.get(l.id)
        if (known && known.menu === l.menu) return Object.assign(known, { name: l.name })
        return { menu: l.menu, effectCode: l.id, name: l.name, group: groupOf(l.menu, l.type), ...describe(l.name), parameters: [], knobs: [], syncOf: {}, known: false }
      })
    this.load(effects)
  }

  /** Um efeito do preset que a lista não tem (módulo desinstalado): aparece com o número, sem parâmetros. */
  ensure(menu: number, id: number): VxEffect {
    const found = this.byId.get(id)
    if (found) return found
    const effect: VxEffect = { menu, effectCode: id, name: `Efeito ${id.toString(16)}`, group: MENU_NAMES[menu], parameters: [], knobs: [], syncOf: {}, known: false }
    this.load([...this.byId.values(), effect])
    return effect
  }

  /** Os parâmetros como o pedal os descreve para um bloco em uso. */
  applyParams(effect: VxEffect, params: LiveParam[]) {
    const unitOf = (p: LiveParam) => /^[-+]?[\d.]+ ?(ms|Hz|%|dB)$/.exec(p.text)?.[1]
    effect.parameters = params.map((p) => {
      const old = effect.parameters[p.index]
      // Com o sincronismo ligado a faixa informada é a das figuras (0-10), não a do parâmetro.
      if (p.synced) return old ?? toParameter(p.index, p.name, p.min, p.max, p.step, p.def)
      return toParameter(p.index, p.name, p.min, p.max, p.step, p.def, old?.name === p.name ? old.unit : unitOf(p), p.options)
    })
    effect.knobs = params.map((p) => p.knob)
    effect.known = true
  }
}
