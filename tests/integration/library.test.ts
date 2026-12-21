import { expect, test } from 'vitest';
import { openApp } from '../../src/main/database';
import { Projects, Sessions, Settings } from '../../src/main/repositories';
import { Library } from '../../src/main/repositories/library';
import {
  excerpt,
  type LibraryAction,
  libraryRequest,
  noteCall,
  pageSize,
} from '../../src/shared/library';
import { temp } from '../fixtures/temp';

const a = crypto.randomUUID(),
  b = crypto.randomUUID();
const search = (query = '', page = 0) => ({
  action: 'search' as const,
  query,
  page,
});
const save = (title: string) => ({
  action: 'save' as const,
  title,
  body: '中文 Hello `a_b%`',
  operation: crypto.randomUUID(),
});
function setup() {
  const root = temp();
  let db = openApp(root);
  const projects = new Projects(db);
  projects.add(a, '/A', 'A');
  projects.add(b, '/B', 'B');
  const run = (input: LibraryAction, projectId: string = a) =>
    new Library(db).run(
      libraryRequest.parse({ projectId, kind: 'note', input }),
    );
  return {
    run,
    db,
    projects,
    library: () => new Library(db),
    settings: () => new Settings(db),
    session: (id: string, project = a) =>
      new Sessions(db).create(id, project, 'demo'),
    reopen: () => {
      db.close();
      db = openApp(root);
    },
    close: () => db.close(),
  };
}
test('1A–D 隔离、归档恢复、跨重启、字面量搜索及稳定分页', () => {
  const { run, projects, reopen, close } = setup();
  try {
    for (let i = 0; i <= pageSize; i++) run(save(`记录${i}`));
    for (const query of ['中文', 'HELLO', 'a_b%', '记录'])
      expect(run(search(query)).total).toBe(pageSize + 1);
    expect(run(search('aXb')).total).toBe(0);
    const all = [...run(search()).items, ...run(search('', 1)).items];
    expect(new Set(all.map((x) => x.id)).size).toBe(pageSize + 1);
    const first = all[0];
    if (!first) throw Error();
    expect(run(search(), b).total).toBe(0);
    expect(() => run({ action: 'read', id: first.id }, b)).toThrow('missing');
    projects.setStatus(a, 'archived');
    expect(() => run(search())).toThrow('missing');
    projects.setStatus(a, 'active');
    reopen();
    expect(run({ action: 'read', id: first.id }).items[0]).toEqual(first);
    run({ action: 'remove', id: first.id, version: first.version });
    expect(run(search()).total).toBe(pageSize);
  } finally {
    close();
  }
});
test('2A–D 会话归属、归档、回执丢失、并发、预算与快照', () => {
  const { session, projects, run, library, reopen, close } = setup();
  try {
    const sid = crypto.randomUUID(),
      other = crypto.randomUUID();
    session(sid);
    session(other);
    const input = {
      action: 'create' as const,
      title: '本地资料',
      body: 'private',
    };
    const call = { key: 'tool', input };
    const receipt = library().agent(a, sid, call);
    expect(receipt.status).toBe('ok');
    projects.setStatus(a, 'archived');
    expect(library().agent(a, sid, call).status).toBe('failed');
    projects.setStatus(a, 'active');
    reopen();
    expect(library().agent(a, sid, call)).toEqual(receipt);
    const {
      items: [item],
      total,
    } = run(search());
    expect(total).toBe(1);
    if (!item) throw Error();
    const base = { id: item.id, version: 1 };
    const ref = excerpt(item);
    const snapshot = library().submit(a, 'demo', [ref]);
    expect(snapshot).toContain('private');
    expect(() =>
      library().submit(a, 'demo', [{ ...ref, body: 'x'.repeat(8100) }]),
    ).toThrow('budget');
    expect(() => library().submit(b, 'demo', [ref])).toThrow('missing');
    expect(
      library().agent(b, sid, {
        key: 'read',
        input: { action: 'read', id: item.id },
      }).status,
    ).toBe('failed');
    const update = {
      key: 'edit',
      input: { ...input, ...base, action: 'update' as const, body: 'v2' },
    };
    expect(library().agent(a, sid, update).status).toBe('ok');
    expect(library().agent(a, other, update).status).toBe('conflict');
    expect(() => run({ ...save('outdated'), base })).toThrow('conflict');
    expect(() => library().submit(a, 'demo', [ref])).toThrow('conflict');
    run({ action: 'remove', id: item.id, version: 2 });
    expect(() => library().submit(a, 'demo', [ref])).toThrow('missing');
    expect(snapshot).toContain('v1');
    expect(snapshot).not.toContain('v2');
  } finally {
    close();
  }
});
test('3A/C 置顶标签、回收、历史与恢复不覆盖旧版', () => {
  const { session, library, run, close } = setup();
  try {
    const sid = crypto.randomUUID();
    session(sid);
    const item = run({ ...save('one'), pinned: true, tags: 'release' })
      .items[0];
    if (!item) throw Error();
    run(save('two'));
    expect(run(search()).items[0]?.id).toBe(item.id);
    expect(run(search('release')).total).toBe(1);
    const { id, version } = item;
    const base = { id, version };
    run({ ...save('three'), base });
    run({ action: 'remove', id, version: 2 });
    expect(run({ ...search(), removed: true }).total).toBe(1);
    const read = { key: 'read', input: { action: 'read' as const, id } };
    expect(library().agent(a, sid, read).status).toBe('failed');
    run({ action: 'restore', id, version: 3, from: 1 });
    expect(library().agent(a, sid, read).status).toBe('ok');
    expect(
      run({ action: 'history', id, page: 0 }).items.map((x) => x.title),
    ).toEqual(['one', 'three', 'three', 'one']);
    expect(() => run({ action: 'restore', id, version: 3, from: 2 })).toThrow(
      'conflict',
    );
  } finally {
    close();
  }
});
const publish = (title: string) => ({
  action: 'publish' as const,
  title,
  body: '创建工作树后检查依赖',
  approved: true as const,
  applicability: '首次构建',
  operation: crypto.randomUUID(),
});
test('4A/B/D 候选未批准不可见，确认后跨项目仅见独立知识，来源受保护', () => {
  const { projects, run, library, close } = setup();
  try {
    const global = (projectId: string, input: LibraryAction) =>
      library().run(
        libraryRequest.parse({ projectId, kind: 'knowledge', input }),
      );
    const item = run({ ...save('客户X'), body: '/private/clientX' }).items[0];
    if (!item) throw Error();
    const source = { id: item.id, version: item.version };
    const input = { ...publish('准备构建'), source };
    expect(
      libraryRequest.safeParse({
        projectId: a,
        kind: 'knowledge',
        input: { ...input, approved: false },
      }).success,
    ).toBe(false);
    expect(() => global(b, input)).toThrow('missing');
    expect(() => global(a, save('禁止直接写'))).toThrow('missing');
    expect(global(b, search()).total).toBe(0);
    const approved = global(a, input).items[0];
    if (!approved) throw Error();
    expect(approved.source).toEqual(source);
    const visible = global(b, search('依赖')).items[0];
    if (!visible) throw Error();
    const ref = excerpt(visible);
    const submission = library().submit(b, '任务', [ref]);
    for (const privateText of [item.id, '客户X', '/private', a])
      expect(JSON.stringify(visible) + submission).not.toContain(privateText);
    expect(visible.protectedSource).toBe(true);
    expect(submission).toContain('首次构建');
    run({ ...save('已修订'), base: source });
    run({ action: 'remove', id: item.id, version: 2 });
    projects.setStatus(a, 'archived');
    expect(global(b, search()).items[0]).toEqual(visible);
    global(b, { ...publish('复核'), base: { id: visible.id, version: 1 } });
    projects.setStatus(a, 'active');
    expect(global(a, search()).items[0]?.source).toEqual(source);
  } finally {
    close();
  }
});
test('Agent 知识检索全局默认开启，关闭立即阻止各项目调用并持久化，工具不能改权限', () => {
  const { library, projects, settings, session, close, reopen } = setup();
  try {
    const sid = crypto.randomUUID(),
      other = crypto.randomUUID();
    session(sid, b);
    session(other, a);
    const search = {
      key: 's',
      input: { action: 'knowledge_search' as const, query: '构建' },
    };
    const runs = [library().forRun(a, other), library().forRun(b, sid)];
    for (const run of runs) expect(run.access(search).status).toBe('ok');
    projects.setStatus(b, 'archived');
    expect(library().forRun(b, sid).agentKnowledge).toBe(false);
    projects.setStatus(b, 'active');
    settings().update({ agentKnowledge: false });
    for (const run of runs) expect(run.access(search).status).toBe('failed');
    expect(
      libraryRequest.safeParse({
        projectId: b,
        kind: 'knowledge',
        input: { action: 'agentAccess', enabled: true },
      }).success,
    ).toBe(false);
    reopen();
    expect(settings().get().agentKnowledge).toBe(false);
    const old = library().forRun(b, sid);
    expect(old.agentKnowledge).toBe(false);
    expect(library().forRun(a, other).agentKnowledge).toBe(false);
    settings().update({ agentKnowledge: true });
    expect(old.access(search).status).toBe('failed');
    expect(library().forRun(a, other).access(search).status).toBe('ok');
    expect(library().forRun(a, sid).access(search).status).toBe('failed');
    expect(library().forRun(b, crypto.randomUUID()).access(search).status).toBe(
      'failed',
    );
    const fresh = library().forRun(b, sid);
    for (let i = 0; i < 3; i++) expect(fresh.access(search).status).toBe('ok');
    expect(fresh.access(search).status).toBe('failed');
    for (const input of [
      { action: 'agentAccess', enabled: true },
      publish('写入'),
      { ...search.input, projectId: a },
      { ...search.input, query: ' ' },
      { action: 'knowledge_read', id: a },
      { action: 'knowledge_update', id: a, version: 1 },
    ])
      expect(noteCall.safeParse({ key: 'x', input }).success).toBe(false);
  } finally {
    close();
  }
});

