// Rokit · 设置页关闭按钮命中回归测试（ROKIT-UI-SETTINGS-CLOSE-REGRESSION-001）
// 背景：全宽 fixed 顶栏的 -webkit-app-region:drag 覆盖视口顶部，
// 设置弹窗右上角关闭按钮落在该区域内；必须显式 no-drag 才能收到真实鼠标事件。
'use strict';

const fs = require('fs');
const path = require('path');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

const styleBlocks = [];
const styleRe = /<style[^>]*>([\s\S]*?)<\/style>/g;
let sm;
while ((sm = styleRe.exec(html))) styleBlocks.push(sm[1]);
const css = styleBlocks.join('\n').replace(/\/\*[\s\S]*?\*\//g, '');

function lastTopLevelRule(selector) {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp('(?:^|\\n)  ' + esc + '\\s*\\{([^}]*)\\}', 'g');
  let m;
  let last = null;
  while ((m = re.exec(css))) last = m[1];
  return last || '';
}

describe('设置页关闭按钮回归 · 顶栏拖动区不得吞掉真实点击', () => {
  it('设置弹窗关闭按钮显式退出顶栏拖动区（no-drag）', () => {
    const rule = lastTopLevelRule('#settingsModal .modal-close');
    expect(rule).toBeTruthy();
    expect(rule).toMatch(/(?:^|;)-webkit-app-region\s*:\s*no-drag(?:;|$)/);
    expect(rule).not.toMatch(/-webkit-app-region\s*:\s*drag/);
  });

  it('关闭按钮原有 28×28 命中区与 closeSettings 事件链保持完整', () => {
    const modalRule = lastTopLevelRule('.modal .modal-close');
    expect(modalRule).toContain('width:28px');
    expect(modalRule).toContain('height:28px');
    expect(modalRule).toContain('cursor:pointer');

    expect(html).toMatch(/<div class="modal-overlay" id="settingsModal">[\s\S]*?<button class="modal-close" onclick="closeSettings\(\)" title="关闭">×<\/button>/);
    expect(html).toContain("window.closeSettings=function(){closeModal('settingsModal');};");
    expect(html).toMatch(/function closeModal\(id\)\{[\s\S]*?m\.classList\.remove\('show'\);/);
    expect(html).toMatch(/function openModal\(id,opts\)\{[\s\S]*?m\.classList\.add\('show'\);/);
  });

  it('上一任务的全宽 fixed 顶栏与动态高度占位修复保持有效', () => {
    const topbarRule = lastTopLevelRule('.topbar');
    expect(topbarRule).toMatch(/(?:^|;)position:fixed(?:;|$)/);
    expect(topbarRule).toMatch(/(?:^|;)top:0(?:;|$)/);
    expect(topbarRule).toMatch(/(?:^|;)left:0(?:;|$)/);
    expect(topbarRule).toMatch(/(?:^|;)right:0(?:;|$)/);
    const shellRule = lastTopLevelRule('.shell');
    expect(shellRule).toMatch(/padding:calc\(var\(--titlebar-h,\s*118px\)\s*\+\s*16px\)/);
    expect(html).toContain('function syncTitlebarHeight(){');
    expect(html).toContain("new ResizeObserver(syncTitlebarHeight).observe(titleBarEl)");
    // 顶栏本身的拖动 / no-drag 规则仍在，未被改成整栏不可拖
    expect(css).toMatch(/\.topbar,\.topbar \.brand,\.topbar \.brand \*\{-webkit-app-region:drag\}/);
    expect(css).toMatch(/\.topbar button,\.topbar \.wc-ctrls,\.topbar \.wc-ctrls \*,[\s\S]*?-webkit-app-region:no-drag\}/);
  });
});
