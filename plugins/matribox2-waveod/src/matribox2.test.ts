import { describe, expect, it } from 'vitest'
import type { MidiLink } from '../../../sdk/types'
import createProfiles, { createProfile } from './index'
import { MatriboxDevice } from './device'
import { Chain, type Block } from './chain'
import { CMD, EMPTY, FLAG, KNOBS, SLOT_IDS, SUB } from './protocol/constants'
import { buildMessage, lzoDecompress, lzoStore, Reassembler, view, Writer } from './protocol/frame'

const block = (slot: number, menu: number, id = menu + 1): Block => ({ slot, menu, id, on: true, knobs: new Array<number>(KNOBS).fill(0) })
const decode = (frames: Uint8Array[]) => {
  const r = new Reassembler()
  return frames.flatMap((f) => r.push(f))
}

describe('quadro', () => {
  it('monta o pacote com cabeçalho, soma e nibbles', () => {
    const [f] = buildMessage(CMD.PRESET_SUB, new Writer().u32(SUB.INDEX).u32(3).done())
    expect(Array.from(f.slice(0, 7))).toEqual([0xf0, 0x21, 0x25, 0x4d, 0x50, 0, 0])
    expect(f[7]).toBe(f.slice(13, -1).reduce((a, b) => a + b, 0) & 0x7f)
    expect(f[8]).toBe(FLAG.DATA)
    expect(Array.from(f.slice(1, -1)).every((b) => b < 0x80)).toBe(true)
  })
  it('compacta e descompacta em todos os tamanhos', () => {
    for (const n of [0, 1, 3, 4, 17, 238, 239, 255, 272, 273, 274, 528, 529, 1000, 4000]) {
      const data = Uint8Array.from({ length: n }, (_, i) => (i * 7 + (i >> 5)) & 255)
      expect(lzoDecompress(lzoStore(data))).toEqual(data)
    }
  })
  it('descompacta repetições e recusa fluxo cortado', () => {
    const z = Uint8Array.from([0x14, 97, 98, 99, 0x3e, 0x08, 0x00, 0x11, 0, 0])
    const out = lzoDecompress(z)
    expect(out.length).toBe(35)
    expect(out.every((b, i) => b === 97 + (i % 3))).toBe(true)
    expect(() => lzoDecompress(z.subarray(0, 5))).toThrow(RangeError)
  })
  it('aceita pacotes colados e picotados pelo driver', () => {
    const all = buildMessage(1, Uint8Array.from({ length: 900 }, (_, i) => i & 255)).flatMap((f) => Array.from(f))
    expect(new Reassembler().push(all)[0].data.length).toBe(900)
    const r = new Reassembler()
    const got = []
    for (let i = 0; i < all.length; i += 37) got.push(...r.push(all.slice(i, i + 37)))
    expect(got.length).toBe(1)
  })
  it('remonta mensagens longas e descarta pacote corrompido', () => {
    const frames = buildMessage(1, Uint8Array.from({ length: 900 }, (_, i) => i & 255))
    expect(frames.length).toBeGreaterThan(1)
    expect(decode(frames)[0].data.length).toBe(900)
    const bad = frames.map((f) => f.slice())
    bad[1][20] ^= 1
    expect(decode(bad)).toEqual([])
  })
})

describe('cadeia', () => {
  it('distribui por categoria, na ordem do sinal, com os vazios perto do lugar deles', () => {
    const c = new Chain()
    c.load([block(4, 4), block(0, 0), block(7, 3), block(2, 5)], false)
    expect(['AMP', 'DYN', 'DRV', 'CAB'].map((u) => c.blockOf(u)?.slot)).toEqual([4, 0, 7, 2])
    expect(c.sequence.indexOf('WAH')).toBeLessThan(c.sequence.indexOf('AMP'))
    expect([...c.chainOrder].sort((a, b) => a - b)).toEqual(SLOT_IDS.map((_, i) => i))
  })
  it('põe o que sobra nos módulos extras e reordena sem perder ninguém', () => {
    const c = new Chain()
    c.load(Array.from({ length: 5 }, (_, i) => block(i, 3)), false)
    expect(['DRV', 'DRV2', 'EXT', 'EXT2'].map((u) => c.blockOf(u)?.slot)).toEqual([0, 1, 2, 3])
    const seq = ['EXT2', ...c.sequence.filter((u) => u !== 'EXT2')]
    c.reorder(SLOT_IDS.map((u) => seq.indexOf(u)))
    expect(c.blocks.map((b) => b.slot).sort()).toEqual([0, 1, 2, 3, 4])
    expect(c.blocks[0].slot).toBe(3)
  })
  it('recusa o 13º bloco', () => {
    const c = new Chain()
    c.load(Array.from({ length: 12 }, (_, i) => block(i, i)), false)
    expect(() => c.insert('EXT', block(0, 3))).toThrow(/cheia/)
  })
})

describe('catálogo', () => {
  const profile = createProfiles()[0]
  it('é consistente', () => {
    for (const { id } of profile.slots) {
      const effects = profile.getEffects(id)!
      expect(new Set(effects.map((e) => e.effectCode)).size).toBe(effects.length)
      for (const e of effects) {
        expect(profile.findEffect(id, e.effectCode)).toBe(e)
        for (const p of e.parameters) {
          if (p.type === 'dropdown') {
            expect(p.options).toContain(p.default)
            expect(p.optionValues!.length).toBe(p.options!.length)
          } else if (p.type === 'slider') {
            expect(p.default).toBeGreaterThanOrEqual(p.min!)
            expect(p.default).toBeLessThanOrEqual(p.max!)
          }
        }
      }
    }
  })
  it('reconhece a porta do pedal e não as da Valeton nem a Matribox 1', () => {
    for (const n of ['Matribox II PRO', 'Matribox II PRO [0]', 'Matribox II PRO MIDI', 'QME-200']) expect(profile.portHint.test(n)).toBe(true)
    for (const n of ['Valeton GP-150', 'GP-50', 'Matribox', 'Midi Through']) expect(profile.portHint.test(n)).toBe(false)
  })
})