test('Agent 先发现再分段读取有效版本，过滤私有来源、敏感内容、失效、越权和并发变更', () => {
  const { library, run, session, close } = setup();
  try {
    const sid = crypto.randomUUID();
    session(sid, b);
    const global = (input: LibraryAction) =>
      library().run({ projectId: a, kind: 'knowledge', input });
    const source = run(save('客户机密')).items[0];
    if (!source) throw Error();
    const pub = {
      ...publish('构建建议'),
      abstract: '编译前准备',
      body: `${'x'.repeat(2399)}🍎最后正文`,
      source: { id: source.id, version: 1 },
    };
    const item = global(pub).items[0];
    if (!item) throw Error();
    global({ ...publish('构建凭据'), body: 'token: secret' });
    global({ ...publish('构建测试'), abstract: 'password: private' });
    expect(global(search('编译前准备')).total).toBe(1);
    const open = () => library().forRun(b, sid).access;
    const find = {
      key: 's',
      input: { action: 'knowledge_search' as const, query: '构建' },
    };
    const read = {
      key: 'r',
      input: { action: 'knowledge_read' as const, id: item.id, version: 1 },
    };
    expect(open()(read).status).toBe('failed');
    const call = open();
    const list = call(find);
    expect(JSON.parse(list.text).items).toMatchObject([
      {
        id: item.id,
        title: item.title,
        version: 1,
        applicability: pub.applicability,
        abstract: pub.abstract,
      },
    ]);
    expect(list.text).not.toContain('最后正文');
    expect(
      JSON.parse(
        open()({ ...find, input: { ...find.input, query: '编译前准备' } }).text,
      ).items[0]?.id,
    ).toBe(item.id);
    const first = call(read);
    const page = JSON.parse(first.text);
    expect(page.next).toBe(2399);
    const second = call({
      key: 'next',
      input: { ...read.input, offset: page.next },
    });
    expect(page.body + JSON.parse(second.text).body).toBe(pub.body);
    expect(call(read).status).toBe('ok');
    expect(call(read).status).toBe('failed');
    for (const term of [a, source.id, 'source', '客户机密', '凭据', 'token:'])
      expect(JSON.stringify([first, second, list])).not.toContain(term);
    const race = open();
    race(find);
    global({ ...publish('新版本'), base: { id: item.id, version: 1 } });
    expect(race(read).status).toBe('failed');
    expect(
      race({ key: 'guess', input: { ...read.input, version: 2 } }).status,
    ).toBe('failed');
    const expired = open();
    expired(find);
    global({ action: 'remove', id: item.id, version: 2 });
    expect(
      expired({ key: 'r2', input: { ...read.input, version: 2 } }).status,
    ).toBe('failed');
    expect(JSON.parse(expired(find).text).items).toEqual([]);
  } finally {
    close();
  }
});

