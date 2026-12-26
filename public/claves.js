// Campos de contraseña ya guardada: muestran ******** (hay algo). Al tocarlos se selecciona todo, así lo que escribas la reemplaza.
// Si se envían con ******** el servidor deja la que ya estaba.
document.addEventListener('focusin', (e) => {
  const i = e.target;
  if (i && i.tagName === 'INPUT' && i.value === '********') setTimeout(() => { try { i.select(); } catch { /* nada */ } }, 0);
});
