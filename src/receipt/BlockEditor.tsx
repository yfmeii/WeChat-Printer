import { useRef } from 'react';
import { AlignCenter, AlignLeft, AlignRight, Columns2, Columns3, CornerDownLeft, Crop, ImagePlus, Plus, QrCode, Rows3, Scaling, Table2, Trash2, Type, Upload, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { RadioOptions } from '@/components/ui/radio-options';
import { Textarea } from '@/components/ui/textarea';
import {
  BITMAP_FIELDS, bitmapFontSize, containsUnsupportedText, LINE_CAPACITIES, MAX_COLUMN_WIDTH, normalizeColumnWidth,
  type Alignment as AlignmentValue, type BitmapStyle, type BlockType, type FontScale, type ItemChanges, type ReceiptItem, type TableColumn,
} from './model.ts';
import { getBitmapNumber } from './bitmap.ts';

export const BLOCK_TYPES = ['text', 'scaledText', 'image', 'qrcode', 'table', 'eol'] as const;
export const BLOCKS = {
  text: { label: '文字', icon: Type }, scaledText: { label: '放大文字', icon: Scaling },
  image: { label: '图片', icon: ImagePlus }, qrcode: { label: '二维码', icon: QrCode },
  table: { label: '表格', icon: Table2 }, eol: { label: '空行', icon: CornerDownLeft },
} satisfies Record<BlockType, { label: string; icon: typeof Type }>;

const ALIGN = [[0, AlignLeft, '左对齐'], [1, AlignCenter, '居中'], [2, AlignRight, '右对齐']] as const;

function replaceAt<Value>(values: Value[], index: number, next: Value): Value[] {
  return values.map((value, position) => position === index ? next : value);
}

interface AlignmentProps {
  label: string;
  value: AlignmentValue;
  onChange: (alignment: AlignmentValue) => void;
}

function Alignment({ label, value, onChange }: AlignmentProps) {
  return <div className="inline-flex w-fit rounded-md border border-input bg-background p-0.5" role="group" aria-label={label}>
    {ALIGN.map(([alignment, Icon, title]) => <Button key={title} type="button" size="icon" variant={value === alignment ? 'selected' : 'ghost'}
      className="size-8" title={title} aria-label={`${label}：${title}`} aria-pressed={value === alignment} onClick={() => onChange(alignment)}><Icon className="size-4" /></Button>)}
  </div>;
}

function FontControls({ item, onChange }: { item: FontScale; onChange: (changes: Partial<FontScale>) => void }) {
  return <div className="flex flex-wrap items-end gap-4">
    {(['height', 'width'] as const).map(axis => <RadioOptions key={axis}
      label={axis === 'height' ? '纵向倍率' : '横向倍率'} value={item[axis]}
      options={([0, 1, 2] as const).map(level => ({
        value: level,
        label: `${level ? `放大 ${level}` : '普通'}${axis === 'width' ? `（${LINE_CAPACITIES[level]} 字）` : ''}`,
      }))}
      onChange={level => onChange(axis === 'height' ? { height: level } : { width: level })}
    />)}
  </div>;
}

type ItemFieldsProps<Kind extends BlockType> = {
  item: ReceiptItem<Kind>;
  onChange: (changes: ItemChanges<Kind>) => void;
};

function TextColumns({ item, onChange }: ItemFieldsProps<'text'>) {
  return <div className="grid gap-3">
    {item.columns.map((value, index) => <div key={index} className="grid gap-1.5">
      <Label htmlFor={`${item.id}-field-${index}`}>文本项 {index + 1}</Label>
      <div className="flex items-start gap-1">
        <Textarea id={`${item.id}-field-${index}`} rows={2} maxLength={500} placeholder="输入要打印的文字" value={value} onChange={event => onChange({ columns: replaceAt(item.columns, index, event.target.value) })} />
        {item.columns.length > 1 && <Button type="button" variant="destructive-ghost" size="icon" aria-label={`删除文本项 ${index + 1}`} onClick={() => onChange({ columns: item.columns.filter((_, position) => position !== index) })}><X /></Button>}
      </div>
    </div>)}
    <div className="flex flex-wrap items-center justify-between gap-2">
      <span className="text-xs text-muted-foreground">每行最多 4 项</span>
      <Button type="button" variant="outline" size="sm" onClick={() => onChange({ columns: [...item.columns, ''] })}><Plus />添加文本项</Button>
    </div>
  </div>;
}

function TableFields({ item, onChange, bitmapMode }: ItemFieldsProps<'table'> & { bitmapMode: boolean }) {
  const { columns, rows } = item;
  function updateColumn(index: number, changes: Partial<TableColumn>) {
    onChange({ columns: columns.map((column, position) => position === index ? { ...column, ...changes } : column) });
  }
  return <div className="grid min-w-0 gap-4">
    <div className="overflow-x-auto rounded-md border">
      <table className="w-full border-collapse text-left" aria-label="表格编辑">
        <thead className="bg-muted/35"><tr>
          <th scope="col" className="w-12 px-2 text-center text-xs font-medium text-muted-foreground">行</th>
          {columns.map((column, index) => <th scope="col" key={index} className="min-w-36 border-l p-2 align-top font-normal">
            <div className="grid gap-2">
              <Label className="text-xs" htmlFor={`${item.id}-width-${index}`}>第 {index + 1} 列宽度</Label>
              <div className="flex flex-wrap items-center gap-2">
                <Input type="number" id={`${item.id}-width-${index}`} className="w-16 flex-none" min={0} max={MAX_COLUMN_WIDTH} step={1} placeholder="自动" value={column.width ?? ''}
                  onChange={event => updateColumn(index, { width: normalizeColumnWidth(event.target.value) })} />
                <Alignment label={`第 ${index + 1} 列对齐方式`} value={column.alignment} onChange={alignment => updateColumn(index, { alignment })} />
              </div>
            </div>
          </th>)}
          <th scope="col" className="w-10"><span className="sr-only">删除行</span></th>
        </tr></thead>
        <tbody>{rows.map((row, rowIndex) => <tr key={rowIndex} className="border-t">
          <th scope="row" className="px-2 text-center font-mono text-xs font-normal text-muted-foreground">{rowIndex + 1}</th>
          {columns.map((_, columnIndex) => <td key={columnIndex} className="border-l p-1.5"><Input value={row[columnIndex]} maxLength={500} aria-label={`第 ${rowIndex + 1} 行第 ${columnIndex + 1} 列`} placeholder={`第 ${columnIndex + 1} 列`}
            onChange={event => onChange({ rows: replaceAt(rows, rowIndex, replaceAt(row, columnIndex, event.target.value)) })} /></td>)}
          <td className="px-1 text-center"><Button type="button" size="icon" variant="destructive-ghost" className="align-middle" disabled={rows.length <= 1} aria-label={`删除第 ${rowIndex + 1} 行`} onClick={() => onChange({ rows: rows.filter((_, index) => index !== rowIndex) })}><Trash2 /></Button></td>
        </tr>)}</tbody>
      </table>
    </div>
    <p className="text-xs text-muted-foreground">最多 16 列。列宽按比例分配，留空或填 0 平分剩余宽度。</p>
    <div className="flex flex-wrap gap-2">
      <Button type="button" size="sm" variant="outline" disabled={columns.length >= 16} onClick={() => onChange({ columns: [...columns, { width: 15, alignment: 1 }], rows: rows.map(row => [...row, '']) })}><Columns3 />添加列</Button>
      <Button type="button" size="sm" variant="outline" onClick={() => onChange({ rows: [...rows, columns.map(() => '')] })}><Rows3 />添加行</Button>
      <Button type="button" size="sm" variant="destructive-ghost" disabled={columns.length <= 1} onClick={() => onChange({ columns: columns.slice(0, -1), rows: rows.map(row => row.slice(0, -1)) })}><Columns2 />删除末列</Button>
    </div>
    {!bitmapMode && <FontControls item={item} onChange={onChange} />}
  </div>;
}

function ImageFields({ item, onChange, onCrop, bitmapMode }: ItemFieldsProps<'image'> & { onCrop: (file: File | null) => void; bitmapMode: boolean }) {
  const fileInput = useRef<HTMLInputElement>(null);
  return <div className="grid gap-3">
    <Label htmlFor={`${item.id}-url`}>图片链接</Label>
    <Input id={`${item.id}-url`} type="url" spellCheck={false} autoComplete="off" placeholder="https://example.com/image.png" value={item.url}
      onChange={event => onChange({ url: event.target.value, sourceBlob: null, processedDataUrl: '', imageExpiresAt: undefined, crop: null, tone: null })} />
    <div className="flex flex-wrap items-center gap-2">
      <input ref={fileInput} type="file" accept="image/*" aria-label="选择本地图片" hidden onChange={event => {
        const file = event.target.files?.[0];
        if (file) onCrop(file);
        event.target.value = '';
      }} />
      <Button type="button" variant="outline" size="sm" onClick={() => fileInput.current?.click()}><Upload />{item.sourceBlob || item.url ? '替换图片' : '选择图片'}</Button>
      {(item.sourceBlob || item.url.trim()) && <Button type="button" variant="outline" size="sm" onClick={() => onCrop(null)}><Crop />{item.processedDataUrl ? '重新裁剪' : '调整效果'}</Button>}
    </div>
    {!bitmapMode && item.processedDataUrl && !item.url && <p className="text-xs text-muted-foreground">打印时会上传图片。也可在 API 文档中上传图片并生成模板。</p>}
  </div>;
}

function BitmapBlockControls({ item, onChange }: Pick<BlockEditorProps, 'item' | 'onChange'>) {
  const textBlock = item.type === 'text' || item.type === 'scaledText' || item.type === 'table';
  const fields: [keyof typeof BITMAP_FIELDS, number][] = textBlock
    ? [['fontSize', bitmapFontSize(item)], ['lineHeight', 140]]
    : item.type === 'eol' ? [['blankHeight', 18]] : [['widthPercent', item.type === 'image' ? 65 : 40]];
  if (item.type !== 'eol') fields.push(['spaceAfter', 0]);

  function updateStyle(changes: Partial<BitmapStyle>) {
    onChange(current => ({ ...current, bitmapStyle: { ...current.bitmapStyle, ...changes } }));
  }

  return <div className="flex flex-wrap items-end gap-3" role="group" aria-label="图片排版">
    {fields.map(([field, fallback]) => {
      const { label, min, max } = BITMAP_FIELDS[field];
      return <label key={field} className="grid gap-1.5 text-xs text-muted-foreground">
        {label}
        <Input type="number" className="w-24" min={min} max={max} step={1} value={item.bitmapStyle?.[field] ?? fallback}
          onChange={event => {
            if (Number.isFinite(event.target.valueAsNumber)) updateStyle({ [field]: event.target.valueAsNumber });
          }}
          onBlur={() => {
            const normalized = getBitmapNumber(item.bitmapStyle, field, fallback);
            if (item.bitmapStyle?.[field] != null && item.bitmapStyle[field] !== normalized) updateStyle({ [field]: normalized });
          }} />
      </label>;
    })}
    {textBlock && <Button type="button" variant={item.bitmapStyle?.bold ? 'selected' : 'outline'} aria-pressed={!!item.bitmapStyle?.bold} onClick={() => updateStyle({ bold: !item.bitmapStyle?.bold })}>加粗</Button>}
  </div>;
}

interface BlockEditorProps {
  item: ReceiptItem;
  index: number;
  bitmapMode: boolean;
  onChange: (update: (current: ReceiptItem) => ReceiptItem) => void;
  onDelete: () => void;
  onCrop: (item: ReceiptItem<'image'>, file: File | null) => void;
}

export default function BlockEditor({ item, index, bitmapMode, onChange, onDelete, onCrop }: BlockEditorProps) {
  const { label, icon: Icon } = BLOCKS[item.type];
  const textValues = item.type === 'text' ? item.columns : item.type === 'table' ? item.rows.flat()
    : item.type === 'scaledText' ? [item.text] : item.type === 'qrcode' ? [item.value] : [];
  const hasAlignment = item.type !== 'table' && item.type !== 'eol';
  return <section aria-labelledby={`${item.id}-title`} className="grid min-w-0 gap-3 rounded-xl border bg-background p-3 sm:p-4">
    <div className="flex items-center justify-between gap-2 border-b pb-2.5">
      <h3 id={`${item.id}-title`} className="flex items-center gap-2 text-sm font-semibold"><span className="grid size-8 shrink-0 place-items-center rounded-md bg-accent text-accent-foreground"><Icon aria-hidden="true" className="size-[18px]" /></span>{label}<span className="font-mono text-xs font-normal text-muted-foreground">#{index + 1}</span></h3>
      <Button type="button" variant="destructive-ghost" size="icon-sm" title={`删除${label}`} aria-label={`删除${label} ${index + 1}`} onClick={onDelete}><Trash2 /></Button>
    </div>
    {item.type === 'text' && <TextColumns item={item} onChange={changes => onChange(current => current.type === 'text' ? { ...current, ...changes } : current)} />}
    {item.type === 'table' && <TableFields item={item} bitmapMode={bitmapMode} onChange={changes => onChange(current => current.type === 'table' ? { ...current, ...changes } : current)} />}
    {item.type === 'image' && <ImageFields item={item} bitmapMode={bitmapMode} onChange={changes => onChange(current => current.type === 'image' ? { ...current, ...changes } : current)} onCrop={file => onCrop(item, file)} />}
    {item.type === 'qrcode' && <Textarea rows={2} maxLength={1000} placeholder="输入网址或二维码内容" aria-label={`二维码内容 ${index + 1}`} value={item.value} onChange={event => {
      const value = event.target.value;
      onChange(current => current.type === 'qrcode' ? { ...current, value } : current);
    }} />}
    {item.type === 'scaledText' && <>
      <Textarea rows={2} maxLength={500} placeholder="输入要打印的放大文字" aria-label={`放大文字内容 ${index + 1}`} value={item.text} onChange={event => {
        const text = event.target.value;
        onChange(current => current.type === 'scaledText' ? { ...current, text } : current);
      }} />
      {!bitmapMode && <FontControls item={item} onChange={changes => onChange(current => current.type === 'scaledText' ? { ...current, ...changes } : current)} />}
    </>}
    {hasAlignment && <div className="flex flex-wrap items-center justify-between gap-2"><span className="text-xs text-muted-foreground">对齐方式</span><Alignment label={`${label}对齐方式`} value={item.alignment ?? 0} onChange={alignment => onChange(current => {
      if (current.type !== 'table' && current.type !== 'eol') return { ...current, alignment };
      return current;
    })} /></div>}
    {bitmapMode && <BitmapBlockControls item={item} onChange={onChange} />}
    {!bitmapMode && textValues.some(containsUnsupportedText) && <p role="status" className="text-xs text-muted-foreground">部分字符无法打印，预览中已省略。</p>}
  </section>;
}
