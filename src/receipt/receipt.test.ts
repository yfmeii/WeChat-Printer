import test from 'node:test';
import assert from 'node:assert/strict';
import type { ApiClient, ApiRequestOptions } from '../lib/contracts';
import { bitmapQrLayout, hasBitmapContent, wrapBitmapText } from './bitmap.ts';
import { applyDither, boundCrop, DEFAULT_TONE, fetchImageBlob } from './images.ts';
import { buildRoot, containsUnsupportedText, createItem, isUndermeasuredSymbol, itemsFromRoot, layoutPrintedBlock, RECEIPT_PRESETS, tableLayout, wrapText, type PrintedGlyph } from './model.ts';
import { draftFor, inspectReceipt, prepareReceiptTemplate, sendBitmapReceipt, sendReceipt } from './session.ts';

type MockOptions = ApiRequestOptions & { raw?: boolean };

function mockApi(handler: (path: string, options?: MockOptions) => unknown): ApiClient {
  function call(path: string, options: ApiRequestOptions & { raw: true }): Promise<Response>;
  function call<Result = unknown>(path: string, options?: ApiRequestOptions & { raw?: false }): Promise<Result>;
  async function call(path: string, options?: MockOptions): Promise<unknown> {
    const response = await handler(path, options);
    if (options?.raw) assert.ok(response instanceof Response);
    return response;
  }
  return call;
}

test('模板按编辑顺序保留文字列、空行、对齐和倍率，每个非空表格行独立成节点', () => {
  const root = buildRoot([
    { ...createItem('text'), columns: ['商品🍎', '', '数量'] }, createItem('eol'),
    { ...createItem('scaledText'), text: '合计', width: 2, height: 1, alignment: 2 },
    { ...createItem('qrcode'), value: ' https://example.com/ ' },
    { ...createItem('image'), url: 'https://example.com/image.png' },
    { ...createItem('table'), columns: [{ width: null, alignment: 0 }, { width: 0, alignment: 2 }], rows: [['茶', '1'], ['🍎', ''], ['咖啡', '2']] },
    { ...createItem('image'), processedDataUrl: 'data:image/png;base64,AA==' },
  ]);
  assert.equal(root.length, 7);
  const [text, emptyLine, scaled, qrCode, image, firstRow, lastRow] = root;
  assert.ok(text && 'text' in text);
  assert.deepEqual(text.text, { column: [{ value: '商品' }, { value: '' }, { value: '数量' }], column_align: [{}, {}, {}] });
  assert.ok(emptyLine && 'text' in emptyLine);
  assert.equal(emptyLine.text.column[0]?.value, '__EOL__');
  assert.ok(scaled && 'content' in scaled);
  assert.deepEqual(scaled.content, { column_align: [{ column_width: 32, style: { justification: 2 } }], maxcolumn: 1, lines: { linelist: [{ column: ['合计'] }] }, style: { height: 1, width: 2, justification: 2 } });
  assert.ok(qrCode && 'icon' in qrCode);
  assert.deepEqual(qrCode.icon, { type: 1, value: 'https://example.com/', style: { justification: 1 } });
  assert.ok(image && 'icon' in image);
  assert.equal(image.icon.type, 3);
  assert.ok(firstRow && 'content' in firstRow);
  assert.deepEqual(firstRow.content.column_align, [{ style: { justification: 0 } }, { column_width: 0, style: { justification: 2 } }]);
  assert.ok(lastRow && 'content' in lastRow);
  assert.deepEqual(lastRow.content.lines.linelist, [{ column: ['咖啡', '2'] }]);
});

