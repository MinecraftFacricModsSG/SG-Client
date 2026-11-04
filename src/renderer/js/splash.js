// La ventana principal del proceso (updateSplash.js) llama a estas dos
// funciones con executeJavaScript.
window.setStatus = function (text) {
  document.getElementById('status').textContent = text;
};
// percent: número 0-100, o null para barra indeterminada.
window.setProgress = function (percent) {
  var bar = document.getElementById('bar');
  var fill = document.getElementById('fill');
  if (percent === null || percent === undefined) {
    bar.classList.add('indeterminate');
    fill.style.width = '';
    return;
  }
  bar.classList.remove('indeterminate');
  fill.style.left = '0';
  fill.style.width = Math.max(0, Math.min(100, percent)) + '%';
};
