import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  stripAnsi,
  buildTokenRegex,
  matchDoneToken,
  matchCmdMarker,
  BUF_MAX,
} from '../workflow-marker.js';

const RUN = 'grp_ab12cd34';
const token = (i) => `DF_DONE:${RUN}:${i}`;

test('stripAnsi 去掉颜色控制序列，保留可见文本', () => {
  assert.equal(stripAnsi('\x1b[31mhello\x1b[0m world'), 'hello world');
  assert.equal(stripAnsi('a\x1b[2Kb'), 'ab');
});

test('buildTokenRegex 段间允许空白/换行、段内字符精确', () => {
  const re = buildTokenRegex(token(2));
  assert.ok(re.test(`DF_DONE:${RUN}:2`));
  assert.ok(re.test(`DF_DONE: ${RUN} :2`));
  assert.ok(re.test(`DF_DONE:\n${RUN}\n:2`));
  assert.ok(!re.test(`DF_DONE:${RUN}:3`));
  assert.ok(!re.test(`DFDONE:${RUN}:2`));
});

test('A1 正常连续 token 命中', () => {
  assert.equal(matchDoneToken(`build ok\n${token(0)}\n`, token(0)), true);
});

test('A2 ANSI 包裹/插在段内仍命中', () => {
  // 颜色包裹整个 token
  assert.equal(matchDoneToken(`\x1b[32m${token(1)}\x1b[0m`, token(1)), true);
  // ANSI 插在 D/F 之间（原始缓冲 includes('DF_DONE') 会漏，去 ANSI 后应命中）
  const broken = `D\x1b[0mF_DONE:${RUN}:1`;
  assert.equal(matchDoneToken(broken, token(1)), true);
});

test('A2b TUI 装饰字符（边框/进度条/旋转指示器）插入 token 仍命中', () => {
  // opencode TUI 流式输出会把 spinner/边框字符穿插在标记里（如 DF_DONE⬝⬝⬝:id:0）
  assert.equal(matchDoneToken(`DF_DONE⬝⬝⬝:${RUN}:0`, token(0)), true);
  assert.equal(matchDoneToken(`结果完成\nDF_DONE:${RUN}\u2502:0\n`, token(0)), true);
  assert.equal(matchDoneToken(`DF\u2800_DONE:${RUN}:0`, token(0)), true);
  // 含 TUI 装饰字符的指令回显仍不误命中
  assert.equal(matchDoneToken(`JOIN "DF_DONE⬝⬝⬝:", "${RUN}", ":0"`, token(0)), false);
});

test('A3 段间空白/换行仍命中', () => {
  assert.equal(matchDoneToken(`DF_DONE: ${RUN}:2`, token(2)), true);
  assert.equal(matchDoneToken(`DF_DONE:\n${RUN}\n:2`, token(2)), true);
  assert.equal(matchDoneToken(`DF_DONE:${RUN} :2`, token(2)), true);
});

test('A4 尾部大量输出仍命中（不依赖旧 96/256 窗口）', () => {
  const buf = 'x'.repeat(1000) + token(3) + 'y'.repeat(1000);
  assert.ok(buf.length > 1024);
  assert.equal(matchDoneToken(buf, token(3)), true);
});

test('A5 指令回显（带引号/顿号/逗号）不误命中', () => {
  const echo = 'JOIN "DF_DONE:", "grp_ab12cd34", ":0"';
  assert.equal(matchDoneToken(echo, token(0)), false);
  // 中文顿号/引号形态同样不命中
  const echoZh = '"DF_DONE:"、"grp_ab12cd34"、":0"';
  assert.equal(matchDoneToken(echoZh, token(0)), false);
});

test('B2 多个 runId 只认自己那个', () => {
  const other = 'DF_DONE:grp_ffffffff:0';
  assert.equal(matchDoneToken(other, token(0)), false);
  assert.equal(matchDoneToken(`${other}\n${token(0)}`, token(0)), true);
});

test('A6 cmd OSC 标记在含 ANSI 的输出中命中', () => {
  const marker = `\x1b]777;dfdone;${RUN}_0\x07`;
  const buf = `\x1b[32mrunning...\x1b[0m\n${marker}\nmore`;
  assert.equal(matchCmdMarker(buf, marker), true);
});

test('cmd 其它 OSC / 多个标记不误判', () => {
  const marker = `\x1b]777;dfdone;${RUN}_1\x07`;
  const other = `\x1b]777;dfdone;grp_ffffffff_1\x07`;
  assert.equal(matchCmdMarker(other, marker), false);
  assert.equal(matchCmdMarker(`\x1b]0;title\x07${other}`, marker), false);
  assert.equal(matchCmdMarker(`${other}\n${marker}`, marker), true);
});

test('A2c 标记被 TUI 分帧写到同一行不同列（中间穿插状态栏输出）仍命中', () => {
  // 真实 opencode/nga 输出：先写 DF_DONE:grp，穿插 tokens 计数刷新，再定位到同一行下一列写 _xxx:0
  const raw = [
    '\x1b[?25l\x1b[38;2;238;238;238m\x1b[27;6H第一步完成。\x1b[28;6HDF_DONE:grp\x1b[35;6H\x1b[?25h',
    '\x1b[38;2;128;128;128m\x1b[5;101H25,345 tokens\x1b[6;101H2\x1b[28;17H_3cf9fb63:0\x1b[30;41H · 6.0s\x1b[35;6H',
  ].join('');
  assert.equal(matchDoneToken(raw, 'DF_DONE:grp_3cf9fb63:0'), true);
  // 屏幕重建后不同 runId 仍不误命中
  assert.equal(matchDoneToken(raw, 'DF_DONE:grp_ffffffff:0'), false);
});

test('BUF_MAX 常量用于滚动缓冲上限', () => {
  assert.equal(BUF_MAX, 16384);
});