test('普通文字每四项生成一行，跳过空组，居中和右对齐使用标准字号的 content 节点', () => {
  const item = { ...createItem('text'), columns: ['甲', '', '乙', '丙', '', '🍎', '', '', '丁'] };
  const leftAligned = buildRoot([item]);
  assert.deepEqual(leftAligned, [
    { text: { column: [{ value: '甲' }, { value: '' }, { value: '乙' }, { value: '丙' }], column_align: [{}, {}, {}, {}] } },
    { text: { column: [{ value: '丁' }], column_align: [{}] } },
  ]);
  for (const alignment of [1, 2] as const) {
    const aligned = buildRoot([{ ...item, alignment }]);
    assert.deepEqual(aligned, [['甲', '', '乙', '丙'], ['丁']].map(values => ({ content: {
      column_align: values.map(() => ({ column_width: 1, style: { justification: alignment } })),
      maxcolumn: values.length,
      lines: { linelist: [{ column: values }] },
      style: { height: 0, width: 0, justification: alignment },
    } })));
  }
});

function lineText(line: readonly PrintedGlyph[]): string {
  return line.map(glyph => glyph.character).join('');
}

test('预览复现实测打印：居中和表格中的 — □ ○ 按 1 格排版、按 2 格打印', () => {
  const separator = layoutPrintedBlock({ ...createItem('text'), columns: ['—'.repeat(15)], alignment: 1 });
  assert.deepEqual(separator?.lines.map(line => line.length), [12, 3]);
  assert.equal(separator?.lines[0]?.[0]?.offset, 8);

  const habitRows = [`习惯\u3000${'一二三四五六日'}`, `喝水\u3000${'○'.repeat(7)}`]
    .map(value => layoutPrintedBlock({ ...createItem('text'), columns: [value], alignment: 1 })?.lines[0]?.[0]?.offset);
  assert.deepEqual(habitRows, [6, 9]);

  const shoppingRow = layoutPrintedBlock({
    ...createItem('table'),
    columns: [{ width: 4, alignment: 0 }, { width: 14, alignment: 0 }, { width: 14, alignment: 2 }],
    rows: [['□', '鸡蛋', '1盒'], ['[ ]', '鸡蛋', '1盒']],
  });
  assert.deepEqual(shoppingRow?.lines.map(lineText), ['□鸡蛋1', '盒', '[ ]鸡蛋1盒']);
  assert.equal(shoppingRow?.lines[0]?.at(-1)?.offset, 30);
  assert.equal(shoppingRow?.lines[1]?.[0]?.offset, 15);
  assert.equal(shoppingRow?.lines[2]?.at(-1)?.offset, 30);
});

test('放大 2 级文字按 3 倍字宽在 32 列内居中，与实测券名位置一致', () => {
  const block = layoutPrintedBlock({ ...createItem('scaledText'), text: '免洗碗券', width: 2, height: 2 });
  assert.ok(block);
  const physicalScale = 32 / block.capacity;
  assert.equal(Math.round(physicalScale * 1000) / 1000, 3);
  assert.deepEqual(block.lines[0]?.map(glyph => Math.round(glyph.offset * physicalScale * 1000) / 1000), [4, 10, 16, 22]);
});

test('左对齐文字按实际打印宽度折行，不受符号排版宽度影响', () => {
  const block = layoutPrintedBlock({ ...createItem('text'), columns: ['完成一天涂黑一格：●'] });
  assert.deepEqual(block?.lines.map(lineText), ['完成一天涂黑一格：●']);
  assert.equal(layoutPrintedBlock({ ...createItem('text'), columns: ['', ' '] }), null);
});

