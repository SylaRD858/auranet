// Catálogo de permisos y menú. Todo lo que se muestra (menú, botones, tarjetas)
// y todo lo que se permite en el servidor sale de aquí.

const MODULOS = [
  {
    modulo: 'Inicio',
    permisos: [{ clave: 'dashboard.ver', nombre: 'Ver panel de inicio' }],
  },
  {
    modulo: 'Clientes',
    permisos: [
      { clave: 'clientes.ver', nombre: 'Ver clientes' },
      { clave: 'clientes.crear', nombre: 'Crear clientes' },
      { clave: 'clientes.editar', nombre: 'Editar datos del cliente (nombre, cédula, teléfono, dirección)' },
      { clave: 'clientes.editar_servicio', nombre: 'Cambiar plan, zona, router, IP, PPPoE y facturación del cliente' },
      { clave: 'clientes.activar', nombre: 'Activar / reconectar servicio' },
      { clave: 'clientes.suspender', nombre: 'Suspender servicio' },
      { clave: 'clientes.ver_pppoe', nombre: 'Ver contraseña PPPoE' },
      { clave: 'clientes.retirar', nombre: 'Retirar clientes' },
      { clave: 'mapa.ver', nombre: 'Ver el mapa de la red' },
      { clave: 'mapa.ubicar', nombre: 'Poner o cambiar ubicaciones en el mapa' },
      { clave: 'fibra.gestionar', nombre: 'Dibujar y editar la fibra en el mapa (cables, NAP, mufas, fusiones y proyectos)' },
    ],
  },
  {
    modulo: 'Tickets (averías)',
    permisos: [
      { clave: 'tickets.ver', nombre: 'Ver todos los tickets (si no, solo los suyos y los libres de sus zonas)' },
      { clave: 'tickets.crear', nombre: 'Crear tickets' },
      { clave: 'tickets.atender', nombre: 'Atender tickets: tomarlos, cambiar su estado y recibir avisos' },
      { clave: 'tickets.asignar', nombre: 'Asignar tickets a otros' },
    ],
  },
  {
    modulo: 'Instalaciones y ventas',
    permisos: [
      { clave: 'instalaciones.vender', nombre: 'Registrar ventas (ve las que vendió)' },
      { clave: 'instalaciones.instalar', nombre: 'Instalar: ve las que le asignan y las cierra con materiales y equipos' },
      { clave: 'instalaciones.ver', nombre: 'Ver todas, agendarlas con un técnico, editarlas y cancelarlas' },
    ],
  },
  {
    modulo: 'WhatsApp',
    permisos: [{ clave: 'whatsapp.atender', nombre: 'Atender los chats de WhatsApp (bandeja) y recibir sus avisos' }],
  },
  {
    modulo: 'Planes',
    permisos: [
      { clave: 'planes.ver', nombre: 'Ver planes' },
      { clave: 'planes.gestionar', nombre: 'Crear y editar planes' },
      { clave: 'planes.probar', nombre: 'Poner planes de prueba a clientes' },
    ],
  },
  {
    modulo: 'Finanzas',
    permisos: [
      { clave: 'pagos.ver', nombre: 'Ver pagos' },
      { clave: 'pagos.registrar', nombre: 'Registrar pagos' },
      { clave: 'pagos.anular', nombre: 'Anular pagos' },
      { clave: 'cobros.oficina', nombre: 'Usar Atención en oficina (cobrar, reportes y ventas desde una sola página)' },
      { clave: 'cobros.calle', nombre: 'Usar Cobros en la calle (ruta de cobro con Llamar, WhatsApp e Ir)' },
      { clave: 'cobros.recibir', nombre: 'Recibir el cuadre de caja de los cobradores y ver sus cajas' },
      { clave: 'finanzas.reportes', nombre: 'Ver finanzas (entradas, salidas y ganancia)' },
      { clave: 'finanzas.gestionar', nombre: 'Registrar otros ingresos y gastos fijos' },
      { clave: 'fiscal.ver', nombre: 'Ver y descargar los informes para la DGII (606, 607, 608, IT-1, IR-17, IR-3)' },
      { clave: 'fiscal.gestionar', nombre: 'Configurar la parte fiscal: RNC, impuestos y rangos de NCF' },
      { clave: 'facturas.ver', nombre: 'Ver facturas' },
      { clave: 'facturas.anular', nombre: 'Anular facturas' },
      { clave: 'facturas.editar', nombre: 'Editar facturas (renglones, montos, fecha de vencimiento y nota)' },
      { clave: 'cargos.gestionar', nombre: 'Cargos extra, descuentos y financiar deudas' },
      { clave: 'cargos.financiar_aprobar', nombre: 'Aprobar financiamientos fuera de la tabla de recargos (supervisor)' },
      { clave: 'facturacion.gestionar', nombre: 'Configurar facturación (métodos, zonas, generar facturas)' },
    ],
  },
  {
    modulo: 'Estadísticas',
    permisos: [
      { clave: 'estadisticas.ver', nombre: 'Ver estadísticas generales' },
      { clave: 'trafico.ver', nombre: 'Ver ancho de banda y consumo por cliente' },
      { clave: 'registro.ver', nombre: 'Ver y descargar el registro de conexiones (Ley 53-07: quién tuvo cada IP)' },
    ],
  },
  {
    modulo: 'Ajuste de sistema',
    permisos: [
      { clave: 'routers.ver', nombre: 'Ver routers MikroTik' },
      { clave: 'routers.gestionar', nombre: 'Agregar y editar routers' },
      { clave: 'routers.reiniciar', nombre: 'Reiniciar routers' },
      { clave: 'zonas.gestionar', nombre: 'Crear y editar zonas' },
      { clave: 'antenas.ver', nombre: 'Ver antenas y su señal' },
      { clave: 'antenas.gestionar', nombre: 'Agregar y editar antenas' },
      { clave: 'antenas.reiniciar', nombre: 'Reiniciar antenas' },
      { clave: 'olt.ver', nombre: 'Ver OLT y señal de las ONU' },
      { clave: 'olt.gestionar', nombre: 'Agregar OLT y vincular ONU con clientes' },
    ],
  },
  {
    modulo: 'Inventario',
    permisos: [
      { clave: 'inventario.ver', nombre: 'Ver inventario (equipos, materiales, compras y lo que tiene cada técnico)' },
      { clave: 'inventario.gestionar', nombre: 'Agregar al almacén, entregar a técnicos, proveedores y compras' },
    ],
  },
  {
    modulo: 'Administración',
    permisos: [
      { clave: 'staff.gestionar', nombre: 'Gestionar equipo' },
      { clave: 'roles.gestionar', nombre: 'Gestionar roles y permisos' },
      { clave: 'historial.ver', nombre: 'Ver historial de acciones' },
      { clave: 'config.gestionar', nombre: 'Configuración del sistema' },
      { clave: 'nomina.gestionar', nombre: 'Sueldos, comisiones, adelantos y pagos al equipo' },
    ],
  },
];

