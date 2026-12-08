(function(){
if (window.__xhsClickDiagInstalled) { try { console.info('[XHS-DIAG] page-script 已存在，跳过重复注入'); } catch(_e){} return; }
window.__xhsClickDiagInstalled = true;
function _trim(s){ try { return (s==null?'':String(s)).slice(0,160); } catch(_e){ return ''; } }
function _dumpInputs(reason){
  try {
    var list = document.querySelectorAll('input[type="file"]');
    var rows = [];
    for (var i = 0; i < list.length; i++) {
      var inp = list[i];
      var rect = inp.getBoundingClientRect();
      var visible = false;
      try { visible = !inp.hidden && rect.width > 0 && rect.height > 0 && inp.offsetParent !== null; } catch(_e){}
      rows.push({
        idx: i,
        accept: _trim(inp.accept),
        multiple: !!inp.multiple,
        name: _trim(inp.name),
        id: _trim(inp.id),
        hidden: !!inp.hidden,
        disabled: !!inp.disabled,
        visible: visible,
        rectW: Math.round(rect.width),
        rectH: Math.round(rect.height),
        dataAttrs: Object.keys(inp.dataset || {}).slice(0,12),
        ariaLabel: _trim(inp.getAttribute && inp.getAttribute('aria-label')),
        parentTag: inp.parentElement ? inp.parentElement.tagName : '',
        parentClass: inp.parentElement ? _trim(String(inp.parentElement.className)) : '',
        outerHTML: _trim(inp.outerHTML)
      });
    }
    try { console.info('[XHS-DIAG] file-inputs '+reason+' count=' + list.length + ' rows=' + JSON.stringify({rows: rows}).slice(0, 8000)); } catch(_e){}
  } catch(e) { try { console.info('[XHS-DIAG] _dumpInputs error', String(e)); } catch(_e){} }
}
function _findRelatedLabel(input){
  try {
    if (input.id) {
      var l = document.querySelector('label[for="'+input.id+'"]');
      if (l) return { via: 'for', text: _trim(l.innerText), outer: _trim(l.outerHTML) };
    }
    var p = input.parentElement;
    while (p) {
      if (p.tagName === 'LABEL') return { via: 'ancestor', text: _trim(p.innerText), outer: _trim(p.outerHTML) };
      p = p.parentElement;
    }
    return null;
  } catch(e) { return null; }
}
// 初次 dump（页面刚加载完成时的状态）
_dumpInputs('init');
// MutationObserver：监听动态创建的 file input
try {
  var _mo = new MutationObserver(function(records){
    for (var i=0;i<records.length;i++){
      var r = records[i];
      if (!r.addedNodes) continue;
      Array.prototype.forEach.call(r.addedNodes, function(n){
        if (!n || n.nodeType !== 1) return;
        var tag = n.tagName;
        if (tag === 'INPUT' && (n.type||'').toLowerCase() === 'file') {
          try {
            try { console.info('[XHS-DIAG] NEW-FILE-INPUT accept=' + _trim(n.accept) + ' multiple=' + !!n.multiple + ' visible=' + (!n.hidden && n.offsetParent !== null) + ' outer=' + JSON.stringify({outer: _trim(n.outerHTML)}).slice(0, 8000)); } catch(_e){}
          } catch(_e){}
        } else if (tag === 'DIV' || tag === 'SPAN' || tag === 'SECTION' || tag === 'LABEL' || tag === 'BUTTON' || tag === 'A') {
          try {
            var inner = (n.querySelectorAll && n.querySelectorAll('input[type="file"]').length) || 0;
            if (inner > 0) try { console.info('[XHS-DIAG] NEW-CONTAINER tag=' + tag + ' innerFileInputs=' + inner + ' outer=' + JSON.stringify({outer: _trim(n.outerHTML)}).slice(0, 8000)); } catch(_e){}
          } catch(_e){}
        }
      });
    }
    _dumpInputs('after-mutation');
  });
  _mo.observe(document.documentElement || document.body, { childList: true, subtree: true });
  console.info('[XHS-DIAG] MutationObserver 已挂载（childList+subtree）');
} catch(e) { try { console.info('[XHS-DIAG] MutationObserver 失败', String(e)); } catch(_e){} }
// click capture listener：不阻止默认行为，只记录
try {
  document.addEventListener('click', function(ev){
    try {
      var t = ev.target;
      if (!t || t.nodeType !== 1) return;
      var txt = ((t.innerText || t.textContent || '')+'').trim();
      var tag = t.tagName;
      var role = t.getAttribute && t.getAttribute('role');
      var cls = (t.className && t.className.toString) ? t.className.toString() : '';
      var aria = t.getAttribute && (t.getAttribute('aria-label') || t.getAttribute('aria-labelledby'));
      var isUploadRelated = (txt.indexOf('上传') >= 0) || (txt.indexOf('视频') >= 0) || (txt.indexOf('选择') >= 0) || (txt.indexOf('添加') >= 0) || (txt.indexOf('拖拽') >= 0) || (txt.indexOf('文件') >= 0) || (txt.toLowerCase().indexOf('upload') >= 0) || (txt.toLowerCase().indexOf('video') >= 0) || (txt.toLowerCase().indexOf('select') >= 0) || (role === 'button' && cls.toLowerCase().indexOf('upload') >= 0);
      var hasFileInputInTarget = false;
      try { hasFileInputInTarget = !!(t.querySelector && t.querySelector('input[type="file"]')); } catch(_e){}
      var fileInputsAll = document.querySelectorAll('input[type="file"]').length;
      try { console.info('[XHS-DIAG] CLICK isUpload=' + isUploadRelated + ' fileInputsAll=' + fileInputsAll + ' hasFileInputInTarget=' + hasFileInputInTarget + ' detail=' + JSON.stringify({tag: tag, role: role || '', class: _trim(cls), aria: _trim(aria || ''), text: _trim(txt)}).slice(0, 1500)); } catch(_e){}
      if (isUploadRelated) { _dumpInputs('after-click'); }
    } catch(e) { try { console.info('[XHS-DIAG] click listener error', String(e)); } catch(_e){} }
  }, true);
  console.info('[XHS-DIAG] click capture listener 已挂载（capture phase）');
} catch(e) { try { console.info('[XHS-DIAG] click listener 失败', String(e)); } catch(_e){} }
// 暴露手动调用 API，方便在 DevTools console 里 dump
window.__xhsDiagDump = function() { _dumpInputs('manual'); };
window.__xhsDiagDumpLabels = function() {
  try {
    var labels = document.querySelectorAll('label');
    var rows = [];
    for (var i = 0; i < labels.length; i++) {
      var l = labels[i];
      rows.push({ idx: i, htmlFor: l.htmlFor || '', text: _trim(l.innerText), outer: _trim(l.outerHTML) });
    }
    try { console.info('[XHS-DIAG] labels count=' + labels.length + ' rows=' + JSON.stringify({rows: rows}).slice(0, 8000)); } catch(_e){}
  } catch(e) { try { console.info('[XHS-DIAG] labels dump error', String(e)); } catch(_e){} }
};
})();