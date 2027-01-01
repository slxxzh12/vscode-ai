import { copyText } from '../../clipboard';
import { t } from '../../i18n';
import type { TreeSource, TreeSourceNode, SearchEvent, SearchNameHit, SearchLine, SearchHit } from '../../tree/treeSource';
import type { NavicatFolder, NavicatHistoryItem, NavicatProfile } from './useNavicat';

export interface NavicatTreeDeps {
  profiles: () => NavicatProfile[];
  profileById: (id: string) => NavicatProfile | null;
  folders?: () => NavicatFolder[];
  failedIds?: () => Set<string>;
  statusOf?: (id: string) => 'pass' | 'fail' | undefined;
  databases: (id: string) => Promise<string[]>;
  tables: (id: string, db: string) => Promise<string[]>;
  openConnection: (id: string) => void;
  openDatabase: (id: string, db: string) => void;
  pickTable: (id: string, db: string, table: string) => void;
  openHistory?: (id: string) => void;
  history?: () => NavicatHistoryItem[];
  renameConnection: (id: string, name: string) => Promise<void>;
  removeConnection: (id: string) => Promise<void>;
  createFolder?: (name: string, parentId: string) => Promise<void>;
  renameFolder?: (id: string, name: string) => Promise<void>;
  removeFolder?: (id: string) => Promise<void>;
  moveConnection?: (id: string, folderId: string) => Promise<void>;
}

const HISTORY_KEY = 'h:__history__';
const cKey = (id: string) => `c:${id}`;
const gKey = (id: string) => `g:${id}`;
const hKey = (id: string) => `h:${id}`;
const dKey = (id: string, db: string) => `d:${id}\u0000${db}`;
const tKey = (id: string, db: string, table: string) => `t:${id}\u0000${db}\u0000${table}`;