const TODOS = MODULOS.flatMap((m) => m.permisos.map((p) => p.clave));

// Menú lateral. Un grupo solo aparece si el usuario puede ver al menos uno de sus elementos.
const MENU = [
  { grupo: null, items: [{ texto: 'Inicio', url: '/panel', icono: 'LayoutDashboard', permiso: 'dashboard.ver' }] },
  {
    // Las páginas donde cada quien hace su trabajo del día, todo en una sola pantalla
    grupo: 'Páginas de trabajo',
    items: [
      { texto: 'Atención en oficina', url: '/oficina', icono: 'Store', permiso: 'cobros.oficina' },
      { texto: 'Cobros en la calle', url: '/cobros', icono: 'Route', permiso: 'cobros.calle' },
      { texto: 'Trabajo técnico', url: '/tecnico', icono: 'HardHat', permiso: ['tickets.atender', 'instalaciones.instalar'] },
    ],
  },
  {
    grupo: 'Clientes',
    items: [
      { texto: 'Clientes', url: '/clientes', icono: 'Users', permiso: 'clientes.ver' },
      { texto: 'Morosos', url: '/clientes?filtro=morosos', icono: 'AlertTriangle', permiso: 'clientes.ver' },
      { texto: 'Tickets', url: '/tickets', icono: 'LifeBuoy', permiso: ['tickets.ver', 'tickets.atender', 'tickets.crear'] },
      { texto: 'Instalaciones', url: '/instalaciones', icono: 'Wrench', permiso: ['instalaciones.ver', 'instalaciones.vender', 'instalaciones.instalar'] },
      { texto: 'WhatsApp', url: '/whatsapp', icono: 'MessageCircle', permiso: 'whatsapp.atender' },
      { texto: 'Mapa', url: '/mapa', icono: 'Map', permiso: 'mapa.ver' },
      { texto: 'Buscar torre', url: '/torre', icono: 'Compass', permiso: 'mapa.ver' },
    ],
  },
  {
    grupo: 'Finanzas',
    items: [
      { texto: 'Pagos', url: '/pagos', icono: 'Wallet', permiso: 'pagos.ver' },
      { texto: 'Pagos reportados', url: '/pagos/reportados', icono: 'Inbox', permiso: 'pagos.registrar' },
      { texto: 'Sueldos y comisiones', url: '/nomina', icono: 'Coins', permiso: 'nomina.gestionar' },
      { texto: 'Cuadre de caja', url: '/cobros/caja', icono: 'Calculator', permiso: ['pagos.registrar', 'cobros.recibir'] },
      { texto: 'Facturas', url: '/facturas', icono: 'FileText', permiso: 'facturas.ver' },
      { texto: 'Finanzas', url: '/finanzas', icono: 'BarChart3', permiso: 'finanzas.reportes' },
      { texto: 'Fiscal (DGII)', url: '/fiscal', icono: 'Landmark', permiso: ['fiscal.ver', 'fiscal.gestionar'] },
    ],
  },
  {
    grupo: 'Estadísticas',
    items: [
      { texto: 'Ancho de banda', url: '/trafico', icono: 'Activity', permiso: 'trafico.ver' },
      { texto: 'Estadísticas', url: '/estadisticas', icono: 'PieChart', permiso: 'estadisticas.ver' },
      { texto: 'Registro de conexiones', url: '/registro-conexiones', icono: 'ScrollText', permiso: 'registro.ver' },
    ],
  },
  {
    grupo: 'Ajuste de sistema',
    items: [
      { texto: 'Routers', url: '/routers', icono: 'Router', permiso: 'routers.ver' },
      { texto: 'Zonas', url: '/zonas', icono: 'MapPin', permiso: 'zonas.gestionar' },
      { texto: 'Antenas', url: '/antenas', icono: 'RadioTower', permiso: 'antenas.ver' },
      { texto: 'Calidad de la red', url: '/calidad', icono: 'Gauge', permiso: 'antenas.ver' },
      { texto: 'OLT', url: '/olt', icono: 'Cable', permiso: 'olt.ver' },
      { texto: 'ONU remotas', url: '/onus-remotas', icono: 'Wifi', permiso: 'olt.ver' },
      { texto: 'Inventario', url: '/inventario', icono: 'Package', permiso: 'inventario.ver' },
      { texto: 'Planes', url: '/planes', icono: 'Gauge', permiso: 'planes.ver' },
      { texto: 'Facturación', url: '/facturacion', icono: 'CalendarClock', permiso: 'facturacion.gestionar' },
      { texto: 'Plantilla de factura', url: '/facturacion/diseno', icono: 'FileEdit', permiso: 'facturacion.gestionar' },
      { texto: 'Plantillas de correo', url: '/correos/plantillas', icono: 'MailOpen', permiso: 'config.gestionar' },
      { texto: 'Correo (Gmail)', url: '/configuracion#correo', icono: 'Mail', permiso: 'config.gestionar' },
    ],
  },
  {
    grupo: 'Administración',
    items: [
      { texto: 'Equipo', url: '/equipo', icono: 'UserCog', permiso: 'staff.gestionar' },
      { texto: 'Roles y permisos', url: '/roles', icono: 'ShieldCheck', permiso: 'roles.gestionar' },
      { texto: 'Historial', url: '/historial', icono: 'History', permiso: 'historial.ver' },
      { texto: 'Configuración', url: '/configuracion', icono: 'Settings', permiso: 'config.gestionar' },
      { texto: 'WhatsApp con IA', url: '/whatsapp/configuracion', icono: 'Bot', permiso: 'config.gestionar' },
    ],
  },
];

