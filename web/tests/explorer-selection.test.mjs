import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyExplorerClickSelection,
  resolveDragPayloadKeys,
} from '../src/utils/explorerSelection.ts';

const ITEMS = ['a', 'b', 'c', 'd', 'e'];

test('plain click selects single item and updates anchor', () => {
  const res = applyExplorerClickSelection(['a', 'b'], 'a', 'd', ITEMS, {
    ctrlOrMeta: false,
    shift: false,
  });
  assert.deepEqual(res, { selected: ['d'], anchor: 'd' });
});

test('Cmd/Ctrl+click toggles items while preserving visible order', () => {
  const r1 = applyExplorerClickSelection(['b'], 'b', 'd', ITEMS, {
    ctrlOrMeta: true,
    shift: false,
  });
  assert.deepEqual(r1, { selected: ['b', 'd'], anchor: 'd' });

  const r2 = applyExplorerClickSelection(r1.selected, r1.anchor, 'a', ITEMS, {
    ctrlOrMeta: true,
    shift: false,
  });
  assert.deepEqual(r2, { selected: ['a', 'b', 'd'], anchor: 'a' });

  const r3 = applyExplorerClickSelection(r2.selected, r2.anchor, 'b', ITEMS, {
    ctrlOrMeta: true,
    shift: false,
  });
  assert.deepEqual(r3, { selected: ['a', 'd'], anchor: 'd' });
});

test('Shift+click selects contiguous range forward and backward', () => {
  const fwd = applyExplorerClickSelection(['b'], 'b', 'e', ITEMS, {
    ctrlOrMeta: false,
    shift: true,
  });
  assert.deepEqual(fwd, { selected: ['b', 'c', 'd', 'e'], anchor: 'b' });

  const bwd = applyExplorerClickSelection(fwd.selected, fwd.anchor, 'a', ITEMS, {
    ctrlOrMeta: false,
    shift: true,
  });
  assert.deepEqual(bwd, { selected: ['a', 'b'], anchor: 'b' });
});

test('Cmd/Ctrl+Shift+click unions new range into existing selection', () => {
  const res = applyExplorerClickSelection(['a'], 'c', 'e', ITEMS, {
    ctrlOrMeta: true,
    shift: true,
  });
  assert.deepEqual(res, { selected: ['a', 'c', 'd', 'e'], anchor: 'c' });
});

test('resolveDragPayloadKeys drags full selection when dragging a selected item, else single item', () => {
  assert.deepEqual(resolveDragPayloadKeys('c', ['b', 'c', 'd'], ITEMS), [
    'b',
    'c',
    'd',
  ]);
  assert.deepEqual(resolveDragPayloadKeys('e', ['b', 'c', 'd'], ITEMS), ['e']);
  assert.deepEqual(resolveDragPayloadKeys('a', ['a'], ITEMS), ['a']);
});
