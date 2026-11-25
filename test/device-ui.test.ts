import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { E5_STEP_NAMES, parseRegressionArgs } from '../scripts/device-regression';
import { findAllNodes, findNode, parseUiNodes } from '../scripts/device-ui';

describe('P1-7 真机 UI 自动化与 E5 回归辅助函数', () => {
  it('parseUiNodes 过滤空区域节点并正确解码 XML 实体', () => {
    const xml = `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?>
<hierarchy rotation="0">
  <node text="空容器" content-desc="" resource-id="" class="android.view.ViewGroup" clickable="false" enabled="true" bounds="[0,0][0,0]" />
  <node text="快速模式渠道" content-desc="快速&amp;离线" resource-id="btn_fast" class="android.widget.Button" clickable="true" enabled="true" bounds="[40,300][540,420]" />
  <node text="后台持续运行（不中断）" content-desc="" resource-id="btn_bg" class="android.widget.TextView" clickable="true" enabled="true" bounds="[40,460][900,560]" />
</hierarchy>`;
    const nodes = parseUiNodes(xml);
    assert.equal(nodes.length, 2);
    assert.equal(nodes[0]?.desc, '快速&离线');
    assert.equal(nodes[0]?.clickable, true);
    assert.equal(findNode(nodes, '后台持续运行')?.resourceId, 'btn_bg');
    assert.equal(findAllNodes(nodes, '快速').length, 1);
  });

  it('parseRegressionArgs 与 E5_STEP_NAMES 支持 --help/--list/--skip-full-engine', () => {
    assert.deepEqual(parseRegressionArgs([]), {
      help: false,
      list: false,
      skipFullEngine: false,
    });
    assert.deepEqual(parseRegressionArgs(['--skip-full-engine', '--list']), {
      help: false,
      list: true,
      skipFullEngine: true,
    });
    assert.ok(E5_STEP_NAMES.includes('后台持续运行弹窗'));
    assert.ok(E5_STEP_NAMES.includes('快速模式渠道与离线语音卡'));
  });
});
