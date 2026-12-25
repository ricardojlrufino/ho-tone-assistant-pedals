import type { DeviceEvent, DeviceSnapshot, DeviceSync, EffectDef, MidiLink } from '../../../sdk/types'
import { Catalog, clean, type ListedEffect, type LiveParam, type VxEffect } from './data/catalog'
import { Chain, type Block } from './chain'
import { CMD, codeOfId, EMPTY, FLAG, idOfCode, KNOBS, MENU_NAMES, PRESET_COUNT, PRESET_NAME_LENGTH, PRESET_VOLUME, SLOT_IDS, SLOTS, SUB } from './protocol/constants'
import { buildMessage, Reassembler, view, Writer } from './protocol/frame'
import { decodeChain, decodePreset, latin1 } from './protocol/preset'

const TIMEOUT_MS = 2500
const ACTIVE_TIMEOUT_MS = 1000
const LIST_TIMEOUT_MS = 5000
/** Os pedidos próprios do waveod são opcionais: outro firmware não responde. */
const OPTIONAL_TIMEOUT_MS = 800

const sub = (address: number) => new Writer().u32(address)
const edit = (w: Writer) => buildMessage(CMD.PRESET_SUB, w.done())

class Reader {
  private at = 0
  private v: DataView
  constructor(private d: Uint8Array) {
    this.v = view(d)
  }
  u8 = () => this.v.getUint8(this.at++)
  u16 = () => this.v.getUint16((this.at += 2) - 2, true)
  u32 = () => this.v.getUint32((this.at += 4) - 4, true)
  f32 = () => clean(this.v.getFloat32((this.at += 4) - 4, true))
  text = () => {
    const n = this.u8()
    if (this.at + n > this.d.length) throw new RangeError('Texto cortado')
    this.at += n
    return new TextDecoder().decode(this.d.subarray(this.at - n, this.at))
  }
}

export function decodeCatalogPage(data: Uint8Array): { count: number; items: (ListedEffect & { index: number })[] } {
  const r = new Reader(data)
  const menu = r.u32()
  const count = r.u32()
  r.u32()
  const items = Array.from({ length: r.u8() }, () => {
    const index = r.u16()
    const id = codeOfId(r.u32())
    const kind = r.u8()
    return { menu, index, id, missing: kind >= 3, name: r.text(), type: r.text() }
  })
  return { count, items }
}

export function decodeBlockParams(data: Uint8Array): LiveParam[] {
  const r = new Reader(data)
  r.u32()
  if (r.u32() !== 0) return []
  return Array.from({ length: r.u8() }, (_, index) => {
    const knob = r.u8()
    const synced = (r.u8() & 1) !== 0
    const [min, max, step, def, value] = [r.f32(), r.f32(), r.f32(), r.f32(), r.f32()]
    const name = r.text()
    const text = r.text()
    return { index, knob, synced, min, max, step, def, value, name, text, options: Array.from({ length: r.u8() }, () => r.text()) }
  })
}

export interface RigState {
  index: number
  volume: number
  blocks: Block[]
}

/** Estado da tela da cadeia (pedido do waveod): o outro caminho para ler o preset; os valores vêm bloco a bloco. */
export function decodeRig(data: Uint8Array): RigState {
  const r = new Reader(data)
  r.u32()
  r.u32()
  const index = r.u16()
  r.u8()
  const volume = r.u8()
  r.u16()
  // rota (3), níveis das junções (6), cena ativa e cenas em uso (2)
  for (let i = 0; i < 11; i++) r.u8()
  for (let i = 0; i < 5; i++) r.text()
  const order = Array.from({ length: r.u8() }, () => r.u8())
  const found = Array.from({ length: r.u8() }, (): Block => {
    const slot = r.u8()
    const on = r.u8() !== 0
    const menu = r.u8()
    r.u16()
    const id = codeOfId(r.u32())
    r.u8()
    r.u8()
    r.u8()
    r.text()
    r.text()
    return { slot, on, menu, id, knobs: new Array<number>(KNOBS).fill(0) }
  })
  return { index, volume, blocks: order.map((s) => found.find((b) => b.slot === s)).filter((b): b is Block => !!b) }
}