function menuPara(permisos) {
  const set = new Set(permisos);
  return MENU.map((g) => ({ ...g, items: g.items.filter((i) => [].concat(i.permiso).some((p) => set.has(p))) })).filter((g) => g.items.length);
}

// Primera página a la que puede entrar (para que nadie caiga en una página sin acceso).
// Páginas que se pueden poner como inicio de un rol (cobradores, secretarias…)
const INICIOS = [
  { url: '', nombre: 'Automático (la primera del menú)' },
  { url: '/panel', nombre: 'Inicio (resumen)' },
  { url: '/oficina', nombre: 'Atención en oficina' },
  { url: '/cobros', nombre: 'Cobros en la calle' },
  { url: '/tecnico', nombre: 'Trabajo técnico' },
  { url: '/tickets', nombre: 'Tickets' },
  { url: '/instalaciones', nombre: 'Instalaciones' },
  { url: '/clientes', nombre: 'Clientes' },
];
function inicioPara(permisos, preferida) {
  const m = menuPara(permisos);
  if (preferida && m.some((g) => g.items.some((i) => i.url === preferida))) return preferida; // solo si tiene acceso
  return m.length ? m[0].items[0].url : '/sin-acceso';
}

module.exports = { MODULOS, TODOS, MENU, INICIOS, menuPara, inicioPara };
