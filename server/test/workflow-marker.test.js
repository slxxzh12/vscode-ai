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

test('BUF_MAX 常量用于滚动缓冲上限', () => {
  assert.equal(BUF_MAX, 4096);
});
