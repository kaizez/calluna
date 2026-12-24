'use strict';
window.highlight?.onShow((target) => {
  const ring = document.getElementById('ring');
  Object.assign(ring.style, { left: `${target.x - 5}px`, top: `${target.y - 5}px`, width: `${target.width + 10}px`, height: `${target.height + 10}px` });
  document.getElementById('label').textContent = target.label;
  ring.hidden = false;
});