function minuteLabel(ts: number): string {
  const d = new Date(Number(ts) || 0);
  if (Number.isNaN(d.getTime())) return '';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function parse(key: string): { kind: string; id: string; db: string; table: string } {
  const parts = key.split('\u0000');
  const [kind, id] = parts[0].split(':');
  return { kind, id, db: parts[1] || '', table: parts[2] || '' };
}

function searchTerms(query: string, caseSensitive: boolean): string[] {
  const src = String(query).trim();
  if (src.length < 2) return [];
  return [caseSensitive ? src : src.toLowerCase()];
}

export function navicatTreeSource(deps: NavicatTreeDeps): TreeSource {
  const historyFolderNode = (id: string): TreeSourceNode => ({
    key: hKey(id), name: t('nv.history'), kind: 'dir' as const, elIcon: 'Clock',
  });

  function folderNodes(parentId: string): TreeSourceNode[] {
    return (deps.folders?.() || [])
      .filter((f) => String(f.parentId || '') === parentId)
      .map((f) => ({ key: gKey(String(f.id)), name: f.name, kind: 'dir' as const, elIcon: 'Folder' }));
  }

  function connNodes(folderId: string): TreeSourceNode[] {
    const failed = deps.failedIds?.() ?? new Set<string>();
    return deps.profiles()
      .filter((p) => String(p.folderId || '') === folderId)
      .map((p) => {
        const id = String(p.id);
        const status = deps.statusOf?.(id) || (failed.has(id) ? 'fail' : undefined);
        return { key: cKey(id), name: p.name, kind: 'dir' as const, elIcon: 'Coin', ...(status ? { status } : {}) };
      });
  }

  function historyNodes(profileId: string): TreeSourceNode[] {
    return (deps.history?.() || [])
      .filter((h) => String(h.profileId || '') === String(profileId))
      .map((h) => ({ key: `q:${h.id}`, name: minuteLabel(h.createdAt), kind: 'item' as const, elIcon: 'Document' }));
  }

  return {
    async loadChildren(dirKey: string): Promise<TreeSourceNode[]> {
      if (!dirKey) {
        const roots: TreeSourceNode[] = [];
        if (deps.history && deps.openHistory) {
          roots.push({ key: HISTORY_KEY, name: t('nv.history'), kind: 'dir' as const, elIcon: 'Clock' });
        }
        roots.push(...folderNodes(''));
        roots.push(...connNodes(''));
        return roots;
      }
      if (dirKey === HISTORY_KEY) {
        return (deps.history?.() || []).map((h) => ({ key: `q:${h.id}`, name: minuteLabel(h.createdAt), kind: 'item' as const, elIcon: 'Document' }));
      }
      const pl = parse(dirKey);
      if (pl.kind === 'g') {
        return [...folderNodes(pl.id), ...connNodes(pl.id)];
      }
      const p = deps.profileById(pl.id);
      if (!p) return [];
      if (pl.kind === 'h') return historyNodes(pl.id);
      if (pl.kind === 'c') {
        const hist = historyFolderNode(pl.id);
        if (p.type === 'sqlite') {
          const list = await deps.tables(pl.id, p.database || '');
          return [hist, ...list.map((tb) => ({ key: tKey(pl.id, p.database || '', tb), name: tb, kind: 'item' as const, elIcon: 'Grid' }))];
        }
        // 连接里指定了数据库：只展示该库（展开看表），不再列全部库。
        const fixedDb = String(p.database || '').trim();
        if (fixedDb) return [hist, { key: dKey(pl.id, fixedDb), name: fixedDb, kind: p.type === 'redis' ? 'item' as const : 'dir' as const, elIcon: 'Collection' }];
        const list = await deps.databases(pl.id);
        if (p.type === 'redis') return [hist, ...list.map((db) => ({ key: dKey(pl.id, db), name: db, kind: 'item' as const, elIcon: 'Collection' }))];
        return [hist, ...list.map((db) => ({ key: dKey(pl.id, db), name: db, kind: 'dir' as const, elIcon: 'Collection' }))];
      }
      if (pl.kind === 'd') {
        const list = await deps.tables(pl.id, pl.db);
        return list.map((tb) => ({ key: tKey(pl.id, pl.db, tb), name: tb, kind: 'item' as const, elIcon: 'Grid' }));
      }
      return [];
    },
    open(node) {
      const pl = parse(node.key);
      if (pl.kind === 't') deps.pickTable(pl.id, pl.db, pl.table);
      else if (pl.kind === 'd') deps.openDatabase(pl.id, pl.db);
      else if (pl.kind === 'q') deps.openHistory?.(pl.id);
    },
    async createFolder(dirKey, name) {
      if (!deps.createFolder) return;
      const pl = parse(dirKey || '');
      await deps.createFolder(name, pl.kind === 'g' ? pl.id : '');
    },
    async rename(node, name) {
      const pl = parse(node.key);
      if (pl.kind === 'c') await deps.renameConnection(pl.id, name);
      else if (pl.kind === 'g') await deps.renameFolder?.(pl.id, name);
    },
    async remove(node) {
      const pl = parse(node.key);
      if (pl.kind === 'c') await deps.removeConnection(pl.id);
      else if (pl.kind === 'g') await deps.removeFolder?.(pl.id);
    },
    async move(node, dirKey) {
      const pl = parse(node.key);
      if (pl.kind !== 'c' || !deps.moveConnection) return;
      const target = parse(dirKey || '');
      await deps.moveConnection(pl.id, target.kind === 'g' ? target.id : '');
    },
    canDrag(node) {
      return parse(node.key).kind === 'c' && !!deps.moveConnection;
    },
    copyName(node) { void copyText(node.name); },
    copyPath(node) { void copyText(node.key); },
    async *search(query, o): AsyncGenerator<SearchEvent> {
      void o.all;
      const terms = searchTerms(query, o.caseSensitive);
      if (!terms.length || (!o.name && !o.content)) { yield { type: 'done', scanned: 0 }; return; }
      const hayOf = (s: string) => (o.caseSensitive ? s : s.toLowerCase());
      const nameHits: SearchNameHit[] = [];
      let scanned = 0;
      for (const f of deps.folders?.() || []) {
        scanned++;
        if (o.name && terms.some((t) => hayOf(String(f.name || '')).includes(t))) {
          nameHits.push({ path: gKey(String(f.id)), name: f.name });
        }
      }
      for (const p of deps.profiles()) {
        scanned++;
        const key = cKey(String(p.id));
        if (o.name && terms.some((t) => hayOf(p.name).includes(t))) nameHits.push({ path: key, name: p.name });
        if (o.content) {
          const lines = JSON.stringify(p, null, 2).split('\n');
          const hitLines: SearchLine[] = [];
          for (let i = 0; i < lines.length; i++) if (terms.some((t) => hayOf(lines[i]).includes(t))) hitLines.push({ line: i + 1, text: lines[i] });
          if (hitLines.length) yield { type: 'content', path: key, name: p.name, lines: hitLines };
        }
      }
      if (nameHits.length) yield { type: 'name', hits: nameHits };
      yield { type: 'done', scanned };
    },
    openHit(hit: SearchHit) { const pl = parse(hit.path); if (pl.kind === 'c') deps.openConnection(pl.id); },
  };
}