test('知识检索最多三项，工具输出含转义字符也能完整核对', () => {
  const { library, session, close } = setup();
  try {
    const sid = crypto.randomUUID();
    session(sid);
    const global = (input: LibraryAction) =>
      library().run({ projectId: a, kind: 'knowledge', input });
    for (let i = 0; i < 5; i++)
      global({ ...publish(`部署${i}`), body: '"'.repeat(5000) });
    const { access } = library().forRun(a, sid);
    const result = access({
      key: 's',
      input: { action: 'knowledge_search', query: '部署' },
    });
    const { items } = JSON.parse(result.text);
    expect(items).toHaveLength(3);
    const { id, version } = items[0];
    const text = access({
      key: 'read',
      input: { action: 'knowledge_read', id, version },
    }).text;
    expect(text.length).toBeLessThanOrEqual(4096);
    const chunk = JSON.parse(text);
    expect(chunk.next).toBe(chunk.body.length);
    expect(chunk.next).toBeGreaterThan(0);
  } finally {
    close();
  }
});

test('4C 合并双版本约束、失效退出、引用快照不改写', () => {
  const { library, reopen, close } = setup();
  try {
    const global = (input: LibraryAction) =>
      library().run(
        libraryRequest.parse({ projectId: b, kind: 'knowledge', input }),
      );
    const first = global(publish('准备构建')).items[0];
    const second = global({ ...publish('准备构建'), body: '不必检查依赖' })
      .items[0];
    if (!first || !second) throw Error();
    const base = { id: first.id, version: 1 },
      merge = { id: second.id, version: 1 };
    expect(
      global({
        action: 'similar',
        exclude: first.id,
        title: first.title,
        body: first.body,
      }).items[0]?.id,
    ).toBe(second.id);
    expect(() =>
      global({ ...publish('合并'), base, merge: { ...merge, version: 2 } }),
    ).toThrow('conflict');
    expect(global(search()).total).toBe(2);
    const merged = global({ ...publish('合并'), base, merge }).items[0];
    if (!merged) throw Error();
    expect(global(search()).total).toBe(1);
    reopen();
    const ref = excerpt(merged);
    const frozen = library().submit(a, '任务', [ref]);
    global({ action: 'remove', id: first.id, version: 2 });
    expect(global(search()).total).toBe(0);
    expect(() => global({ action: 'read', id: first.id })).toThrow('missing');
    expect(() => library().submit(a, '任务', [ref])).toThrow('missing');
    expect(frozen).toContain('合并');
  } finally {
    close();
  }
});