test('每个预设可生成有效票面，按小票机排版不折行、不错位，编辑示例不会改变下一次生成的预设', () => {
  assert.equal(new Set(RECEIPT_PRESETS.map(preset => preset.id)).size, RECEIPT_PRESETS.length);
  for (const preset of RECEIPT_PRESETS) {
    const draftItems = preset.createItems();
    const originalReceipt = inspectReceipt(draftItems);
    assert.equal(originalReceipt.problem, null, preset.name);
    assert.equal(originalReceipt.pendingImages, 0, preset.name);
    const textNodeCount = originalReceipt.root.filter(node => !('icon' in node) && !('text' in node && node.text.column[0]?.value === '__EOL__')).length;
    const printedLineCount = draftItems.reduce((count, item) => count + (layoutPrintedBlock(item)?.lines.length ?? 0), 0);
    assert.equal(printedLineCount, textNodeCount, preset.name);
    for (const item of draftItems) {
      const values = item.type === 'text' ? item.columns : item.type === 'scaledText' ? [item.text] : item.type === 'table' ? item.rows.flat() : item.type === 'qrcode' ? [item.value] : [];
      for (const value of values) {
        assert.equal(containsUnsupportedText(value), false, `${preset.name}：${value}`);
        assert.equal([...value].some(isUndermeasuredSymbol), false, `${preset.name}：${value}`);
      }
    }

    for (const item of draftItems) {
      if (item.type === 'text') item.columns[0] = '已编辑文字';
      if (item.type === 'table') item.rows[0][0] = '已编辑表格';
    }
    const newDraftItems = preset.createItems();
    const priorItemIds = new Set(draftItems.map(item => item.id));
    assert.ok(newDraftItems.every(item => !priorItemIds.has(item.id)), preset.name);
    assert.deepEqual(buildRoot(newDraftItems), originalReceipt.root, preset.name);
  }
});

test('预览按打印宽度折行、保留手工换行，自适应列占剩余宽度', () => {
  assert.deepEqual(wrapText('茶水☕\r\n\n888', 3), ['茶', '水', '', '88', '8']);
  assert.deepEqual(tableLayout([{ width: 7 }, { width: null }, { width: 0 }], 1), [7, 4.5, 4.5]);
  assert.deepEqual(tableLayout([{ width: 1 }, { width: 3 }], 0), [8, 24]);
  assert.deepEqual(tableLayout([{ width: 20 }, { width: null }], 2), [10, 0]);
});

test('图片排版保留组合字符和空行，二维码留出四模块白边', () => {
  const measure = (line: string) => Array.from(line).length;
  assert.deepEqual(wrapBitmapText('茶👩‍🍳\r\n\nAB', 1, measure), ['茶', '👩‍🍳', '', 'A', 'B']);
  assert.equal(hasBitmapContent([{ ...createItem('text'), columns: ['🍎'] }]), true);
  assert.equal(hasBitmapContent([createItem('eol'), createItem('qrcode')]), false);
  assert.deepEqual(bitmapQrLayout(21, 10, 248), { dots: 2, width: 58 });
  assert.deepEqual(bitmapQrLayout(21, 100, 248), { dots: 3, width: 87 });
  assert.throws(() => bitmapQrLayout(121, 248, 248), /二维码内容过长/);
});

test('图片打印上传预览 PNG 并发送单一图片节点，不改写票面草稿', async () => {
  const dataUrl = 'data:image/png;base64,AA==';
  const requests: string[] = [];
  const api = mockApi((path, options) => {
    requests.push(path);
    if (path === '/v1/images') {
      assert.deepEqual(options?.body, { data_url: dataUrl });
      return { url: 'https://example.com/full.png', expires_at: new Date(Date.now() + 3_600_000).toISOString() };
    }
    assert.deepEqual(options?.body, {
      reference: '试印',
      ad_content: { user_define_template: { root: [{ icon: { type: 3, value: 'https://example.com/full.png', style: { justification: 1 } } }] } },
    });
    return { id: 'log-bitmap' };
  });
  const store = draftFor(api, { id: 'device' });
  const items = [{ ...createItem('text'), columns: ['🍎'], bitmapStyle: { fontSize: 24 } }];
  store.patch({ items, bitmapMode: true, reference: ' 试印 ' });
  await sendBitmapReceipt(store, api, () => true, dataUrl);
  assert.deepEqual(requests, ['/v1/images', '/v1/print']);
  assert.equal(store.getSnapshot().result?.logId, 'log-bitmap');
  assert.equal(store.getSnapshot().items, items);
});

