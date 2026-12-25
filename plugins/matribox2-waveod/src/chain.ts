import { EMPTY, SLOTS, SLOT_IDS } from './protocol/constants'

export interface Block {
  /** Posição de armazenamento no pedal (0-11): é o que os comandos usam, e não muda ao arrastar. */
  slot: number
  menu: number
  /** `effectCode` do efeito. */
  id: number
  on: boolean
  /** Valores na ordem do vetor de knobs do pedal. */
  knobs: number[]
}

const DEF = Object.fromEntries(SLOTS.map((s) => [s.id, s]))
const AMP_AT = SLOT_IDS.indexOf('AMP')

/**
 * Espelho da cadeia do pedal e de como os blocos dela aparecem nos módulos do app. Um bloco que não couber em
 * nenhum módulo fica sem módulo (`null`), mas conserva o lugar na cadeia.
 */
export class Chain {
  slotCount = 12
  /** Blocos na ordem do sinal. */
  blocks: Block[] = []
  /** Bloco de cada módulo do app. */
  private uiOf = new Map<number, string>()
  /** Todos os módulos do app na ordem do sinal, vazios inclusive. */
  sequence: string[] = [...SLOT_IDS]

  blockOf(uiSlot: string): Block | undefined {
    return this.blocks.find((b) => this.uiOf.get(b.slot) === uiSlot)
  }

  uiSlotOf(slot: number): string | undefined {
    return this.uiOf.get(slot)
  }

  bySlot(slot: number): Block | undefined {
    return this.blocks.find((b) => b.slot === slot)
  }

  /** `keep`: mudança no mesmo preset; os blocos que continuam ficam no módulo em que já estavam. */
  load(blocks: Block[], keep: boolean) {
    const before = this.uiOf
    const previous = this.blocks
    this.uiOf = new Map()
    this.blocks = blocks
    const taken = new Set<string>()
    const assign = (b: Block, ui: string) => {
      this.uiOf.set(b.slot, ui)
      taken.add(ui)
    }
    if (keep) {
      for (const b of blocks) {
        const ui = before.get(b.slot)
        const was = previous.find((x) => x.slot === b.slot)
        if (ui && was && !taken.has(ui) && DEF[ui].menus.includes(b.menu)) assign(b, ui)
      }
    }
    for (const b of blocks) {
      if (this.uiOf.has(b.slot)) continue
      const ui = SLOTS.find((s) => !taken.has(s.id) && s.menus.includes(b.menu))
      if (ui) assign(b, ui.id)
    }
    this.arrange(keep)
  }

  /** Põe os módulos ocupados na ordem do sinal e os vazios perto de onde costumam ficar. */
  private arrange(keep: boolean) {
    const used = this.blocks.map((b) => this.uiOf.get(b.slot)).filter((ui): ui is string => !!ui)
    if (keep) {
      // Os vazios ficam onde estão; os ocupados preenchem os outros lugares na ordem nova.
      const set = new Set(used)
      let i = 0
      this.sequence = this.sequence.map((ui) => (set.has(ui) ? used[i++] : ui))
      return
    }
    const out = [...used]
    SLOT_IDS.forEach((ui, k) => {
      if (out.includes(ui)) return
      let at = k === 0 ? 0 : out.indexOf(SLOT_IDS[k - 1]) + 1
      const amp = out.indexOf('AMP')
      if (k < AMP_AT && amp !== -1 && at > amp) at = amp
      out.splice(at, 0, ui)
    })
    this.sequence = out
  }

  /** Posição de cada módulo (na ordem de `profile.slots`), como o app espera. */
  get chainOrder(): number[] {
    return SLOT_IDS.map((ui) => this.sequence.indexOf(ui))
  }

  /** Onde um bloco novo do módulo entra na cadeia do pedal. */
  private insertPosition(uiSlot: string): number {
    const at = this.sequence.indexOf(uiSlot)
    const next = this.blocks.findIndex((b) => {
      const ui = this.uiOf.get(b.slot)
      return ui !== undefined && this.sequence.indexOf(ui) > at
    })
    return next === -1 ? this.blocks.length : next
  }

  /** O pedal guarda o bloco novo no primeiro lugar livre. */
  insert(uiSlot: string, block: Omit<Block, 'slot'>): { position: number; slot: number } {
    let slot = 0
    while (this.bySlot(slot)) slot++
    if (slot >= this.slotCount) throw new RangeError(`A cadeia está cheia (${this.slotCount} blocos). Tire um efeito antes de colocar outro.`)
    const position = this.insertPosition(uiSlot)
    this.blocks.splice(position, 0, { ...block, slot })
    this.uiOf.set(slot, uiSlot)
    return { position, slot }
  }

  remove(uiSlot: string): number {
    const position = this.blocks.findIndex((b) => this.uiOf.get(b.slot) === uiSlot)
    if (position !== -1) {
      this.uiOf.delete(this.blocks[position].slot)
      this.blocks.splice(position, 1)
    }
    return position
  }

  /** Aplica a ordem pedida no app e devolve os movimentos `[de, para]` que a produzem no pedal. */
  reorder(chainOrder: readonly number[]): [number, number][] {
    if (chainOrder.length !== SLOT_IDS.length || new Set(chainOrder).size !== SLOT_IDS.length || chainOrder.some((p) => !(p >= 0 && p < SLOT_IDS.length))) {
      throw new RangeError('Ordem da cadeia inválida')
    }
    const sequence: string[] = []
    chainOrder.forEach((position, i) => (sequence[position] = SLOT_IDS[i]))
    this.sequence = sequence
    const wanted = sequence.map((ui) => this.blockOf(ui)).filter((b): b is Block => !!b)
    // Um bloco sem módulo não aparece no app: fica na posição em que está.
    this.blocks.forEach((b, i) => {
      if (!this.uiOf.has(b.slot)) wanted.splice(i, 0, b)
    })
    // Arrastar um bloco para a frente é um movimento só; achar o par evita empurrar todos os outros.
    const now = [...this.blocks]
    const moves: [number, number][] = []
    const apply = (from: number, to: number) => {
      now.splice(to, 0, ...now.splice(from, 1))
      moves.push([from, to])
    }
    const first = now.findIndex((b, i) => b !== wanted[i])
    if (first !== -1) {
      const trial = [...now]
      const to = wanted.indexOf(now[first])
      trial.splice(to, 0, ...trial.splice(first, 1))
      if (trial.every((b, i) => b === wanted[i])) apply(first, to)
    }
    wanted.forEach((b, i) => {
      const from = now.indexOf(b)
      if (from !== i) apply(from, i)
    })
    this.blocks = now
    return moves
  }

  codeOf(uiSlot: string): number {
    return this.blockOf(uiSlot)?.id ?? EMPTY
  }
}
