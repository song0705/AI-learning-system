export interface ExplorerClickModifiers {
  ctrlOrMeta: boolean;
  shift: boolean;
}

export interface ExplorerSelectionState {
  selected: string[];
  anchor: string | null;
}

/**
 * VS Code Explorer-style click selection reducer.
 *
 * - Plain click: resets selection to `[clickedKey]` and sets anchor to `clickedKey`.
 * - Cmd/Ctrl + click: toggles `clickedKey` in the selection set.
 * - Shift + click: selects the contiguous visible range from `anchor` to `clickedKey`.
 *   When Cmd/Ctrl is also held with Shift, unions that range with the prior selection.
 */
export function applyExplorerClickSelection(
  prevSelected: readonly string[],
  anchorKey: string | null,
  clickedKey: string,
  visibleKeys: readonly string[],
  modifiers: ExplorerClickModifiers
): ExplorerSelectionState {
  const visibleSet = new Set(visibleKeys);
  const existing = prevSelected.filter((k) => visibleSet.has(k));

  if (modifiers.shift) {
    const clickedIdx = visibleKeys.indexOf(clickedKey);
    if (clickedIdx === -1) {
      return { selected: existing, anchor: anchorKey };
    }
    const effectiveAnchor =
      anchorKey && visibleSet.has(anchorKey)
        ? anchorKey
        : existing.length > 0
        ? existing[existing.length - 1]
        : clickedKey;
    const anchorIdx = visibleKeys.indexOf(effectiveAnchor);
    const start = Math.min(anchorIdx === -1 ? clickedIdx : anchorIdx, clickedIdx);
    const end = Math.max(anchorIdx === -1 ? clickedIdx : anchorIdx, clickedIdx);
    const range = visibleKeys.slice(start, end + 1);

    if (modifiers.ctrlOrMeta) {
      const merged = new Set(existing);
      for (const k of range) merged.add(k);
      const ordered = visibleKeys.filter((k) => merged.has(k));
      return { selected: ordered, anchor: effectiveAnchor };
    }
    return { selected: range, anchor: effectiveAnchor };
  }

  if (modifiers.ctrlOrMeta) {
    const nextSet = new Set(existing);
    if (nextSet.has(clickedKey)) {
      nextSet.delete(clickedKey);
    } else {
      nextSet.add(clickedKey);
    }
    const ordered = visibleKeys.filter((k) => nextSet.has(k));
    const nextAnchor = nextSet.has(clickedKey)
      ? clickedKey
      : ordered.length > 0
      ? ordered[ordered.length - 1]
      : null;
    return { selected: ordered, anchor: nextAnchor };
  }

  return { selected: [clickedKey], anchor: clickedKey };
}

/**
 * Resolves which item keys should be moved when dragging `draggedKey`.
 * Matches VS Code Explorer: dragging a selected item moves the entire selection;
 * dragging an unselected item moves only that single item.
 */
export function resolveDragPayloadKeys(
  draggedKey: string,
  selectedKeys: readonly string[],
  visibleKeys?: readonly string[]
): string[] {
  if (selectedKeys.length > 1 && selectedKeys.includes(draggedKey)) {
    if (visibleKeys && visibleKeys.length > 0) {
      const selectedSet = new Set(selectedKeys);
      const ordered = visibleKeys.filter((k) => selectedSet.has(k));
      for (const k of selectedKeys) {
        if (!ordered.includes(k)) ordered.push(k);
      }
      return ordered;
    }
    return [...selectedKeys];
  }
  return [draggedKey];
}

/**
 * Attaches a crisp VS Code-style pill drag preview ("移动 5 项") to a native drag event.
 */
export function setExplorerDragBadge(
  dataTransfer: DataTransfer,
  label: string
): void {
  if (typeof document === 'undefined' || !dataTransfer.setDragImage) return;
  const badge = document.createElement('div');
  badge.textContent = label;
  badge.style.position = 'fixed';
  badge.style.top = '-9999px';
  badge.style.left = '-9999px';
  badge.style.padding = '4px 10px';
  badge.style.borderRadius = '6px';
  badge.style.fontSize = '12px';
  badge.style.fontWeight = '600';
  badge.style.fontFamily =
    '-apple-system, BlinkMacSystemFont, "PingFang SC", "Inter", sans-serif';
  badge.style.background = 'rgb(var(--bg-solid, 31 35 40))';
  badge.style.color = 'rgb(var(--fg-solid, 255 255 255))';
  badge.style.boxShadow = '0 4px 14px rgba(0,0,0,0.22)';
  badge.style.pointerEvents = 'none';
  badge.style.whiteSpace = 'nowrap';
  badge.style.zIndex = '99999';
  document.body.appendChild(badge);
  try {
    dataTransfer.setDragImage(badge, -12, -10);
  } catch {
    // Ignore if browser disallows custom drag image
  }
  window.requestAnimationFrame(() => {
    badge.remove();
  });
}