/** O pedal visto pelo app: catálogo, espelho da cadeia, comandos e leitura. */
export class MatriboxDevice {
  readonly catalog = new Catalog()
  readonly chain = new Chain()
  private preset = 0
  private loadedPreset = -1
  private incoming = new Reassembler()

  // ---------------------------------------------------------------- comandos

  toggleSlot = (uiSlot: string, enabled: boolean): Uint8Array[] => {
    const block = this.chain.blockOf(uiSlot)
    if (!block) return []
    block.on = enabled
    return edit(sub(SUB.SWITCH).u32(block.slot).u32(enabled ? 1 : 0))
  }

  selectPreset = (preset: number): Uint8Array[] => {
    if (!Number.isInteger(preset) || preset < 1 || preset > PRESET_COUNT) throw new RangeError(`Preset fora da faixa: ${preset}`)
    return edit(sub(SUB.INDEX).u32(preset - 1))
  }

  selectEffect = (uiSlot: string, effect: EffectDef): Uint8Array[] => {
    if (uiSlot === PRESET_VOLUME.id) return []
    if (!SLOT_IDS.includes(uiSlot)) throw new RangeError(`Módulo desconhecido: ${uiSlot}`)
    const block = this.chain.blockOf(uiSlot)
    if (effect.effectCode === EMPTY) {
      if (!block) return []
      const position = this.chain.remove(uiSlot)
      return edit(sub(SUB.CHAIN_EDIT).u8(position).u8(0xff).u8(block.menu).u32(idOfCode(block.id)))
    }
    const target = this.catalog.findEffect(uiSlot, effect.effectCode)
    if (!target) throw new RangeError(`${effect.name} não existe no módulo ${uiSlot}`)
    const next = { menu: target.menu, id: target.effectCode, on: true, knobs: this.defaults(target) }
    if (!block) {
      const { position } = this.chain.insert(uiSlot, next)
      return edit(sub(SUB.CHAIN_EDIT).u8(0xff).u8(position).u8(next.menu).u32(idOfCode(next.id)))
    }
    const wasOn = block.on
    const same = block.id === next.id && block.menu === next.menu
    if (same) block.on = true
    else Object.assign(block, next)
    return [
      ...(same ? [] : edit(sub(SUB.CHAIN_REPLACE).u8(block.slot).u8(next.menu).u32(idOfCode(next.id)))),
      ...(wasOn ? [] : edit(sub(SUB.SWITCH).u32(block.slot).u32(1))),
    ]
  }

  setParameter = (uiSlot: string, index: number, value: number): Uint8Array[] => {
    if (uiSlot === PRESET_VOLUME.id) return this.setPresetVolume(value)
    const block = this.chain.blockOf(uiSlot)
    const effect = block && this.catalog.get(block.id)
    if (!block || !effect) return []
    const def = effect.parameters[index]
    if (!def || !Number.isFinite(value)) throw new RangeError(`Parâmetro inválido em ${effect.name}: ${index} = ${value}`)
    const frames: Uint8Array[] = []
    // Com o Sync ligado o pedal lê este valor como figura (1/4, 1/8...): um tempo em ms pede o Sync desligado antes.
    const sync = effect.syncOf[index]
    if (sync !== undefined && block.knobs[effect.knobs[sync]] >= 1) frames.push(...this.knob(block, effect, sync, 0))
    const [lo, hi] = def.type === 'slider' ? [def.min ?? 0, def.max ?? 100] : def.type === 'toggle' ? [0, 1] : [Math.min(...def.optionValues!), Math.max(...def.optionValues!)]
    frames.push(...this.knob(block, effect, index, Math.min(hi, Math.max(lo, value))))
    return frames
  }

  private knob(block: Block, effect: VxEffect, index: number, value: number) {
    block.knobs[effect.knobs[index]] = value
    return edit(sub(SUB.KNOB).u32(block.slot).u32(index).f32(value))
  }

