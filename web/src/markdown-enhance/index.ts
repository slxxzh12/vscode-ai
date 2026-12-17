import { enhanceElementMarkdown, disposeElementMarkdown, resolveMarkdownTheme } from '@devflow/markdown-viewer';
import { locale, t } from '../i18n';

export function disposeMarkdown(container: HTMLElement): void {
  disposeElementMarkdown(container);
}

export async function enhanceMarkdown(
  container: HTMLElement,
  opts: { readAsset?: (rel: string) => Promise<string>; theme?: 'dark' | 'light' } = {},
): Promise<void> {
  await enhanceElementMarkdown(container, {
    locale: locale.value === 'en' ? 'en' : 'zh-CN',
    theme: opts.theme || resolveMarkdownTheme('auto'),
    readAsset: opts.readAsset,
    messages: {
      'markdown.mermaid_error': t('markdown.mermaid_error', { msg: '{msg}' }),
      'markdown.data_error': t('markdown.data_error', { msg: '{msg}' }),
      'table.confirm': t('common.ok'),
    },
  });
}
