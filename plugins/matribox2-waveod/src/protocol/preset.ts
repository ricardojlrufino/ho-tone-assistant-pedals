import type { Block } from '../chain'
import { codeOfId, KNOBS, SUB } from './constants'
import { view } from './frame'

export const latin1 = (b: Uint8Array) => {
  const end = b.indexOf(0)
  return String.fromCharCode(...(end === -1 ? b : b.subarray(0, end))).replace(/\xff+$/, '').trim()
}

export interface PresetBody {
  index: number
  volume: number
  slotCount: number
  blocks: Block[]
}

/** Ordem, categoria e id de cada lugar: `i8 ordem[n], i8 menu[n], u32 id[n]`. */
export function decodeChain(d: Uint8Array, n: number): Block[] {
  if (d.length < 6 * n) throw new Error('Cadeia incompleta na resposta do pedal')
  const v = view(d)
  const blocks: Block[] = []
  for (let i = 0; i < n; i++) {
    const slot = v.getInt8(i)
    if (slot < 0 || slot >= n || blocks.some((b) => b.slot === slot)) continue
    const menu = v.getInt8(n + slot)
    if (menu < 0) continue
    blocks.push({ slot, menu, id: codeOfId(v.getUint32(2 * n + 4 * slot, true)), on: false, knobs: new Array<number>(KNOBS).fill(0) })
  }
  return blocks
}

/** O preset completo: `u32 índice` e blocos `{u32 cmd, u32 tamanho, u32 subendereço, dados}`. */
export function decodePreset(data: Uint8Array): PresetBody {
  const v = view(data)
  const parts = new Map<number, Uint8Array>()
  for (let at = 4; at + 12 <= data.length; ) {
    const size = v.getUint32(at + 4, true)
    if (size < 4 || at + 8 + size > data.length) break
    parts.set(v.getUint32(at + 8, true), data.subarray(at + 12, at + 8 + size))
    at += 8 + size
  }
  const chain = parts.get(SUB.CHAIN)
  const algr = parts.get(SUB.ALGR)
  if (!chain || !algr) throw new Error('O pedal respondeu com um preset em formato desconhecido')
  const n = parts.get(SUB.DIMS)?.[2] || 12
  const blocks = decodeChain(chain, n)
  const stride = 4 * KNOBS
  if (algr.length < n * stride + n + 1) throw new Error('Preset incompleto na resposta do pedal')
  const values = view(algr)
  for (const b of blocks) {
    b.knobs = b.knobs.map((_, k) => values.getFloat32(b.slot * stride + 4 * k, true))
    b.on = algr[n * stride + b.slot] !== 0
  }
  return { index: v.getUint32(0, true), volume: algr[n * stride + n], slotCount: n, blocks }
}
