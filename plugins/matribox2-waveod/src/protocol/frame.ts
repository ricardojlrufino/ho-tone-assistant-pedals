import { FLAG } from './constants'

/**
 * Pacote: `F0 21 25 4D 50 00 00 cs flag len_lo len_hi off_lo off_hi <2 nibbles por byte> F7` (tamanho e posição em 7+7 bits).
 * Mensagem: `u32 cmd, u32 n, n bytes` (little-endian), conteúdo em LZO1X.
 */
const HEADER = [0xf0, 0x21, 0x25, 0x4d, 0x50, 0x00, 0x00]
const CHUNK = 0xb9
const MAX_TRANSFER = 0x3fff

/** Fluxo LZO1X válido só com literais: o pedal descompacta normalmente. */
export function lzoStore(data: Uint8Array): Uint8Array {
  const n = data.length
  const end = [0x11, 0, 0]
  if (n === 0) return Uint8Array.from(end)
  if (n <= 238) return Uint8Array.from([n + 17, ...data, ...end])
  let k = Math.floor((n - 18) / 255)
  let r = (n - 18) % 255
  if (r === 0) {
    k--
    r = 255
  }
  return Uint8Array.from([0, ...new Array<number>(k).fill(0), r, ...data, ...end])
}

/** LZO1X; lança `RangeError` se o fluxo estiver cortado ou corrompido. */
export function lzoDecompress(src: Uint8Array): Uint8Array {
  const out: number[] = []
  let ip = 0
  const next = () => {
    if (ip >= src.length) throw new RangeError('LZO: fluxo cortado')
    return src[ip++]
  }
  const literals = (n: number) => {
    while (n-- > 0) out.push(next())
  }
  const match = (distance: number, n: number) => {
    if (distance > out.length) throw new RangeError('LZO: distância inválida')
    while (n-- > 0) out.push(out[out.length - distance])
  }
  const extend = (base: number) => {
    let t = 0
    let b: number
    while ((b = next()) === 0) t += 255
    return t + base + b
  }
  // state: 0 = depois de um match sem literais; 1-3 = depois de 1 a 3 literais; 4 = depois de uma sequência longa
  let state = 0
  if (src.length > 0 && src[0] > 17) {
    const n = next() - 17
    literals(n)
    state = n < 4 ? n : 4
  }
  for (;;) {
    const t = next()
    let trailing: number
    if (t < 16) {
      if (state === 0) {
        literals((t === 0 ? extend(15) : t) + 3)
        state = 4
        continue
      }
      const d = (t >> 2) + (next() << 2)
      if (state === 4) match(d + 0x801, 3)
      else match(d + 1, 2)
      trailing = t & 3
    } else if (t >= 64) {
      match(1 + ((t >> 2) & 7) + (next() << 3), (t >> 5) + 1)
      trailing = t & 3
    } else if (t >= 32) {
      const n = (t & 31 || extend(31)) + 2
      const a = next()
      const w = a | (next() << 8)
      match(1 + (w >> 2), n)
      trailing = a & 3
    } else {
      const n = (t & 7 || extend(7)) + 2
      const a = next()
      const w = a | (next() << 8)
      const d = ((t & 8) << 11) + (w >> 2)
      if (d === 0) return Uint8Array.from(out)
      match(d + 0x4000, n)
      trailing = a & 3
    }
    literals(trailing)
    state = trailing
  }
}

/** Escreve campos little-endian. */
export class Writer {
  private bytes: number[] = []
  u8(v: number) {
    this.bytes.push(v & 0xff)
    return this
  }
  u32(v: number) {
    return this.u8(v).u8(v >>> 8).u8(v >>> 16).u8(v >>> 24)
  }
  f32(v: number) {
    const b = new Uint8Array(4)
    new DataView(b.buffer).setFloat32(0, v, true)
    this.bytes.push(...b)
    return this
  }
  text(value: string, size: number) {
    for (let i = 0; i < size; i++) this.u8(i < value.length ? value.charCodeAt(i) : 0)
    return this
  }
  done() {
    return Uint8Array.from(this.bytes)
  }
}

export const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength)

export function buildMessage(cmd: number, payload: Uint8Array, flag: number = FLAG.DATA): Uint8Array[] {
  const body = lzoStore(payload)
  const message = Uint8Array.from([...new Writer().u32(cmd).u32(body.length).done(), ...body])
  if (message.length > MAX_TRANSFER) throw new RangeError('Mensagem grande demais para o pedal')
  const frames: Uint8Array[] = []
  for (let off = 0; off < message.length; off += CHUNK) {
    const nibbles: number[] = []
    for (const b of message.subarray(off, off + CHUNK)) nibbles.push(b >> 4, b & 15)
    const cs = nibbles.reduce((a, b) => a + b, 0) & 0x7f
    frames.push(
      Uint8Array.from([...HEADER, cs, flag, message.length & 0x7f, message.length >> 7, off & 0x7f, off >> 7, ...nibbles, 0xf7]),
    )
  }
  return frames
}

export interface Message {
  cmd: number
  flag: number
  data: Uint8Array
}

/** Junta os pacotes de uma transferência. `push` devolve as mensagens quando ela se completa; nunca lança. */
export class Reassembler {
  private buffer = new Uint8Array(0)
  private got = -1
  private partial: number[] = []

  /** Aceita o que o driver entregar: um pacote, vários colados ou um pedaço. */
  push(bytes: ArrayLike<number>): Message[] {
    const out: Message[] = []
    for (let i = 0; i < bytes.length; i++) {
      const b = bytes[i]
      if (b === 0xf0) this.partial = [b]
      else if (this.partial.length > 0 && b < 0xf8) {
        this.partial.push(b)
        if (b === 0xf7) {
          out.push(...this.packet(this.partial))
          this.partial = []
        } else if (b > 0x7f || this.partial.length > 2048) this.partial = []
      }
    }
    return out
  }

  private packet(p: number[]): Message[] {
    if (p.length < 16 || p[p.length - 1] !== 0xf7) return []
    // Os bytes 5 e 6 variam entre modelos; fabricante e "MP" bastam.
    for (let i = 0; i < 5; i++) if (p[i] !== HEADER[i]) return []
    const flag = p[8]
    if (flag === FLAG.NAK) return []
    const total = p[9] | (p[10] << 7)
    const off = p[11] | (p[12] << 7)
    const n = (p.length - 14) >> 1
    let sum = 0
    for (let i = 13; i < 13 + 2 * n; i++) sum += p[i]
    if ((sum & 0x7f) !== p[7] && p[7] >= 6) {
      this.got = -1
      return []
    }
    if (off === 0) {
      this.buffer = new Uint8Array(total)
      this.got = 0
    }
    if (off !== this.got || off + n > this.buffer.length) {
      this.got = -1
      return []
    }
    for (let i = 0; i < n; i++) this.buffer[off + i] = (p[13 + 2 * i] << 4) | (p[14 + 2 * i] & 15)
    this.got += n
    if (this.got !== this.buffer.length) return []
    this.got = -1
    const out: Message[] = []
    const v = view(this.buffer)
    for (let at = 0; at + 8 <= this.buffer.length; ) {
      const cmd = v.getUint32(at, true)
      const size = v.getUint32(at + 4, true)
      if (at + 8 + size > this.buffer.length) break
      const body = this.buffer.slice(at + 8, at + 8 + size)
      try {
        out.push({ cmd, flag, data: size === 0 ? body : lzoDecompress(body) })
      } catch {
        // conteúdo sem compressão ou corrompido: nada que este plugin use
      }
      at += 8 + size
    }
    return out
  }
}