test('图片上传失败或上传后离开打印页均不发送打印请求', async () => {
  for (const failUpload of [true, false]) {
    let active = true;
    const requests: string[] = [];
    const api = mockApi(path => {
      requests.push(path);
      if (failUpload) throw new Error('图床不可用');
      active = false;
      return { url: 'https://example.com/full.png', expires_at: new Date(Date.now() + 3_600_000).toISOString() };
    });
    const store = draftFor(api, { id: 'device' });
    await sendBitmapReceipt(store, api, () => active, 'data:image/png;base64,AA==');
    assert.deepEqual(requests, ['/v1/images']);
    assert.equal(store.getSnapshot().result?.code, failUpload ? 'image_upload_failed' : 'print_cancelled');
    assert.equal(store.getSnapshot().busy, '');
  }
});

test('裁剪保持方形且不超出原图，黑白转换保留透明背景选择并扩散灰度误差', () => {
  assert.deepEqual(boundCrop({ left: -3, top: 90, size: 200 }, 160, 100), { left: 0, top: 0, size: 100 });
  assert.deepEqual(boundCrop({ left: 90, top: 0, size: 80 }, 160, 100), { left: 80, top: 0, size: 80 });
  for (const [background, expected] of [['black', 0], ['white', 255]] as const) {
    const pixels = { width: 1, height: 1, data: new Uint8ClampedArray([255, 0, 0, 0]) };
    applyDither(pixels, { ...DEFAULT_TONE, background });
    assert.deepEqual([...pixels.data], [expected, expected, expected, 255]);
  }
  const pixels = { width: 2, height: 1, data: new Uint8ClampedArray([130, 130, 130, 255, 130, 130, 130, 255]) };
  applyDither(pixels);
  assert.deepEqual([...pixels.data], [255, 255, 255, 255, 0, 0, 0, 255]);
});

test('图片上传部分失败时不打印，重试复用已上传的链接；备注和日志编号保留', async () => {
  const requests: Array<{ path: string } & MockOptions> = [];
  let imageRequests = 0;
  const api = mockApi((path, options) => {
    requests.push({ path, ...options });
    if (path === '/v1/print') return { id: 'log-1' };
    if (++imageRequests === 2) throw new Error('上传服务不可用');
    return { url: `https://example.com/${imageRequests}.png`, expires_at: new Date(Date.now() + 3_600_000).toISOString() };
  });
  const store = draftFor(api, { id: 'device' });
  store.patch({ items: ['first', 'second'].map(data => ({ ...createItem('image'), processedDataUrl: data })), reference: ' 订单一 ' });
  await sendReceipt(store, api, () => true);
  assert.equal(store.getSnapshot().result?.code, 'image_upload_failed');
  assert.deepEqual(requests.map(entry => entry.path), ['/v1/images', '/v1/images']);
  await sendReceipt(store, api, () => true);
  const uploadedImages = requests.filter(entry => entry.path === '/v1/images').map(({ body }) => {
    assert.ok(body && typeof body === 'object' && 'data_url' in body);
    return body.data_url;
  });
  assert.deepEqual(uploadedImages, ['first', 'second', 'second']);
  const print = requests.at(-1);
  assert.ok(print);
  assert.equal(print.path, '/v1/print');
  assert.equal(print.method, 'POST');
  assert.deepEqual(print.body, {
    reference: '订单一',
    ad_content: { user_define_template: { root: [
      { icon: { type: 3, value: 'https://example.com/1.png', style: { justification: 1 } } },
      { icon: { type: 3, value: 'https://example.com/3.png', style: { justification: 1 } } },
    ] } },
  });
  assert.equal(store.getSnapshot().result?.logId, 'log-1');
});

