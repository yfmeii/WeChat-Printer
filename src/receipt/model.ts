import type { ReceiptNode } from '../lib/contracts';
import { printableText } from '../lib/printable-text.ts';
import type { Crop, ImageTone } from './images.ts';

export { printableText, containsUnsupportedText } from '../lib/printable-text.ts';
export const MAX_COLUMN_WIDTH = 4294967295;
export const LINE_CAPACITIES = [32, 16, 10] as const;

export type Alignment = 0 | 1 | 2;
export type ScaleLevel = 0 | 1 | 2;

export interface FontScale {
  width: ScaleLevel;
  height: ScaleLevel;
}

export interface TableColumn {
  width: number | null;
  alignment: Alignment;
}

export interface BitmapStyle {
  fontSize?: number;
  lineHeight?: number;
  bold?: boolean;
  widthPercent?: number;
  spaceAfter?: number;
  blankHeight?: number;
}

interface ItemByType {
  text: { columns: string[]; alignment?: Alignment };
  scaledText: FontScale & { text: string; alignment: Alignment };
  image: {
    url: string;
    alignment: Alignment;
    sourceBlob?: Blob | null;
    processedDataUrl?: string;
    imageExpiresAt?: number | undefined;
    crop?: Crop | null;
    tone?: ImageTone | null;
  };
  qrcode: { value: string; alignment: Alignment };
  table: FontScale & { columns: TableColumn[]; rows: string[][] };
  eol: object;
}

export type BlockType = keyof ItemByType;
export type ReceiptItem<Type extends BlockType = BlockType> = {
  [Kind in Type]: { id: string; type: Kind; bitmapStyle?: BitmapStyle } & ItemByType[Kind];
}[Type];
export type ItemChanges<Type extends BlockType> = Partial<ItemByType[Type]>;

export const BITMAP_FIELDS = {
  fontSize: { label: '字号（px）', min: 10, max: 56 },
  lineHeight: { label: '行高（%）', min: 110, max: 250 },
  widthPercent: { label: '宽度（%）', min: 15, max: 100 },
  spaceAfter: { label: '段后间距（px）', min: 0, max: 80 },
  blankHeight: { label: '空行高度（px）', min: 1, max: 100 },
} as const;

export function bitmapFontSize(item: ReceiptItem): number {
  return item.type === 'scaledText' || item.type === 'table' ? 14 * (1 + item.height) : 14;
}

let nextItemId = 0;

export function createItem<Type extends BlockType>(type: Type): ReceiptItem<Type>;
export function createItem(type: BlockType): ReceiptItem {
  const id = `receipt-${++nextItemId}`;
  switch (type) {
    case 'text': return { id, type, columns: [''] };
    case 'scaledText': return { id, type, text: '', alignment: 1, width: 1, height: 1 };
    case 'image': return { id, type, url: '', alignment: 1 };
    case 'qrcode': return { id, type, value: '', alignment: 1 };
    case 'table': return {
      id, type, columns: [{ width: 15, alignment: 0 }, { width: 15, alignment: 2 }],
      rows: [['', '']], width: 0, height: 0,
    };
    case 'eol': return { id, type };
    default: throw new Error('未知票面内容类型');
  }
}

interface ReceiptPreset {
  id: string;
  name: string;
  fields: string;
  createItems: () => ReceiptItem[];
}

// 分隔线、裁切线和勾选框使用 ASCII 字符，小票机排版宽度与打印宽度一致。
const PRESET_SEPARATOR = '-'.repeat(LINE_CAPACITIES[0]);
const PRESET_CUT_LINE = '- '.repeat(LINE_CAPACITIES[0] / 2).trimEnd();
const PRESET_CHECKBOX = '[ ]';

function createPresetTitle(text: string, scale: ScaleLevel = 1): ReceiptItem<'scaledText'> {
  return { ...createItem('scaledText'), text, width: scale, height: scale };
}

function createPresetText(line: string): ReceiptItem<'text'> {
  return { ...createItem('text'), columns: [line] };
}

function createCenteredText(line: string): ReceiptItem<'text'> {
  return { ...createItem('text'), columns: [line], alignment: 1 };
}

function createPresetTable(columns: TableColumn[], rows: string[][], scale: ScaleLevel = 0): ReceiptItem<'table'> {
  return { ...createItem('table'), columns, rows, width: scale, height: scale };
}

