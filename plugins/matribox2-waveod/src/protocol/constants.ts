export const CMD = {
  /** Preset em edição (corpo completo). */
  PRESET: 0x10000000,
  /** Subendereços do preset em edição; também o canal dos avisos do pedal. */
  PRESET_SUB: 0x10000001,
  GLOBAL_SUB: 0x11000001,
  SAVE: 0x15000001,
  /** Próprios do núcleo waveod (opcionais): tela da cadeia. */
  RIG: 0x1f000015,
  BLOCK: 0x1f000016,
  CATALOG: 0x1f000017,
} as const

export const SUB = {
  DIMS: 0x01000000,
  CHAIN: 0x01040000,
  CHAIN_EDIT: 0x01040001,
  CHAIN_REPLACE: 0x01040002,
  ALGR: 0x01050000,
  KNOB: 0x01050001,
  SWITCH: 0x01050002,
  VOLUME: 0x01050003,
  ALL_ON: 0x01050007,
  LIST: 0x010a0000,
  INDEX: 0x010a0001,
  MODIFIED: 0x0800,
} as const

export const FLAG = { REQUEST: 0x11, DATA: 0x12, NAK: 0x13 } as const

export const PRESET_COUNT = 240
export const KNOBS = 15
export const PRESET_NAME_LENGTH = 16
/** `effectCode` do "vazio": tira o bloco da cadeia. Fora da faixa dos ids do pedal. */
export const EMPTY = 0xfffffff0

/** O COMP 1 tem id 0 no pedal; no app ele leva outro código, para nunca ser confundido com "sem efeito". */
const ZERO = 0xfffffff1
export const codeOfId = (id: number) => (id === 0 ? ZERO : id)
export const idOfCode = (code: number) => (code === ZERO ? 0 : code)

export const MENU = { DYN: 0, FX: 1, WAH: 2, DRV: 3, AMP: 4, CAB: 5, IR: 6, EQ: 7, MOD: 8, DLY: 9, RVB: 10, CLONE: 11, LOOP: 12, SND: 13, RTN: 14, VOL: 15 } as const
const M = MENU
export const MENU_NAMES = ['Dinâmica', 'FX', 'Wah', 'Drive', 'Amp', 'Caixa', 'IR do usuário', 'EQ', 'Modulação', 'Delay', 'Reverb', 'Clone / NAM', 'FX Loop', 'Send', 'Return', 'Volume']

export interface SlotDef {
  id: string
  label: string
  color: string
  menus: readonly number[]
  /** Fica antes do amp quando vazio. */
  pre?: boolean
}

const ALL = MENU_NAMES.map((_, i) => i)

/**
 * O pedal tem uma cadeia livre de 12 blocos; o app trabalha com módulos fixos. Aqui cada módulo aceita uma
 * categoria, e os blocos do preset são distribuídos entre eles (`chain.ts`). `EXT` aceita qualquer categoria e recebe
 * o que não couber.
 */
export const SLOTS: readonly SlotDef[] = [
  { id: 'DYN', label: 'DYN', color: '#17D0D8', menus: [M.DYN], pre: true },
  { id: 'DYN2', label: 'DYN 2', color: '#17D0D8', menus: [M.DYN], pre: true },
  { id: 'WAH', label: 'WAH', color: '#FE93A4', menus: [M.WAH], pre: true },
  { id: 'FX', label: 'FX', color: '#E698DF', menus: [M.FX], pre: true },
  { id: 'DRV', label: 'DRV', color: '#FF958D', menus: [M.DRV], pre: true },
  { id: 'DRV2', label: 'DRV 2', color: '#FF958D', menus: [M.DRV], pre: true },
  { id: 'AMP', label: 'AMP', color: '#F4A25C', menus: [M.AMP, M.CLONE] },
  { id: 'CAB', label: 'CAB', color: '#D1B64A', menus: [M.CAB, M.IR] },
  { id: 'EQ', label: 'EQ', color: '#80CD82', menus: [M.EQ] },
  { id: 'MOD', label: 'MOD', color: '#C4A4FE', menus: [M.MOD] },
  { id: 'MOD2', label: 'MOD 2', color: '#C4A4FE', menus: [M.MOD] },
  { id: 'DLY', label: 'DLY', color: '#73BDFF', menus: [M.DLY] },
  { id: 'DLY2', label: 'DLY 2', color: '#73BDFF', menus: [M.DLY] },
  { id: 'RVB', label: 'RVB', color: '#36D2BA', menus: [M.RVB] },
  { id: 'RVB2', label: 'RVB 2', color: '#36D2BA', menus: [M.RVB] },
  { id: 'LOOP', label: 'LOOP', color: '#9FB0FF', menus: [M.LOOP, M.SND, M.RTN] },
  { id: 'VOL2', label: 'VOL 2', color: '#B5C159', menus: [M.VOL] },
  { id: 'EXT', label: '+1', color: '#94a3b8', menus: ALL },
  { id: 'EXT2', label: '+2', color: '#94a3b8', menus: ALL },
]
export const SLOT_IDS = SLOTS.map((s) => s.id)

/** O volume do preset, mostrado como o último módulo. Não é um bloco da cadeia do pedal: não ocupa lugar nem sai dali. */
export const PRESET_VOLUME = { id: 'VOL', label: 'VOL', color: '#B5C159', effectCode: 0xfffffff2 } as const
