export interface PptLabels {
  open?: string;
  close?: string;
  prev?: string;
  next?: string;
  hide?: string;
  export?: string;
  exporting?: string;
}

export interface PptOptions {
  document?: Document;
  mount?: HTMLElement;
  filename?: string | (() => string);
  slideCount: () => number;
  slideTitle?: (index: number) => string;
  renderSlide: (index: number) => string | Promise<string>;
  slideKind?: (index: number) => 'cover' | 'content';
  enhance?: (body: HTMLElement) => Promise<unknown> | unknown;
  slideFx?: (body: HTMLElement) => void | (() => void);
  dispose?: (body: HTMLElement) => void;
  renderError?: (error: unknown) => string;
  labels?: PptLabels;
  showOpenButton?: boolean;
  onOpen?: () => void;
  onClose?: (restore: boolean) => void;
  onExport?: (progress: (done: number, total: number) => void) => Promise<void> | void;
  onExportError?: (error: unknown) => void;
}

export interface PptPresenter {
  element: HTMLElement;
  isOpen: () => boolean;
  open: (startIndex?: number) => void;
  close: (restore?: boolean) => void;
  toggle: (startIndex?: number) => void;
  next: () => void;
  prev: () => void;
  refresh: () => void;
  size: () => number;
  index: () => number;
  renderAt: (index: number) => Promise<void>;
  captureEl: () => HTMLElement;
  isBusy: () => boolean;
  destroy: () => void;
}

export function createPptPresenter(options: PptOptions): PptPresenter;