// 标签右对齐、填写栏左对齐，两列在中线相接，表单在居中券面下保持居中。
function createCenteredForm(rows: string[][]): ReceiptItem<'table'> {
  return createPresetTable([{ width: 14, alignment: 2 }, { width: 18, alignment: 0 }], rows);
}

// 每格 3 个半角宽：星期和 [] 都占前 2 格，左对齐时上下对齐。
function createHabitLine(label: string, cells: readonly string[]): ReceiptItem<'text'> {
  return createPresetText(`${label}  ${cells.join(' ')}`);
}

const HABIT_DAYS = ['一', '二', '三', '四', '五', '六', '日'];
const EMPTY_HABIT_CELLS = HABIT_DAYS.map(() => '[]');

export const RECEIPT_PRESETS = [
  {
    id: 'shopping-list', name: '购物清单', fields: '勾选框、物品、数量和预算',
    createItems: () => [
      createPresetTitle('购物清单'),
      createItem('eol'),
      createPresetTable(
        [{ width: 4, alignment: 0 }, { width: 16, alignment: 0 }, { width: 12, alignment: 2 }],
        [
          [PRESET_CHECKBOX, '鸡蛋', '1盒'],
          [PRESET_CHECKBOX, '番茄', '4个'],
          [PRESET_CHECKBOX, '酸奶', '6杯'],
          [PRESET_CHECKBOX, '卷纸', '1提'],
          [PRESET_CHECKBOX, '猫粮', '2袋'],
          [PRESET_CHECKBOX, '给自己的零食', '随缘'],
        ],
      ),
      createItem('eol'),
      createPresetTable(
        [{ width: 16, alignment: 0 }, { width: 16, alignment: 2 }],
        [['共6样', '预算200元']],
      ),
    ],
  },
  {
    id: 'habit-tracker', name: '本周打卡', fields: '习惯与周一到周日的打卡格',
    createItems: () => [
      createPresetTitle('本周打卡'),
      createItem('eol'),
      createHabitLine('习惯', HABIT_DAYS),
      createHabitLine('喝水', EMPTY_HABIT_CELLS),
      createHabitLine('早睡', EMPTY_HABIT_CELLS),
      createHabitLine('运动', EMPTY_HABIT_CELLS),
      createHabitLine('读书', EMPTY_HABIT_CELLS),
      createHabitLine('摸鱼', EMPTY_HABIT_CELLS),
      createItem('eol'),
      createPresetText('做到一天，打一个钩'),
      createPresetText('全勤奖励：__________'),
    ],
  },
  {
    id: 'fortune', name: '今日运势', fields: '大字签文、宜忌和幸运色',
    createItems: () => [
      createPresetTitle('今日运势'),
      createItem('eol'),
      createPresetTitle('大吉', 2),
      createCenteredText('诸事顺利，适合摸鱼'),
      createItem('eol'),
      createPresetTable(
        [{ width: 4, alignment: 0 }, { width: 28, alignment: 0 }],
        [['宜', '晒太阳，早点下班'], ['忌', '熬夜，和猫讲道理']],
      ),
      createItem('eol'),
      createPresetTable(
        [{ width: 16, alignment: 1 }, { width: 16, alignment: 1 }],
        [['幸运色', '幸运数字']],
      ),
      createPresetTable(
        [{ width: 8, alignment: 1 }, { width: 8, alignment: 1 }],
        [['薄荷绿', '7']],
        1,
      ),
    ],
  },
  {
    id: 'chore-coupon', name: '家务兑换券', fields: '裁切线、券名、签发人和有效期',
    createItems: () => [
      createPresetText(PRESET_CUT_LINE),
      createItem('eol'),
      createCenteredText('家务兑换券'),
      createPresetTitle('免洗碗券', 2),
      createCenteredText('凭此券，今晚的碗签发人包了'),
      createItem('eol'),
      createCenteredForm([['签发人：', '________'], ['有效期至：', '__月__日']]),
      createItem('eol'),
      createPresetText(PRESET_CUT_LINE),
    ],
  },
  {
    id: 'guest-wifi', name: '访客 Wi-Fi', fields: '扫码连网的二维码、网络名和密码',
    createItems: () => [
      createPresetTitle('欢迎来玩'),
      createCenteredText('扫码连接 Wi-Fi'),
      { ...createItem('qrcode'), value: 'WIFI:T:WPA;S:Home-WiFi;P:12345678;;' },
      createCenteredText('网络：Home-WiFi'),
      createCenteredText('密码：12345678'),
      createItem('eol'),
      createCenteredText('拖鞋在门口，零食在茶几'),
    ],
  },
  {
    id: 'food-label', name: '冰箱标签', fields: '大字食物名、放入日期和份量',
    createItems: () => [
      createPresetTitle('冷冻水饺', 2),
      createItem('eol'),
      createPresetTable(
        [{ width: 10, alignment: 0 }, { width: 22, alignment: 2 }],
        [['放入', '__月__日'], ['吃完', '__月__日'], ['份量', '2人份']],
      ),
      createItem('eol'),
      createPresetText('偷吃请留名：________'),
    ],
  },
  {
    id: 'return-label', name: '退货标签', fields: '给商家：买家姓名或昵称、订单号、售后单号和说明',
    createItems: () => [
      createPresetTitle('退货售后'),
      createPresetText(PRESET_SEPARATOR),
      createPresetText('买家姓名或昵称'),
      { ...createPresetTitle('________'), alignment: 0 },
      createItem('eol'),
      createPresetText('订单号'),
      createPresetText('________________________'),
      createPresetText('售后单号'),
      createPresetText('________________________'),
      createPresetText(PRESET_SEPARATOR),
      createPresetText('售后说明'),
      createPresetText('________________________'),
    ],
  },
  {
    id: 'courier-code', name: '收件码标签', fields: '给快递员：大号收件码',
    createItems: () => [
      createPresetTitle('退货收件码'),
      createItem('eol'),
      createPresetTitle('______', 2),
      createItem('eol'),
      createCenteredText('------------------------'),
    ],
  },
  {
    id: 'sale', name: '收银小票', fields: '商品明细、大字合计和支付方式',
    createItems: () => [
      createPresetTitle('街角咖啡'),
      createCenteredText('订单号 A1001'),
      createPresetText(PRESET_SEPARATOR),
      createPresetTable(
        [{ width: 18, alignment: 0 }, { width: 14, alignment: 2 }],
        [['拿铁x1', '18.00'], ['可颂x2', '24.00']],
      ),
      createPresetText(PRESET_SEPARATOR),
      createPresetTable(
        [{ width: 8, alignment: 0 }, { width: 8, alignment: 2 }],
        [['合计', '42.00']],
        1,
      ),
      createPresetTable(
        [{ width: 16, alignment: 0 }, { width: 16, alignment: 2 }],
        [['微信支付', '42.00']],
      ),
      createItem('eol'),
      createCenteredText('谢谢惠顾，欢迎再来'),
    ],
  },
  {
    id: 'pickup', name: '取餐单', fields: '大号取餐号、餐品和备注',
    createItems: () => [
      createCenteredText('取餐号'),
      createPresetTitle('A036', 2),
      createCenteredText('外带，共2件'),
      createPresetText(PRESET_SEPARATOR),
      createPresetTable(
        [{ width: 22, alignment: 0 }, { width: 10, alignment: 2 }],
        [['燕麦拿铁（大杯）', 'x1'], ['蓝莓贝果（加热）', 'x1']],
      ),
      createPresetText(PRESET_SEPARATOR),
      createPresetText('备注：少冰，不要吸管'),
      createItem('eol'),
      createCenteredText('叫号后请到吧台取餐'),
    ],
  },
] as const satisfies readonly ReceiptPreset[];