  /** O módulo do volume é o último da lista e não existe na cadeia do pedal: sai da conta. */
  moveChain = (chainOrder: readonly number[]): Uint8Array[] => {
    const last = chainOrder[SLOTS.length]
    if (chainOrder.length !== SLOTS.length + 1) throw new RangeError('Ordem da cadeia inválida')
    return this.chain.reorder(chainOrder.slice(0, -1).map((p) => (p > last ? p - 1 : p))).flatMap(([from, to]) => {
      // O pedal confere categoria e id só ao inserir; num movimento eles são ignorados.
      return edit(sub(SUB.CHAIN_EDIT).u8(from).u8(to).u8(0).u32(0))
    })
  }

  setPresetVolume = (volume: number): Uint8Array[] => {
    if (!(volume >= 0 && volume <= 100)) throw new RangeError(`Volume fora da faixa: ${volume}`)
    return edit(sub(SUB.VOLUME).u8(Math.round(volume)))
  }

  savePreset = (preset: number, name: string): Uint8Array[] => {
    if (!Number.isInteger(preset) || preset < 1 || preset > PRESET_COUNT) throw new RangeError(`Preset fora da faixa: ${preset}`)
    const ascii = name.normalize('NFD').replace(/[^\x20-\x7e]/g, '').trim().slice(0, PRESET_NAME_LENGTH)
    if (!ascii) throw new RangeError('Dê um nome ao preset antes de salvar')
    return buildMessage(CMD.SAVE, new Writer().u32(preset - 1).text(ascii, 20).done())
  }

  private defaults(effect: VxEffect): number[] {
    const knobs = new Array<number>(KNOBS).fill(0)
    effect.parameters.forEach((p, i) => {
      knobs[effect.knobs[i]] = p.type === 'dropdown' ? (p.optionValues![p.options!.indexOf(String(p.default))] ?? 0) : Number(p.default ?? 0)
    })
    return knobs
  }

  // ---------------------------------------------------------------- avisos do pedal

  parseIncoming = (data: ArrayLike<number>): DeviceEvent | null => {
    try {
      for (const m of this.incoming.push(data)) {
        if (m.data.length < 4) continue
        const event = m.cmd === CMD.PRESET_SUB ? this.presetEvent(m.data) : m.cmd === CMD.GLOBAL_SUB ? this.globalEvent(m.data) : null
        if (event) return event
      }
    } catch {
      // mensagem estranha: ignorada
    }
    return null
  }

  private globalEvent(d: Uint8Array): DeviceEvent | null {
    const v = view(d)
    return d.length >= 8 && v.getUint32(0, true) === SUB.MODIFIED ? { type: 'modified', modified: v.getUint32(4, true) !== 0 } : null
  }

  private presetEvent(d: Uint8Array): DeviceEvent | null {
    const v = view(d)
    const word = (k: number) => v.getUint32(4 * k, true)
    switch (word(0)) {
      case SUB.INDEX:
        this.preset = word(1)
        return this.preset < PRESET_COUNT ? { type: 'preset', preset: this.preset + 1 } : null
      case SUB.VOLUME:
        return { type: 'parameter', slotId: PRESET_VOLUME.id, paramIndex: 0, value: word(1) }
      case SUB.SWITCH: {
        const block = this.chain.bySlot(word(1))
        const slotId = block && this.chain.uiSlotOf(block.slot)
        if (!block) return null
        block.on = word(2) !== 0
        return slotId ? { type: 'toggle', slotId, enabled: block.on } : null
      }
      case SUB.KNOB: {
        const block = this.chain.bySlot(word(1))
        const effect = block && this.catalog.get(block.id)
        if (!block || !effect) return null
        const value = clean(v.getFloat32(12, true))
        block.knobs[word(2)] = value
        const index = effect.knobs.indexOf(word(2))
        const slotId = this.chain.uiSlotOf(block.slot)
        if (!slotId || index === -1 || this.isSynced(block, effect, index)) return null
        return { type: 'parameter', slotId, paramIndex: index, value }
      }
      case SUB.ALL_ON: {
        // Vários blocos de uma vez (cena, CTRL): o app não tem um evento para isso, então relê pelo aviso de preset.
        for (const b of this.chain.blocks) b.on = d[4 + b.slot] !== 0
        return { type: 'preset', preset: this.preset + 1 }
      }
      case SUB.CHAIN:
        return this.chainEvent(d.subarray(4))
      default:
        return null
    }
  }

