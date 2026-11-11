import { test } from 'node:test';
import assert from 'node:assert/strict';
import { listListeningPorts } from '../engine/src/real/detector';
import { rankLanAddresses, advertiseBridge } from '../engine/src/real/discovery';
import { generateTerminalQr } from '../engine/src/real/qr';

test('listListeningPorts 返回当前系统监听端口数组', () => {
  const ports = listListeningPorts();
  assert.ok(Array.isArray(ports));
  assert.ok(ports.length > 0);
  for (const p of ports) {
    assert.ok(p > 0 && p < 65536);
  }
});

test('rankLanAddresses 优先返回非虚拟网卡 IPv4 并过滤代理/虚拟IP', () => {
  const addrs = rankLanAddresses();
  assert.ok(Array.isArray(addrs));
  for (const ip of addrs) {
    // 不应包含 127.0.0.1、198.18.* (Clash Fake IP)、169.254.*
    assert.ok(!ip.startsWith('127.'));
    assert.ok(!ip.startsWith('198.18.'));
    assert.ok(!ip.startsWith('198.19.'));
    assert.ok(!ip.startsWith('169.254.'));
  }
});

test('generateTerminalQr 生成紧凑终端二维码文本', () => {
  const text = 'dshpalm://pair?url=http://192.168.1.100:8787&id=desktop-test';
  const qr = generateTerminalQr(text);
  assert.ok(typeof qr === 'string');
  assert.ok(qr.length > 50);
  assert.ok(qr.includes('▀') || qr.includes('▄') || qr.includes('█'));
});

test('advertiseBridge 启动并安全关闭 mDNS & UDP 探测器', () => {
  const adv = advertiseBridge({
    port: 8788,
    hostId: 'test-host',
    name: 'MacBook Test',
    kind: 'desktop',
    fingerprint: 'sha256-test',
  });
  assert.ok(adv);
  assert.doesNotThrow(() => {
    adv.close();
  });
});