export function normalizeColumnWidth(value: number | string | null | undefined): number | null {
  if (value == null || value === '') return null;
  return Math.min(MAX_COLUMN_WIDTH, Math.max(0, Math.trunc(Number(value)) || 0));
}

function textNode(values: string[]): ReceiptNode {
  return { text: { column: values.map(value => ({ value })), column_align: values.map(() => ({})) } };
}

export function groupTextColumns(columns: readonly string[]): string[][] {
  const groups: string[][] = [];
  for (let offset = 0; offset < columns.length; offset += 4) {
    groups.push(columns.slice(offset, offset + 4));
  }
  return groups;
}

function contentNode(values: string[], columns: TableColumn[], scale: FontScale, alignment: Alignment): ReceiptNode {
  return { content: {
    column_align: columns.map(column => {
      const width = normalizeColumnWidth(column.width);
      return { ...(width === null ? {} : { column_width: width }), style: { justification: column.alignment } };
    }),
    maxcolumn: columns.length,
    lines: { linelist: [{ column: values }] },
    style: { height: scale.height, width: scale.width, justification: alignment },
  } };
}

export function buildRoot(items: readonly ReceiptItem[]): ReceiptNode[] {
  const root: ReceiptNode[] = [];
  for (const item of items) {
    if (item.type === 'eol') root.push(textNode(['__EOL__']));
    if (item.type === 'text') {
      const alignment = item.alignment ?? 0;
      for (const values of groupTextColumns(item.columns.map(printableText))) {
        if (!values.some(value => value.trim())) continue;
        root.push(alignment === 0 ? textNode(values) : contentNode(
          values, values.map(() => ({ width: 1, alignment })), { height: 0, width: 0 }, alignment,
        ));
      }
    }
    if (item.type === 'image' || item.type === 'qrcode') {
      const isImage = item.type === 'image';
      const value = (isImage ? item.url : printableText(item.value)).trim();
      if (value) root.push({ icon: { type: isImage ? 3 : 1, value, style: { justification: item.alignment } } });
    }
    if (item.type === 'scaledText' || item.type === 'table') {
      const isTable = item.type === 'table';
      const columns = isTable ? item.columns : [{ width: 32, alignment: item.alignment }];
      for (const row of isTable ? item.rows : [[item.text]]) {
        const values = row.map(printableText);
        if (values.some(value => value.trim())) root.push(contentNode(values, columns, item, isTable ? 1 : item.alignment));
      }
    }
  }
  return root;
}

