// Descuentos de ley de la nómina (República Dominicana): TSS (AFP y SFS del empleado), retención de ISR de asalariados
// y aportes del empleador (AFP, SFS, riesgos laborales e INFOTEP). Todo se puede ajustar en Fiscal → Ajustes.
const { config } = require('./db');

const r2 = (n) => Math.round(Number(n || 0) * 100) / 100;
const num = (v, d) => { if (v == null || String(v).trim() === '') return d; const n = Number(String(v).replace(/,/g, '')); return Number.isFinite(n) && n >= 0 ? n : d; };

// Escalas anuales de ISR de asalariados (DGII). 2026: Código Tributario; desde 2027: Ley 30-26.
// Cada tramo: [desde, tasa %]. La cuota fija sale sola de los tramos anteriores.
const ESCALAS = {
  2026: [[0, 0], [416220.01, 15], [624329.01, 20], [867123.01, 25]],
  2027: [[0, 0], [480000.01, 15], [685000.01, 20], [910000.01, 25], [4800000.01, 27]],
};
function escala(anio) {
  const c = config();
  if (c.nomina_isr_escala) {
    try {
      const e = JSON.parse(c.nomina_isr_escala);
      if (Array.isArray(e) && e.length && e.every((t) => Array.isArray(t) && t.length === 2)) return e.map(([a, b]) => [Number(a), Number(b)]);
    } catch { /* la de la ley */ }
  }
  const años = Object.keys(ESCALAS).map(Number).sort();
  const a = años.filter((x) => x <= anio).pop() || años[0];
  return ESCALAS[a];
}
function isrAnual(renta, anio) {
  const e = escala(anio);
  let imp = 0;
  for (let i = 1; i < e.length; i++) {
    const desde = e[i][0] - 0.01, hasta = i + 1 < e.length ? e[i + 1][0] - 0.01 : Infinity;
    if (renta > desde) imp += (Math.min(renta, hasta) - desde) * e[i][1] / 100;
  }
  return r2(imp);
}

function ajustes() {
  const c = config();
  const sm = num(c.nomina_salario_minimo, 23223); // salario mínimo nacional para los topes de la TSS (Res. 01-2025)
  return {
    activo: c.nomina_legal === '1',
    afp: num(c.nomina_afp_pct, 2.87), sfs: num(c.nomina_sfs_pct, 3.04),
    afpPat: num(c.nomina_afp_pat_pct, 7.10), sfsPat: num(c.nomina_sfs_pat_pct, 7.09), srl: num(c.nomina_srl_pct, 1.10), infotep: num(c.nomina_infotep_pct, 1),
    salarioMinimo: sm, topeSfs: sm * 10, topeAfp: sm * 20, topeSrl: sm * 4,
  };
}

// Para un mes: lo que se le descuenta al empleado y lo que paga la empresa. bruto = sueldo + comisiones (cotizable).
function calcular(bruto, mes) {
  const a = ajustes();
  const anio = Number(String(mes || '').slice(0, 4)) || new Date().getFullYear();
  bruto = r2(bruto);
  const afp = r2(Math.min(bruto, a.topeAfp) * a.afp / 100), sfs = r2(Math.min(bruto, a.topeSfs) * a.sfs / 100);
  const anual = (bruto - afp - sfs) * 12;
  const isr = r2(isrAnual(anual, anio) / 12);
  const patronal = {
    afp: r2(Math.min(bruto, a.topeAfp) * a.afpPat / 100), sfs: r2(Math.min(bruto, a.topeSfs) * a.sfsPat / 100),
    srl: r2(Math.min(bruto, a.topeSrl) * a.srl / 100), infotep: r2(bruto * a.infotep / 100),
  };
  patronal.total = r2(patronal.afp + patronal.sfs + patronal.srl + patronal.infotep);
  return {
    bruto, afp, sfs, isr, tss: r2(afp + sfs), total: r2(afp + sfs + isr), neto: r2(bruto - afp - sfs - isr), patronal,
    lineas: [
      { tipo: 'afp', texto: `AFP (pensión) ${a.afp}%`, monto: afp },
      { tipo: 'sfs', texto: `SFS (salud) ${a.sfs}%`, monto: sfs },
      ...(isr ? [{ tipo: 'isr', texto: 'Retención ISR', monto: isr }] : []),
    ].filter((x) => x.monto > 0),
  };
}

module.exports = { ESCALAS, escala, isrAnual, ajustes, calcular };