test('草稿打印和生成模板时刷新失效的图片链接，并保留手填的公网链接', async (context) => {
  const initialTime = new Date('2026-12-04T08:00:00.000Z');
  const lifetime = 3_600_000;
  context.mock.timers.enable({ apis: ['Date'], now: initialTime });
  const externalUrl = 'https://example.com/external.png';
  const uploadedUrls: string[] = [];
  const sentTemplates: unknown[] = [];
  const api = mockApi((requestPath, options) => {
    if (requestPath === '/v1/print') {
      sentTemplates.push(options?.body);
      return { id: 'log-image' };
    }
    assert.equal(requestPath, '/v1/images');
    assert.deepEqual(options?.body, { data_url: 'local-image' });
    const url = `https://example.com/upload-${uploadedUrls.length + 1}.png`;
    uploadedUrls.push(url);
    return { url, expires_at: new Date(Date.now() + lifetime).toISOString() };
  });
  const store = draftFor(api, { id: 'device' });
  store.patch({ items: [
    { ...createItem('image'), processedDataUrl: 'local-image' },
    { ...createItem('image'), url: externalUrl },
  ] });

  await prepareReceiptTemplate(store, api);
  await sendReceipt(store, api, () => true);
  assert.equal(uploadedUrls.length, 1);

  context.mock.timers.setTime(initialTime.getTime() + lifetime);
  const expired = inspectReceipt(store.getSnapshot().items);
  assert.equal(expired.pendingImages, 1);
  assert.deepEqual(expired.root, buildRoot([{ ...createItem('image'), url: externalUrl }]));
  await sendReceipt(store, api, () => true);
  assert.equal(uploadedUrls.length, 2);
  const expectedRoot = uploadedUrls.slice(1).concat(externalUrl).map(value => ({ icon: { type: 3, value, style: { justification: 1 } } }));
  assert.deepEqual(sentTemplates.at(-1), { ad_content: { user_define_template: { root: expectedRoot } } });

  context.mock.timers.setTime(initialTime.getTime() + 2 * lifetime);
  await prepareReceiptTemplate(store, api);
  assert.equal(uploadedUrls.length, 3);
  assert.equal(inspectReceipt(store.getSnapshot().items).pendingImages, 0);
  assert.equal(sentTemplates.length, 2);
});

test('打印失败保留服务错误代码和日志编号', async () => {
  const api = mockApi(path => {
    assert.equal(path, '/v1/print');
    throw Object.assign(new Error('设备凭据已失效。'), { code: 'sid_expired', status: 409, details: { log_id: 'log-2' } });
  });
  const store = draftFor(api, { id: 'device' });
  store.patch({ items: [{ ...createItem('text'), columns: ['小票'] }] });
  await sendReceipt(store, api, () => true);
  assert.deepEqual(store.getSnapshot().result, {
    error: true, code: 'sid_expired', title: 'SID 已失效', message: '设备凭据已失效。', logId: 'log-2',
  });
  assert.equal(store.getSnapshot().busy, '');
});

test('生成完整的含图模板只上传图片；失败后可重试，打印复用已上传图片', async () => {
  const requests: string[] = [];
  const api = mockApi(path => {
    requests.push(path);
    if (path === '/v1/print') return { id: 'log-1' };
    if (requests.length === 1) throw new Error('上传服务不可用');
    return { url: 'https://example.com/receipt.png', expires_at: new Date(Date.now() + 3_600_000).toISOString() };
  });
  const store = draftFor(api, { id: 'device' });
  store.patch({ items: [{ ...createItem('text'), columns: ['小票'] }, { ...createItem('image'), processedDataUrl: 'image' }] });

  assert.equal(inspectReceipt(store.getSnapshot().items).pendingImages, 1);
  await assert.rejects(prepareReceiptTemplate(store, api), /上传服务不可用/);
  assert.equal(store.getSnapshot().busy, '');
  await prepareReceiptTemplate(store, api);

  assert.deepEqual(requests, ['/v1/images', '/v1/images']);
  const prepared = inspectReceipt(store.getSnapshot().items);
  assert.equal(prepared.pendingImages, 0);
  assert.deepEqual(prepared.root[1], { icon: { type: 3, value: 'https://example.com/receipt.png', style: { justification: 1 } } });

  await sendReceipt(store, api, () => true);
  assert.deepEqual(requests, ['/v1/images', '/v1/images', '/v1/print']);
});