type UnknownRecord = Record<string, unknown>;

function asRecord(value: unknown): UnknownRecord | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as UnknownRecord : null;
}

function toAlignment(value: unknown): Alignment {
  return value === 1 || value === 2 ? value : 0;
}

function toScaleLevel(value: unknown): ScaleLevel {
  return value === 1 || value === 2 ? value : 0;
}

function toStringValues(values: unknown): string[] {
  return Array.isArray(values) ? values.map(value => typeof value === 'string' ? value : '') : [];
}

/**
 * Rebuilds editor items from a print template so a stored print job can be rendered by `ReceiptPreview`.
 * Templates produced by `buildRoot` round-trip to the same nodes; templates sent directly through the API
 * map to the closest item type, and nodes the preview cannot represent are skipped.
 */
export function itemsFromRoot(root: readonly unknown[]): ReceiptItem[] {
  const items: ReceiptItem[] = [];
  for (const node of root) {
    const nodeRecord = asRecord(node);
    const textFields = asRecord(nodeRecord?.text);
    const contentFields = asRecord(nodeRecord?.content);
    const iconFields = asRecord(nodeRecord?.icon);

    if (textFields) {
      const cells = Array.isArray(textFields.column) ? textFields.column.map(asRecord) : [];
      const columns = cells.map(cell => typeof cell?.value === 'string' ? cell.value : '');
      if (columns.length === 1 && columns[0] === '__EOL__') items.push(createItem('eol'));
      else if (columns.some(value => value.trim())) items.push({ ...createItem('text'), columns });
    } else if (contentFields) {
      const style = asRecord(contentFields.style);
      const widthLevel = toScaleLevel(style?.width);
      const heightLevel = toScaleLevel(style?.height);
      const rowAlignment = toAlignment(style?.justification);
      const columnAlignments = Array.isArray(contentFields.column_align) ? contentFields.column_align.map(asRecord) : [];
      const lineList = asRecord(contentFields.lines)?.linelist;
      const rows = (Array.isArray(lineList) ? lineList : []).map(line => toStringValues(asRecord(line)?.column));
      const columnCount = Math.max(1, columnAlignments.length, ...rows.map(row => row.length));
      const columns: TableColumn[] = Array.from({ length: columnCount }, (_, columnIndex) => {
        const columnWidth = columnAlignments[columnIndex]?.column_width;
        return {
          width: typeof columnWidth === 'number' ? normalizeColumnWidth(columnWidth) : null,
          alignment: toAlignment(asRecord(columnAlignments[columnIndex]?.style)?.justification),
        };
      });
      const isUnscaled = widthLevel === 0 && heightLevel === 0;
      const isAlignedText = isUnscaled && rowAlignment !== 0
        && columns.every(column => column.width === 1 && column.alignment === rowAlignment);
      for (const row of rows) {
        if (!row.some(value => value.trim())) continue;
        if (isAlignedText) items.push({ ...createItem('text'), columns: row, alignment: rowAlignment });
        else if (columnCount === 1) {
          items.push({ ...createItem('scaledText'), text: row[0] ?? '', alignment: columns[0]?.alignment ?? rowAlignment, width: widthLevel, height: heightLevel });
        } else items.push({ ...createItem('table'), columns, rows: [row], width: widthLevel, height: heightLevel });
      }
    } else if (iconFields) {
      const value = typeof iconFields.value === 'string' ? iconFields.value : '';
      const alignment = toAlignment(asRecord(iconFields.style)?.justification);
      if (iconFields.type === 1) items.push({ ...createItem('qrcode'), value, alignment });
      else items.push({ ...createItem('image'), url: value, alignment });
    }
  }
  return items;
}

