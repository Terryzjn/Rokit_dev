// v1.20.x 本轮专项：统一播放状态、播放头钳制、拖动连续跟随、结束重播
//
// 验证：
//   1. _capIsSeeking / _capPlayEnded 状态变量已定义
//   2. 'ended' 事件 handler 已注册
//   3. 播放头位置钳到 [0, max(0, innerWidth - elementWidth)]
//   4. data-ph-track 已加到所有 playhead DOM 元素
//   5. _captionDragPlayhead onMove 不调用 _capRender（避免拖动卡顿）
//   6. _capSetPlayheadToOutput 钳制 [0, finalDur] 并跳过 _capRender
//   7. _captionSeekFromEvent 用 closest 找 inner 容器
//   8. 'play' 事件在 _capPlayEnded 时从 0 重启
//   9. RAF 检查 _capIsSeeking，跳过 playhead 推进
//   10. 顶部时间标签用 playheadSec / finalDur（输出时间）

const fs = require('fs');
const path = require('path');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

function extract(name){
  const re = new RegExp('function\\s+' + name + '\\s*\\(', 'g');
  const m = re.exec(html);
  if (!m) return '';
  let depth = 0, end = -1;
  for (let j = m.index; j < html.length; j++) {
    const c = html[j];
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) { end = j; break; } }
  }
  return html.slice(m.index, end + 1);
}

let pass = 0, fail = 0;
function assert(name, cond, detail) {
  if (cond) { pass++; console.log('  \u2713 ' + name); }
  else { fail++; console.log('  \u2717 ' + name + (detail ? '  | ' + detail : '')); }
}

// 静态代码检查
console.log('\n[1] 统一播放状态变量已定义');
{
  const attachSrc = extract('captionAttachVideo');
  const hasIsSeeking = /var _capIsSeeking\s*=\s*false/.test(attachSrc);
  const hasPlayEnded = /var _capPlayEnded\s*=\s*false/.test(attachSrc);
  assert('_capIsSeeking 状态变量已定义', hasIsSeeking,
    '用户拖动播放头时设置 _capIsSeeking=true，阻止 RAF 自动推进');
  assert('_capPlayEnded 状态变量已定义', hasPlayEnded,
    '播放结束标记，区别于 el.ended（frozen 暂停时 el.ended=false）');
}