describe('comandos', () => {
  const setup = () => {
    const d = new MatriboxDevice()
    return { d, p: createProfile(d) }
  }
  it('insere, troca e tira um bloco', () => {
    const { p } = setup()
    const [a, b] = p.getEffects('AMP')!.slice(1)
    const ctx = { effectCode: null, extra17: 0 }
    const words = (f: Uint8Array[]) => decode(f).map((m) => view(m.data).getUint32(0, true))
    expect(words(p.commands.selectEffect('AMP', a, ctx, 'midi'))).toEqual([SUB.CHAIN_EDIT])
    expect(words(p.commands.selectEffect('AMP', b, ctx, 'midi'))).toEqual([SUB.CHAIN_REPLACE])
    expect(words(p.commands.selectEffect('AMP', p.findEffect('AMP', EMPTY)!, ctx, 'midi'))).toEqual([SUB.CHAIN_EDIT])
    expect(p.commands.toggleSlot('AMP', true, 'midi')).toEqual([])
  })
  it('recusa argumentos fora da faixa', () => {
    const { p } = setup()
    expect(() => p.commands.selectPreset(0, 'midi')).toThrow(RangeError)
    expect(() => p.commands.selectPreset(241, 'midi')).toThrow(RangeError)
    expect(() => p.commands.setParameter('VOL', { effectCode: null, extra17: 0 }, 0, 101, 'midi')).toThrow(RangeError)
    expect(() => p.commands.savePreset!(1, '', 'midi')).toThrow(RangeError)
  })
  it('mostra o volume do preset como o último módulo, fixo e sempre ligado', () => {
    const { d, p } = setup()
    expect(p.commands.setPresetVolume).toBeUndefined()
    expect(p.slots[p.slots.length - 1].id).toBe('VOL')
    expect([p.alwaysOnSlots, p.fixedSlots]).toEqual([['VOL'], ['VOL']])
    const [m] = decode(p.commands.setParameter('VOL', { effectCode: null, extra17: 0 }, 0, 63, 'midi'))
    expect([view(m.data).getUint32(0, true), m.data[4]]).toEqual([SUB.VOLUME, 63])
    expect(p.commands.toggleSlot('VOL', false, 'midi')).toEqual([])
    expect(p.commands.selectEffect('VOL', p.getEffects('VOL')![0], { effectCode: null, extra17: 0 }, 'midi')).toEqual([])
    const [notice] = buildMessage(CMD.PRESET_SUB, new Writer().u32(SUB.VOLUME).u32(41).done())
    expect(p.parseIncoming!(notice)).toEqual({ type: 'parameter', slotId: 'VOL', paramIndex: 0, value: 41 })
    // Arrastar outro módulo não muda o volume de lugar nem manda nada a mais; soltar depois dele vale como o fim.
    d.chain.load([block(0, 0), block(1, 3), block(2, 4)], false)
    const n = SLOT_IDS.length
    expect(p.commands.moveChain!([...d.chain.chainOrder, n], 'midi')).toEqual([])
    const seq = [...d.chain.sequence.filter((u) => u !== 'DYN'), 'VOL', 'DYN']
    expect(decode(p.commands.moveChain!([...SLOT_IDS, 'VOL'].map((u) => seq.indexOf(u)), 'midi')).length).toBe(1)
    expect(d.chain.blocks.map((b) => b.slot)).toEqual([1, 2, 0])
  })
  it('só manda comandos de preset e de salvar', () => {
    const { p } = setup()
    const amp = p.getEffects('AMP')![1]
    const all = [
      ...p.commands.selectEffect('AMP', amp, { effectCode: null, extra17: 0 }, 'midi'),
      ...p.commands.setParameter('AMP', { effectCode: amp.effectCode, extra17: 0 }, 0, 50, 'midi'),
      ...p.commands.savePreset!(240, 'Culto', 'midi'),
    ]
    expect(new Set(decode(all).map((m) => m.cmd))).toEqual(new Set([CMD.PRESET_SUB, CMD.SAVE]))
  })
  it('funde só o mesmo knob', () => {
    const { p } = setup()
    const amp = p.getEffects('AMP')![1]
    p.commands.selectEffect('AMP', amp, { effectCode: null, extra17: 0 }, 'midi')
    const key = (i: number, v: number) => p.coalesceKey!(p.commands.setParameter('AMP', { effectCode: amp.effectCode, extra17: 0 }, i, v, 'midi')[0])
    expect(key(0, 1)).toBe(key(0, 2))
    expect(key(0, 1)).not.toBe(key(1, 1))
    expect(p.coalesceKey!(p.commands.selectPreset(1, 'midi')[0])).toBeNull()
  })
})

describe('leitura', () => {
  it('ignora lixo', () => {
    const p = createProfiles()[0]
    for (const g of [[], [0xf0, 0xf7], new Array<number>(40).fill(0xf0)]) expect(p.parseIncoming!(g)).toBeNull()
  })
  it('rejeita quando o pedal não responde', async () => {
    const link: MidiLink = { kind: 'usb', name: 'x', send: () => {}, subscribe: () => () => {} }
    await expect(createProfiles()[0].sync!.readState(link)).rejects.toThrow(/Sem resposta/)
  }, 20000)
})