export function tableLayout(columns: readonly Pick<TableColumn, 'width'>[], widthLevel: ScaleLevel): number[] {
  const capacity = LINE_CAPACITIES[widthLevel];
  const weights = columns.map(column => normalizeColumnWidth(column.width) || 0);
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  if (!total) return weights.map(() => capacity / weights.length);
  const autos = weights.filter(weight => !weight).length;
  const scale = autos ? Math.min(1, capacity / total) : capacity / total;
  return weights.map(weight => weight ? weight * scale : Math.max(0, capacity - total) / autos);
}

function characterWidth(character: string): number {
  if ((character.codePointAt(0) ?? 0) > 255) return 2;
  if (character === '8') return 1.45;
  return /[MWmw@#%&]/.test(character) ? 1.4 : 1;
}

// 实测：小票机排版居中、右对齐和表格时，把 — … ‘’“” □ ○ 等通用标点和几何图形算作 1 格，
// 实际却按 2 格打印，导致同一行后面的内容右移，超出行宽的部分换到下一行。
export function isUndermeasuredSymbol(character: string): boolean {
  const codePoint = character.codePointAt(0) ?? 0;
  return (codePoint >= 0x2010 && codePoint <= 0x205e) || (codePoint >= 0x25a0 && codePoint <= 0x25ff);
}

function printerMeasuredWidth(character: string): number {
  return isUndermeasuredSymbol(character) ? 1 : characterWidth(character);
}

export function wrapText(value: string, capacity: number, measure: (character: string) => number = characterWidth): string[] {
  const lines = [];
  for (const paragraph of printableText(value).replace(/\r\n/g, '\n').split('\n')) {
    let line = '';
    let width = 0;
    for (const character of paragraph) {
      const nextWidth = measure(character);
      if (line && width + nextWidth > capacity) {
        lines.push(line);
        line = '';
        width = 0;
      }
      line += character;
      width += nextWidth;
    }
    lines.push(line);
  }
  return lines;
}

export interface PrintedGlyph {
  character: string;
  offset: number;
  width: number;
}

export interface PrintedBlock {
  capacity: number;
  heightLevel: ScaleLevel;
  lines: PrintedGlyph[][];
}

interface PrintedCell {
  value: string;
  start: number;
  width: number;
  alignment: Alignment;
}

const LAYOUT_TOLERANCE = 1e-6;

function measureText(text: string, measure: (character: string) => number): number {
  let width = 0;
  for (const character of text) width += measure(character);
  return width;
}

// 小票机按物理列数补齐：放大文字的留白不按放大后的字宽取整。
function alignmentPadding(freeWidth: number, alignment: Alignment, horizontalScale: number): number {
  const padding = Math.max(0, freeWidth);
  if (alignment === 1) return Math.floor(padding * horizontalScale / 2 + LAYOUT_TOLERANCE) / horizontalScale;
  return alignment === 2 ? padding : 0;
}

// 小票机先按自身测量宽度用空格补齐对齐，再逐字打印；每个被少算的符号都会把后续内容推后。
function printLogicalLine(glyphs: { character: string; offset: number }[], capacity: number, rowAlignment: Alignment, measure: (character: string) => number): PrintedGlyph[][] {
  const printedLine: PrintedGlyph[] = [];
  let overflow = '';
  let drift = 0;
  for (const { character, offset } of glyphs) {
    const width = characterWidth(character);
    const printedOffset = offset + drift;
    const fitsOnLine = !overflow && printedOffset + width <= capacity + LAYOUT_TOLERANCE;
    if (fitsOnLine || !printedLine.length) printedLine.push({ character, offset: Math.min(printedOffset, capacity - width), width });
    else overflow += character;
    drift += width - measure(character);
  }
  if (!overflow.trim()) return [printedLine];
  const overflowLine = layoutCells([{ value: overflow, start: 0, width: capacity, alignment: rowAlignment }], capacity, rowAlignment, measure);
  return [printedLine, ...overflowLine];
}

function layoutCells(cells: readonly PrintedCell[], capacity: number, rowAlignment: Alignment, measure: (character: string) => number): PrintedGlyph[][] {
  const cellLines = cells.map(cell => wrapText(cell.value, Math.max(1, Math.floor(cell.width + LAYOUT_TOLERANCE)), measure));
  const lineCount = Math.max(...cellLines.map(lines => lines.length));
  const horizontalScale = LINE_CAPACITIES[0] / capacity;
  const printedLines: PrintedGlyph[][] = [];
  for (let lineIndex = 0; lineIndex < lineCount; lineIndex++) {
    const glyphs: { character: string; offset: number }[] = [];
    cells.forEach((cell, cellIndex) => {
      const text = cellLines[cellIndex]?.[lineIndex] ?? '';
      let offset = cell.start + alignmentPadding(cell.width - measureText(text, measure), cell.alignment, horizontalScale);
      for (const character of text) {
        glyphs.push({ character, offset });
        offset += measure(character);
      }
    });
    printedLines.push(...printLogicalLine(glyphs, capacity, rowAlignment, measure));
  }
  return printedLines;
}

function cellsFromLayout(values: readonly string[], columns: readonly Pick<TableColumn, 'alignment'>[], widths: readonly number[]): PrintedCell[] {
  let start = 0;
  return values.map((value, index) => {
    const width = widths[index] ?? 0;
    const cell = { value, start, width, alignment: columns[index]?.alignment ?? 0 };
    start += width;
    return cell;
  });
}

export function layoutPrintedBlock(item: ReceiptItem): PrintedBlock | null {
  if (item.type === 'text') {
    const alignment = item.alignment ?? 0;
    const capacity = LINE_CAPACITIES[0];
    // 左对齐文字以 text 节点发送，没有补齐对齐，按实际打印宽度折行。
    const measure = alignment === 0 ? characterWidth : printerMeasuredWidth;
    const lines = groupTextColumns(item.columns.map(printableText))
      .filter(values => values.some(value => value.trim()))
      .flatMap(values => {
        const columns = values.map(() => ({ alignment }));
        return layoutCells(cellsFromLayout(values, columns, values.map(() => capacity / values.length)), capacity, alignment, measure);
      });
    return lines.length ? { capacity, heightLevel: 0, lines } : null;
  }
  if (item.type === 'scaledText') {
    const value = printableText(item.text);
    if (!value.trim()) return null;
    // 实测放大 2 级为 3 倍字宽，在 32 列内居中；折行仍按每行 10 个半角字计算。
    const capacity = LINE_CAPACITIES[0] / (item.width + 1);
    const lines = layoutCells([{ value, start: 0, width: capacity, alignment: item.alignment }], capacity, item.alignment, printerMeasuredWidth);
    return { capacity, heightLevel: item.height, lines };
  }
  if (item.type === 'table') {
    const capacity = LINE_CAPACITIES[item.width];
    const widths = tableLayout(item.columns, item.width);
    const lines = item.rows
      .map(row => row.map(printableText))
      .filter(values => values.some(value => value.trim()))
      .flatMap(values => layoutCells(cellsFromLayout(values, item.columns, widths), capacity, 1, printerMeasuredWidth));
    return lines.length ? { capacity, heightLevel: item.height, lines } : null;
  }
  return null;
}