  private chainEvent(d: Uint8Array): DeviceEvent | null {
    const n = this.chain.slotCount
    const before = new Map(SLOT_IDS.map((ui) => [ui, this.chain.codeOf(ui)]))
    const blocks = decodeChain(d, n)
    for (const b of blocks) {
      b.on = d[6 * n + b.slot] !== 0
      const old = this.chain.bySlot(b.slot)
      const effect = this.catalog.ensure(b.menu, b.id)
      b.knobs = old && old.id === b.id ? old.knobs : this.defaults(effect)
    }
    this.chain.load(blocks, true)
    const changed = SLOT_IDS.find((ui) => this.chain.codeOf(ui) !== before.get(ui))
    return changed ? { type: 'effect', slotId: changed, effectCode: this.chain.codeOf(changed) } : null
  }

  private isSynced(block: Block, effect: VxEffect, index: number) {
    const sync = effect.syncOf[index]
    return sync !== undefined && block.knobs[effect.knobs[sync]] >= 1
  }

  // ---------------------------------------------------------------- leitura

  private request(link: MidiLink, cmd: number, payload: Uint8Array, accept: (d: Uint8Array) => boolean, timeoutMs = TIMEOUT_MS): Promise<Uint8Array> {
    return new Promise((resolve, reject) => {
      const reassembler = new Reassembler()
      const unsubscribe = link.subscribe((frame) => {
        const found = reassembler.push(frame).find((m) => m.cmd === cmd && accept(m.data))
        if (!found) return
        clearTimeout(timer)
        unsubscribe()
        resolve(found.data)
      })
      const timer = setTimeout(() => {
        unsubscribe()
        reject(new Error('Sem resposta da pedaleira. Feche o waveod Studio e o editor da Sonicake e conecte de novo.'))
      }, timeoutMs)
      for (const frame of buildMessage(cmd, payload, FLAG.REQUEST)) link.send(frame)
    })
  }

  private async withRetry(read: () => Promise<Uint8Array>) {
    try {
      return await read()
    } catch {
      return read()
    }
  }

  /** Os efeitos que esta pedaleira tem, com os nomes dela. Sem resposta, vale a lista do plugin. */
  private async readCatalog(link: MidiLink) {
    const listed: ListedEffect[] = []
    try {
      for (let menu = 0; menu < MENU_NAMES.length; menu++) {
        for (let first = 0; ; ) {
          const at = first
          const data = await this.request(link, CMD.CATALOG, new Writer().u32(menu).u32(at).done(), (d) => d.length >= 13 && view(d).getUint32(0, true) === menu && view(d).getUint32(8, true) === at, OPTIONAL_TIMEOUT_MS)
          const { count, items } = decodeCatalogPage(data)
          listed.push(...items)
          first = items.length ? items[items.length - 1].index + 1 : count
          if (first >= count) break
        }
      }
      if (listed.length > 0) this.catalog.applyList(listed)
    } catch {
      // firmware sem este pedido
    }
  }

  private readBlock(link: MidiLink, slot: number) {
    return this.request(link, CMD.BLOCK, new Writer().u32(slot).done(), (d) => d.length >= 8 && view(d).getUint32(0, true) === slot, OPTIONAL_TIMEOUT_MS).then(decodeBlockParams)
  }

  private async readPreset(link: MidiLink): Promise<RigState & { slotCount: number }> {
    // O índice pedido é só devolvido na resposta: quem diz o preset ativo é o INDEX.
    const active = await this.request(link, CMD.PRESET_SUB, sub(SUB.INDEX).done(), (d) => d.length >= 8 && view(d).getUint32(0, true) === SUB.INDEX, ACTIVE_TIMEOUT_MS)
      .then((d) => view(d).getUint32(4, true))
      .catch(() => this.preset)
    const body = decodePreset(await this.request(link, CMD.PRESET, new Writer().u32(active).done(), (d) => d.length > 100))
    return { ...body, index: active }
  }