console.log('\n[2] ended 事件已注册');
{
  const attachSrc = extract('captionAttachVideo');
  const hasEnded = /addEventListener\(['"]ended['"]/.test(attachSrc);
  assert('el.addEventListener("ended") 已注册', hasEnded,
    '到达最终输出时长时显式触发 _capPlayEnded=true');
  if (hasEnded) {
    const setsPlayEnded = /el\.addEventListener\(['"]ended['"][\s\S]*?_capPlayEnded\s*=\s*true/.test(attachSrc);
    assert('ended handler 设置 _capPlayEnded=true', setsPlayEnded);
  }
}

console.log('\n[3] play 事件在 ended 后从 0 重启');
{
  const attachSrc = extract('captionAttachVideo');
  const hasReplayLogic = /el\.addEventListener\(['"]play['"][\s\S]*?_capPlayEnded[\s\S]*?playheadSec\s*=\s*0/.test(attachSrc);
  assert('play 事件检测 _capPlayEnded 并从 0 重启', hasReplayLogic,
    'ended 后再点 play，应从头开始播放（除非用户拖到了其他位置）');
}

console.log('\n[4] 播放头位置钳制（clamp）');
{
  const updateSrc = extract('_capUpdatePlayheadUI');
  // 钳制函数 + 调用
  const hasClamp = /function clamp\(left,\s*width,\s*maxW\)/.test(updateSrc);
  assert('clamp 函数已实现', hasClamp,
    '必须钳制 playhead 不超出 inner 容器宽度');
  const handlesSubInner = /innerWidth\(['"]\[data-sub-inner\]['"]\)/.test(updateSrc);
  const handlesSceneInner = /innerWidth\(['"]\[data-scene-inner\]['"]\)/.test(updateSrc);
  assert('分别钳到 data-sub-inner / data-scene-inner', handlesSubInner && handlesSceneInner,
    '两条轨道的 inner 宽度可能不同，必须分别钳');
}

console.log('\n[5] data-ph-track 已加到所有 playhead DOM 元素');
{
  // 两条轨道的 line 都有 data-ph-track
  const subLine = /class="caption-playhead-line"\s+data-ph-track="subtitle"/.test(html);
  const sceneLine = /class="caption-playhead-line"\s+data-ph-track="scene"/.test(html);
  const subHandle = /data-ph-handle\s+data-ph-track="subtitle"/.test(html);
  const sceneHandle = /data-ph-handle\s+data-ph-track="scene"/.test(html);
  assert('subtitle line 有 data-ph-track', subLine);
  assert('scene line 有 data-ph-track', sceneLine);
  assert('subtitle handle 有 data-ph-handle + data-ph-track', subHandle);
  assert('scene handle 有 data-ph-handle + data-ph-track', sceneHandle);
}

console.log('\n[6] _captionDragPlayhead onMove 不调用 _capRender');
{
  const dragSrc = extract('_captionDragPlayhead');
  // onMove 函数体内不应有 _capRender()
  // 提取 onMove 函数体（粗略：找 onMove function 定义到下一个 onUp 之间）
  const onMoveBody = dragSrc.match(/function onMove\([^)]*\)\{([\s\S]*?)\n\s*\}/);
  const body = onMoveBody ? onMoveBody[1] : '';
  const noRenderInMove = !/_capRender\s*\(/.test(body);
  const callsUpdatePlayheadUI = /_capUpdatePlayheadUI\s*\(/.test(body);
  const callsApplyVideoState = /_capApplyVideoState\s*\(/.test(body);
  assert('onMove 不调用 _capRender（避免拖动卡顿）', noRenderInMove,
    '全量重建 DOM 会让 pointermove 跟不上鼠标');
  assert('onMove 调用 _capUpdatePlayheadUI（轻量 DOM 更新）', callsUpdatePlayheadUI);
  assert('onMove 调用 _capApplyVideoState（同步视频）', callsApplyVideoState);
}

console.log('\n[7] _capSetPlayheadToOutput 钳制并跳过 _capRender');
{
  const setSrc = extract('_capSetPlayheadToOutput');
  const clampNeg = /if\s*\(outputT\s*<\s*0\)\s*outputT\s*=\s*0/.test(setSrc);
  const clampMax = /if\s*\(outputT\s*>\s*finalDur\)\s*outputT\s*=\s*finalDur/.test(setSrc);
  const noRender = !/_capRender\s*\(/.test(setSrc);
  assert('_capSetPlayheadToOutput 钳制 outputT >= 0', clampNeg);
  assert('_capSetPlayheadToOutput 钳制 outputT <= finalDur', clampMax);
  assert('_capSetPlayheadToOutput 不调用 _capRender', noRender);
}

console.log('\n[8] _captionSeekFromEvent 用 closest 找 inner');
{
  const seekSrc = extract('_captionSeekFromEvent');
  const usesClosest = /closest\(.*data-sub-inner.*data-scene-inner.*\)/.test(seekSrc);
  assert('_captionSeekFromEvent 用 closest 找 inner 容器', usesClosest,
    '外层 container 可能含 padding/scroll，必须用 ev.target.closest 定位真实 inner');
}

console.log('\n[9] RAF 检查 _capIsSeeking');
{
  const rafSrc = extract('_capRafTick');
  const checksSeeking = /!_capIsSeeking/.test(rafSrc);
  assert('RAF 跳过 playhead 推进当 _capIsSeeking=true', checksSeeking,
    '拖动期间不应让 RAF 覆盖用户选择的 outT');
}

console.log('\n[10] 顶部时间标签用 playheadSec / finalDur（输出时间）');
{
  const updateSrc = extract('_capUpdatePlayheadUI');
  const writesTime = /timeEl\.textContent\s*=\s*fmtDur\(playheadSec\)\s*\+\s*['"`]\s*\/\s*['"`]\s*\+\s*fmtDur\(finalDur\)/.test(updateSrc);
  assert('顶部时间标签 = playheadSec / finalDur', writesTime,
    '必须是输出时间，不是 video.duration');
}

console.log('\n[11] _captionDragPlayhead 用 closest 内层做 px 换算');
{
  const dragSrc = extract('_captionDragPlayhead');
  const usesClosest = /closest\(.*data-sub-inner.*data-scene-inner.*\)/.test(dragSrc);
  const usesRect = /getBoundingClientRect/.test(dragSrc);
  const includesScrollLeft = /scrollLeft/.test(dragSrc);
  assert('_captionDragPlayhead 用 closest 找 inner', usesClosest);
  assert('_captionDragPlayhead 用 getBoundingClientRect 换算', usesRect);
  assert('_captionDragPlayhead 包含 scrollLeft', includesScrollLeft,
    '轨道横向滚动时，clientX 必须 + scrollLeft');
}

console.log('\n[12] 字幕 / 切点 / 冻结 拖动未被 playhead 拖动干扰');
{
  const bindSrc = extract('captionBindTracks');
  const phHandleFirst = /getAttribute\(['"]data-ph-handle['"]\)\s*!==\s*null/.test(bindSrc);
  assert('播放头 handle 优先级最高（先于字幕/切点）', phHandleFirst,
    '用户点击 data-ph-handle 必须先调 _captionDragPlayhead，不能被 seg/cut 抢占');
}

console.log('\n[13] 多个 frozen：playStart / playEnded 仍按 finalDur 停止');
{
  // 验证 RAF 的 finalDur 检查
  const rafSrc = extract('_capRafTick');
  const usesFinalDur = /if\s*\(outT\s*>\s*finalDur\)/.test(rafSrc);
  assert('RAF 用 finalDur 判定结束（不是 el.duration）', usesFinalDur,
    'frozen 延长后的最终输出时长才能作为结束标志');
  const clearsPlayStart = /_capPlayStart\s*=\s*null/.test(rafSrc);
  assert('到末尾后清空 _capPlayStart', clearsPlayStart,
    '让 play 按钮能再次触发播放');
}

console.log('\n[14] 字幕渲染时也钳制 playheadLeft');
{
  const subSrc = extract('renderCaptionsSubtitleTrack');
  const sceneSrc = extract('renderCaptionsSceneTrack');
  const subClamp = /if\s*\(playheadLeft\s*<\s*0\)\s*playheadLeft\s*=\s*0/.test(subSrc);
  const sceneClamp = /if\s*\(playheadLeft\s*<\s*0\)\s*playheadLeft\s*=\s*0/.test(sceneSrc);
  assert('renderCaptionsSubtitleTrack 钳制 playheadLeft >= 0', subClamp);
  assert('renderCaptionsSceneTrack 钳制 playheadLeft >= 0', sceneClamp);
}

console.log('\n=========================================');
console.log('通过 ' + pass + ' / 失败 ' + fail);
process.exit(fail > 0 ? 1 : 0);
