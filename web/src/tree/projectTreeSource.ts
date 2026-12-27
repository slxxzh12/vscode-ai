import { useProjects } from '../useProjects';
import { copyText } from '../clipboard';
import { searchProject, replaceProject } from '../search/projectSearch';
import type { TreeSource, SearchHit, SearchEvent } from './treeSource';

// 项目文件树数据源：包装 useProjects，供统一 TreeView 使用。
export function projectTreeSource(opts: {
  projectId: string;
  onOpenFile: (projectId: string, path: string, name: string) => void;
  onDetailFile: (projectId: string, path: string, name: string) => void;
  onOpenFileAt?: (projectId: string, path: string, name: string, line?: number, query?: string, caseSensitive?: boolean) => void;
}): TreeSource {
  const api = useProjects();
  const pid = opts.projectId;
  const join = (dir: string, name: string) => (dir ? `${dir}/${name}` : name);
  // 新建文件默认名：当前日期+时间 markdown（如 20261227-113025.md）
  function defaultName(): string {
    const d = new Date();
    const p = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.md`;
  }

  return {
    async loadChildren(dirKey) {
      if (!pid) return [];
      const items = await api.tree(pid, dirKey);
      return items.map((i) => ({ key: join(dirKey, i.name), name: i.name, kind: i.type === 'dir' ? 'dir' : 'item' }));
    },
    open(node) {
      opts.onOpenFile(pid, node.key, node.name);
    },
    createFile(dirKey, name) {
      const rel = join(dirKey, name);
      return api.createFile(pid, rel).then(() => { opts.onOpenFile(pid, rel, name); });
    },
    createFolder(dirKey, name) {
      return api.createDir(pid, join(dirKey, name)).then(() => undefined);
    },
    defaultName,
    quickCreateFile: true,
    async rename(node, name) {
      await api.renamePath(pid, node.key, name);
    },
    remove(node) {
      return api.removePath(pid, node.key).then(() => undefined);
    },
    reveal(node) {
      return api.reveal(pid, node.key).then(() => undefined);
    },
    detail(node) {
      opts.onDetailFile(pid, node.key, node.name);
    },
    copyName(node) { void copyText(node.name); },
    async copyPath(node) {
      try {
        const meta = await api.fileMeta(pid, node.key);
        await copyText(meta.abs);
      } catch {
        await copyText(node.key);
      }
    },
    async copyContent(node) {
      const f = await api.text(pid, node.key);
      await copyText(f.content);
    },
    search(query: string, o: { caseSensitive: boolean; name: boolean; content: boolean; all: boolean }, signal?: AbortSignal): AsyncGenerator<SearchEvent> {
      if (!pid) return (async function* (): AsyncGenerator<SearchEvent> { yield { type: 'done', scanned: 0 }; })();
      return searchProject(pid, query, o, signal);
    },
    openHit(hit: SearchHit) {
      if (opts.onOpenFileAt) opts.onOpenFileAt(pid, hit.path, hit.name, hit.line, hit.query, hit.caseSensitive);
      else opts.onOpenFile(pid, hit.path, hit.name);
    },
    replaceInFiles(query: string, o: { caseSensitive: boolean; all: boolean }, replacement: string) {
      return replaceProject(pid, query, o, replacement);
    },
  };
}