  private async readRig(link: MidiLink): Promise<RigState & { slotCount: number }> {
    const rig = decodeRig(await this.request(link, CMD.RIG, new Uint8Array(4), (d) => d.length > 30))
    for (const b of rig.blocks) {
      const effect = this.catalog.ensure(b.menu, b.id)
      const params = await this.readBlock(link, b.slot)
      this.catalog.applyParams(effect, params)
      for (const p of params) b.knobs[p.knob] = p.value
    }
    return { ...rig, slotCount: this.chain.slotCount }
  }

  readonly sync: DeviceSync = {
    readState: async (link): Promise<DeviceSnapshot> => {
      const body = await this.readPreset(link).catch((first: Error) =>
        this.readRig(link).catch(() =>
          this.readPreset(link).catch(() => {
            throw first
          }),
        ),
      )
      this.preset = body.index
      for (const b of body.blocks) this.catalog.ensure(b.menu, b.id)
      this.chain.slotCount = body.slotCount
      this.chain.load(body.blocks, this.loadedPreset === this.preset)
      this.loadedPreset = this.preset
      // Só um efeito que o plugin não conhece precisa de mais uma pergunta.
      for (const b of body.blocks) {
        const effect = this.catalog.get(b.id)
        if (!effect || effect.known) continue
        const params = await this.readBlock(link, b.slot).catch(() => [])
        this.catalog.applyParams(effect, params)
      }
      return this.snapshot(body.volume)
    },
    readPresetNames: async (link) => {
      const data = await this.withRetry(() => this.request(link, CMD.PRESET_SUB, sub(SUB.LIST).done(), (d) => d.length > 1000 && view(d).getUint32(0, true) === SUB.LIST, LIST_TIMEOUT_MS))
      const names = 4 + 4 * PRESET_COUNT
      return Array.from({ length: PRESET_COUNT }, (_, i) => latin1(data.subarray(names + 17 * i, names + 17 * (i + 1))))
    },
    // O catálogo é trocado no lugar: não há nomes a devolver.
    readUserEffectNames: async (link) => {
      await this.readCatalog(link)
      return {}
    },
    requestCurrentPreset: (link) => {
      for (const f of buildMessage(CMD.PRESET_SUB, sub(SUB.INDEX).done(), FLAG.REQUEST)) link.send(f)
    },
    requestModifiedStatus: (link) => {
      for (const f of buildMessage(CMD.GLOBAL_SUB, sub(SUB.MODIFIED).done(), FLAG.REQUEST)) link.send(f)
    },
    resyncOnEffectChange: true,
  }

  private snapshot(presetVolume: number): DeviceSnapshot {
    const slots: DeviceSnapshot['slots'] = {}
    for (const { id } of SLOTS) {
      const block = this.chain.blockOf(id)
      const effect = block && this.catalog.get(block.id)
      const parameters: Record<number, number> = {}
      if (block && effect) {
        effect.knobs.forEach((knob, index) => {
          if (!this.isSynced(block, effect, index)) parameters[index] = clean(block.knobs[knob])
        })
      }
      slots[id] = { enabled: block?.on ?? false, effectCode: block?.id ?? EMPTY, parameters }
    }
    slots[PRESET_VOLUME.id] = { enabled: true, effectCode: PRESET_VOLUME.effectCode, parameters: { 0: presetVolume } }
    return { slots, chainOrder: [...this.chain.chainOrder, SLOTS.length], presetVolume }
  }
}

/** O mesmo knob girado várias vezes: na fila, só o último valor interessa. */
export function coalesceKey(frame: Uint8Array): string | null {
  const [m] = new Reassembler().push(frame)
  if (!m || m.cmd !== CMD.PRESET_SUB || m.flag !== FLAG.DATA || m.data.length < 5) return null
  const v = view(m.data)
  const address = v.getUint32(0, true)
  if (address === SUB.KNOB) return `knob:${v.getUint32(4, true)}:${v.getUint32(8, true)}`
  return address === SUB.VOLUME ? 'volume' : null
}