test('上传时重复点击只发出一次请求，离开原视图后不再发起打印', async () => {
  const upload = Promise.withResolvers<{ url: string; expires_at: string }>();
  let active = true;
  const requests: string[] = [];
  const api = mockApi(path => {
    requests.push(path);
    return upload.promise;
  });
  const store = draftFor(api, { id: 'first' });
  store.patch({ items: [{ ...createItem('image'), processedDataUrl: 'image' }] });
  const sending = sendReceipt(store, api, () => active);
  await sendReceipt(store, api, () => active);
  active = false;
  upload.resolve({ url: 'https://example.com/receipt.png', expires_at: new Date(Date.now() + 3_600_000).toISOString() });
  await sending;
  assert.deepEqual(requests, ['/v1/images']);
  assert.equal(store.getSnapshot().result?.code, 'print_cancelled');
  assert.equal(store.getSnapshot().busy, '');
});

test('同一登录设备切换页面恢复草稿，其他设备和新登录不读取它', () => {
  const api = mockApi(() => undefined);
  const device = { id: 'first' };
  const store = draftFor(api, device);
  store.patch({ reference: 'draft' });
  assert.equal(draftFor(api, { id: 'first' }).getSnapshot().reference, 'draft');
  assert.equal(draftFor(api, { id: 'other' }).getSnapshot().reference, '');
  assert.equal(draftFor(mockApi(() => undefined), device).getSnapshot().reference, '');
});

test('远程图片使用认证代理读取', async () => {
  const source = 'https://example.com/i.png?note=茶&size=2';
  const image = new Blob(['image'], { type: 'image/png' });
  await fetchImageBlob(mockApi((path, options) => {
    assert.equal(path, `/v1/image-proxy?url=${encodeURIComponent(source)}`);
    assert.deepEqual(options, { method: 'GET', raw: true });
    return new Response(image);
  }), source);
});

test('空票面和超过上限的表格在上传或打印前给出错误', async () => {
  const api = () => assert.fail('不应发送请求');
  const store = draftFor(api, { id: 'device' });
  await sendReceipt(store, api, () => true);
  assert.equal(store.getSnapshot().result?.error, true);
  store.patch({ items: [{ ...createItem('table'), rows: Array.from({ length: 200 }, () => ['茶', '1']) }, { ...createItem('image'), processedDataUrl: 'image' }] });
  await sendReceipt(store, api, () => true);
  assert.equal(store.getSnapshot().result?.title, '票面内容过多');
});

test('日志中的打印模板还原为票面项后生成相同的模板', () => {
  const itemGroups = [
    ...RECEIPT_PRESETS.map(preset => preset.createItems()),
    [
      { ...createItem('text'), columns: ['一', '二', '三', '四', '五'] },
      { ...createItem('text'), columns: ['右对齐'], alignment: 2 as const },
      { ...createItem('image'), url: 'https://example.com/image.png', alignment: 0 as const },
      { ...createItem('table'), columns: [{ width: null, alignment: 0 as const }, { width: 0, alignment: 2 as const }], rows: [['茶', '1']], width: 2 as const, height: 1 as const },
    ],
  ];
  for (const items of itemGroups) {
    const root = buildRoot(items);
    assert.deepEqual(buildRoot(itemsFromRoot(root)), root);
  }
});

test('还原日志模板时跳过无法识别的节点', () => {
  const items = itemsFromRoot([null, { text: { column: [{ value: '__EOL__' }] } }, { unknown: {} }, { content: { lines: { linelist: [{ column: ['标题', 1] }] } } }]);
  assert.deepEqual(items.map(item => item.type), ['eol', 'table']);
});