test('拒绝无法无损存储的字段，换行在写入和引用时保持一致', () => {
  const { run, close } = setup();
  try {
    for (const key of ['body', 'title', 'tags'])
      for (const bad of ['a\0b', 'a\ud800b'])
        expect(() => run({ ...save('ok'), [key]: bad })).toThrow();
    for (const key of ['abstract', 'applicability'])
      expect(
        libraryRequest.safeParse({
          projectId: a,
          kind: 'knowledge',
          input: { ...publish('ok'), [key]: 'a\0b' },
        }).success,
      ).toBe(false);
    const body = 'first\r\nsecond\rprivate';
    const item = run({ ...save('ok'), body }).items[0];
    expect(item?.body).toBe('first\nsecond\nprivate');
    expect(run(search()).items[0]).toEqual(item);
  } finally {
    close();
  }
});
test('Agent 续读绑定版本，不拆分代理对，不接受越界和跨版本续读', () => {
  const { run, library, session, close } = setup();
  try {
    const sid = crypto.randomUUID();
    session(sid);
    const body = `${'x'.repeat(7999)}🍎 old`;
    const item = run({ ...save('one'), body }).items[0];
    if (!item) throw Error();
    const id = item.id;
    const read = (offset = 0, version?: number) =>
      library().agent(a, sid, {
        key: 'read',
        input: { action: 'read', id, offset, version },
      });
    const first = JSON.parse(read().text);
    expect(first.next).toBe(7999);
    expect(first.body + JSON.parse(read(first.next, 1).text).body).toBe(body);
    expect(read(8000, 1).status).toBe('failed');
    expect(read(body.length, 1).status).toBe('failed');
    expect(read(7999).status).not.toBe('ok');
    expect(
      noteCall.safeParse({ key: 'x', input: { action: 'read', id, offset: 1 } })
        .success,
    ).toBe(false);
    run({ ...save('two'), base: { id, version: 1 } });
    expect(read(7999, 1).status).toBe('conflict');
  } finally {
    close();
  }
});
test('来源会话有效仍须有可核对的助手消息', () => {
  const { run, session, close } = setup();
  try {
    const sessionId = crypto.randomUUID();
    session(sessionId);
    expect(() =>
      run({ ...save('one'), source: { sessionId, messageId: '424242:0' } }),
    ).toThrow('missing');
  } finally {
    close();
  }
});
test('目录只含当前版本摘要，标签独立筛选，回收恢复可安全重试，清理后不能重放创建', () => {
  const { run, close } = setup();
  try {
    const input = {
      ...save('one'),
      body: `${'x'.repeat(2000)}needle`,
      tags: 'a，ab, b',
    };
    const item = run(input).items[0];
    if (!item) throw Error();
    const { id } = item;
    const page = run({ ...search('needle'), compact: true, tag: 'b' });
    expect(page.items[0]?.body).toContain('needle');
    expect(page.items[0]?.body.length).toBeLessThan(200);
    expect(page.tags).toEqual(['a', 'ab', 'b']);
    expect(run({ ...search(), tag: 'z' }).total).toBe(0);
    run({ ...save('two'), base: { id, version: 1 } });
    expect(run(search('needle')).total).toBe(0);
    const remove = {
      action: 'remove' as const,
      id,
      version: 2,
      operation: crypto.randomUUID(),
    };
    expect(run(remove)).toEqual(run(remove));
    const restore = {
      action: 'restore' as const,
      id,
      version: 3,
      operation: crypto.randomUUID(),
    };
    expect(run(restore)).toEqual(run(restore));
    expect(() => run({ ...remove, version: 4 })).toThrow('conflict');
    run({ ...remove, version: 4, operation: crypto.randomUUID() });
    run({ action: 'purge', id, version: 5 });
    expect(() => run(input)).toThrow();
    expect(run({ ...search(), removed: true }).total).toBe(0);
  } finally {
    close();
  }
});
test('项目笔记权限对运行中的 Agent 立即生效，历史记录标明会话', () => {
  const { run, session, library, close } = setup();
  try {
    const sid = crypto.randomUUID();
    session(sid);
    const { access } = library().forRun(a, sid);
    const create = {
      key: 'x',
      input: { action: 'create' as const, title: 'one', body: 'test' },
    };
    run({ action: 'access', mode: 'off' });
    expect(access({ key: 'r', input: { action: 'list' } }).status).toBe(
      'failed',
    );
    run({ action: 'access', mode: 'read' });
    expect(access(create).status).toBe('failed');
    expect(access({ key: 'r', input: { action: 'list' } }).status).toBe('ok');
    run({ action: 'access', mode: 'create' });
    const { id } = JSON.parse(access(create).text);
    expect(
      access({
        key: 'u',
        input: { ...create.input, action: 'update', id, version: 1 },
      }).status,
    ).toBe('failed');
    expect(run({ action: 'history', id, page: 0 }).items[0]?.agentSession).toBe(
      sid,
    );
    expect(run(search()).access).toBe('create');
    expect(run(search(), b).access).toBe('write');
  } finally {
    close();
  }
});

