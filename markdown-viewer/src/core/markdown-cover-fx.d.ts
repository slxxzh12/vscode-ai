export function normalizeCoverPointer(
  clientX: number,
  clientY: number,
  rect: { left?: number; top?: number; width?: number; height?: number },
): { x: number; y: number };

export function attachCoverFx(root: ParentNode | Element | null | undefined): () => void;