test('相似笔记只来自本项目，异常快照不影响同页其他笔记', () => {
  const { run, db, close } = setup();
  try {
    const item = run(save('重复标题')).items[0];
    if (!item) throw Error();
    run(save('重复标题'), b);
    run({ ...save('无关'), body: '孤立段落' });
    const candidates = run({
      action: 'similar',
      title: '重复标题',
      body: 'abc',
    });
    expect(candidates.items).toEqual([item]);
    db.prepare("UPDATE materials SET source='{' WHERE id=?").run(item.id);
    expect(run(search())).toMatchObject({
      items: [{ title: '无关' }],
      skipped: 1,
    });
  } finally {
    close();
  }
});
test('核对来源必须精确匹配助手消息，重试已提交操作不依赖来源仍存在', async () => {
  const { library, session, close } = setup();
  try {
    const sessionId = crypto.randomUUID(),
      messageId = '42:0';
    session(sessionId);
    const request = libraryRequest.parse({
      projectId: a,
      kind: 'note',
      input: { ...save('source'), source: { sessionId, messageId } },
    });
    await expect(
      library().user(request, async () => ({
        messages: [{ role: 'user', id: messageId }],
      })),
    ).rejects.toThrow('missing');
    const first = await library().user(request, async () => ({
      messages: [{ role: 'assistant', id: messageId }],
    }));
    expect(await library().user(request)).toEqual(first);
  } finally {
    close();
  }
});
