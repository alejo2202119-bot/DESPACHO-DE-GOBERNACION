/* ============ CONSTANTS ============ */
const STORAGE_KEY = 'despacho-estado-v2';
const ESTADOS = ['recibido','en_revision','en_despacho','decidido','archivado'];
const ESTADO_LABELS = {recibido:'Recibido', en_revision:'En Revisión', en_despacho:'En Despacho', decidido:'Decidido', archivado:'Archivado'};

// Un documento "decidido" puede ser Aprobado o Rechazado por el Gobernador — se
// muestran distinto (no como un genérico "Decidido") para poder encontrar
// fácilmente lo aprobado. Para documentos decididos antes de que existiera este
// campo, se infiere del historial ("Aprobado por el Gobernador" / "Rechazado
// por el Gobernador") para no dejar huérfanos los datos ya guardados.
function docDecision(d){
  if(d.decision) return d.decision;
  if(d.estado !== 'decidido' || !Array.isArray(d.historial)) return null;
  for(let i = d.historial.length - 1; i >= 0; i--){
    const accion = d.historial[i].accion || '';
    if(accion.startsWith('Rechazado por el Gobernador')) return 'rechazado';
    if(accion.startsWith('Aprobado por el Gobernador')) return 'aprobado';
  }
  return null;
}
function docEstadoLabel(d){
  if(d.estado === 'decidido'){
    const decision = docDecision(d);
    if(decision === 'aprobado') return 'Aprobado';
    if(decision === 'rechazado') return 'Rechazado';
  }
  return ESTADO_LABELS[d.estado];
}
function docEstadoClass(d){
  if(d.estado === 'decidido' && docDecision(d) === 'rechazado') return 'estado-rechazado-doc';
  return 'estado-' + d.estado;
}
const FUENTE_LABELS = {propio:'Presupuesto propio', fundacion:'Fundación de la Familia Tachirense', finanzas:'Dirección de Finanzas', extraordinaria:'Partida Extraordinaria'};
const AYUDA_ESTADO_LABELS = {pendiente:'Pendiente', aprobada:'Aprobada', ejecutada:'Ejecutada'};
const CONTRAT_ESTADO_LABELS = {en_proceso:'En proceso', aprobada:'Aprobada', ejecutada:'Ejecutada'};
const PETICION_ESTADO_LABELS = {recibida:'Recibida', en_atencion:'En atención', respondida:'Respondida', archivada:'Archivada'};

let STATE = null;
let DOCS, DEPENDENCIAS, AYUDAS, PARTIDAS, PETICIONES, ORGANISMOS, AGENDAS, CIUDADANOS;
let expandedRow = null;
let expandedDeps = new Set();
let expandedPeticion = null;

/* ============ AGENDA POR DIRECCIÓN — estado de la vista ============ */
let agendaUnidadSel = '';
let agendaMesVisible = new Date();
let agendaSemanaVisible = new Date();
let agendaFechaSel = ymd(new Date());
let agendaVista = 'mes'; // 'mes' | 'semana'
let reprogramandoId = null;

function ymd(d){
  return d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0') + '-' + String(d.getDate()).padStart(2,'0');
}
function lunesDeLaSemana(d){
  const offset = (d.getDay() + 6) % 7; // Lunes=0 ... Domingo=6
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - offset);
}

/* ============ SINCRONIZACIÓN COMPARTIDA (Firebase) ============
   Proyecto: despacho-digital-6999f (console.firebase.google.com). Todas las
   computadoras que abren el sistema leen/escriben el mismo documento
   Firestore (colección "despacho", documento "estado") — ver README.md
   para el detalle completo del funcionamiento y las reglas de seguridad.
   Si FIREBASE_CONFIG.apiKey queda vacío (o el SDK no carga), el sistema cae
   automáticamente a guardado solo-local (localStorage) sin romperse. */
const FIREBASE_CONFIG = {
  apiKey: "AIzaSyCxCTdJsl9aTyZaXP9CnQQm0CDFndUQ-Vg",
  authDomain: "despacho-digital-6999f.firebaseapp.com",
  projectId: "despacho-digital-6999f",
  storageBucket: "despacho-digital-6999f.firebasestorage.app",
  messagingSenderId: "483414657452",
  appId: "1:483414657452:web:4ad29da5c2a9e8ac805209"
};
const FIREBASE_ENABLED = !!FIREBASE_CONFIG.apiKey;
let firestoreDocRef = null;
let firebaseAuthInstance = null;

function loadScriptOnce(src){
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok) => { if(settled) return; settled = true; resolve(ok); };
    const script = document.createElement('script');
    script.src = src;
    script.onload = () => finish(true);
    script.onerror = () => finish(false);
    document.head.appendChild(script);
    setTimeout(() => finish(false), 8000);
  });
}

// Carga Firebase App + Firestore + Authentication. El acceso real al sistema
// (y a la base de datos compartida) depende de Authentication — las reglas de
// Firestore exigen "request.auth != null", así que sin este SDK cargado no
// hay forma de entrar ni de leer/escribir datos (ver firestore.rules).
async function ensureFirebase(){
  if(!FIREBASE_ENABLED) return false;
  if(window.firebase && firebase.firestore && firebase.auth){
    if(!firestoreDocRef) firestoreDocRef = firebase.firestore().collection('despacho').doc('estado');
    if(!firebaseAuthInstance) firebaseAuthInstance = firebase.auth();
    return true;
  }
  const okApp = await loadScriptOnce('https://www.gstatic.com/firebasejs/10.14.1/firebase-app-compat.js');
  if(!okApp) return false;
  const okFs = await loadScriptOnce('https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore-compat.js');
  if(!okFs) return false;
  const okAuth = await loadScriptOnce('https://www.gstatic.com/firebasejs/10.14.1/firebase-auth-compat.js');
  if(!okAuth) return false;
  try{
    firebase.initializeApp(FIREBASE_CONFIG);
    firestoreDocRef = firebase.firestore().collection('despacho').doc('estado');
    firebaseAuthInstance = firebase.auth();
    return true;
  }catch(e){
    console.error('No se pudo inicializar Firebase', e);
    return false;
  }
}

// Estado de guardado, siempre visible en la barra lateral (reemplaza al texto de la antigua guía).
function updateGuiaPersistenciaText(){
  const el = document.getElementById('sync-estado');
  if(!el) return;
  el.textContent = (FIREBASE_ENABLED && firestoreDocRef)
    ? 'Todo se guarda solo y se ve igual en todas las computadoras.'
    : 'Todo se guarda solo, en este navegador.';
}

let unsubscribeRealtimeSync = null;

function initRealtimeSync(){
  if(!(FIREBASE_ENABLED && firestoreDocRef)) return;
  if(unsubscribeRealtimeSync) return; // ya hay un listener activo
  unsubscribeRealtimeSync = firestoreDocRef.onSnapshot((snap) => {
    if(!snap.exists) return;
    const data = snap.data();
    if(!data || !data.json) return;
    try{
      STATE = JSON.parse(data.json);
      bindState();
      localStorage.setItem(STORAGE_KEY, data.json);
      populateSelects();
      renderAll();
    }catch(e){ console.error('Error al sincronizar', e); }
  }, (err) => {
    // Al cerrar sesión se cancela este listener (ver cerrarSesion) antes de que
    // Firestore llegue a rechazarlo — si de todos modos llega aquí, es ruido
    // esperado y no un fallo real del sistema.
    if(firebaseAuthInstance && firebaseAuthInstance.currentUser) console.error('Error de sincronización en tiempo real', err);
  });
}

function bindState(){
  // El documento guardado puede venir de la versión simplificada del sistema
  // (solo tenía "direcciones" + "agendaActividades"). Si es así, reconstruimos
  // el resto de los datos con los de ejemplo y conservamos tanto las
  // direcciones que se hayan agregado ahí como toda la agenda ya creada —
  // nada de lo que la gente ya guardó se pierde.
  if(!Array.isArray(STATE.dependencias)){
    const base = seedState();
    const direccionesPrevias = Array.isArray(STATE.direcciones) ? STATE.direcciones : [];
    const idsConocidos = new Set();
    base.dependencias.forEach(d => {
      idsConocidos.add(d.id);
      (d.subprogramas || []).forEach(sp => idsConocidos.add(sp.id));
    });
    base.organismos.forEach(o => idsConocidos.add(o.id));
    const organismosNuevos = direccionesPrevias
      .filter(d => !idsConocidos.has(d.id))
      .map(d => ({id: d.id, nombre: d.nombre, tipo:'Dirección', responsable:'Por definir', telegramUsername:''}));
    STATE.documentos = base.documentos;
    STATE.dependencias = base.dependencias;
    STATE.ayudas = base.ayudas;
    STATE.partidas = base.partidas;
    STATE.organismos = base.organismos.concat(organismosNuevos);
    STATE.peticiones = base.peticiones;
    delete STATE.direcciones;
  }
  // Campo nuevo — los datos guardados antes de esta función no lo traen.
  if(!Array.isArray(STATE.agendaActividades)) STATE.agendaActividades = [];
  if(!STATE.autoridades || typeof STATE.autoridades !== 'object' || Array.isArray(STATE.autoridades)) STATE.autoridades = {};
  sincronizarOrganigrama();
  DOCS = STATE.documentos;
  DEPENDENCIAS = STATE.dependencias;
  AYUDAS = STATE.ayudas;
  PARTIDAS = STATE.partidas;
  PETICIONES = STATE.peticiones;
  ORGANISMOS = STATE.organismos;
  AGENDAS = agendaCol ? (AGENDAS || []) : STATE.agendaActividades;
  BLOQUEOS = bloqueosCol ? BLOQUEOS : (STATE.diasCerrados || (STATE.diasCerrados = {}));
  if(!Array.isArray(STATE.ciudadanos)) STATE.ciudadanos = [];
  if(!Array.isArray(STATE.tasas)) STATE.tasas = [];
  if(!Array.isArray(STATE.asignaciones)) STATE.asignaciones = [];
  CIUDADANOS = STATE.ciudadanos;
}
window.__debugState = function(){ return STATE; };

/* ============ UTILITIES ============ */
function showToast(msg, duracionMs){
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.add('show');
  setTimeout(()=>t.classList.remove('show'), duracionMs || 2200);
}

let modalMensajeLink = null;
window.__debugModalLink = function(){ return modalMensajeLink; };
function abrirModalMensaje(titulo, mensaje, link, canalLabel){
  document.getElementById('msg-modal-title').textContent = titulo;
  document.getElementById('msg-modal-text').value = mensaje;
  modalMensajeLink = link;
  document.getElementById('msg-modal-open-btn').textContent = 'Abrir en ' + canalLabel;
  document.getElementById('msg-modal-overlay').classList.add('show');
}
function cerrarModalMensaje(){
  document.getElementById('msg-modal-overlay').classList.remove('show');
}
async function copiarModalMensaje(){
  const texto = document.getElementById('msg-modal-text').value;
  try{
    await navigator.clipboard.writeText(texto);
    showToast('Mensaje copiado al portapapeles');
  }catch(e){
    showToast('No se pudo copiar automáticamente — selecciona el texto manualmente.');
  }
}

/* ============ FORM MODAL (reemplaza los prompt() del navegador) ============ */
let formModalResolve = null;
function abrirFormModal(titulo, campos){
  return new Promise((resolve) => {
    formModalResolve = resolve;
    document.getElementById('form-modal-title').textContent = titulo;
    document.getElementById('form-modal-fields').innerHTML = campos.map(c => {
      const tag = c.type === 'textarea'
        ? '<textarea id="fm-' + c.id + '" placeholder="' + (c.placeholder || '') + '">' + (c.value || '') + '</textarea>'
        : '<input type="' + (c.type || 'text') + '" id="fm-' + c.id + '"' +
          (c.placeholder ? ' placeholder="' + c.placeholder + '"' : '') +
          (c.value !== undefined ? ' value="' + c.value + '"' : '') +
          (c.min !== undefined ? ' min="' + c.min + '"' : '') +
          (c.step !== undefined ? ' step="' + c.step + '"' : '') + (c.opciones ? ' list="dl-' + c.id + '" autocomplete="off"' : '') + '>' +
          (c.opciones ? '<datalist id="dl-' + c.id + '">' + c.opciones.map(o => '<option value="' + o + '">').join('') + '</datalist>' : '');
      return '<div class="field"><label>' + c.label + '</label>' + tag + '</div>';
    }).join('');
    document.getElementById('form-modal-overlay').classList.add('show');
    setTimeout(() => {
      const first = document.getElementById('fm-' + campos[0].id);
      if(first){ first.focus(); if(first.select) first.select(); }
    }, 30);
  });
}
function cerrarFormModal(valores){
  document.getElementById('form-modal-overlay').classList.remove('show');
  if(formModalResolve){ formModalResolve(valores); formModalResolve = null; }
}
document.getElementById('form-modal-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const valores = {};
  document.getElementById('form-modal-fields').querySelectorAll('[id^="fm-"]').forEach(inp => {
    valores[inp.id.slice(3)] = inp.value.trim();
  });
  cerrarFormModal(valores);
});
document.getElementById('form-modal-cancel-btn').addEventListener('click', () => cerrarFormModal(null));

function fmtDate(d){
  if(!d) return '—';
  const dt = new Date(d + 'T00:00:00');
  return dt.toLocaleDateString('es-VE', {day:'2-digit', month:'short', year:'numeric'});
}

// Parsea fechas guardadas en cualquiera de los dos formatos que usa el sistema:
// "YYYY-MM-DD" (solo fecha, ej. vencimientos elegidos por el usuario) o
// timestamp ISO completo con hora (ej. momento exacto de un registro).
function parseFecha(d){
  if(!d) return null;
  return d.includes('T') ? new Date(d) : new Date(d + 'T00:00:00');
}

// Fecha y hora exacta de un registro (petición, ayuda, documento, etc.)
function fmtDateTime(d){
  if(!d) return '—';
  const dt = parseFecha(d);
  if(!dt || isNaN(dt.getTime())) return '—';
  const fecha = dt.toLocaleDateString('es-VE', {day:'2-digit', month:'short', year:'numeric'});
  const hora = dt.toLocaleTimeString('es-VE', {hour:'2-digit', minute:'2-digit'});
  return fecha + ', ' + hora;
}

// Timestamp completo (fecha + hora exacta) para guardar el momento de un registro
function ahoraISO(){
  return new Date().toISOString();
}

/* ============ FILTROS POR FECHA / AÑO (reutilizables en varias vistas) ============ */
function anioDeFecha(f){
  const dt = parseFecha(f);
  return dt && !isNaN(dt.getTime()) ? dt.getFullYear() : null;
}

// Rellena un <select> con los años presentes en una lista de registros, sin perder la selección actual
function poblarSelectAnios(select, items, getFecha){
  if(!select) return;
  const anios = Array.from(new Set(items.map(getFecha).map(anioDeFecha).filter(Boolean))).sort((a,b) => b - a);
  const actual = select.value;
  select.innerHTML = '<option value="">Todos los años</option>' + anios.map(a => '<option value="' + a + '">' + a + '</option>').join('');
  if(actual && anios.includes(Number(actual))) select.value = actual;
}

// true si la fecha de un registro cae dentro del rango/año elegido en los filtros
function coincideFiltroFecha(fechaStr, desde, hasta, anio){
  const dt = parseFecha(fechaStr);
  if(!dt || isNaN(dt.getTime())) return true;
  if(anio && dt.getFullYear() !== Number(anio)) return false;
  if(desde && dt < new Date(desde + 'T00:00:00')) return false;
  if(hasta && dt > new Date(hasta + 'T23:59:59')) return false;
  return true;
}

// Muestra u oculta el panel de registro/listado que queda debajo de un formulario
function toggleRegistro(panelId, btnId, etiqueta){
  const panel = document.getElementById(panelId);
  const btn = document.getElementById(btnId);
  if(!panel || !btn) return;
  const abierto = panel.style.display !== 'none';
  panel.style.display = abierto ? 'none' : 'block';
  btn.textContent = abierto ? ('Ver registro de ' + etiqueta + ' ▾') : ('Ocultar registro de ' + etiqueta + ' ▴');
}

/* ============ BLOQUES EMERGENTES (para registrar sin confundir la pantalla) ============ */
function abrirSheet(id){
  const el = document.getElementById(id);
  if(!el) return;
  el.hidden = false;
  document.body.classList.add('sheet-open');
  const f = el.querySelector('input:not([type=hidden]):not([type=checkbox]),select,textarea');
  if(f) setTimeout(() => f.focus({preventScroll:true}), 40);
}
function cerrarSheets(){
  if(typeof cerrarUsuarioSheet === 'function') cerrarUsuarioSheet();
  document.querySelectorAll('.sheet-overlay').forEach(s => { s.hidden = true; });
  if(typeof destruirMapa === 'function'){ destruirMapa(); destruirRuta(); }
  document.body.classList.remove('sheet-open');
  if(typeof orgSeleccion !== 'undefined' && orgSeleccion){ orgSeleccion = null; renderOrganigrama(); }
}
document.addEventListener('click', (e) => {
  const ab = e.target.closest('[data-sheet-abrir]');
  if(ab){ abrirSheet(ab.dataset.sheetAbrir); return; }
  const x = e.target.closest('[data-sheet-cerrar]');
  const local = x ? x.closest('.sheet-overlay[data-local]') : ((e.target.classList && e.target.classList.contains('sheet-overlay') && e.target.hasAttribute('data-local')) ? e.target : null);
  if(local){ if(local.id === 'sheet-usuario') cerrarUsuarioSheet(); else local.hidden = true; return; }
  if(x || (e.target.classList && e.target.classList.contains('sheet-overlay'))) cerrarSheets();
});
document.addEventListener('keydown', (e) => {
  if(e.key === 'Escape' && document.querySelector('.sheet-overlay:not([hidden])')) cerrarSheets();
});

/* ============ PAGINADOR (para que las listas largas no saturen la pantalla) ============ */
const PAG = {};
const PAG_RENDER = {};   // clave -> función que vuelve a dibujar la lista
function paginar(clave, total, tam){
  const pags = Math.max(1, Math.ceil(total / tam));
  const pag = Math.min(Math.max(1, PAG[clave] || 1), pags);
  PAG[clave] = pag;
  return {clave, total, tam, pag, pags, ini:(pag - 1) * tam, fin:Math.min(pag * tam, total)};
}
function dibujarPager(idContenedor, pg, unidad){
  const el = document.getElementById(idContenedor);
  if(!el) return;
  if(pg.total === 0){ el.innerHTML = ''; return; }
  let h = '<span class="pager-info">Mostrando <b>' + (pg.ini + 1) + '–' + pg.fin + '</b> de <b>' + pg.total + '</b> ' + unidad + '</span>';
  if(pg.pags > 1){
    const nums = [];
    for(let i = 1; i <= pg.pags; i++){
      if(i === 1 || i === pg.pags || Math.abs(i - pg.pag) <= 1) nums.push(i);
      else if(nums[nums.length - 1] !== '…') nums.push('…');
    }
    h += '<div class="pager-btns">' +
      '<button type="button" class="btn small" data-pag="' + pg.clave + '" data-n="' + (pg.pag - 1) + '"' + (pg.pag === 1 ? ' disabled' : '') + '>‹ Anterior</button>' +
      nums.map(n => n === '…' ? '<span class="pager-gap">…</span>' : '<button type="button" class="btn small' + (n === pg.pag ? ' primary' : '') + '" data-pag="' + pg.clave + '" data-n="' + n + '">' + n + '</button>').join('') +
      '<button type="button" class="btn small" data-pag="' + pg.clave + '" data-n="' + (pg.pag + 1) + '"' + (pg.pag === pg.pags ? ' disabled' : '') + '>Siguiente ›</button></div>';
  }
  el.innerHTML = h;
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-pag]');
  if(!b || b.disabled) return;
  PAG[b.dataset.pag] = Number(b.dataset.n);
  if(PAG_RENDER[b.dataset.pag]) PAG_RENDER[b.dataset.pag]();
});
// Al cambiar un filtro se vuelve a la página 1
function conReinicio(clave, fn){ return function(){ PAG[clave] = 1; fn(); }; }
function diasDesde(iso){
  const t = new Date(iso).getTime();
  return isNaN(t) ? 0 : Math.max(0, Math.floor((Date.now() - t) / 86400000));
}

function fmtMoney(n){
  const v = Math.round(n || 0);
  return (v < 0 ? '-$' : '$') + Math.abs(v).toLocaleString('en-US');
}

function isOverdue(doc){
  if(!doc.vencimiento || doc.estado === 'decidido' || doc.estado === 'archivado') return false;
  return new Date(doc.vencimiento) < new Date(new Date().toDateString());
}

function escapeHtml(str){
  const div = document.createElement('div');
  div.textContent = str || '';
  return div.innerHTML;
}

function daysFromToday(n){
  const d = new Date();
  d.setDate(d.getDate() + n);
  return d.toISOString().slice(0,10);
}

/* ============ DERIVED BUDGET HELPERS ============ */
function contratacionesComprometido(unit){
  return (unit.contrataciones || []).filter(c => c.estado !== 'ejecutada').reduce((s,c) => s + c.monto, 0);
}
function contratacionesEjecutado(unit){
  return (unit.contrataciones || []).filter(c => c.estado === 'ejecutada').reduce((s,c) => s + c.monto, 0);
}
function ayudasEjecutadoPropio(unit){
  return AYUDAS.filter(a => a.dependenciaId === unit.id && a.fuente === 'propio' && a.estado === 'ejecutada')
               .reduce((s,a) => s + a.monto, 0);
}
function presupuestoEjecutado(unit){
  return (unit.manualEjecutadoBase || 0) + contratacionesEjecutado(unit) + ayudasEjecutadoPropio(unit);
}
function presupuestoComprometido(unit){
  return contratacionesComprometido(unit);
}
function presupuestoDisponible(unit){
  return unit.presupuestoAsignado - presupuestoEjecutado(unit) - presupuestoComprometido(unit);
}
function getAllUnits(){
  const units = DEPENDENCIAS.map(d => Object.assign({}, d, {isSub:false, parentNombre:null}));
  DEPENDENCIAS.forEach(d => {
    (d.subprogramas || []).forEach(sp => {
      units.push(Object.assign({}, sp, {isSub:true, parentNombre:d.nombre}));
    });
  });
  return units;
}
function nombreUnidad(id){
  if(!id) return '—';
  const u = getAllOrganismos().find(u => u.id === id);
  return u ? u.nombre : id;
}
function nombreCompletoPeticion(p){
  return (p.nombres || '') + ' ' + (p.apellidos || '');
}
function getAllOrganismos(){
  const fromDeps = getAllUnits().map(u => ({
    id: u.id,
    nombre: u.isSub ? (u.nombre + ' (' + u.parentNombre + ')') : u.nombre,
    tipo: u.isSub ? 'Subprograma' : 'Dependencia adscrita',
    responsable: u.responsable,
    telegramUsername: u.telegramUsername || ''
  }));
  const standalone = (ORGANISMOS || []).map(o => ({
    id: o.id, nombre: o.nombre, tipo: o.tipo, responsable: o.responsable,
    telegramUsername: o.telegramUsername || ''
  }));
  return fromDeps.concat(standalone);
}
function buildTelegramLink(destino, mensaje){
  const text = encodeURIComponent(mensaje);
  const d = (destino || '').trim();
  if(d.startsWith('@') && d.length > 1){
    return 'https://t.me/' + d.slice(1) + '?text=' + text;
  }
  return 'https://t.me/share/url?url=&text=' + text;
}

/* ============ ORGANIGRAMA OFICIAL — Gobernación del Estado Táchira ============
   Fuente: "Organigrama Estructural" de la Dirección de Sistemas e Informática
   (DISI), Departamento de Organización y Métodos. Cada nodo tiene:
     id, nombre, tipo, grupo, padre (id del nodo del que depende), punteado
     (recuadro punteado en el organigrama) y desc (descripción orientativa,
     solo cuando se desprende claramente del nombre).
   `dep` enlaza el nodo con una dependencia que ya existe en el sistema
   (Consultoría Jurídica y ODACYSS) para no duplicarla. */
const ORG_BASE_LEGAL = [
  'Decreto N° 543 de fecha 27/12/2019, G.O.E.T. N° extraordinario 10839',
  'Ley de la Procuraduría General del Estado Táchira — Resolución 019/2013 de fecha 07/06/2013, G.O.O. 2943 del 08/06/2013',
  'Decreto N° 87 de fecha 23/05/2022, G.O.E.T. N° extraordinario 11838',
  'Decreto N° 88 de fecha 24/05/2022, G.O.E.T. N° extraordinario 11841',
  'Decreto N° 124 de fecha 01/11/2022, G.O.E.T. N° extraordinario 11924',
  'Decreto N° 130 de fecha 15/11/2022, N° extraordinario 11935',
  'Decreto N° 138 de fecha 29/11/2022, N° extraordinario 11955',
  'Decreto N° 12 de fecha 31/01/2023, N° extraordinario 12038',
  'Decreto N° 56 de fecha 27/07/2023, N° extraordinario 12151'
];
const ORG_NODOS = [
  {id:'org-gobernador', nombre:'Gobernador del Estado', tipo:'Gobernador', grupo:'Gobernador', padre:null, desc:'Máxima autoridad del Ejecutivo del Estado Táchira. Todas las demás unidades del organigrama dependen, directa o indirectamente, de este cargo.'},

  // Consejos (recuadro punteado en el organigrama)
  {id:'org-consejo-planificacion', nombre:'Consejo Estadal de Planificación y Coordinación de Políticas Públicas', tipo:'Consejo', grupo:'Consejos', padre:'org-gobernador', punteado:true},
  {id:'org-consejo-gobierno', nombre:'Consejo de Gobierno del Estado', tipo:'Consejo', grupo:'Consejos', padre:'org-gobernador', punteado:true},

  // Órganos adscritos directamente al Gobernador
  {id:'org-procuraduria', nombre:'Procuraduría General del Estado', tipo:'Procuraduría', grupo:'Órganos directos del Gobernador', padre:'org-gobernador', desc:'Representación y asesoría jurídica del Estado.'},
  {id:'org-auditoria', nombre:'Unidad de Auditoría Interna', tipo:'Órgano de control', grupo:'Órganos directos del Gobernador', padre:'org-gobernador', desc:'Control interno de la gestión y del uso de los recursos.'},
  {id:'org-inspectoria-obras', nombre:'Inspectoría de Obras del Ejecutivo del Estado', tipo:'Inspectoría', grupo:'Órganos directos del Gobernador', padre:'org-gobernador', desc:'Inspección de las obras del Ejecutivo del Estado.'},
  {id:'org-seguridad-ciudadana', nombre:'Comisión de Seguridad Ciudadana', tipo:'Comisión', grupo:'Órganos directos del Gobernador', padre:'org-gobernador'},
  {id:'org-gabinetes', nombre:'Gabinetes Sectoriales', tipo:'Gabinetes', grupo:'Órganos directos del Gobernador', padre:'org-gobernador'},

  // Secretaría General de Gobierno y lo que cuelga de ella
  {id:'org-sgg', nombre:'Secretaría General de Gobierno', tipo:'Secretaría General', grupo:'Secretaría General de Gobierno', padre:'org-gobernador', desc:'Coordina las direcciones y oficinas de apoyo de la Gobernación.'},
  {id:'consultoria-juridica', dep:'consultoria-juridica', nombre:'Oficina de Consultoría Jurídica', tipo:'Oficina', grupo:'Secretaría General de Gobierno', padre:'org-sgg', desc:'Opiniones jurídicas, revisión de contratos, convenios, decretos, resoluciones y actos administrativos.'},

  {id:'org-dir-despacho', nombre:'Dirección de la Secretaría del Despacho del Gobernador', tipo:'Dirección', grupo:'Direcciones', padre:'org-sgg', desc:'El Despacho: recibe y tramita la correspondencia, organiza la agenda del Gobernador y da seguimiento a sus instrucciones.'},
  {id:'org-dir-comunicacion', nombre:'Dirección de Comunicación e Información', tipo:'Dirección', grupo:'Direcciones', padre:'org-sgg'},
  {id:'org-dir-politica', nombre:'Dirección de Política y Participación Ciudadana', tipo:'Dirección', grupo:'Direcciones', padre:'org-sgg'},
  {id:'org-dir-finanzas', nombre:'Dirección de Administración de Finanzas', tipo:'Dirección', grupo:'Direcciones', padre:'org-sgg'},
  {id:'org-dir-talento', nombre:'Dirección de Talento Humano', tipo:'Dirección', grupo:'Direcciones', padre:'org-sgg'},
  {id:'org-dir-educacion', nombre:'Dirección de Educación', tipo:'Dirección', grupo:'Direcciones', padre:'org-sgg'},
  {id:'org-dir-cultura', nombre:'Dirección de Cultura del Estado Táchira', tipo:'Dirección', grupo:'Direcciones', padre:'org-sgg'},
  {id:'org-dir-planificacion', nombre:'Dirección de Planificación y Desarrollo', tipo:'Dirección', grupo:'Direcciones', padre:'org-sgg'},
  {id:'org-dir-sistemas', nombre:'Dirección de Sistemas e Informática', tipo:'Dirección', grupo:'Direcciones', padre:'org-sgg', desc:'Elaboró el organigrama oficial junto al Departamento de Organización y Métodos.'},
  {id:'org-dir-cooperacion', nombre:'Dirección de Cooperación, Protocolo y Relaciones Institucionales', tipo:'Dirección', grupo:'Direcciones', padre:'org-sgg'},
  {id:'odacyss', dep:'odacyss', nombre:'ODACYSS — Oficina de Atención Comunitaria y Solidaridad Social', tipo:'Oficina', grupo:'Direcciones', padre:'org-dir-despacho', desc:'Atención de solicitudes ciudadanas, coordinación de ayudas sociales y programas de atención comunitaria.'},

  {id:'org-oficina-archivo', nombre:'Oficina Estadal de Archivo', tipo:'Oficina', grupo:'Oficinas', padre:'org-sgg'},
  {id:'org-oficina-imprenta', nombre:'Oficina de la Imprenta Social del Estado', tipo:'Oficina', grupo:'Oficinas', padre:'org-sgg'},

  // Nivel de descentralización — Institutos
  {id:'org-fundesta', nombre:'Instituto Autónomo para el Desarrollo de la Economía Social del Estado (FUNDESTA)', corto:'FUNDESTA', tipo:'Instituto Autónomo', grupo:'Institutos', padre:'org-gobernador'},
  {id:'org-inteduca', nombre:'INTEDUCA', corto:'INTEDUCA', tipo:'Instituto Autónomo', grupo:'Institutos', padre:'org-gobernador'},
  {id:'org-iapret', nombre:'IAPRET', corto:'IAPRET', tipo:'Instituto Autónomo', grupo:'Institutos', padre:'org-gobernador'},
  {id:'org-loteria', nombre:'Lotería de Táchira', corto:'Lotería de Táchira', tipo:'Instituto Autónomo', grupo:'Institutos', padre:'org-gobernador'},
  {id:'org-intamujer', nombre:'INTAMUJER', corto:'INTAMUJER', tipo:'Instituto Autónomo', grupo:'Institutos', padre:'org-gobernador'},
  {id:'org-inapcet', nombre:'INAPCET', corto:'INAPCET', tipo:'Instituto Autónomo', grupo:'Institutos', padre:'org-gobernador'},
  {id:'org-ivt', nombre:'I.V.T', corto:'I.V.T', tipo:'Instituto Autónomo', grupo:'Institutos', padre:'org-gobernador'},
  {id:'org-inaprocet', nombre:'INAPROCET', corto:'INAPROCET', tipo:'Instituto Autónomo', grupo:'Institutos', padre:'org-gobernador'},
  {id:'org-policia', nombre:'Instituto Autónomo de Policía del Estado Táchira', corto:'Policía del Estado Táchira', tipo:'Instituto Autónomo', grupo:'Institutos', padre:'org-gobernador'},
  {id:'org-idt', nombre:'I.D.T', corto:'I.D.T', tipo:'Instituto Autónomo', grupo:'Institutos', padre:'org-gobernador'},
  {id:'org-intavi', nombre:'INTAVI', corto:'INTAVI', tipo:'Instituto Autónomo', grupo:'Institutos', padre:'org-gobernador'},

  // Fundaciones
  {id:'org-fundaceta', nombre:'FUNDACETA', corto:'FUNDACETA', tipo:'Fundación', grupo:'Fundaciones', padre:'org-gobernador'},
  {id:'org-fundes', nombre:'FUNDES', corto:'FUNDES', tipo:'Fundación', grupo:'Fundaciones', padre:'org-gobernador'},
  {id:'org-faej', nombre:'Fundación de Altos Estudios Jurídicos de la Procuraduría General del Estado Táchira (FAEJ)', corto:'FAEJ', tipo:'Fundación', grupo:'Fundaciones', padre:'org-gobernador'},
  {id:'org-fundacion-familia', nombre:'Fundación de la Familia Tachirense', corto:'Fundación de la Familia Tachirense', tipo:'Fundación', grupo:'Fundaciones', padre:'org-gobernador'},
  {id:'org-escuela-gobierno', nombre:'Fundación Escuela de Gobierno del Estado Táchira', corto:'Escuela de Gobierno', tipo:'Fundación', grupo:'Fundaciones', padre:'org-gobernador'},

  // Corporaciones
  {id:'org-corposalud', nombre:'CORPOSALUD', corto:'CORPOSALUD', tipo:'Corporación', grupo:'Corporaciones', padre:'org-gobernador'},
  {id:'org-cotatur', nombre:'COTATUR', corto:'COTATUR', tipo:'Corporación', grupo:'Corporaciones', padre:'org-gobernador'},
  {id:'org-corpointa', nombre:'CORPOINTA', corto:'CORPOINTA', tipo:'Corporación', grupo:'Corporaciones', padre:'org-gobernador'},
  {id:'org-corpotachira', nombre:'CORPOTACHIRA', corto:'CORPOTACHIRA', tipo:'Corporación', grupo:'Corporaciones', padre:'org-gobernador'},

  // Empresas
  {id:'org-coimta', nombre:'COIMTA', corto:'COIMTA', tipo:'Empresa del Estado', grupo:'Empresas', padre:'org-gobernador'},
  {id:'org-desota', nombre:'DESOTA, C.A.', corto:'DESOTA, C.A.', tipo:'Empresa del Estado', grupo:'Empresas', padre:'org-gobernador'},
  {id:'org-mafet', nombre:'MAFET, C.A.', corto:'MAFET, C.A.', tipo:'Empresa del Estado', grupo:'Empresas', padre:'org-gobernador'},
  {id:'org-agroinsumos', nombre:'Agroinsumos del Táchira, C.A.', corto:'Agroinsumos del Táchira, C.A.', tipo:'Empresa del Estado', grupo:'Empresas', padre:'org-gobernador'},

  // Servicio
  {id:'org-sedebat', nombre:'Servicio Desconcentrado Bolivariano de Administración Tributaria del Estado Táchira (SEDEBAT)', corto:'SEDEBAT', tipo:'Servicio desconcentrado', grupo:'Servicio', padre:'org-gobernador', desc:'Administración tributaria del Estado Táchira.'}
];
// Los 5 bloques de descentralización, en el orden en que se dibujan.
const ORG_GRUPOS_DESCENTRALIZADOS = ['Institutos','Fundaciones','Corporaciones','Empresas','Servicio'];
// Ejemplos genéricos de versiones anteriores del sistema (no existen en el organigrama real).
const ORG_GENERICOS_VIEJOS = {
  'org-sec-infraestructura':'org-inspectoria-obras',
  'org-sec-salud':'org-corposalud',
  'org-sec-educacion':'org-dir-educacion',
  'org-proteccion-civil':null
};

// Deja la lista de organismos alineada con el organigrama real: agrega las
// unidades que falten (conservando responsable/contacto de las que ya
// existían), y reemplaza los ejemplos genéricos antiguos. Es idempotente.
function sincronizarOrganigrama(){
  if(!Array.isArray(STATE.organismos)) STATE.organismos = [];
  // Las peticiones de ejemplo apuntaban a organismos genéricos: se reasignan
  // al equivalente real. Una petición real (no de ejemplo) nunca se toca.
  (STATE.peticiones || []).forEach(p => {
    const nuevo = ORG_GENERICOS_VIEJOS[p.organismoId];
    if(nuevo && /@example\.com$/i.test(p.correo || '')) p.organismoId = nuevo;
  });
  const usados = new Set();
  (STATE.peticiones || []).forEach(p => { if(p.organismoId) usados.add(p.organismoId); });
  (STATE.agendaActividades || []).forEach(a => { if(a.unidadId) usados.add(a.unidadId); });
  (STATE.documentos || []).forEach(d => { if(d.dependenciaId) usados.add(d.dependenciaId); });
  STATE.organismos = STATE.organismos.filter(o => !(o.id in ORG_GENERICOS_VIEJOS) || usados.has(o.id));

  ORG_NODOS.forEach(n => {
    if(n.dep || n.id === 'org-gobernador') return;
    const ya = STATE.organismos.find(o => o.id === n.id);
    if(ya){
      ya.nombre = n.nombre; ya.tipo = n.tipo; ya.grupo = n.grupo;
    } else {
      STATE.organismos.push({id:n.id, nombre:n.nombre, tipo:n.tipo, grupo:n.grupo, responsable:'Por definir', telegramUsername:''});
    }
  });
}

/* ============ SEED DATA ============ */
function seedDocumentos(){
  const y = new Date().getFullYear();
  return [
    {id:1, tracking:'DES-'+y+'-0001', remitente:'Alcaldía de Cordero', tipo:'Oficio', asunto:'Reporte de daños viales por crecida del río y solicitud de maquinaria', direccion:'Protección Civil / Gestión de Riesgo', dependenciaId:null, prioridad:'alta', vencimiento:daysFromToday(1), notas:'', estado:'en_despacho', recibido:daysFromToday(-2), historial:[{fecha:daysFromToday(-2), accion:'Documento recibido y digitalizado'},{fecha:daysFromToday(-1), accion:'Revisado por Protección Civil'},{fecha:daysFromToday(0), accion:'Elevado al Despacho para decisión'}]},
    {id:2, tracking:'DES-'+y+'-0002', remitente:'Fedecámaras Táchira', tipo:'Comunicación Oficial', asunto:'Propuesta de hoja de ruta para la Zona Económica Especial Binacional', direccion:'Relaciones Binacionales', dependenciaId:null, prioridad:'media', vencimiento:daysFromToday(4), notas:'', estado:'en_despacho', recibido:daysFromToday(-5), historial:[{fecha:daysFromToday(-5), accion:'Documento recibido y digitalizado'},{fecha:daysFromToday(-3), accion:'Revisado por Relaciones Binacionales'},{fecha:daysFromToday(-1), accion:'Elevado al Despacho para decisión'}]},
    {id:3, tracking:'DES-'+y+'-0003', remitente:'ODACYSS', tipo:'Informe', asunto:'Informe trimestral de atención de solicitudes ciudadanas', direccion:'Despacho del Gobernador', dependenciaId:'odacyss', prioridad:'baja', vencimiento:null, notas:'', estado:'en_revision', recibido:daysFromToday(-1), historial:[{fecha:daysFromToday(-1), accion:'Documento recibido y digitalizado'}]},
    {id:4, tracking:'DES-'+y+'-0004', remitente:'Dirección de Educación', tipo:'Solicitud', asunto:'Solicitud de traslado de personal docente para el nuevo período', direccion:'Dirección de Educación', dependenciaId:null, prioridad:'media', vencimiento:daysFromToday(10), notas:'', estado:'recibido', recibido:daysFromToday(0), historial:[{fecha:daysFromToday(0), accion:'Documento recibido y digitalizado'}]},
    {id:5, tracking:'DES-'+y+'-0005', remitente:'Norte de Santander - Empalme Regional', tipo:'Comunicación Oficial', asunto:'Agenda conjunta de cooperación fronteriza y ayuda humanitaria', direccion:'Relaciones Binacionales', dependenciaId:'observatorio-frontera', prioridad:'alta', vencimiento:daysFromToday(-1), notas:'Vencido: requiere atención inmediata', estado:'en_despacho', recibido:daysFromToday(-6), historial:[{fecha:daysFromToday(-6), accion:'Documento recibido y digitalizado'},{fecha:daysFromToday(-4), accion:'Revisado por Relaciones Binacionales'},{fecha:daysFromToday(-2), accion:'Elevado al Despacho para decisión'}]},
    {id:6, tracking:'DES-'+y+'-0006', remitente:'Consultoría Jurídica', tipo:'Punto de Cuenta', asunto:'Revisión de convenio interinstitucional con la UCAT', direccion:'Consultoría Jurídica', dependenciaId:'consultoria-juridica', prioridad:'media', vencimiento:null, notas:'', estado:'decidido', decision:'aprobado', recibido:daysFromToday(-10), historial:[{fecha:daysFromToday(-10), accion:'Documento recibido y digitalizado'},{fecha:daysFromToday(-7), accion:'Revisado por Consultoría Jurídica'},{fecha:daysFromToday(-5), accion:'Elevado al Despacho para decisión'},{fecha:daysFromToday(-4), accion:'Aprobado por el Gobernador'}]},
    {id:7, tracking:'DES-'+y+'-0007', remitente:'Gestión Social', tipo:'Informe', asunto:'Reporte de ejecución del programa de Autoconstrucción', direccion:'Gestión Social', dependenciaId:'autoconstruccion', prioridad:'baja', vencimiento:null, notas:'', estado:'archivado', recibido:daysFromToday(-20), historial:[{fecha:daysFromToday(-20), accion:'Documento recibido y digitalizado'},{fecha:daysFromToday(-15), accion:'Revisado'},{fecha:daysFromToday(-12), accion:'Derivado a Gestión Social'},{fecha:daysFromToday(-10), accion:'Resuelto y archivado'}]}
  ];
}

function seedDependencias(){
  const cierre = daysFromToday(0).slice(0,4) + '-09-30'; // cierre de trimestre de referencia
  return [
    {
      id:'consultoria-juridica', nombre:'Consultoría Jurídica', responsable:'Dra. Francia', estadoDesignacion:'titular',
      descripcion:'Opiniones jurídicas, revisión de contratos, convenios, decretos, resoluciones y actos administrativos.',
      presupuestoAsignado:25000, manualEjecutadoBase:12800,
      metaTrimestre:{trimestre:'T3', descripcion:'Opiniones jurídicas y revisiones emitidas', cantidadMeta:40, cantidadEjecutada:27, fechaCierre:cierre},
      contrataciones:[]
    },
    {
      id:'odacyss', nombre:'ODACYSS — Oficina de Atención Comunitaria y Solidaridad Social', responsable:'Rachell', estadoDesignacion:'titular',
      descripcion:'Atención de solicitudes ciudadanas, coordinación de ayudas sociales y programas de atención comunitaria.',
      presupuestoAsignado:60000, manualEjecutadoBase:38000,
      metaTrimestre:{trimestre:'T3', descripcion:'Solicitudes ciudadanas atendidas', cantidadMeta:200, cantidadEjecutada:145, fechaCierre:cierre},
      contrataciones:[
        {id:101, descripcion:'Logística de jornadas de atención social', proveedor:'Suministros Andinos C.A.', monto:4000, estado:'en_proceso'}
      ]
    },
    {
      id:'gestion-social', nombre:'Gestión Social', responsable:'Cleiver', estadoDesignacion:'titular',
      descripcion:'Ejecución de programas de asistencia social, atención de casos especiales y entrega de ayudas.',
      presupuestoAsignado:120000, manualEjecutadoBase:55000,
      metaTrimestre:{trimestre:'T3', descripcion:'Ayudas sociales entregadas', cantidadMeta:100, cantidadEjecutada:62, fechaCierre:cierre},
      contrataciones:[
        {id:102, descripcion:'Compra de materiales de construcción — lote 3', proveedor:'Ferretería El Tácito', monto:15000, estado:'aprobada'}
      ],
      subprogramas:[
        {
          id:'autoconstruccion', nombre:'Autoconstrucción', responsable:'William',
          descripcion:'Mejoramiento de viviendas y entrega de materiales de construcción a familias.',
          presupuestoAsignado:40000, manualEjecutadoBase:15000,
          metaTrimestre:{trimestre:'T3', descripcion:'Viviendas mejoradas', cantidadMeta:25, cantidadEjecutada:9, fechaCierre:cierre},
          contrataciones:[]
        }
      ]
    },
    {
      id:'observatorio-frontera', nombre:'Observatorio de Frontera', responsable:'Keidy', estadoDesignacion:'encargada',
      descripcion:'En proceso de consolidación administrativa tras la renuncia de Rossy; pendiente designación oficial de jefatura.',
      presupuestoAsignado:30000, manualEjecutadoBase:5200,
      metaTrimestre:{trimestre:'T3', descripcion:'Reportes de monitoreo fronterizo', cantidadMeta:12, cantidadEjecutada:2, fechaCierre:cierre},
      contrataciones:[]
    },
    {
      id:'residencias-gobernador', nombre:'Residencias de Gobernadores', responsable:'Sin asignar', estadoDesignacion:'vacante',
      descripcion:'Administración y mantenimiento de las residencias institucionales.',
      presupuestoAsignado:45000, manualEjecutadoBase:39500,
      metaTrimestre:{trimestre:'T3', descripcion:'Intervenciones de mantenimiento ejecutadas', cantidadMeta:15, cantidadEjecutada:11, fechaCierre:cierre},
      contrataciones:[]
    }
  ];
}

function seedAyudas(){
  return [
    {id:1001, dependenciaId:'gestion-social', descripcion:'Ayuda alimentaria - Sector La Ermita', fuente:'propio', monto:3400, estado:'ejecutada', fecha:daysFromToday(-6)},
    {id:1002, dependenciaId:'gestion-social', descripcion:'Ayuda médica coordinada con la fundación', fuente:'fundacion', monto:2200, estado:'ejecutada', fecha:daysFromToday(-10)},
    {id:1003, dependenciaId:'odacyss', descripcion:'Kit escolar coordinado con la fundación', fuente:'fundacion', monto:1800, estado:'ejecutada', fecha:daysFromToday(-15)},
    {id:1004, dependenciaId:'gestion-social', descripcion:'Programa de dotación coordinado con Finanzas', fuente:'finanzas', monto:5000, estado:'aprobada', fecha:daysFromToday(-2)},
    {id:1005, dependenciaId:'autoconstruccion', descripcion:'Entrega de materiales - Barrio Obrero', fuente:'propio', monto:6000, estado:'ejecutada', fecha:daysFromToday(-8)}
  ];
}

function seedPartidas(){
  return [
    {id:2001, dependenciaId:'observatorio-frontera', motivo:'Adquisición de equipos de monitoreo fronterizo para acelerar la consolidación operativa', montoSolicitado:12000, estado:'pendiente', fechaSolicitud:daysFromToday(-5)}
  ];
}

// Las unidades del organigrama oficial se cargan en sincronizarOrganigrama().
function seedOrganismos(){
  return [];
}

function seedPeticiones(){
  const year = new Date().getFullYear();
  return [
    {id:4001, tracking:'PET-'+year+'-0001', nombres:'María', apellidos:'Contreras', cedula:'V-12345678', correo:'maria.contreras@example.com', telefono:'0414-1234567', direccion:'Calle 5, Barrio Obrero, San Cristóbal', sector:'Barrio Obrero', organismoId:'org-inspectoria-obras', asunto:'Solicitud de reparación de alumbrado público', medioRecepcion:'Físico', fecha:daysFromToday(-20), estado:'recibida', respuesta:'', fechaRespuesta:null},
    {id:4002, tracking:'PET-'+year+'-0002', nombres:'José', apellidos:'Ramírez', cedula:'V-23456789', correo:'jose.ramirez@example.com', telefono:'0424-9876543', direccion:'Carrera 12, La Ermita, San Cristóbal', sector:'La Ermita', organismoId:'gestion-social', asunto:'Solicitud de ayuda para reconstrucción de vivienda', medioRecepcion:'Digital', fecha:daysFromToday(-5), estado:'en_atencion', respuesta:'', fechaRespuesta:null},
    {id:4003, tracking:'PET-'+year+'-0003', nombres:'Carmen', apellidos:'Duque', cedula:'V-34567890', correo:'carmen.duque@example.com', telefono:'0416-5551234', direccion:'Sector Palmira, San Cristóbal', sector:'Palmira', organismoId:'org-corposalud', asunto:'Solicitud de jornada médica en la comunidad', medioRecepcion:'Ambos', fecha:daysFromToday(-30), estado:'respondida', respuesta:'Se coordinó jornada médica con CORPOSALUD para el próximo mes.', fechaRespuesta:daysFromToday(-10)}
  ];
}

function seedState(){
  return {
    documentos: seedDocumentos(),
    dependencias: seedDependencias(),
    ayudas: seedAyudas(),
    partidas: seedPartidas(),
    organismos: seedOrganismos(),
    peticiones: seedPeticiones(),
    agendaActividades: []
  };
}

/* ============ PERSISTENCE ============ */
async function loadData(){
  if(FIREBASE_ENABLED && firestoreDocRef){
    try{
      const snap = await firestoreDocRef.get();
      if(snap.exists && snap.data() && snap.data().json){
        STATE = JSON.parse(snap.data().json);
        bindState();
        return;
      }
      STATE = seedState();
      bindState();
      await persist();
      return;
    }catch(e){
      console.error('No se pudo leer de la base de datos compartida, usando copia local', e);
      showToast('No se pudo conectar con la base de datos compartida — usando la copia guardada en este navegador.');
    }
  }
  try{
    const raw = localStorage.getItem(STORAGE_KEY);
    STATE = raw ? JSON.parse(raw) : seedState();
  }catch(e){
    STATE = seedState();
  }
  bindState();
}

async function persist(){
  if(modoUnidad) return;   // una dependencia nunca escribe el documento general
  const json = JSON.stringify(STATE);
  try{
    localStorage.setItem(STORAGE_KEY, json);
  }catch(e){
    console.error('Error al guardar localmente', e);
  }
  if(FIREBASE_ENABLED && firestoreDocRef){
    try{
      await firestoreDocRef.set({ json: json, actualizado: new Date().toISOString() });
    }catch(e){
      console.error('Error al guardar en la base de datos compartida', e);
      showToast('No se pudo guardar en la base de datos compartida — el cambio quedó solo en este navegador.');
    }
  }
}

function nextTrackingNumber(){
  const year = new Date().getFullYear();
  const countThisYear = DOCS.filter(d => d.tracking.includes('-' + year + '-')).length + 1;
  return 'DES-' + year + '-' + String(countThisYear).padStart(4,'0');
}

/* ============ ALERTS ============ */
function computeAlerts(){
  const alerts = [];
  const today = new Date();
  const totalDiasTrimestre = 92;

  getAllUnits().forEach(u => {
    const ejecutado = presupuestoEjecutado(u);
    const comprometido = presupuestoComprometido(u);
    const pct = u.presupuestoAsignado ? (ejecutado + comprometido) / u.presupuestoAsignado : 0;
    const nombre = u.isSub ? (u.nombre + ' (' + u.parentNombre + ')') : u.nombre;

    if(pct >= 0.95){
      alerts.push({severidad:'alta', texto: nombre + ': presupuesto comprometido/ejecutado al ' + (pct*100).toFixed(0) + '% — próximo a agotarse.'});
    } else if(pct >= 0.85){
      alerts.push({severidad:'media', texto: nombre + ': presupuesto comprometido/ejecutado al ' + (pct*100).toFixed(0) + '% — vigilar disponibilidad.'});
    }

    if(u.metaTrimestre){
      const m = u.metaTrimestre;
      const cierre = new Date(m.fechaCierre + 'T00:00:00');
      const diasRestantes = Math.ceil((cierre - today) / (1000*60*60*24));
      const diasTranscurridos = Math.min(totalDiasTrimestre, Math.max(0, totalDiasTrimestre - diasRestantes));
      const avanceEsperado = diasTranscurridos / totalDiasTrimestre;
      const avanceReal = m.cantidadMeta ? (m.cantidadEjecutada / m.cantidadMeta) : 0;

      if(diasRestantes >= 0 && avanceReal < (avanceEsperado - 0.15)){
        alerts.push({severidad:'media', texto: nombre + ': avance de meta ' + m.trimestre + ' en ' + (avanceReal*100).toFixed(0) + '%, por debajo de lo esperado (~' + (avanceEsperado*100).toFixed(0) + '%).'});
      }
      if(diasRestantes >= 0 && diasRestantes <= 15){
        alerts.push({severidad:'baja', texto: nombre + ': cierre del trimestre ' + m.trimestre + ' en ' + diasRestantes + ' día(s).'});
      }
    }
  });

  const overdueDocs = DOCS.filter(d => d.estado === 'en_despacho' && isOverdue(d));
  if(overdueDocs.length){
    alerts.push({severidad:'alta', texto: overdueDocs.length + ' documento(s) vencido(s) pendiente(s) de firma en la Bandeja del Gobernador.'});
  }

  PARTIDAS.filter(p => p.estado === 'pendiente').forEach(p => {
    const dep = DEPENDENCIAS.find(d => d.id === p.dependenciaId);
    alerts.push({severidad:'media', texto:'Solicitud de partida extraordinaria pendiente: ' + (dep ? dep.nombre : '—') + ' — ' + fmtMoney(p.montoSolicitado) + '.'});
  });

  PETICIONES.filter(p => p.estado === 'recibida' || p.estado === 'en_atencion').forEach(p => {
    const dias = Math.floor((today - parseFecha(p.fecha)) / (1000*60*60*24));
    if(dias >= 15){
      alerts.push({severidad:'alta', texto:'Petición ciudadana sin respuesta hace ' + dias + ' días: ' + p.tracking + ' — ' + nombreCompletoPeticion(p) + '.'});
    }
  });

  const sevOrder = {alta:0, media:1, baja:2};
  alerts.sort((a,b) => sevOrder[a.severidad] - sevOrder[b.severidad]);
  return alerts;
}

/* ============ RENDER: RESUMEN ============ */
const STAT_ICONS = {
  presupuesto: '<line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/>',
  bandeja: '<polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/>',
  vencidos: '<path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>',
  ayudas: '<path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/>',
  dependencias: '<line x1="3" y1="22" x2="21" y2="22"/><line x1="6" y1="18" x2="6" y2="11"/><line x1="10" y1="18" x2="10" y2="11"/><line x1="14" y1="18" x2="14" y2="11"/><line x1="18" y1="18" x2="18" y2="11"/><polygon points="12 2 21 9 3 9"/>',
  ciudadano: '<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>'
};
function statIcon(nombre){
  return '<span class="stat-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' + STAT_ICONS[nombre] + '</svg></span>';
}

function renderResumen(){
  const alerts = computeAlerts();
  const docsVencidosAlerta = alerts.filter(a => a.severidad === 'alta').length;
  document.getElementById('count-resumen').textContent = docsVencidosAlerta;

  const units = getAllUnits();
  const totalAsignado = units.reduce((s,u) => s + u.presupuestoAsignado, 0);
  const totalEjecutado = units.reduce((s,u) => s + presupuestoEjecutado(u), 0);
  const pctGlobal = totalAsignado ? (totalEjecutado / totalAsignado * 100) : 0;
  const barClassGlobal = pctGlobal >= 95 ? 'danger' : pctGlobal >= 85 ? 'warn' : 'ok';
  const pendientesBandeja = DOCS.filter(d => d.estado === 'en_despacho').length;
  const docsVencidos = DOCS.filter(d => d.estado === 'en_despacho' && isOverdue(d));
  const ayudasEjecutadas = AYUDAS.filter(a => a.estado === 'ejecutada');
  const montoAyudasEjecutadas = ayudasEjecutadas.reduce((s,a) => s + a.monto, 0);

  document.getElementById('stat-presupuesto').innerHTML =
    '<div class="stat-card-head">' + statIcon('presupuesto') + '<div class="label">Presupuesto ejecutado / asignado</div></div>' +
    '<div class="value">' + fmtMoney(totalEjecutado) + ' <span style="font-size:13px;color:var(--slate);">/ ' + fmtMoney(totalAsignado) + '</span></div>' +
    '<div class="progress-track"><div class="progress-fill ' + barClassGlobal + '" style="width:' + Math.min(100,pctGlobal) + '%"></div></div>' +
    '<div class="sub">' + pctGlobal.toFixed(1) + '% de ejecución global</div>';

  document.getElementById('stat-bandeja').innerHTML =
    '<div class="stat-card-head">' + statIcon('bandeja') + '<div class="label">Pendientes de firma</div></div>' +
    '<div class="value">' + pendientesBandeja + '</div>' +
    '<div class="sub">En la Bandeja del Gobernador</div>';

  document.getElementById('stat-vencidos').innerHTML =
    '<div class="stat-card-head">' + statIcon('vencidos') + '<div class="label">Documentos vencidos</div></div>' +
    '<div class="value">' + docsVencidos.length + '</div>' +
    '<div class="sub">' + (docsVencidos.length ? 'Pendientes de firma, fuera de plazo' : 'Ninguno fuera de plazo') + '</div>';

  document.getElementById('stat-ayudas').innerHTML =
    '<div class="stat-card-head">' + statIcon('ayudas') + '<div class="label">Ayudas sociales ejecutadas</div></div>' +
    '<div class="value">' + ayudasEjecutadas.length + '</div>' +
    '<div class="sub">' + fmtMoney(montoAyudasEjecutadas) + ' entregados</div>';

  document.getElementById('stat-dependencias').innerHTML =
    '<div class="stat-card-head">' + statIcon('dependencias') + '<div class="label">Dependencias activas</div></div>' +
    '<div class="value">' + DEPENDENCIAS.length + '</div>' +
    '<div class="sub">' + units.length + ' unidades presupuestarias</div>';

  resumenTasa();
  const peticionesPendientes = PETICIONES.filter(p => p.estado === 'recibida' || p.estado === 'en_atencion').length;
  document.getElementById('stat-ciudadano').innerHTML =
    '<div class="stat-card-head">' + statIcon('ciudadano') + '<div class="label">Peticiones ciudadanas pendientes</div></div>' +
    '<div class="value">' + peticionesPendientes + '</div>' +
    '<div class="sub">' + PETICIONES.length + ' registradas en total</div>';
}
STAT_ICONS.tasa = '<line x1="12" y1="1" x2="12" y2="23"/><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/>';

// Cada tarjeta del Resumen lleva a donde está la novedad
function resumenIr(k){
  const hoy = ymd(new Date());
  if(k === 'presupuesto'){ esTab = 'dinero'; esDineroVista = 'presupuesto'; esAnimar = true; irAVista('estadisticas'); }
  else if(k === 'tasa'){ esTab = 'dinero'; esDineroVista = 'perdida'; esAnimar = true; irAVista('estadisticas'); }
  else if(k === 'bandeja' || k === 'vencidos'){
    let docs = DOCS.filter(d => d.estado === 'en_despacho');
    if(k === 'vencidos') docs = docs.filter(isOverdue);
    docs.sort((a, b) => diaEnBandeja(a) < diaEnBandeja(b) ? -1 : 1);
    irAVista('bandeja');
    irADiaBandeja(docs.length ? diaEnBandeja(docs[0]) : hoy);
  }
  else if(k === 'ayudas'){ irAVista('ciudadano'); ccIr('ayudas'); }
  else if(k === 'ciudadano'){ irAVista('ciudadano'); ccIr('peticiones'); }
  else if(k === 'dependencias'){ irAVista('organigrama'); mostrarOrgTab('lista'); }
  window.scrollTo(0, 0);
}
document.addEventListener('click', (e) => {
  const t = e.target.closest('.stat-card[data-ir]');
  if(t) resumenIr(t.dataset.ir);
});
document.addEventListener('keydown', (e) => {
  if(e.key !== 'Enter' && e.key !== ' ') return;
  const t = e.target.closest && e.target.closest('.stat-card[data-ir]');
  if(t){ e.preventDefault(); resumenIr(t.dataset.ir); }
});

/* ============ RENDER: DEPENDENCIAS ============ */
function toggleDepDetail(id){
  if(expandedDeps.has(id)) expandedDeps.delete(id); else expandedDeps.add(id);
  renderDependencias();
}

function renderSubprograma(sp){
  const ejecutado = presupuestoEjecutado(sp);
  const comprometido = presupuestoComprometido(sp);
  const pct = sp.presupuestoAsignado ? ((ejecutado + comprometido) / sp.presupuestoAsignado * 100) : 0;
  const barClass = pct >= 95 ? 'danger' : pct >= 85 ? 'warn' : 'ok';
  const m = sp.metaTrimestre;
  const pctMeta = (m && m.cantidadMeta) ? (m.cantidadEjecutada / m.cantidadMeta * 100) : 0;
  const metaBarClass = pctMeta >= 90 ? 'ok' : pctMeta >= 50 ? 'warn' : 'danger';

  let html = '<div class="subprograma">';
  html += '<h4>' + escapeHtml(sp.nombre) + ' — ' + escapeHtml(sp.responsable) + '</h4>';
  html += '<div class="dep-desc" style="margin-bottom:8px;">' + escapeHtml(sp.descripcion) + '</div>';
  html += '<div class="progress-label"><span>Presupuesto asignado</span><span>' + fmtMoney(sp.presupuestoAsignado) + '</span></div>';
  html += '<div class="progress-track"><div class="progress-fill ' + barClass + '" style="width:' + Math.min(100,pct) + '%"></div></div>';
  html += '<div class="progress-label"><span>Disponible: ' + fmtMoney(sp.presupuestoAsignado - ejecutado - comprometido) + '</span><span>' + pct.toFixed(0) + '% usado</span></div>';
  if(m){
    html += '<div class="progress-label" style="margin-top:10px;"><span>Meta de este trimestre: ' + escapeHtml(m.descripcion) + '</span><span>' + m.cantidadEjecutada + ' de ' + m.cantidadMeta + '</span></div>';
    html += '<div class="progress-track"><div class="progress-fill ' + metaBarClass + '" style="width:' + Math.min(100,pctMeta) + '%"></div></div>';
    html += '<div class="avance-row"><label for="meta-input-' + sp.id + '" style="font-size:11.5px;color:var(--slate);">Actualizar cuánto se ha cumplido:</label><input type="number" id="meta-input-' + sp.id + '" value="' + m.cantidadEjecutada + '" min="0"><button class="btn small" onclick="actualizarAvance(\'' + sp.id + '\')">Guardar avance</button></div>';
  }
  html += '<div class="contacto-edit">';
  html += '<strong style="font-size:12px;">Contacto del responsable</strong>';
  html += '<div class="contacto-row">';
  html += '<input type="text" id="dep-telegram-' + sp.id + '" placeholder="@usuario Telegram" value="' + escapeHtml(sp.telegramUsername || '') + '">';
  html += '<button class="btn small" onclick="guardarContactoDependencia(\'' + sp.id + '\')">Guardar</button>';
  html += '</div></div>';
  html += '</div>';
  return html;
}

function renderDepCard(dep){
  const ejecutado = presupuestoEjecutado(dep);
  const comprometido = presupuestoComprometido(dep);
  const disponible = presupuestoDisponible(dep);
  const pctTotal = dep.presupuestoAsignado ? ((ejecutado + comprometido) / dep.presupuestoAsignado * 100) : 0;
  const barClass = pctTotal >= 95 ? 'danger' : pctTotal >= 85 ? 'warn' : 'ok';

  const m = dep.metaTrimestre;
  const pctMeta = (m && m.cantidadMeta) ? (m.cantidadEjecutada / m.cantidadMeta * 100) : 0;
  const metaBarClass = pctMeta >= 90 ? 'ok' : pctMeta >= 50 ? 'warn' : 'danger';

  const expanded = expandedDeps.has(dep.id);
  const pendingPartida = PARTIDAS.find(p => p.dependenciaId === dep.id && p.estado === 'pendiente');

  let html = '<div class="dep-card">';
  html += '<h3>' + escapeHtml(dep.nombre) + '</h3>';
  html += '<div class="dep-resp">' + escapeHtml(dep.responsable);
  if(dep.estadoDesignacion !== 'titular'){
    const label = dep.estadoDesignacion === 'encargada' ? 'Encargada' : 'Vacante';
    html += '<span class="badge designacion-' + dep.estadoDesignacion + '">' + label + '</span>';
  }
  html += '</div>';
  html += '<div class="dep-desc">' + escapeHtml(dep.descripcion) + '</div>';

  html += '<div class="progress-row">';
  html += '<div class="progress-label"><span>Presupuesto asignado</span><span>' + fmtMoney(dep.presupuestoAsignado) + '</span></div>';
  html += '<div class="progress-track"><div class="progress-fill ' + barClass + '" style="width:' + Math.min(100,pctTotal) + '%"></div></div>';
  html += '<div class="progress-label"><span>Disponible: ' + fmtMoney(disponible) + '</span><span>' + pctTotal.toFixed(0) + '% usado</span></div>';
  html += '<div class="progress-detail">Gastado: ' + fmtMoney(ejecutado) + ' · Reservado (comprometido, aún no gastado): ' + fmtMoney(comprometido) + '</div>';
  html += '</div>';

  if(m){
    html += '<div class="progress-row">';
    html += '<div class="progress-label"><span>Meta de este trimestre (' + escapeHtml(m.trimestre) + ')</span><span>' + m.cantidadEjecutada + ' de ' + m.cantidadMeta + '</span></div>';
    html += '<div class="progress-track"><div class="progress-fill ' + metaBarClass + '" style="width:' + Math.min(100,pctMeta) + '%"></div></div>';
    html += '<div class="progress-label"><span>' + escapeHtml(m.descripcion) + '</span><span>Vence: ' + fmtDate(m.fechaCierre) + '</span></div>';
    html += '<div class="avance-row"><label for="meta-input-' + dep.id + '" style="font-size:11.5px;color:var(--slate);">Actualizar cuánto se ha cumplido:</label><input type="number" id="meta-input-' + dep.id + '" value="' + m.cantidadEjecutada + '" min="0"><button class="btn small" onclick="actualizarAvance(\'' + dep.id + '\')">Guardar avance</button></div>';
    html += '</div>';
  }

  if(pendingPartida){
    html += '<div class="partida-alert">Solicitud de partida extraordinaria pendiente: ' + fmtMoney(pendingPartida.montoSolicitado) + ' — ' + escapeHtml(pendingPartida.motivo);
    html += '<div class="actions"><button class="btn primary small" onclick="decidirPartida(' + pendingPartida.id + ', \'aprobada\')">Autorizar</button>';
    html += '<button class="btn reject small" onclick="decidirPartida(' + pendingPartida.id + ', \'rechazada\')">Rechazar</button></div></div>';
  }

  html += '<button class="dep-toggle" onclick="toggleDepDetail(\'' + dep.id + '\')">' + (expanded ? 'Ocultar detalle ▲' : 'Ver detalle ▼') + '</button>';

  if(expanded){
    (dep.subprogramas || []).forEach(sp => { html += renderSubprograma(sp); });

    html += '<div class="contrataciones-list"><strong style="font-size:12px;">Contrataciones</strong>';
    const contrataciones = dep.contrataciones || [];
    if(contrataciones.length === 0){
      html += '<div style="font-size:12px;color:var(--slate);margin-top:6px;">Sin contrataciones registradas.</div>';
    } else {
      contrataciones.forEach(c => {
        html += '<div class="contrat-item"><span>' + escapeHtml(c.descripcion) + ' — ' + escapeHtml(c.proveedor) + ' (' + fmtMoney(c.monto) + ')</span>';
        html += '<select onchange="cambiarEstadoContratacion(\'' + dep.id + '\', ' + c.id + ', this.value)">';
        ['en_proceso','aprobada','ejecutada'].forEach(e => {
          html += '<option value="' + e + '"' + (e === c.estado ? ' selected' : '') + '>' + CONTRAT_ESTADO_LABELS[e] + '</option>';
        });
        html += '</select></div>';
      });
    }
    html += '<div style="margin-top:10px;display:flex;gap:8px;flex-wrap:wrap;">';
    html += '<button class="btn small" onclick="registrarContratacion(\'' + dep.id + '\')">+ Registrar contratación</button>';
    if(!pendingPartida){
      html += '<button class="btn small derive" onclick="solicitarPartida(\'' + dep.id + '\')">Solicitar partida extraordinaria</button>';
    }
    html += '</div>';

    html += '<div class="contacto-edit">';
    html += '<strong style="font-size:12px;">Contacto del responsable</strong>';
    html += '<div style="font-size:11px;color:var(--slate);margin-top:2px;">Aún no tenemos estos datos — regístralos aquí en cuanto los tengas, para que los recordatorios lleguen directo.</div>';
    html += '<div class="contacto-row">';
    html += '<input type="text" id="dep-telegram-' + dep.id + '" placeholder="@usuario Telegram" value="' + escapeHtml(dep.telegramUsername || '') + '">';
    html += '<button class="btn small" onclick="guardarContactoDependencia(\'' + dep.id + '\')">Guardar</button>';
    html += '</div></div>';

    html += '</div>';
  }

  html += '</div>';
  return html;
}

function renderDependencias(){
  const grid = document.getElementById('dep-grid');
  const pendCount = PARTIDAS.filter(p => p.estado === 'pendiente').length;
  const cd = document.getElementById('count-dependencias');
  cd.textContent = pendCount;
  if(pendCount) cd.removeAttribute('data-cero'); else cd.setAttribute('data-cero','');
  grid.innerHTML = DEPENDENCIAS.map(renderDepCard).join('');

  renderDirectorio();
}

/* Directorio: TODAS las unidades del organigrama (más lo registrado a mano) con su responsable */
let dirGrupo = '';
function dirUnidades(){
  const nodos = orgNodosTodos().filter(n => n.id !== 'org-gobernador');
  const ids = new Set(nodos.map(n => n.id));
  const manuales = (ORGANISMOS || []).filter(o => !ids.has(o.id)).map(o => ({id:o.id, nombre:o.nombre, tipo:o.tipo, grupo:'Otros registrados'}));
  return nodos.concat(manuales);
}
function renderDirectorio(){
  const lista = document.getElementById('organismos-list');
  if(!lista) return;
  const q = (document.getElementById('dir-buscar').value || '').trim().toLowerCase();
  const qNum = cedulaNorm(q);
  const todas = dirUnidades();
  const orden = ['Consejos','Órganos directos del Gobernador','Secretaría General de Gobierno','Direcciones','Oficinas'].concat(ORG_GRUPOS_DESCENTRALIZADOS, ['Dependencias del Despacho','Otros registrados']);
  const conteo = {};
  todas.forEach(n => { conteo[n.grupo] = (conteo[n.grupo] || 0) + 1; });
  const grupos = orden.filter(g => conteo[g]).concat(Object.keys(conteo).filter(g => !orden.includes(g)));
  if(dirGrupo && !conteo[dirGrupo]) dirGrupo = '';

  document.getElementById('dir-chips').innerHTML =
    '<button type="button" class="dir-chip' + (dirGrupo ? '' : ' on') + '" data-dir-grupo="">Todas <b>' + todas.length + '</b></button>' +
    grupos.map(g => '<button type="button" class="dir-chip' + (dirGrupo === g ? ' on' : '') + '" data-dir-grupo="' + escapeHtml(g) + '">' + escapeHtml(g.replace('Órganos directos del Gobernador','Órganos directos').replace('Secretaría General de Gobierno','Secretaría General')) + ' <b>' + conteo[g] + '</b></button>').join('');

  let html = '';
  grupos.filter(g => !dirGrupo || g === dirGrupo).forEach(g => {
    const items = todas.filter(n => n.grupo === g).filter(n => {
      if(!q) return true;
      const a = orgAutoridad(n);
      const texto = (n.nombre + ' ' + (n.corto || '') + ' ' + n.tipo + ' ' + a.director.nombre + ' ' + a.asistente.nombre).toLowerCase();
      return texto.includes(q) || (qNum.length >= 3 && (cedulaNorm(a.director.cedula).includes(qNum) || cedulaNorm(a.asistente.cedula).includes(qNum)));
    });
    if(!items.length) return;
    html += '<div class="org-group-title">' + escapeHtml(g) + ' <span>' + items.length + '</span></div><div class="dir-grid">' +
      items.map(n => {
        const a = orgAutoridad(n);
        const d = a.director;
        return '<div class="dir-item"><div class="dir-nombre">' + escapeHtml(n.nombre) + '</div>' +
          '<div class="dir-tipo">' + escapeHtml(n.tipo) + ((usuariosPorUnidad && usuariosPorUnidad[n.dep || n.id]) ? ' <span class="dir-acceso">Con acceso</span>' : '') + '</div>' +
          '<div class="dir-resp' + (d.nombre ? '' : ' vacio') + '">' + (d.nombre ? '<b>' + escapeHtml(d.cargo) + ':</b> ' + escapeHtml(d.nombre) + (d.cedula ? ' · C.I. ' + escapeHtml(d.cedula) : '') : 'Sin ' + escapeHtml(d.cargo.toLowerCase()) + ' registrado') + '</div>' +
          (d.telefono ? '<div class="dir-resp">📞 ' + escapeHtml(d.telefono) + '</div>' : '') +
          '<div class="dir-acc">' +
            '<button type="button" class="btn small primary" data-dir-ficha="' + escapeHtml(n.id) + '">Ver ficha</button>' +
            (orgPorId(n.id) && n.grupo !== 'Otros registrados' ? '<button type="button" class="btn small" data-dir-org="' + escapeHtml(n.id) + '">En el organigrama</button>' : '') +
            (orgDatosVivos(n).agenda ? '<button type="button" class="btn small" data-dir-agenda="' + escapeHtml(n.dep || n.id) + '">Agenda</button>' : '') +
          '</div></div>';
      }).join('') + '</div>';
  });
  lista.innerHTML = html || '<div class="empty-state" style="padding:24px;">Ninguna unidad coincide con la búsqueda.</div>';
}
document.addEventListener('click', (e) => {
  if(!e.target.closest('#view-organigrama')) return;
  const ch = e.target.closest('[data-dir-grupo]');
  if(ch){ dirGrupo = ch.dataset.dirGrupo; renderDirectorio(); return; }
  const fi = e.target.closest('[data-dir-ficha]');
  if(fi){ orgSeleccion = fi.dataset.dirFicha; renderOrganigramaDetalle(); return; }
  const og = e.target.closest('[data-dir-org]');
  if(og){ mostrarOrgTab('mapa'); orgSeleccion = og.dataset.dirOrg; renderOrganigrama(); return; }
  const ag = e.target.closest('[data-dir-agenda]');
  if(ag){ agendaUnidadSel = ag.dataset.dirAgenda; populateSelects(); renderAgenda(); irAVista('agenda'); }
});
document.getElementById('dir-buscar').addEventListener('input', renderDirectorio);

async function actualizarAvance(unitId){
  const input = document.getElementById('meta-input-' + unitId);
  if(!input) return;
  const nuevoValor = parseInt(input.value, 10);
  if(isNaN(nuevoValor) || nuevoValor < 0){ showToast('Ingresa un número válido'); return; }

  let target = DEPENDENCIAS.find(d => d.id === unitId);
  if(!target){
    for(const d of DEPENDENCIAS){
      const sp = (d.subprogramas || []).find(s => s.id === unitId);
      if(sp){ target = sp; break; }
    }
  }
  if(!target || !target.metaTrimestre) return;

  target.metaTrimestre.cantidadEjecutada = nuevoValor;
  await persist();
  renderAll();
  showToast('Avance actualizado');
}

async function guardarContactoDependencia(unitId){
  let target = DEPENDENCIAS.find(d => d.id === unitId);
  if(!target){
    for(const d of DEPENDENCIAS){
      const sp = (d.subprogramas || []).find(s => s.id === unitId);
      if(sp){ target = sp; break; }
    }
  }
  if(!target) return;

  const tg = document.getElementById('dep-telegram-' + unitId);
  target.telegramUsername = tg ? tg.value.trim() : '';

  await persist();
  populateSelects();
  renderAll();
  showToast('Contacto guardado');
}

async function registrarContratacion(depId){
  const valores = await abrirFormModal('Registrar contratación', [
    {id:'descripcion', label:'Descripción', type:'text'},
    {id:'proveedor', label:'Proveedor', type:'text', placeholder:'Por definir'},
    {id:'monto', label:'Monto (USD)', type:'number', min:0, step:'0.01'}
  ]);
  if(!valores) return;
  const descripcion = valores.descripcion;
  const proveedor = valores.proveedor || 'Por definir';
  const monto = parseFloat(valores.monto);
  if(!descripcion){ showToast('Falta la descripción de la contratación'); return; }
  if(isNaN(monto) || monto <= 0){ showToast('Monto inválido'); return; }

  const dep = DEPENDENCIAS.find(d => d.id === depId);
  if(!dep) return;
  if(!dep.contrataciones) dep.contrataciones = [];
  dep.contrataciones.push({id: Date.now(), descripcion, proveedor, monto, estado:'en_proceso', fecha: ahoraISO()});
  await persist();
  renderAll();
  showToast('Contratación registrada');
}

async function cambiarEstadoContratacion(depId, contId, nuevoEstado){
  const dep = DEPENDENCIAS.find(d => d.id === depId);
  if(!dep) return;
  const c = (dep.contrataciones || []).find(c => c.id === contId);
  if(!c) return;
  c.estado = nuevoEstado;
  await persist();
  renderAll();
  showToast('Contratación actualizada: ' + CONTRAT_ESTADO_LABELS[nuevoEstado]);
}

async function solicitarPartida(depId){
  const valores = await abrirFormModal('Solicitar partida extraordinaria', [
    {id:'motivo', label:'Motivo de la solicitud', type:'textarea'},
    {id:'monto', label:'Monto solicitado (USD)', type:'number', min:0, step:'0.01'}
  ]);
  if(!valores) return;
  const motivo = valores.motivo;
  const monto = parseFloat(valores.monto);
  if(!motivo){ showToast('Falta el motivo de la solicitud'); return; }
  if(isNaN(monto) || monto <= 0){ showToast('Monto inválido'); return; }

  PARTIDAS.push({id: Date.now(), dependenciaId: depId, motivo, montoSolicitado: monto, estado:'pendiente', fechaSolicitud: ahoraISO()});
  await persist();
  renderAll();
  showToast('Solicitud registrada, pendiente de autorización del Gobernador');
}

async function decidirPartida(partidaId, nuevoEstado){
  const p = PARTIDAS.find(p => p.id === partidaId);
  if(!p) return;
  p.estado = nuevoEstado;
  if(nuevoEstado === 'aprobada'){
    const dep = DEPENDENCIAS.find(d => d.id === p.dependenciaId);
    if(dep) dep.presupuestoAsignado += p.montoSolicitado;
  }
  await persist();
  renderAll();
  showToast(nuevoEstado === 'aprobada' ? 'Partida autorizada por el Gobernador' : 'Solicitud rechazada');
}

/* ============ RENDER: ORGANIGRAMA ============ */
let orgSeleccion = null; // ninguna unidad abierta: el organigrama ocupa toda la pantalla
let orgFiltro = '';

// Nodos del organigrama oficial + las dependencias propias del Despacho que ya
// existen en el sistema (con presupuesto) y no figuran en el organigrama.
function orgNodosTodos(){
  const mapeadas = new Set(ORG_NODOS.filter(n => n.dep).map(n => n.dep));
  const extras = [];
  DEPENDENCIAS.forEach(d => {
    if(!mapeadas.has(d.id)){
      extras.push({id:d.id, dep:d.id, nombre:d.nombre, tipo:'Dependencia del Despacho', grupo:'Dependencias del Despacho', padre:'org-dir-despacho', desc:d.descripcion, extra:true});
    }
    (d.subprogramas || []).forEach(sp => {
      extras.push({id:sp.id, dep:sp.id, nombre:sp.nombre, tipo:'Subprograma', grupo:'Dependencias del Despacho', padre:d.id, desc:sp.descripcion, extra:true});
    });
  });
  const idsOrg = new Set(ORG_NODOS.map(n => n.id));
  (ORGANISMOS || []).forEach(o => { if(!idsOrg.has(o.id)) extras.push({id:o.id, nombre:o.nombre, tipo:o.tipo || 'Unidad', grupo:'Otros registrados', padre:null, desc:''}); });
  return ORG_NODOS.concat(extras);
}
function orgPorId(id){ return orgNodosTodos().find(n => n.id === id) || null; }
function orgHijos(id){ return orgNodosTodos().filter(n => n.padre === id); }
function orgCamino(id){
  const todos = orgNodosTodos();
  const camino = [];
  let n = todos.find(x => x.id === id);
  while(n){
    camino.unshift(n);
    n = n.padre ? todos.find(x => x.id === n.padre) : null;
  }
  return camino;
}
function orgDatosVivos(n){
  if(n.dep){
    const u = getAllUnits().find(u => u.id === n.dep);
    return {responsable: u ? u.responsable : '—', telegram: u ? (u.telegramUsername || '') : '', editable:false, agenda:true};
  }
  const o = (ORGANISMOS || []).find(o => o.id === n.id);
  return {responsable: o ? o.responsable : '—', telegram: o ? (o.telegramUsername || '') : '', editable: !!o, agenda: !!o};
}
function orgCoincide(n){
  if(!orgFiltro) return true;
  return (n.nombre + ' ' + (n.corto || '') + ' ' + n.tipo).toLowerCase().includes(orgFiltro);
}
function orgNodoHtml(n, clases){
  const cls = ['org-node'];
  if(n.punteado) cls.push('dotted');
  if(n.extra) cls.push('extra');
  if(clases) cls.push(clases);
  if(orgSeleccion === n.id) cls.push('sel');
  if(orgFiltro) cls.push(orgCoincide(n) ? 'hit' : 'dim');
  return '<button type="button" class="' + cls.join(' ') + '" data-org="' + escapeHtml(n.id) + '" title="' + escapeHtml(n.nombre).replace(/"/g,'&quot;') + '" style="border-top:3px solid ' + colorUnidad(n.id) + '">' +
    '<span class="org-node-tipo">' + escapeHtml(n.tipo) + '</span>' +
    '<span class="org-node-nombre">' + escapeHtml(n.corto || n.nombre) + '</span></button>';
}

function renderOrganigrama(){
  const tree = document.getElementById('org-tree');
  if(!tree) return;
  const todos = orgNodosTodos();
  const g = (id) => todos.find(n => n.id === id);
  const porGrupo = (grupo) => todos.filter(n => n.grupo === grupo && !n.extra);

  // Indicadores
  const nDirecciones = todos.filter(n => n.grupo === 'Direcciones' && n.tipo === 'Dirección').length;
  const nDescentr = todos.filter(n => ORG_GRUPOS_DESCENTRALIZADOS.includes(n.grupo)).length;
  const nTotal = ORG_NODOS.length - 1;
  document.getElementById('org-stats').innerHTML =
    '<div class="org-stat"><strong>' + nTotal + '</strong><span>unidades</span></div>' +
    '<div class="org-stat"><strong>' + nDirecciones + '</strong><span>direcciones</span></div>' +
    '<div class="org-stat"><strong>' + nDescentr + '</strong><span>entes descentralizados</span></div>';

  const banda = (titulo, sub, contenido) =>
    '<div class="org-band"><div class="org-band-label">' + titulo + (sub ? '<small>' + sub + '</small>' : '') + '</div>' + contenido + '</div>';

  let h = '';
  // Cúspide: el Gobernador con sus dos consejos a los lados (relación de coordinación, línea punteada)
  h += '<div class="org-top">' + orgNodoHtml(g('org-consejo-planificacion')) + '<span class="org-dash" title="Relación de coordinación"></span>' +
    orgNodoHtml(g('org-gobernador'), 'big gob') + '<span class="org-dash" title="Relación de coordinación"></span>' + orgNodoHtml(g('org-consejo-gobierno')) + '</div>';
  h += '<div class="org-vline"></div>';

  h += banda('Órganos directos', 'del Gobernador', '<div class="org-row">' + porGrupo('Órganos directos del Gobernador').map(n => orgNodoHtml(n)).join('') + '</div>');

  h += banda('Secretaría General', 'y su apoyo', '<div class="org-row">' + orgNodoHtml(g('org-sgg'), 'big sgg') +
    '<span class="org-sep">Consultoría</span>' + orgNodoHtml(g('consultoria-juridica')) +
    '<span class="org-sep">Oficinas</span>' + porGrupo('Oficinas').map(n => orgNodoHtml(n)).join('') + '</div>');

  const dirs = todos.filter(n => n.tipo === 'Dirección' && n.grupo === 'Direcciones');
  h += banda('Direcciones', 'de la Secretaría General', '<div class="org-dirgrid">' + dirs.map(d => {
    const hijos = orgHijos(d.id);
    return '<div class="org-dircard' + (hijos.length ? ' con-hijos' : '') + '">' + orgNodoHtml(d, 'dir') +
      (hijos.length ? '<div class="org-hijos"><span class="org-hijos-label">A su cargo</span>' + hijos.map(c => {
        const nietos = orgHijos(c.id);
        return orgNodoHtml(c, 'sub') + nietos.map(x => orgNodoHtml(x, 'sub nieto')).join('');
      }).join('') + '</div>' : '') + '</div>';
  }).join('') + '</div>');

  // Entes descentralizados: cada bloque ocupa ancho según cuántas unidades tiene
  const colsDe = {'Institutos':3, 'Fundaciones':2};
  h += banda('Entes descentralizados', 'adscritos al Gobernador', '<div class="org-decent">' + ORG_GRUPOS_DESCENTRALIZADOS.map(grupo => {
    const items = porGrupo(grupo);
    const cols = colsDe[grupo] || 1;
    return '<div class="org-panel" style="flex:' + (cols === 3 ? 4.2 : cols === 2 ? 2.4 : 1.35) + ' 1 0"><div class="org-panel-title">' + escapeHtml(grupo) + ' <span>' + items.length + '</span></div>' +
      '<div class="org-panel-items" style="--cols:' + cols + '">' + items.map(n => orgNodoHtml(n, 'mini')).join('') + '</div></div>';
  }).join('') + '</div>');

  tree.innerHTML = h;
  renderOrganigramaDetalle();
  ajustarOrganigrama();

  document.getElementById('org-legal').innerHTML = ORG_BASE_LEGAL.map(t => '<li>' + escapeHtml(t) + '</li>').join('');
}

/* ============ FICHA DE UNIDAD: director/presidente y asistente ============ */
function aAttr(s){ return escapeHtml(s == null ? '' : String(s)).replace(/"/g, '&quot;'); }
function cedulaNorm(s){ return String(s || '').replace(/\D/g, ''); }

function cargoPorTipo(n){
  if(n.id === 'org-gobernador') return 'Gobernador';
  const t = (n.tipo || '').toLowerCase();
  if(/instituto|fundaci|corporaci|empresa|consejo/.test(t)) return 'Presidente(a)';
  if(/direcci/.test(t)) return 'Director(a)';
  if(/secretar/.test(t)) return 'Secretario(a)';
  if(/procurad/.test(t)) return 'Procurador(a)';
  if(/oficina|consultor|inspector|auditor|servicio/.test(t)) return 'Jefe(a)';
  return 'Responsable';
}

const CARGOS_SUGERIDOS = ['Director(a)','Presidente(a)','Subdirector(a)','Gerente General','Secretario(a)','Coordinador(a)','Jefe(a)','Jefe(a) de Departamento','Administrador(a)','Asesor(a)','Comisionado(a)','Tesorero(a)'];
const CARGOS_ASISTENTE = ['Asistente','Asistente administrativo(a)','Secretaria','Jefe(a) de Despacho','Asesor(a)','Coordinador(a) de apoyo'];

// Datos de la máxima autoridad, de su asistente y de otros cargos. Si aún no se registró la ficha, se parte del "responsable" que ya había.
function orgAutoridad(n){
  const guardado = (STATE.autoridades || {})[n.id] || {};
  const v = orgDatosVivos(n);
  const director = Object.assign({cargo:cargoPorTipo(n), nombre:'', cedula:'', telefono:'', correo:'', direccion:'', telegram:v.telegram || ''}, guardado.director || {});
  if(!director.nombre && v.responsable && v.responsable !== 'Por definir' && v.responsable !== '—') director.nombre = v.responsable;
  if(!director.cargo) director.cargo = cargoPorTipo(n);
  const asistente = Object.assign({cargo:'Asistente', nombre:'', cedula:'', telefono:'', correo:'', direccion:''}, guardado.asistente || {});
  if(!asistente.cargo) asistente.cargo = 'Asistente';
  const otros = Array.isArray(guardado.otros) ? guardado.otros : [];
  return {director, asistente, otros};
}

// rol: 'director' | 'asistente' | 'otro' (idx = posición del otro cargo, o -1 para agregar uno nuevo)
async function editarAutoridad(id, rol, idx){
  const n = orgPorId(id);
  if(!n) return;
  const todo = orgAutoridad(n);
  const nuevo = rol === 'otro' && (idx === undefined || idx < 0);
  const act = rol === 'otro' ? (nuevo ? {cargo:'', nombre:'', cedula:'', telefono:'', correo:'', direccion:''} : todo.otros[idx]) : todo[rol];
  if(!act) return;
  const sugerencias = rol === 'asistente' ? CARGOS_ASISTENTE : CARGOS_SUGERIDOS;
  const campos = [
    {id:'cargo', label:'Cargo (elige uno o escribe el que sea)', type:'text', placeholder:'Ej. Coordinador de obras', value:aAttr(act.cargo), opciones:sugerencias},
    {id:'nombre', label:'Nombre y apellido', type:'text', value:aAttr(act.nombre)},
    {id:'cedula', label:'Cédula de identidad', type:'text', placeholder:'V-12345678', value:aAttr(act.cedula)},
    {id:'telefono', label:'Teléfono', type:'text', placeholder:'0414-1234567', value:aAttr(act.telefono)},
    {id:'correo', label:'Correo electrónico', type:'email', value:aAttr(act.correo)},
    {id:'direccion', label:'Dirección de habitación', type:'text', value:aAttr(act.direccion)}
  ];
  if(rol === 'director') campos.push({id:'telegram', label:'Telegram (opcional)', type:'text', placeholder:'@usuario', value:aAttr(act.telegram)});
  const v = await abrirFormModal((nuevo ? 'Agregar otro cargo' : (act.cargo || 'Cargo')) + ' — ' + (n.corto || n.nombre), campos);
  if(!v) return;

  const hayAlgo = v.nombre || v.cedula || v.telefono || v.correo || v.direccion;
  if(hayAlgo && !v.nombre){ showToast('Falta el nombre y apellido'); return; }
  if(rol === 'otro' && hayAlgo && !v.cargo){ showToast('Escribe el cargo de esta persona'); return; }
  if(v.cedula){
    const d = cedulaNorm(v.cedula);
    if(d.length < 5 || d.length > 9){ showToast('La cédula debe tener entre 5 y 9 números'); return; }
    // La misma cédula no puede pertenecer a dos personas distintas
    const todos = STATE.autoridades || {};
    for(const k of Object.keys(todos)){
      const lista = [['director', todos[k] && todos[k].director], ['asistente', todos[k] && todos[k].asistente]].concat(((todos[k] && todos[k].otros) || []).map((o, i) => ['otro' + i, o]));
      for(const par of lista){
        const o = par[1];
        const esMismo = k === id && (par[0] === rol || (rol === 'otro' && par[0] === 'otro' + idx));
        if(!o || esMismo || cedulaNorm(o.cedula) !== d) continue;
        if((o.nombre || '').trim().toLowerCase() !== v.nombre.trim().toLowerCase()){
          showToast('Esa cédula ya está registrada a nombre de ' + o.nombre);
          return;
        }
      }
    }
  }
  if(v.correo && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v.correo)){ showToast('El correo no parece válido'); return; }

  if(!STATE.autoridades) STATE.autoridades = {};
  const entrada = STATE.autoridades[id] || (STATE.autoridades[id] = {});
  const persona = {cargo:v.cargo || (rol === 'director' ? cargoPorTipo(n) : 'Asistente'), nombre:v.nombre, cedula:v.cedula, telefono:v.telefono, correo:v.correo, direccion:v.direccion, telegram:(v.telegram || '')};
  if(rol === 'otro'){
    if(!Array.isArray(entrada.otros)) entrada.otros = [];
    if(!hayAlgo){ if(!nuevo) entrada.otros.splice(idx, 1); }
    else if(nuevo) entrada.otros.push(persona);
    else entrada.otros[idx] = persona;
  } else if(!hayAlgo) delete entrada[rol];
  else entrada[rol] = persona;

  // El "responsable" que usan otras pantallas sigue el nombre del director
  if(rol === 'director'){
    const nombre = v.nombre || 'Por definir';
    let reg = null;
    if(n.dep){
      reg = DEPENDENCIAS.find(d => d.id === n.dep);
      if(!reg) DEPENDENCIAS.forEach(d => (d.subprogramas || []).forEach(sp => { if(sp.id === n.dep) reg = sp; }));
    } else {
      reg = (ORGANISMOS || []).find(o => o.id === n.id);
    }
    if(reg){ reg.responsable = nombre; reg.telegramUsername = v.telegram || ''; }
  }
  await persist();
  populateSelects();
  renderAll();
  showToast('Datos guardados');
}

async function quitarOtroCargo(id, idx){
  const e = (STATE.autoridades || {})[id];
  if(!e || !Array.isArray(e.otros) || !e.otros[idx]) return;
  if(!confirm('¿Quitar a ' + e.otros[idx].nombre + ' (' + e.otros[idx].cargo + ') de esta unidad?')) return;
  e.otros.splice(idx, 1);
  await persist();
  renderAll();
  showToast('Cargo quitado');
}

function textoContactoUnidad(n){
  const a = orgAutoridad(n);
  const bloque = (p, etiqueta) => p.nombre ? (etiqueta + ': ' + p.nombre + '\n  Cédula: ' + (p.cedula || '—') + '\n  Teléfono: ' + (p.telefono || '—') + '\n  Correo: ' + (p.correo || '—') + '\n  Dirección: ' + (p.direccion || '—')) : (etiqueta + ': sin registrar');
  return n.nombre + '\n' + bloque(a.director, a.director.cargo) + '\n' + bloque(a.asistente, a.asistente.cargo || 'Asistente') + a.otros.map(o => '\n' + bloque(o, o.cargo)).join('');
}

function personaHtml(p, rol, id, idx){
  const tel = (p.telefono || '').replace(/[^\d+]/g, '');
  const etiqueta = rol === 'asistente' ? (p.cargo || 'Asistente') : p.cargo;
  let h = '<div class="persona' + (p.nombre ? '' : ' vacia') + (rol === 'otro' ? ' otro' : '') + '"><div class="persona-cargo">' + escapeHtml(etiqueta || 'Cargo') + '</div>';
  if(p.nombre){
    h += '<div class="persona-nombre">' + escapeHtml(p.nombre) + '</div><dl class="persona-datos">' +
      '<div><dt>Cédula</dt><dd>' + escapeHtml(p.cedula || '—') + '</dd></div>' +
      '<div><dt>Teléfono</dt><dd>' + (p.telefono ? '<a href="tel:' + aAttr(tel) + '">' + escapeHtml(p.telefono) + '</a>' : '—') + '</dd></div>' +
      '<div><dt>Correo</dt><dd>' + (p.correo ? '<a href="mailto:' + aAttr(p.correo) + '">' + escapeHtml(p.correo) + '</a>' : '—') + '</dd></div>' +
      '<div><dt>Dirección</dt><dd>' + escapeHtml(p.direccion || '—') + '</dd></div>' +
      (rol === 'director' ? '<div><dt>Telegram</dt><dd>' + escapeHtml(p.telegram || '—') + '</dd></div>' : '') +
      '</dl>';
  } else {
    h += '<p class="persona-vacio">Todavía no está registrado.</p>';
  }
  h += '<div class="persona-acc"><button type="button" class="btn small' + (p.nombre ? '' : ' primary') + '" data-aut-editar="' + rol + '"' + (idx !== undefined ? ' data-aut-idx="' + idx + '"' : '') + '>' + (p.nombre ? 'Editar datos y cargo' : '+ Registrar datos') + '</button>' +
    (rol === 'otro' ? '<button type="button" class="btn small reject" data-aut-quitar="' + idx + '">Quitar</button>' : '') + '</div></div>';
  return h;
}

// La ficha cabe en una pantalla: pestañas "Autoridades" y "Registro y acceso", con el pie siempre a la vista
let fichaTab = 'personas';
let fichaTabId = null;
function renderOrganigramaDetalle(){
  const box = document.getElementById('org-detalle');
  const n = orgSeleccion ? orgPorId(orgSeleccion) : null;
  if(!n){
    box.hidden = true;
    box.innerHTML = '';
    if(!document.querySelector('.sheet-overlay:not([hidden])')) document.body.classList.remove('sheet-open');
    return;
  }
  const yaAbierta = !box.hidden;
  box.hidden = false;
  document.body.classList.add('sheet-open');
  if(fichaTabId !== orgSeleccion){ fichaTab = 'personas'; fichaTabId = orgSeleccion; }

  const camino = orgCamino(n.id);
  const hijos = orgHijos(n.id);
  const vivos = orgDatosVivos(n);
  const idActividad = n.dep || n.id;
  const actAgenda = AGENDAS.filter(a => a.unidadId === idActividad);
  const pendientes = actAgenda.filter(a => a.estado !== 'realizada').length;
  const nPeticiones = PETICIONES.filter(p => p.organismoId === idActividad).length;
  const nDocs = DOCS.filter(d => d.dependenciaId === idActividad).length;
  const aut = orgAutoridad(n);
  const esGob = n.id === 'org-gobernador';
  const dosPestanas = !esGob;
  if(!dosPestanas) fichaTab = 'personas';

  let h = '<div class="sheet ancho ficha' + (yaAbierta ? ' quieta' : '') + '" role="dialog" aria-modal="true" aria-label="' + aAttr(n.nombre) + '">' +
    '<div class="sheet-head"><div><span class="org-d-tipo">' + escapeHtml(n.tipo) + (n.punteado ? ' · recuadro punteado' : '') + '</span><h3>' + escapeHtml(n.nombre) + '</h3></div>' +
    '<button type="button" class="btn-icono" data-sheet-cerrar aria-label="Cerrar">×</button></div>';

  if(camino.length > 1 || n.desc){
    h += '<div class="ficha-sub">' +
      (camino.length > 1 ? '<div class="org-camino"><span>Depende de:</span>' + camino.slice(0, -1).map(c => '<button type="button" data-org="' + aAttr(c.id) + '">' + escapeHtml(c.corto || c.nombre) + '</button>').join('<span>›</span>') + '</div>' : '') +
      (n.desc ? '<p class="org-d-desc" title="' + aAttr(n.desc) + '">' + escapeHtml(n.desc) + '</p>' : '') + '</div>';
  }
  if(dosPestanas){
    h += '<div class="ficha-tabs" role="tablist">' +
      '<button type="button" role="tab" class="org-tab' + (fichaTab === 'personas' ? ' on' : '') + '" data-ficha-tab="personas" aria-selected="' + (fichaTab === 'personas') + '">Autoridades</button>' +
      '<button type="button" role="tab" class="org-tab' + (fichaTab === 'registro' ? ' on' : '') + '" data-ficha-tab="registro" aria-selected="' + (fichaTab === 'registro') + '">Registro y acceso</button></div>';
  }

  h += '<div class="ficha-cuerpo">';
  if(fichaTab === 'personas'){
    h += '<div class="ficha-personas">' + personaHtml(aut.director, 'director', n.id) + personaHtml(aut.asistente, 'asistente', n.id) + '</div>';
    h += '<div class="ficha-otros"><div class="ficha-otros-cab"><h4>Otros cargos' + (aut.otros.length ? ' (' + aut.otros.length + ')' : '') + '</h4><button type="button" class="btn small" data-aut-nuevo>+ Agregar otro cargo</button></div>' +
      (aut.otros.length ? '<div class="ficha-personas">' + aut.otros.map((o, i) => personaHtml(o, 'otro', n.id, i)).join('') + '</div>' : '<p class="org-d-small">Subdirector, coordinador, jefe de departamento, secretaria… agrega a quien necesites, con el cargo que sea.</p>') + '</div>';
    if(esGob && hijos.length){
      h += '<div class="org-d-sec"><h4>Dependen directamente de él</h4><p class="org-d-small">Consejos, órganos directos, la Secretaría General de Gobierno y los ' + hijos.filter(x => ORG_GRUPOS_DESCENTRALIZADOS.includes(x.grupo)).length + ' entes descentralizados.</p></div>';
    }
  } else {
    h += '<div class="ficha-cifras">' +
      '<div><b>' + actAgenda.length + '</b><span>actividades en agenda' + (pendientes ? ' (' + pendientes + ' pendientes)' : '') + '</span></div>' +
      '<div><b>' + nPeticiones + '</b><span>peticiones ciudadanas asignadas</span></div>' +
      '<div><b>' + nDocs + '</b><span>documentos asociados</span></div></div>';
    if(hijos.length){
      h += '<div class="org-d-sec" style="margin-top:12px;"><h4>Unidades a su cargo (' + hijos.length + ')</h4><div class="org-d-lista">' + hijos.map(c => '<button type="button" data-org="' + aAttr(c.id) + '">' + escapeHtml(c.corto || c.nombre) + '</button>').join('') + '</div></div>';
    }
    if(!modoUnidad && vivos.agenda) h += fichaUsuariosHtml(idActividad);
  }
  h += '</div>';

  h += '<div class="ficha-pie">' +
    (!esGob && vivos.agenda ? '<button type="button" class="btn primary" data-org-agenda="' + aAttr(idActividad) + '">📅 Ver su agenda</button>' : '') +
    '<button type="button" class="btn" data-org-copiar="' + aAttr(n.id) + '">Copiar datos de contacto</button>' +
    (n.dep ? '<button type="button" class="btn" data-org-ir="dependencias">Ver presupuesto del Despacho</button>' : '') +
    '</div></div>';
  box.innerHTML = h;
}
document.addEventListener('click', (e) => {
  const t = e.target.closest('[data-ficha-tab]');
  if(!t) return;
  fichaTab = t.dataset.fichaTab;
  renderOrganigramaDetalle();
});

// Ajusta el organigrama a la altura de la pantalla para que se vea completo sin bajar
let orgTab = 'mapa';
function mostrarOrgTab(t){
  orgTab = t;
  document.querySelectorAll('.org-tab').forEach(b => {
    const on = b.dataset.orgTab === t;
    b.classList.toggle('on', on);
    b.setAttribute('aria-selected', on ? 'true' : 'false');
  });
  ['mapa','lista','presupuesto'].forEach(k => {
    const p = document.getElementById('org-pane-' + k);
    if(p) p.hidden = (k !== t);
  });
  if(t !== 'mapa' && orgSeleccion){ orgSeleccion = null; renderOrganigrama(); }
  if(t === 'mapa') setTimeout(ajustarOrganigrama, 30);
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-org-tab]');
  if(b) mostrarOrgTab(b.dataset.orgTab);
});

function ajustarOrganigrama(){
  const tree = document.getElementById('org-tree');
  const canvas = document.querySelector('.org-canvas');
  const vista = document.getElementById('view-organigrama');
  if(!tree || !canvas || !vista || !vista.classList.contains('active') || !canvas.offsetParent) return;
  tree.style.zoom = 1;
  if(window.innerWidth < 1100) return;
  const arriba = canvas.getBoundingClientRect().top + window.scrollY;
  const libre = window.innerHeight - arriba - 40;
  const alto = tree.scrollHeight;
  if(alto <= 0) return;
  tree.style.zoom = Math.max(0.6, Math.min(1, libre / alto)).toFixed(3);
}
window.addEventListener('resize', ajustarOrganigrama);
document.addEventListener('click', (e) => { if(e.target.closest('.navitem')) setTimeout(ajustarOrganigrama, 60); });

function irAVista(vista){
  const b = document.querySelector('.navitem[data-view="' + vista + '"]');
  if(b) b.click();
}

async function editarContactoOrganismo(id){
  const o = (ORGANISMOS || []).find(o => o.id === id);
  if(!o) return;
  const valores = await abrirFormModal('Contacto — ' + (orgPorId(id) ? (orgPorId(id).corto || orgPorId(id).nombre) : o.nombre), [
    {id:'responsable', label:'Responsable', type:'text', value: (o.responsable && o.responsable !== 'Por definir' && o.responsable !== '—') ? escapeHtml(o.responsable).replace(/"/g,'&quot;') : ''},
    {id:'telegram', label:'Telegram (opcional)', type:'text', placeholder:'@usuario', value: escapeHtml(o.telegramUsername || '').replace(/"/g,'&quot;')}
  ]);
  if(!valores) return;
  o.responsable = valores.responsable || 'Por definir';
  o.telegramUsername = valores.telegram || '';
  await persist();
  populateSelects();
  renderAll();
  showToast('Contacto guardado');
}

document.addEventListener('click', (e) => {
  const raiz = e.target.closest('#view-organigrama');
  if(!raiz) return;
  if(e.target.closest('[data-org-cerrar]')){ orgSeleccion = null; renderOrganigrama(); return; }
  const ae = e.target.closest('[data-aut-editar]');
  if(ae){ editarAutoridad(orgSeleccion, ae.dataset.autEditar, ae.dataset.autIdx !== undefined ? Number(ae.dataset.autIdx) : undefined); return; }
  if(e.target.closest('[data-aut-nuevo]')){ editarAutoridad(orgSeleccion, 'otro', -1); return; }
  const aq = e.target.closest('[data-aut-quitar]');
  if(aq){ quitarOtroCargo(orgSeleccion, Number(aq.dataset.autQuitar)); return; }
  const cp = e.target.closest('[data-org-copiar]');
  if(cp){
    const un = orgPorId(cp.dataset.orgCopiar);
    if(un && navigator.clipboard) navigator.clipboard.writeText(textoContactoUnidad(un)).then(() => showToast('Datos de contacto copiados'), () => showToast('No se pudo copiar'));
    return;
  }
  const nodo = e.target.closest('[data-org]');
  if(nodo){
    orgSeleccion = (orgSeleccion === nodo.dataset.org && nodo.closest('#org-tree')) ? null : nodo.dataset.org;
    renderOrganigrama();
    return;
  }
  const ed = e.target.closest('[data-org-editar]');
  if(ed){ editarContactoOrganismo(ed.dataset.orgEditar); return; }
  const ag = e.target.closest('[data-org-agenda]');
  if(ag){
    agendaUnidadSel = ag.dataset.orgAgenda;
    populateSelects();
    renderAgenda();
    irAVista('agenda');
    return;
  }
  const ir = e.target.closest('[data-org-ir]');
  if(ir){
    if(ir.dataset.orgIr === 'dependencias'){ orgSeleccion = null; mostrarOrgTab('presupuesto'); renderOrganigramaDetalle(); }
    else irAVista(ir.dataset.orgIr);
  }
});
document.addEventListener('keydown', (e) => {
  if(e.key === 'Escape' && orgSeleccion){ orgSeleccion = null; renderOrganigrama(); }
});
document.getElementById('org-buscar').addEventListener('input', (e) => {
  orgFiltro = e.target.value.trim().toLowerCase();
  renderOrganigrama();
});

/* ============ USUARIOS POR DEPENDENCIA + AGENDA EN TIEMPO REAL ============
   - El Despacho (despacho@1.com) ve y maneja todo.
   - Cada dependencia (ej. FUNDESTA) tiene su propio correo y clave: solo ve y carga SU agenda.
     Sus actividades se guardan una por una en la colección "agenda" y aparecen al instante en la agenda general.
   - El permiso lo da la lista "usuarios" (correo → dependencia) y lo exigen las reglas de Firestore, no solo la pantalla. */
const ADMIN_EMAIL = 'despacho@1.com';
const TIPOS_ACTIVIDAD = {circunstancial:'Circunstancial', administrativa:'Administrativa', transformacion:'Gran transformación'};
// Preparativos del evento: un campo por cada cosa, para que la dependencia la cargue
// una por una sin que se le mezcle o se le pierda entre las demás.
const PREP_CAMPOS = {
  invitados:'Invitados especiales', croquisInterno:'Croquis del lugar (interno)', croquisExterno:'Croquis del lugar (externo)',
  croquisPresidium:'Croquis del presidium', croquisSeguridad:'Croquis de seguridad del evento', discurso:'Ideas para el discurso',
  audiencia:'Análisis de la audiencia', vocativos:'Vocativos', convocatoria:'Lista de convocatoria', redes:'Redes sociales', prensa:'Nota de prensa'
};
let modoUnidad = null;          // {email, unidadId, nombre} cuando entra una dependencia
let agendaCol = null;           // colección "agenda" de Firestore (null = guardado solo local)
let unsubAgenda = null;
let agendaPrimeraCarga = true;
let agendaMigrada = false;

async function agGuardarDoc(a){
  if(agendaCol){
    try{ await agendaCol.doc(String(a.id)).set(a); return true; }
    catch(e){ console.error('No se pudo guardar la actividad', e); showToast('No se pudo guardar la actividad. Revisa la conexión e inténtalo otra vez.', 4500); return false; }
  }
  await persist();
  return true;
}
async function agBorrarDoc(id){
  if(agendaCol){
    try{ await agendaCol.doc(String(id)).delete(); return true; }
    catch(e){ console.error('No se pudo borrar la actividad', e); showToast('No se pudo eliminar la actividad. Inténtalo otra vez.', 4500); return false; }
  }
  await persist();
  return true;
}

// Escucha la agenda en tiempo real. Una dependencia solo pide la suya; el Despacho pide todas.
function suscribirAgenda(unidadId){
  if(!(FIREBASE_ENABLED && window.firebase && firebase.firestore)) return;
  if(unsubAgenda){ unsubAgenda(); unsubAgenda = null; }
  agendaCol = firebase.firestore().collection('agenda');
  agendaPrimeraCarga = true;
  const q = unidadId ? agendaCol.where('unidadId', '==', unidadId) : agendaCol;
  unsubAgenda = q.onSnapshot((snap) => {
    AGENDAS = snap.docs.map(d => d.data());
    if(unidadId){
      const anterior = decisionPrev;
      decisionPrev = {};
      AGENDAS.forEach(a => {
        const e = asistenciaDe(a);
        decisionPrev[a.id] = e.estado;
        if(anterior && anterior[a.id] !== undefined && anterior[a.id] !== e.estado && e.estado !== 'pendiente'){
          showToast((e.estado === 'si' ? 'El Gobernador asistirá a «' + a.actividad + '»' : 'El Gobernador delega' + (e.delegado ? ' en ' + e.delegado : '') + ' «' + a.actividad + '»') + (e.nota ? ': ' + e.nota : ''), 7000);
        }
      });
    }
    if(!unidadId && !agendaPrimeraCarga){
      snap.docChanges().forEach(ch => {
        const d = ch.doc.data();
        if(ch.type === 'added' && !ch.doc.metadata.hasPendingWrites && d.origen === 'dependencia'){
          _agUnidades = null;
          showToast('Nueva actividad de ' + agUnidadCorto(d.unidadId) + ': ' + d.actividad, 5000);
        }
      });
    }
    agendaPrimeraCarga = false;
    if(!unidadId) migrarAgendaVieja();
    renderAgenda();
  }, (err) => {
    if(firebaseAuthInstance && firebaseAuthInstance.currentUser){ console.error('Error al leer la agenda', err); showToast('No se pudo leer la agenda en tiempo real.', 4000); }
  });
}

// Las actividades que estaban dentro del documento general pasan una sola vez a la colección "agenda".
async function migrarAgendaVieja(){
  if(agendaMigrada || !agendaCol || !STATE || !Array.isArray(STATE.agendaActividades) || !STATE.agendaActividades.length) return;
  agendaMigrada = true;
  try{
    for(const a of STATE.agendaActividades.slice()) await agendaCol.doc(String(a.id)).set(a);
    STATE.agendaActividades = [];
    await persist();
  }catch(e){ console.error('No se pudo pasar la agenda anterior', e); agendaMigrada = false; }
}

async function rechazarUsuario(mensaje){
  appDataCargada = false;
  if(firebaseAuthInstance) await firebaseAuthInstance.signOut();
  const err = document.getElementById('login-error');
  err.textContent = mensaje;
  err.style.display = 'block';
  document.getElementById('login-overlay').style.display = 'flex';
}

async function entrarComoUnidad(user, info){
  if(!info || !info.unidadId){ await rechazarUsuario('Tu usuario aún no tiene una dependencia asignada. Pide acceso al Despacho.'); return; }
  modoUnidad = {email:user.email, unidadId:info.unidadId, nombre:info.nombre || ''};
  STATE = {documentos:[], dependencias:[], ayudas:[], partidas:[], organismos:[], peticiones:[], ciudadanos:[], autoridades:{}, agendaActividades:[]};
  bindState();
  document.body.classList.add('modo-unidad');
  agendaUnidadSel = info.unidadId;
  _agUnidades = null;
  populateSelects();
  const nom = agUnidadCorto(info.unidadId);
  document.getElementById('usuario-unidad-nombre').textContent = nom;
  document.getElementById('usuario-unidad').hidden = false;
  document.querySelector('#view-agenda .view-title').textContent = 'Agenda de ' + nom;
  document.querySelector('#view-agenda .view-purpose').innerHTML = '<div><b>Para qué sirve</b>Cargar las actividades de tu institución para que el Despacho las vea al instante.</div><div><b>Qué haces aquí</b>Toca «+ Nueva actividad», pon la hora, marca el lugar en el mapa y guarda. Recibirás un aviso 2 horas antes de cada una.</div>';
  suscribirAgenda(info.unidadId);
  suscribirBloqueos();
  irAVista('agenda');
  renderAgenda();
}

/* ---- el Despacho crea y administra los usuarios de las dependencias ---- */
let usuariosPorUnidad = null;     // {unidadId: [{email, nombre}]}; null = todavía cargando
let unsubUsuarios = null;
let usuarioUnidadId = null;
let creandoUsuario = false;

function suscribirUsuarios(){
  if(!(FIREBASE_ENABLED && window.firebase && firebase.firestore)){ usuariosPorUnidad = {}; return; }
  if(unsubUsuarios){ unsubUsuarios(); unsubUsuarios = null; }
  unsubUsuarios = firebase.firestore().collection('usuarios').onSnapshot((snap) => {
    const m = {};
    snap.docs.forEach(d => { const u = d.data(); (m[u.unidadId] = m[u.unidadId] || []).push({email:d.id, nombre:u.nombre || ''}); });
    usuariosPorUnidad = m;
    renderDirectorio();
    if(orgSeleccion) renderOrganigramaDetalle();
  }, (err) => {
    if(firebaseAuthInstance && firebaseAuthInstance.currentUser){ console.error('No se pudieron leer los usuarios', err); }
    usuariosPorUnidad = usuariosPorUnidad || {};
  });
}

function fichaUsuariosHtml(unidadId){
  const conectado = FIREBASE_ENABLED && window.firebase && firebaseAuthInstance && firebaseAuthInstance.currentUser;
  const lista = usuariosPorUnidad ? (usuariosPorUnidad[unidadId] || []) : null;
  let h = '<div class="org-d-sec"><h4>Acceso a la agenda</h4><div class="acceso">' +
    '<div class="acceso-cab"><span class="acceso-ico" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="15" r="4"/><path d="M10.85 12.15 19 4"/><path d="M18 5l2 2"/><path d="M15 8l2 2"/></svg></span>' +
    '<div><b>Usuario de esta dependencia</b><small>Entra con su propio correo y clave. Solo ve y carga su agenda, y el Despacho la ve al instante.</small></div></div>';
  if(!conectado) h += '<p class="acceso-vacio">Disponible cuando el sistema está conectado.</p>';
  else if(lista === null) h += '<p class="acceso-vacio">Cargando…</p>';
  else {
    h += lista.length ? lista.map(u =>
      '<div class="usr-fila"><div class="usr-dato"><span class="usr-pill">Activo</span><b>' + escapeHtml(u.email) + '</b>' + (u.nombre ? '<small>' + escapeHtml(u.nombre) + '</small>' : '') + '</div>' +
      '<div class="usr-acc"><button type="button" class="btn small" data-usr-copiar="' + aAttr(u.email) + '">Copiar correo</button>' +
      '<button type="button" class="btn small" data-usr-reset="' + aAttr(u.email) + '">Cambiar contraseña</button>' +
      '<button type="button" class="btn small reject" data-usr-quitar="' + aAttr(u.email) + '">Quitar acceso</button></div></div>').join('')
      : '<p class="acceso-vacio">Todavía no tiene usuario.</p>';
    h += '<button type="button" class="btn small primary" style="margin-top:10px;" data-usr-crear="' + aAttr(unidadId) + '">+ ' + (lista.length ? 'Crear otro usuario' : 'Crear usuario') + '</button>';
  }
  return h + '</div></div>';
}

function fuerzaClave(p){
  if(p.length < 6) return {n:0, t:'Mínimo 6 caracteres.'};
  let s = 0;
  if(p.length >= 8) s++;
  if(/[a-z]/.test(p) && /[A-Z]/.test(p)) s++;
  if(/\d/.test(p)) s++;
  if(/[^A-Za-z0-9]/.test(p)) s++;
  if(p.length >= 12) s++;
  if(s <= 2) return {n:1, t:'Clave débil: es fácil de adivinar. Puedes usarla ahora y cambiarla después.'};
  if(s === 3) return {n:2, t:'Clave aceptable.'};
  return {n:3, t:'Clave segura.'};
}
function generarClaveSegura(){
  const letras = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const a = new Uint32Array(10);
  (window.crypto || window.msCrypto).getRandomValues(a);
  return Array.from(a, n => letras[n % letras.length]).join('');
}

function abrirCrearUsuario(unidadId){
  usuarioUnidadId = unidadId;
  const nodo = orgPorId(orgSeleccion);
  _agUnidades = null;
  const nombre = nodo ? (nodo.corto || nodo.nombre) : agUnidadCorto(unidadId);
  document.getElementById('usr-unidad').textContent = nombre;
  document.getElementById('usr-titulo').textContent = 'Crear usuario';
  document.getElementById('form-usuario').reset();
  document.getElementById('form-usuario').hidden = false;
  document.getElementById('usr-exito').hidden = true;
  document.getElementById('usr-error').textContent = '';
  document.getElementById('usr-fuerza').textContent = '';
  ['usr-pass','usr-pass2'].forEach(id => { document.getElementById(id).type = 'password'; });
  document.getElementById('sheet-usuario').hidden = false;
  document.body.classList.add('sheet-open');
  setTimeout(() => document.getElementById('usr-email').focus(), 60);
}
function cerrarUsuarioSheet(){
  document.getElementById('form-usuario').reset();           // la clave no se queda en pantalla
  document.getElementById('usr-ok-pass').textContent = '';
  document.getElementById('sheet-usuario').hidden = true;
  if(!document.querySelector('.sheet-overlay:not([hidden])')) document.body.classList.remove('sheet-open');
}

document.getElementById('usr-pass').addEventListener('input', () => {
  const f = fuerzaClave(document.getElementById('usr-pass').value);
  const el = document.getElementById('usr-fuerza');
  el.textContent = document.getElementById('usr-pass').value ? f.t : '';
  el.className = 'f' + f.n;
});
document.getElementById('usr-generar').addEventListener('click', () => {
  const c = generarClaveSegura();
  ['usr-pass','usr-pass2'].forEach(id => { const el = document.getElementById(id); el.value = c; el.type = 'text'; });
  document.getElementById('usr-pass').dispatchEvent(new Event('input'));
});

document.getElementById('form-usuario').addEventListener('submit', async (e) => {
  e.preventDefault();
  if(creandoUsuario) return;
  const err = (m) => { document.getElementById('usr-error').textContent = m; };
  if(!(FIREBASE_ENABLED && window.firebase && firebaseAuthInstance && firebaseAuthInstance.currentUser)) return err('Para crear usuarios el sistema debe estar conectado.');
  const email = document.getElementById('usr-email').value.trim().toLowerCase();
  const nombre = document.getElementById('usr-nombre').value.trim();
  const pass = document.getElementById('usr-pass').value;
  const pass2 = document.getElementById('usr-pass2').value;
  if(!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return err('Escribe un correo válido.');
  if(email === ADMIN_EMAIL) return err('Ese correo es del Despacho. Usa otro para la dependencia.');
  if(pass.length < 6) return err('La contraseña debe tener al menos 6 caracteres.');
  if(pass !== pass2) return err('Las dos contraseñas no coinciden.');
  err('');
  creandoUsuario = true;
  const btn = document.getElementById('usr-crear-btn');
  btn.disabled = true; btn.textContent = 'Creando…';
  const unidadId = usuarioUnidadId;
  const nodo = orgPorId(orgSeleccion);
  _agUnidades = null;
  const unidadNombre = nodo ? (nodo.corto || nodo.nombre) : agUnidadCorto(unidadId);
  try{
    // Se crea con una segunda conexión para no cerrar la sesión del Despacho
    const sec = (firebase.apps.find(x => x.name === 'secundaria')) || firebase.initializeApp(FIREBASE_CONFIG, 'secundaria');
    try{
      await sec.auth().createUserWithEmailAndPassword(email, pass);
    }catch(ex){
      if(ex.code === 'auth/email-already-in-use'){
        if(!confirm('Ese correo ya tiene una cuenta. ¿Darle acceso a ' + unidadNombre + '? Seguirá usando su contraseña actual.')) throw {code:'cancelado'};
      } else throw ex;
    }
    await sec.auth().signOut();
    await firebase.firestore().collection('usuarios').doc(email).set({unidadId, nombre, unidadNombre, creadoEn:ahoraISO(), creadoPor:ADMIN_EMAIL});
    document.getElementById('usr-titulo').textContent = 'Usuario creado';
    document.getElementById('form-usuario').hidden = true;
    document.getElementById('usr-ok-unidad').textContent = unidadNombre;
    document.getElementById('usr-ok-email').textContent = email;
    const okp = document.getElementById('usr-ok-pass');
    okp.textContent = '••••••••';
    okp.dataset.clave = pass;
    okp.dataset.visible = '0';
    document.getElementById('usr-exito').hidden = false;
  }catch(ex){
    if(ex.code !== 'cancelado'){
      console.error('No se pudo crear el usuario', ex);
      err({'auth/invalid-email':'El correo no es válido.', 'auth/weak-password':'La contraseña es muy débil.', 'auth/operation-not-allowed':'En Firebase falta activar el acceso por correo y contraseña.', 'permission-denied':'No tienes permiso para hacer esto.'}[ex.code] || 'No se pudo crear el usuario. Inténtalo otra vez.');
    }
  }finally{
    creandoUsuario = false;
    btn.disabled = false; btn.textContent = 'Crear usuario';
  }
});

document.getElementById('usr-ok-ver').addEventListener('click', (e) => {
  const p = document.getElementById('usr-ok-pass');
  const ver = p.dataset.visible !== '1';
  p.textContent = ver ? p.dataset.clave : '••••••••';
  p.dataset.visible = ver ? '1' : '0';
  e.target.textContent = ver ? 'Ocultar' : 'Ver';
});
document.getElementById('usr-copiar').addEventListener('click', async () => {
  const p = document.getElementById('usr-ok-pass');
  const texto = 'Despacho Digital — ' + location.origin + '\nEntrar como: Dependencia\nCorreo: ' + document.getElementById('usr-ok-email').textContent + '\nContraseña: ' + (p.dataset.clave || '');
  try{ await navigator.clipboard.writeText(texto); showToast('Datos de acceso copiados'); }
  catch(e){ showToast('No se pudo copiar. Anótalos a mano.'); }
});

async function quitarAccesoUnidad(email){
  if(!confirm('¿Quitar el acceso de ' + email + '? Ya no podrá entrar a cargar la agenda.')) return;
  try{
    await firebase.firestore().collection('usuarios').doc(email).delete();
    showToast('Acceso quitado');
  }catch(e){ console.error(e); showToast('No se pudo quitar el acceso. Inténtalo otra vez.'); }
}
async function enviarCambioClave(email){
  try{
    await firebaseAuthInstance.sendPasswordResetEmail(email);
    showToast('Se envió un correo a ' + email + ' para cambiar la contraseña.', 4500);
  }catch(e){ console.error(e); showToast('No se pudo enviar el correo. Inténtalo otra vez.'); }
}
document.addEventListener('click', async (e) => {
  const ver = e.target.closest('[data-pw-ver]');
  if(ver){
    const ids = ver.dataset.pwVer.split(' ');
    const mostrar = document.getElementById(ids[0]).type === 'password';
    ids.forEach(id => { document.getElementById(id).type = mostrar ? 'text' : 'password'; });
    const icono = ver.querySelector('svg');
    if(icono){
      icono.innerHTML = mostrar
        ? '<path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-7-11-7a18.45 18.45 0 0 1 4.22-5.19M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 7 11 7a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/>'
        : '<path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7-11-7-11-7z"/><circle cx="12" cy="12" r="3"/>';
      ver.setAttribute('aria-label', mostrar ? 'Ocultar la contraseña' : 'Mostrar la contraseña');
    } else {
      ver.textContent = mostrar ? 'Ocultar' : 'Ver';
    }
    return;
  }
  if(!e.target.closest('#view-organigrama')) return;
  const cr = e.target.closest('[data-usr-crear]');
  if(cr){ abrirCrearUsuario(cr.dataset.usrCrear); return; }
  const rs = e.target.closest('[data-usr-reset]');
  if(rs){ enviarCambioClave(rs.dataset.usrReset); return; }
  const qt = e.target.closest('[data-usr-quitar]');
  if(qt){ quitarAccesoUnidad(qt.dataset.usrQuitar); return; }
  const cp = e.target.closest('[data-usr-copiar]');
  if(cp){ try{ await navigator.clipboard.writeText(cp.dataset.usrCopiar); showToast('Correo copiado'); }catch(err){ showToast('No se pudo copiar'); } }
});

/* ============ MAPA: Leaflet + OpenStreetMap · buscador Nominatim · rutas OSRM (todo gratis, sin clave) ============ */
const TACHIRA_CENTRO = [7.85, -72.0];
const NOMINATIM_VIEWBOX = '-72.6,8.8,-71.2,6.9';   // Táchira (izq, arriba, der, abajo)
let mapaInstancia = null;      // mapa del formulario de la actividad
let mapaMarcador = null;
let geoActual = null;          // {lat, lng, direccion} del punto marcado en el formulario
let rutaMapa = null;           // mapa de "Cómo llegar"
let tmrBusqueda = null;
let contBusqueda = 0;

function leafletListo(){ return typeof window.L !== 'undefined' && !!window.L.map; }
function capaOSM(){ return L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {maxZoom:19, attribution:'© OpenStreetMap'}); }

// Siempre se destruye el mapa anterior: así nunca aparece el error "mapa ya inicializado"
function destruirMapa(){
  if(mapaInstancia){ try{ mapaInstancia.remove(); }catch(e){} }
  mapaInstancia = null; mapaMarcador = null;
}
function destruirRuta(){
  if(rutaMapa){ try{ rutaMapa.remove(); }catch(e){} }
  rutaMapa = null;
}

function textoEstadoMapa(){
  const el = document.getElementById('ag-mapa-estado');
  if(!el) return;
  el.textContent = geoActual ? ('Punto marcado: ' + geoActual.lat.toFixed(5) + ', ' + geoActual.lng.toFixed(5)) : 'Todavía no hay punto marcado. Busca la dirección o toca el mapa.';
  el.classList.toggle('ok', !!geoActual);
}

function crearMapaFormulario(geo){
  destruirMapa();
  const cont = document.getElementById('ag-mapa');
  geoActual = geo && isFinite(geo.lat) && isFinite(geo.lng) ? {lat:geo.lat, lng:geo.lng, direccion:geo.direccion || ''} : null;
  if(!leafletListo()){
    cont.innerHTML = '<div class="mapa-aviso">El mapa no pudo cargarse (revisa la conexión). Puedes escribir la dirección en «Ubicación» y marcar el punto más tarde.</div>';
    textoEstadoMapa();
    return;
  }
  cont.innerHTML = '';
  mapaInstancia = L.map(cont).setView(geoActual ? [geoActual.lat, geoActual.lng] : TACHIRA_CENTRO, geoActual ? 16 : 9);
  capaOSM().addTo(mapaInstancia);
  mapaMarcador = L.marker(geoActual ? [geoActual.lat, geoActual.lng] : TACHIRA_CENTRO, {draggable:true});
  if(geoActual) mapaMarcador.addTo(mapaInstancia);
  mapaMarcador.on('dragend', () => { const p = mapaMarcador.getLatLng(); fijarPunto(p.lat, p.lng, null, true); });
  mapaInstancia.on('click', (e) => fijarPunto(e.latlng.lat, e.latlng.lng, null, true));
  textoEstadoMapa();
  setTimeout(() => { if(mapaInstancia) mapaInstancia.invalidateSize(); }, 120);
}

function fijarPunto(lat, lng, direccion, buscarDir){
  if(!mapaInstancia) return;
  geoActual = {lat:Number(lat.toFixed(6)), lng:Number(lng.toFixed(6)), direccion:direccion || ''};
  if(!mapaInstancia.hasLayer(mapaMarcador)) mapaMarcador.addTo(mapaInstancia);
  mapaMarcador.setLatLng([lat, lng]);
  textoEstadoMapa();
  if(buscarDir) direccionDePunto(lat, lng);
}

async function direccionDePunto(lat, lng){
  try{
    const r = await fetch('https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=18&accept-language=es&lat=' + lat + '&lon=' + lng);
    if(!r.ok) return;
    const d = await r.json();
    if(d && d.display_name && geoActual && Math.abs(geoActual.lat - lat) < 1e-5){
      geoActual.direccion = d.display_name;
      const campo = document.getElementById('ag-ubicacion');
      if(campo && !campo.value.trim()) campo.value = d.display_name.split(',').slice(0, 3).join(',').trim();
    }
  }catch(e){ /* sin dirección automática: no pasa nada, el punto igual queda marcado */ }
}

async function buscarDireccion(q){
  const res = document.getElementById('ag-resultados');
  const mi = ++contBusqueda;
  res.innerHTML = '<div class="ag-res-msg">Buscando…</div>';
  try{
    const url = 'https://nominatim.openstreetmap.org/search?format=jsonv2&limit=6&accept-language=es&countrycodes=ve&bounded=1&viewbox=' + NOMINATIM_VIEWBOX + '&q=' + encodeURIComponent(q);
    const r = await fetch(url);
    if(mi !== contBusqueda) return;
    if(r.status === 429){ res.innerHTML = '<div class="ag-res-msg err">El buscador está saturado. Espera unos segundos o toca directamente el mapa.</div>'; return; }
    if(!r.ok) throw new Error('HTTP ' + r.status);
    const lista = await r.json();
    if(mi !== contBusqueda) return;
    if(!lista.length){ res.innerHTML = '<div class="ag-res-msg">No se encontró esa dirección en Táchira. Prueba con otras palabras o toca el mapa.</div>'; return; }
    res._lista = lista;
    res.innerHTML = lista.map((x, i) => '<button type="button" class="ag-res" data-i="' + i + '">' + escapeHtml(x.display_name) + '</button>').join('');
  }catch(e){
    if(mi === contBusqueda) res.innerHTML = '<div class="ag-res-msg err">No se pudo buscar ahora. Toca directamente el mapa para marcar el lugar.</div>';
  }
}

document.getElementById('ag-buscar-dir').addEventListener('input', () => {
  clearTimeout(tmrBusqueda);
  const q = document.getElementById('ag-buscar-dir').value.trim();
  const res = document.getElementById('ag-resultados');
  if(q.length < 3){ contBusqueda++; res.innerHTML = ''; return; }
  tmrBusqueda = setTimeout(() => buscarDireccion(q), 600);   // espera para no saturar el buscador
});
document.getElementById('ag-resultados').addEventListener('click', (e) => {
  const b = e.target.closest('.ag-res');
  if(!b || !mapaInstancia) return;
  const x = document.getElementById('ag-resultados')._lista[Number(b.dataset.i)];
  const lat = parseFloat(x.lat), lng = parseFloat(x.lon);
  fijarPunto(lat, lng, x.display_name, false);
  mapaInstancia.setView([lat, lng], 17);
  const campo = document.getElementById('ag-ubicacion');
  if(!campo.value.trim()) campo.value = x.display_name.split(',').slice(0, 3).join(',').trim();
  document.getElementById('ag-resultados').innerHTML = '';
});
document.getElementById('ag-mapa-expandir').addEventListener('click', (e) => {
  const grande = document.getElementById('ag-mapa').classList.toggle('grande');
  e.target.textContent = grande ? 'Achicar mapa' : 'Agrandar mapa';
  setTimeout(() => { if(mapaInstancia) mapaInstancia.invalidateSize(); }, 80);
});
document.getElementById('ag-mapa-quitar').addEventListener('click', () => {
  if(mapaInstancia && mapaMarcador) mapaInstancia.removeLayer(mapaMarcador);
  geoActual = null;
  textoEstadoMapa();
});

/* ---- Cómo llegar: ruta real desde donde estás hasta la actividad ---- */
function calcularRumbo(lat1, lng1, lat2, lng2){
  const rad = Math.PI / 180, dL = (lng2 - lng1) * rad;
  const y = Math.sin(dL) * Math.cos(lat2 * rad);
  const x = Math.cos(lat1 * rad) * Math.sin(lat2 * rad) - Math.sin(lat1 * rad) * Math.cos(lat2 * rad) * Math.cos(dL);
  return (Math.atan2(y, x) / rad + 360) % 360;
}
function fmtDist(m){ return m >= 1000 ? (m / 1000).toFixed(1) + ' km' : Math.round(m) + ' m'; }
function fmtDur(s){ const m = Math.max(1, Math.round(s / 60)); return m >= 60 ? Math.floor(m / 60) + ' h ' + (m % 60) + ' min' : m + ' min'; }
function pasoEnEspanol(st){
  const m = st.maneuver || {};
  const calle = st.name ? ' por ' + st.name : '';
  const lado = {'left':'a la izquierda','right':'a la derecha','slight left':'ligeramente a la izquierda','slight right':'ligeramente a la derecha','sharp left':'cerrado a la izquierda','sharp right':'cerrado a la derecha','straight':'recto','uturn':'en U'}[m.modifier] || '';
  switch(m.type){
    case 'depart': return 'Sal' + (calle ? ' ' + calle.trim() : '') + (lado ? ' ' + lado : '');
    case 'arrive': return 'Llegaste a tu destino' + (lado ? ' (queda ' + lado + ')' : '');
    case 'turn': return 'Gira ' + lado + calle;
    case 'roundabout': case 'rotary': return 'En la rotonda, toma la salida' + (m.exit ? ' ' + m.exit : '') + calle;
    case 'fork': return 'En la bifurcación, mantente ' + (lado || 'recto') + calle;
    case 'merge': return 'Incorpórate ' + (lado || '') + calle;
    case 'end of road': return 'Al final de la calle, gira ' + lado + calle;
    default: return 'Continúa ' + (lado && lado !== 'recto' ? lado + ' ' : 'recto ') + calle.trim();
  }
}

function abrirRutaTexto(a){
  const destino = a.ubicacion || (a.geo && a.geo.direccion) || '';
  if(!destino){ showToast('Esta actividad no tiene ubicación'); return; }
  window.open('https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(destino), '_blank', 'noopener');
}

async function abrirRuta(id){
  const a = AGENDAS.find(x => x.id === id);
  if(!a) return;
  if(!a.geo || !isFinite(a.geo.lat) || !isFinite(a.geo.lng) || !leafletListo()){ abrirRutaTexto(a); return; }
  const dest = a.geo;
  document.getElementById('ruta-titulo').textContent = a.ubicacion || dest.direccion || a.actividad;
  document.getElementById('ruta-google').href = 'https://www.google.com/maps/dir/?api=1&destination=' + dest.lat + ',' + dest.lng + '&travelmode=driving';
  const resumen = document.getElementById('ruta-resumen');
  const pasos = document.getElementById('ruta-pasos');
  resumen.className = 'ruta-resumen';
  resumen.textContent = 'Obteniendo tu ubicación…';
  pasos.innerHTML = '';
  abrirSheet('sheet-ruta');
  destruirRuta();
  const cont = document.getElementById('ruta-mapa');
  cont.innerHTML = '';
  rutaMapa = L.map(cont).setView([dest.lat, dest.lng], 15);
  capaOSM().addTo(rutaMapa);
  L.marker([dest.lat, dest.lng]).addTo(rutaMapa).bindPopup(escapeHtml(a.actividad)).openPopup();
  setTimeout(() => { if(rutaMapa) rutaMapa.invalidateSize(); }, 150);

  if(!navigator.geolocation){
    resumen.className = 'ruta-resumen err';
    resumen.textContent = 'Este navegador no permite saber dónde estás. Mira el destino en el mapa o ábrelo en Google Maps.';
    return;
  }
  navigator.geolocation.getCurrentPosition(async (pos) => {
    const o = {lat:pos.coords.latitude, lng:pos.coords.longitude};
    resumen.textContent = 'Calculando la ruta…';
    try{
      const r = await fetch('https://router.project-osrm.org/route/v1/driving/' + o.lng + ',' + o.lat + ';' + dest.lng + ',' + dest.lat + '?overview=full&geometries=geojson&steps=true');
      if(!r.ok) throw new Error('HTTP ' + r.status);
      const d = await r.json();
      if(!rutaMapa) return;   // se cerró mientras tanto
      if(!d.routes || !d.routes.length) throw new Error('sin ruta');
      const ruta = d.routes[0];
      const linea = L.geoJSON(ruta.geometry, {style:{color:'#002D8F', weight:6, opacity:.85}}).addTo(rutaMapa);
      const rumbo = calcularRumbo(o.lat, o.lng, dest.lat, dest.lng);
      L.marker([o.lat, o.lng], {icon:L.divIcon({className:'ruta-flecha', html:'<div style="transform:rotate(' + (rumbo - 90).toFixed(0) + 'deg)">➤</div>', iconSize:[34, 34], iconAnchor:[17, 17]})}).addTo(rutaMapa).bindPopup('Tú estás aquí');
      rutaMapa.fitBounds(linea.getBounds().pad(0.15));
      resumen.innerHTML = '<b>' + fmtDist(ruta.distance) + '</b> · aprox. <b>' + fmtDur(ruta.duration) + '</b> en carro';
      const st = ((ruta.legs && ruta.legs[0] && ruta.legs[0].steps) || []).filter(s => s.maneuver);
      pasos.innerHTML = st.map(s => '<li>' + escapeHtml(pasoEnEspanol(s)) + (s.distance ? ' <span>— ' + fmtDist(s.distance) + '</span>' : '') + '</li>').join('');
    }catch(e){
      if(rutaMapa){ resumen.className = 'ruta-resumen err'; resumen.textContent = 'No se pudo calcular la ruta ahora. Puedes abrir el destino en Google Maps.'; }
    }
  }, () => {
    resumen.className = 'ruta-resumen err';
    resumen.textContent = 'No pudimos ver tu ubicación (revisa el permiso del navegador). Aquí está el destino; también puedes abrirlo en Google Maps.';
  }, {enableHighAccuracy:true, timeout:10000});
}

/* ============ AGENDA GENERAL: todas las dependencias, con horas ============ */
const MESES_LARGO = ['enero','febrero','marzo','abril','mayo','junio','julio','agosto','septiembre','octubre','noviembre','diciembre'];
const DIAS_CORTO = ['Lun','Mar','Mié','Jue','Vie','Sáb','Dom'];
const PRIORIDAD_LABEL = {alta:'Alta', media:'Media', baja:'Baja'};
let agendaEditId = null;
let _agUnidades = null;

function hm(s){
  if(!/^\d{2}:\d{2}$/.test(s || '')) return null;
  const p = s.split(':').map(Number);
  return p[0] * 60 + p[1];
}
function minAHora(m){ return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0'); }
function agUnidadCorto(id){
  if(!_agUnidades){
    _agUnidades = new Map();
    orgNodosTodos().forEach(n => { _agUnidades.set(n.id, n); if(n.dep) _agUnidades.set(n.dep, n); });
  }
  const n = _agUnidades.get(id);
  return n ? (n.corto || n.nombre) : nombreUnidad(id);
}
// Un color estable por dependencia: toda actividad u organigrama de la misma unidad
// se identifica siempre con el mismo color, sin tener que mantener una lista a mano.
const _colorUnidadCache = new Map();
function colorUnidad(id){
  if(!id) return '#9AA5B8';
  if(_colorUnidadCache.has(id)) return _colorUnidadCache.get(id);
  if(!_agUnidades){
    _agUnidades = new Map();
    orgNodosTodos().forEach(n => { _agUnidades.set(n.id, n); if(n.dep) _agUnidades.set(n.dep, n); });
  }
  const nodo = _agUnidades.get(id);
  const clave = nodo ? nodo.id : String(id);
  let hash = 0;
  for(let i = 0; i < clave.length; i++) hash = (hash * 31 + clave.charCodeAt(i)) >>> 0;
  const color = 'hsl(' + (hash % 360) + ', 62%, 42%)';
  _colorUnidadCache.set(id, color);
  return color;
}
function agFecha(){ const p = agendaFechaSel.split('-').map(Number); return new Date(p[0], p[1] - 1, p[2]); }
function agFiltradas(){ return AGENDAS.filter(a => !agendaUnidadSel || a.unidadId === agendaUnidadSel); }
function agOrden(a, b){
  const ha = hm(a.horaInicio), hb = hm(b.horaInicio);
  if(ha === null && hb !== null) return -1;
  if(hb === null && ha !== null) return 1;
  if(ha !== hb) return (ha || 0) - (hb || 0);
  const o = {alta:0, media:1, baja:2};
  return (o[a.prioridad || 'media'] - o[b.prioridad || 'media']) || (a.creadoEn || '').localeCompare(b.creadoEn || '');
}
function agPorFecha(){
  const m = {};
  agFiltradas().forEach(a => { (m[a.fecha] = m[a.fecha] || []).push(a); });
  Object.keys(m).forEach(k => m[k].sort(agOrden));
  return m;
}
function agRango(a){ return a.horaInicio ? (a.horaInicio + (a.horaFin ? ' – ' + a.horaFin : '')) : 'Todo el día'; }
function agTitulo(a){ const d = asistenciaDe(a); return agRango(a) + ' · ' + agUnidadCorto(a.unidadId) + ' · ' + a.actividad + (d.estado === 'si' ? ' · El Gobernador asistirá' : d.estado === 'no' ? ' · Delega' + (d.delegado ? ' en ' + d.delegado : '') : ''); }

function renderAgenda(){
  _agUnidades = null;
  const vista = agendaVista;
  document.querySelectorAll('[data-ag-vista]').forEach(b => {
    const on = b.dataset.agVista === vista;
    b.classList.toggle('on', on);
    b.setAttribute('aria-selected', on ? 'true' : 'false');
  });
  ['mes','semana','dia'].forEach(v => { document.getElementById('ag-vista-' + v).hidden = v !== vista; });
  const sel = document.getElementById('agenda-unidad');
  if(sel) sel.value = agendaUnidadSel || '';
  const f = agFecha();
  let label;
  if(vista === 'mes') label = MESES_LARGO[f.getMonth()] + ' ' + f.getFullYear();
  else if(vista === 'semana'){
    const ini = lunesDeLaSemana(f), fin = new Date(ini.getFullYear(), ini.getMonth(), ini.getDate() + 6);
    label = fmtDate(ymd(ini)) + ' – ' + fmtDate(ymd(fin));
  } else label = fmtDiaLargo(agendaFechaSel);
  document.getElementById('ag-label').textContent = label.charAt(0).toUpperCase() + label.slice(1);
  if(vista === 'mes') renderAgMes(); else if(vista === 'semana') renderAgSemana(); else renderAgDia();
  tickAvisos();
  actualizarBadgeDecisiones();
}

function agChip(a){
  return '<span class="ag-chip ' + (a.estado === 'realizada' ? 'hecha ' : '') + (a.prioridad || 'media') + marcaDec(a) + '" title="' + aAttr(agTitulo(a)) + '">' +
    '<i class="ag-dot" style="background:' + colorUnidad(a.unidadId) + '"></i>' +
    (a.horaInicio ? '<b>' + a.horaInicio + '</b> ' : '') + '<i>' + escapeHtml(agUnidadCorto(a.unidadId)) + '</i> ' + escapeHtml(a.actividad) + '</span>';
}

function renderAgMes(){
  const grid = document.getElementById('ag-mes-grid');
  const f = agFecha();
  const anio = f.getFullYear(), mes = f.getMonth();
  const hoy = ymd(new Date());
  const porDia = agPorFecha();
  const primero = new Date(anio, mes, 1);
  const inicio = lunesDeLaSemana(primero);
  const diasMes = new Date(anio, mes + 1, 0).getDate();
  const semanas = Math.ceil(((primero.getTime() - inicio.getTime()) / 86400000 + diasMes) / 7);
  grid.style.gridTemplateRows = 'repeat(' + semanas + ', minmax(0, 1fr))';
  let html = '';
  for(let i = 0; i < semanas * 7; i++){
    const d = new Date(inicio.getFullYear(), inicio.getMonth(), inicio.getDate() + i);
    const fs = ymd(d);
    const items = porDia[fs] || [];
    const cls = ['ag-celda'];
    if(d.getMonth() !== mes) cls.push('fuera');
    if(fs === hoy) cls.push('hoy');
    if(fs === agendaFechaSel) cls.push('sel');
    const cerr = diaCerrado(fs);
    if(cerr) cls.push('cerrado');
    const esLibre = modoUnidad && !cerr && fs >= hoy && d.getMonth() === mes;
    if(modoUnidad){ if(esLibre) cls.push('libre'); else if(fs < hoy && !cerr) cls.push('pasado'); }
    html += '<div class="' + cls.join(' ') + '" data-fecha="' + fs + '"' + (cerr ? ' title="Día cerrado: ' + aAttr(cerr.motivo || '') + '"' : '') + ' role="button" tabindex="0" aria-label="' + fmtDate(fs) + (cerr ? ', día cerrado' : '') + (items.length ? ', ' + items.length + ' actividades' : ', sin actividades') + '">' +
      '<span class="ag-num">' + d.getDate() + '</span>' + (cerr ? '<span class="ag-cerr">🚫 Cerrado</span>' : (esLibre ? '<span class="ag-libre">✓ Disponible</span>' : '')) +
      items.slice(0, 2).map(agChip).join('') +
      (items.length > 2 ? '<span class="ag-mas">+' + (items.length - 2) + ' más</span>' : '') + '</div>';
  }
  grid.innerHTML = html;
  const nLibres = grid.querySelectorAll('.ag-celda.libre').length;
  const ln = document.getElementById('ag-leyenda-n');
  if(ln) ln.textContent = nLibres + (nLibres === 1 ? ' día disponible este mes' : ' días disponibles este mes');
}

function renderAgSemana(){
  const cont = document.getElementById('ag-semana');
  const f = agFecha();
  const ini = lunesDeLaSemana(f);
  const hoy = ymd(new Date());
  const porDia = agPorFecha();
  const dias = [];
  for(let i = 0; i < 7; i++) dias.push(ymd(new Date(ini.getFullYear(), ini.getMonth(), ini.getDate() + i)));

  // Rango de horas visible
  let minM = 7 * 60, maxM = 19 * 60;
  dias.forEach(d => (porDia[d] || []).forEach(a => {
    const s = hm(a.horaInicio);
    if(s === null) return;
    const e = hm(a.horaFin) !== null && hm(a.horaFin) > s ? hm(a.horaFin) : s + 60;
    minM = Math.min(minM, s); maxM = Math.max(maxM, e);
  }));
  const desde = Math.floor(minM / 60), hasta = Math.min(24, Math.ceil(maxM / 60));
  const rowH = 40;
  const alto = (hasta - desde) * rowH;

  const hayTodoDia = dias.some(d => (porDia[d] || []).some(a => hm(a.horaInicio) === null));
  let html = '<div class="ag-sem-cab"><div class="ag-gut"></div>' + dias.map((d, i) => {
    const n = (porDia[d] || []).length;
    return '<button type="button" class="ag-sem-dia' + (d === hoy ? ' hoy' : '') + (d === agendaFechaSel ? ' sel' : '') + (diaCerrado(d) ? ' cerrado' : (modoUnidad && d >= hoy ? ' libre' : '')) + '" title="' + (diaCerrado(d) ? 'Día cerrado: ' + aAttr(diaCerrado(d).motivo || '') : '') + '" data-fecha="' + d + '"><span>' + DIAS_CORTO[i] + '</span><b>' + Number(d.slice(8)) + '</b>' + (n ? '<em>' + n + '</em>' : '') + '</button>';
  }).join('') + '</div>';
  if(hayTodoDia){
    html += '<div class="ag-sem-todo"><div class="ag-gut">Sin hora</div>' + dias.map(d =>
      '<div class="ag-sem-todo-col" data-fecha="' + d + '">' + (porDia[d] || []).filter(a => hm(a.horaInicio) === null).map(a => '<button type="button" class="ag-chip ' + (a.estado === 'realizada' ? 'hecha ' : '') + (a.prioridad || 'media') + marcaDec(a) + '" data-fecha="' + d + '" title="' + aAttr(agTitulo(a)) + '"><i class="ag-dot" style="background:' + colorUnidad(a.unidadId) + '"></i><i>' + escapeHtml(agUnidadCorto(a.unidadId)) + '</i> ' + escapeHtml(a.actividad) + '</button>').join('') + '</div>').join('') + '</div>';
  }
  html += '<div class="ag-sem-cuerpo" id="ag-sem-cuerpo"><div class="ag-sem-rejilla" style="height:' + alto + 'px;--rowh:' + rowH + 'px">' +
    '<div class="ag-horas">' + Array.from({length: hasta - desde}, (_, k) => '<span style="top:' + (k * rowH) + 'px">' + String(desde + k).padStart(2, '0') + ':00</span>').join('') + '</div>' +
    dias.map(d => {
      const evs = (porDia[d] || []).filter(a => hm(a.horaInicio) !== null).map(a => {
        const s = hm(a.horaInicio);
        const e = hm(a.horaFin) !== null && hm(a.horaFin) > s ? hm(a.horaFin) : s + 60;
        return {a, s, e, lane:0};
      }).sort((x, y) => x.s - y.s || x.e - y.e);
      // Reparto en carriles para que no se pisen
      let grupo = [], finGrupo = 0, carriles = [];
      const cerrar = () => { grupo.forEach(g => { g.n = carriles.length; }); grupo = []; carriles = []; finGrupo = 0; };
      evs.forEach(ev => {
        if(grupo.length && ev.s >= finGrupo) cerrar();
        let l = carriles.findIndex(fin => fin <= ev.s);
        if(l === -1){ l = carriles.length; carriles.push(ev.e); } else carriles[l] = ev.e;
        ev.lane = l; grupo.push(ev); finGrupo = Math.max(finGrupo, ev.e);
      });
      cerrar();
      return '<div class="ag-col' + (d === hoy ? ' hoy' : '') + (diaCerrado(d) ? ' cerrado' : '') + '" data-fecha="' + d + '">' + evs.map(ev => {
        const top = (ev.s - desde * 60) / 60 * rowH;
        const h = Math.max(22, (ev.e - ev.s) / 60 * rowH - 2);
        return '<button type="button" class="ag-ev ' + (ev.a.estado === 'realizada' ? 'hecha ' : '') + (ev.a.prioridad || 'media') + marcaDec(ev.a) + '" data-fecha="' + d + '" title="' + aAttr(agTitulo(ev.a)) + '" style="top:' + top + 'px;height:' + h + 'px;left:' + (ev.lane / ev.n * 100) + '%;width:' + (100 / ev.n) + '%"><b><i class="ag-dot" style="background:' + colorUnidad(ev.a.unidadId) + '"></i>' + agRango(ev.a) + '</b><i>' + escapeHtml(agUnidadCorto(ev.a.unidadId)) + '</i><span>' + escapeHtml(ev.a.actividad) + '</span></button>';
      }).join('') + (d === hoy ? lineaAhora(desde, hasta, rowH) : '') + '</div>';
    }).join('') + '</div></div>';
  cont.innerHTML = html;
  const cuerpo = document.getElementById('ag-sem-cuerpo');
  if(cuerpo){
    const primera = dias.reduce((m, d) => (porDia[d] || []).reduce((mm, a) => hm(a.horaInicio) === null ? mm : Math.min(mm, hm(a.horaInicio)), m), 24 * 60);
    const objetivo = Math.min(primera === 24 * 60 ? 8 * 60 : primera, 8 * 60);
    cuerpo.scrollTop = Math.max(0, (objetivo - desde * 60) / 60 * rowH - 6);
  }
}

function lineaAhora(desde, hasta, rowH){
  const n = new Date();
  const m = n.getHours() * 60 + n.getMinutes();
  if(m < desde * 60 || m > hasta * 60) return '';
  return '<div class="ag-ahora" style="top:' + ((m - desde * 60) / 60 * rowH) + 'px"><i></i></div>';
}

function renderAgDia(){
  const cont = document.getElementById('ag-dia');
  const items = (agPorFecha()[agendaFechaSel] || []).slice();
  const unidad = agendaUnidadSel ? agUnidadCorto(agendaUnidadSel) : 'todas las dependencias';
  let html = '<div class="ag-dia-cab"><div><h3>' + escapeHtml(fmtDiaLargo(agendaFechaSel)) + '</h3><span>' + items.length + (items.length === 1 ? ' actividad' : ' actividades') + ' · ' + escapeHtml(unidad) + '</span></div>' +
    '<div class="ag-dia-botones">' +
      (!modoUnidad ? (diaCerrado(agendaFechaSel) ? '<button type="button" class="btn" data-dia-reabrir="' + agendaFechaSel + '">Reabrir este día</button>' : '<button type="button" class="btn" data-ag-cerrar-dia>🚫 Cerrar este día</button>') : '') +
      ((modoUnidad && diaCerrado(agendaFechaSel)) ? '' : '<button type="button" class="btn primary" data-ag-nueva>+ Nueva actividad</button>') + '</div></div>' +
    (diaCerrado(agendaFechaSel) ? '<div class="ag-cerrado-banner"><span>🚫</span><div><b>Día cerrado por el Despacho</b><small>' + escapeHtml(diaCerrado(agendaFechaSel).motivo || '') + (modoUnidad ? ' · No se pueden cargar actividades este día.' : ' · Las dependencias no pueden cargar actividades este día.') + '</small></div></div>' : (modoUnidad && agendaFechaSel >= ymd(new Date()) ? '<div class="ag-libre-banner"><span>✓</span><div><b>Día disponible</b><small>Puedes cargar actividades este día.</small></div></div>' : ''));
  if(!items.length){
    html += '<div class="empty-state" style="padding:30px;"><div class="icon">📅</div>No hay actividades este día.</div>';
  } else {
    html += '<div class="ag-dia-lista">' + items.map(a => {
      const pr = a.prioridad || 'media';
      const rep = reprogramandoId === a.id;
      let h = '<article class="ag-item ' + pr + (a.estado === 'realizada' ? ' hecha' : '') + '">' +
        '<div class="ag-hora">' + (a.horaInicio ? '<b>' + a.horaInicio + '</b>' + (a.horaFin ? '<small>' + a.horaFin + '</small>' : '') : '<small>Todo el día</small>') + '</div>' +
        '<div class="ag-info"><div class="ag-unidad"><i class="ag-dot" style="background:' + colorUnidad(a.unidadId) + '"></i>' + escapeHtml(nombreUnidad(a.unidadId)) + ' <span class="badge prio-' + pr + '">' + PRIORIDAD_LABEL[pr] + '</span></div>' +
        '<div class="ag-texto">' + escapeHtml(a.actividad) + '</div>';
      const lugar = a.ubicacion || (a.geo && a.geo.direccion) || '';
      if(lugar) h += '<div class="ag-ubic">📍 <button type="button" class="link-ubic" onclick="abrirRuta(' + a.id + ')" title="Toca para ver cómo llegar">' + escapeHtml(lugar) + '</button>' + (a.geo ? ' <span class="ag-geo">· ruta en el mapa</span>' : '') + '</div>';
      const tags = [];
      (Array.isArray(a.tipo) ? a.tipo : (a.tipo ? [a.tipo] : [])).forEach(t => tags.push('<span class="ag-tag">' + escapeHtml(TIPOS_ACTIVIDAD[t] || t) + '</span>'));
      if(a.origen === 'dependencia') tags.push('<span class="ag-tag dep">Cargada por la dependencia</span>');
      if(tags.length) h += '<div class="ag-tags">' + tags.join('') + '</div>';
      h += decisionHtml(a);
      if(a.contacto || a.contactoTel) h += '<div class="ag-det"><b>Contacto en el sitio:</b> ' + escapeHtml([a.contacto, a.contactoTel].filter(Boolean).join(' · ')) + '</div>';
      if(a.requerimientos) h += '<div class="ag-det"><b>Lo que requiere:</b> ' + escapeHtml(a.requerimientos) + '</div>';
      if(a.preparativos && Object.keys(a.preparativos).length) h += '<div class="ag-prep"><b>Preparativos del evento</b><dl>' +
        Object.keys(PREP_CAMPOS).filter(k => a.preparativos[k]).map(k => '<dt>' + escapeHtml(PREP_CAMPOS[k]) + '</dt><dd>' + escapeHtml(a.preparativos[k]) + '</dd>').join('') + '</dl></div>';
      if(a.historial && a.historial.length) h += '<div class="adi-historial">' + a.historial.map(x => '• ' + escapeHtml(x.accion)).join('<br>') + '</div>';
      h += '<div class="adi-acciones">' +
        '<button type="button" class="btn small" onclick="toggleAgendaEstado(' + a.id + ')">' + (a.estado === 'realizada' ? 'Marcar pendiente' : 'Marcar realizada') + '</button>' +
        '<button type="button" class="btn small" onclick="abrirFormAgenda(' + a.id + ')">Editar</button>' +
        '<button type="button" class="btn small" onclick="duplicarAgendaActividad(' + a.id + ')">Duplicar</button>' +
        '<button type="button" class="btn small" onclick="' + (rep ? 'cancelarReprogramar()' : 'iniciarReprogramar(' + a.id + ')') + '">' + (rep ? 'Cancelar' : 'Reprogramar') + '</button>' +
        '<button type="button" class="btn small reject" onclick="eliminarAgendaActividad(' + a.id + ')">Eliminar</button></div>';
      if(rep) h += '<div class="adi-reprogramar"><input type="date" id="reprog-fecha-' + a.id + '" value="' + a.fecha + '"><input type="text" id="reprog-motivo-' + a.id + '" placeholder="Motivo del cambio"><button type="button" class="btn small primary" onclick="confirmarReprogramar(' + a.id + ')">Confirmar</button></div>';
      return h + '</div></article>';
    }).join('') + '</div>';
  }
  cont.innerHTML = html;
}

function abrirFormAgenda(id){
  if(modoUnidad && !id && diaCerrado(agendaFechaSel)){ showToast('El Despacho cerró ese día: ' + (diaCerrado(agendaFechaSel).motivo || '') + '. Elige otra fecha.', 5000); return; }
  agendaEditId = id || null;
  const a = id ? AGENDAS.find(x => x.id === id) : null;
  document.getElementById('ag-form-titulo').textContent = a ? 'Editar actividad' : 'Nueva actividad';
  document.getElementById('ag-guardar').textContent = a ? 'Guardar cambios' : 'Agregar actividad';
  const selU = document.getElementById('ag-unidad');
  selU.value = a ? a.unidadId : (modoUnidad ? modoUnidad.unidadId : (agendaUnidadSel || ''));
  selU.disabled = !!modoUnidad;       // una dependencia solo carga actividades de ella misma
  document.getElementById('ag-unidad-campo').hidden = !!modoUnidad;  // ya es su propia dependencia, no hace falta mostrarlo
  document.getElementById('ag-fecha').value = a ? a.fecha : agendaFechaSel;
  document.getElementById('ag-inicio').value = a ? (a.horaInicio || '') : '';
  document.getElementById('ag-fin').value = a ? (a.horaFin || '') : '';
  document.getElementById('ag-actividad').value = a ? a.actividad : '';
  const tiposSel = a ? (Array.isArray(a.tipo) ? a.tipo : (a.tipo ? [a.tipo] : [])) : [];
  document.querySelectorAll('#ag-tipo-grupo input[type="checkbox"]').forEach(cb => { cb.checked = tiposSel.includes(cb.value); });
  document.getElementById('ag-prioridad').value = a ? (a.prioridad || 'media') : 'media';
  document.getElementById('ag-ubicacion').value = a ? (a.ubicacion || '') : '';
  document.getElementById('ag-contacto').value = a ? (a.contacto || '') : '';
  document.getElementById('ag-contacto-tel').value = a ? (a.contactoTel || '') : '';
  document.getElementById('ag-requer').value = a ? (a.requerimientos || '') : '';
  const prep = (a && a.preparativos) || {};
  document.querySelectorAll('#ag-prep-grupo [data-prep]').forEach(el => { el.value = prep[el.dataset.prep] || ''; });
  document.getElementById('ag-buscar-dir').value = '';
  document.getElementById('ag-resultados').innerHTML = '';
  document.getElementById('ag-mapa').classList.remove('grande');
  document.getElementById('ag-mapa-expandir').textContent = 'Agrandar mapa';
  document.getElementById('ag-error').textContent = '';
  actualizarAvisoDia();
  renderDiasLibres();
  abrirSheet('sheet-agenda');
  setTimeout(() => crearMapaFormulario(a && a.geo ? a.geo : null), 80);
}

let guardandoAgenda = false;
document.getElementById('form-agenda').addEventListener('submit', async (e) => {
  e.preventDefault();
  if(guardandoAgenda) return;
  const err = (m) => { document.getElementById('ag-error').textContent = m; };
  const unidadId = modoUnidad ? modoUnidad.unidadId : document.getElementById('ag-unidad').value;
  const fecha = document.getElementById('ag-fecha').value;
  const inicio = document.getElementById('ag-inicio').value;
  const fin = document.getElementById('ag-fin').value;
  const actividad = document.getElementById('ag-actividad').value.trim();
  if(!unidadId) return err('Elige la dependencia que realiza la actividad.');
  if(!fecha) return err('Elige la fecha.');
  if(modoUnidad && !agendaEditId && fecha < ymd(new Date())) return err('Ese día ya pasó. Elige hoy o uno de los días disponibles.');
  if(modoUnidad && diaCerrado(fecha)){
    const previa = agendaEditId ? AGENDAS.find(x => x.id === agendaEditId) : null;
    if(!(previa && previa.fecha === fecha)) return err('El Despacho cerró ese día: ' + (diaCerrado(fecha).motivo || '') + '. Elige otra fecha.');
  }
  if(actividad.length < 3) return err('Escribe qué se hará (mínimo 3 letras).');
  if(!inicio) return err('Escribe la hora de inicio.');
  const s = hm(inicio), en = fin ? hm(fin) : null;
  if(fin && en <= s) return err('La hora de fin debe ser después de la hora de inicio.');
  const tel = document.getElementById('ag-contacto-tel').value.trim();
  if(tel && cedulaNorm(tel).length < 7) return err('El teléfono de contacto debe tener al menos 7 números.');
  // La misma dependencia no puede tener dos actividades a la misma hora
  const e1 = en !== null ? en : s + 60;
  const choque = AGENDAS.find(a => a.id !== agendaEditId && a.unidadId === unidadId && a.fecha === fecha && hm(a.horaInicio) !== null &&
    s < (hm(a.horaFin) > hm(a.horaInicio) ? hm(a.horaFin) : hm(a.horaInicio) + 60) && hm(a.horaInicio) < e1);
  if(choque) return err('Esa dependencia ya tiene «' + choque.actividad + '» de ' + agRango(choque) + '. Cambia la hora.');
  // El punto del mapa debe ser un lugar real de Venezuela
  if(geoActual && !(geoActual.lat > 0.5 && geoActual.lat < 12.6 && geoActual.lng > -73.5 && geoActual.lng < -59.5)) return err('El punto marcado en el mapa no está en Venezuela. Márcalo otra vez.');

  const ubic = document.getElementById('ag-ubicacion').value.trim();
  const tiposElegidos = Array.from(document.querySelectorAll('#ag-tipo-grupo input[type="checkbox"]:checked')).map(cb => cb.value);
  const preparativos = {};
  document.querySelectorAll('#ag-prep-grupo [data-prep]').forEach(el => { const v = el.value.trim(); if(v) preparativos[el.dataset.prep] = v; });
  const datos = {unidadId, fecha, horaInicio:inicio, horaFin:fin || '', actividad,
    tipo:tiposElegidos, prioridad:document.getElementById('ag-prioridad').value, ubicacion:ubic,
    geo:geoActual ? {lat:geoActual.lat, lng:geoActual.lng, direccion:geoActual.direccion || ubic} : null,
    contacto:document.getElementById('ag-contacto').value.trim(), contactoTel:tel, requerimientos:document.getElementById('ag-requer').value.trim(),
    preparativos};
  let guardar;
  if(agendaEditId){
    const a = AGENDAS.find(x => x.id === agendaEditId);
    if(!a) return err('No se encontró la actividad.');
    if(modoUnidad && a.unidadId !== modoUnidad.unidadId) return err('Solo puedes editar actividades de tu dependencia.');
    const cambios = [];
    if(a.fecha !== fecha) cambios.push('fecha ' + fmtDate(a.fecha) + ' → ' + fmtDate(fecha));
    if((a.horaInicio || '') !== inicio || (a.horaFin || '') !== (fin || '')) cambios.push('hora ' + agRango(a) + ' → ' + agRango(datos));
    if(a.unidadId !== unidadId) cambios.push('dependencia');
    const hist = Array.isArray(a.historial) ? a.historial.slice() : [];
    if(cambios.length) hist.push({fecha:ahoraISO(), accion:'Editada: ' + cambios.join('; ')});
    guardar = Object.assign({}, a, datos, {historial:hist, actualizadoEn:ahoraISO()});
  } else {
    guardar = Object.assign({id:Date.now(), estado:'pendiente', creadoEn:ahoraISO(), historial:[],
      origen:modoUnidad ? 'dependencia' : 'despacho', creadoPor:(firebaseAuthInstance && firebaseAuthInstance.currentUser && firebaseAuthInstance.currentUser.email) || ''}, datos);
  }
  guardandoAgenda = true;
  const btn = document.getElementById('ag-guardar');
  btn.disabled = true;
  const eraEdicion = !!agendaEditId;
  // Se actualiza la copia local y se guarda; la agenda del Despacho la recibe en el mismo instante
  const idx = AGENDAS.findIndex(x => x.id === guardar.id);
  if(idx >= 0) AGENDAS[idx] = guardar; else AGENDAS.push(guardar);
  const ok = await agGuardarDoc(guardar);
  guardandoAgenda = false;
  btn.disabled = false;
  if(!ok){ err('No se pudo guardar. Revisa la conexión y vuelve a intentarlo.'); return; }
  agendaFechaSel = fecha;
  cerrarSheets();
  showToast(eraEdicion ? 'Actividad actualizada' : (modoUnidad ? 'Actividad cargada: ya la ve el Despacho' : 'Actividad agregada a la agenda'));
  agendaEditId = null;
  renderAgenda();
});

async function toggleAgendaEstado(id){
  const a = AGENDAS.find(a => a.id === id);
  if(!a) return;
  a.estado = a.estado === 'realizada' ? 'pendiente' : 'realizada';
  await agGuardarDoc(a);
  renderAgenda();
}

async function eliminarAgendaActividad(id){
  if(!confirm('¿Eliminar esta actividad de la agenda?')) return;
  const idx = AGENDAS.findIndex(a => a.id === id);
  if(idx === -1) return;
  AGENDAS.splice(idx, 1);
  await agBorrarDoc(id);
  renderAgenda();
}

async function duplicarAgendaActividad(id){
  const o = AGENDAS.find(a => a.id === id);
  if(!o) return;
  const copia = Object.assign({}, o, {id:Date.now(), estado:'pendiente', creadoEn:ahoraISO(), historial:[], actualizadoEn:undefined});
  delete copia.actualizadoEn;
  AGENDAS.push(copia);
  await agGuardarDoc(copia);
  showToast('Actividad duplicada. Edítala para cambiar la hora.');
  renderAgenda();
}

function iniciarReprogramar(id){ reprogramandoId = id; renderAgDia(); }
function cancelarReprogramar(){ reprogramandoId = null; renderAgDia(); }

async function confirmarReprogramar(id){
  const a = AGENDAS.find(a => a.id === id);
  if(!a) return;
  const nuevaFecha = document.getElementById('reprog-fecha-' + id).value;
  const motivo = document.getElementById('reprog-motivo-' + id).value.trim();
  if(!nuevaFecha){ showToast('Elige una fecha válida'); return; }
  if(!motivo){ showToast('Escribe el motivo del cambio'); return; }
  const fechaAnterior = a.fecha;
  a.fecha = nuevaFecha;
  if(!Array.isArray(a.historial)) a.historial = [];
  a.historial.push({fecha:ahoraISO(), accion:'Reprogramada del ' + fmtDate(fechaAnterior) + ' al ' + fmtDate(nuevaFecha) + '. Motivo: ' + motivo});
  reprogramandoId = null;
  agendaFechaSel = nuevaFecha;
  await agGuardarDoc(a);
  showToast('Actividad reprogramada');
  renderAgenda();
}

/* ============ EXPORTAR A CALENDARIO (.ics) ============
   Las horas se exportan como hora local "flotante" (sin huso), para que el calendario
   las muestre exactamente como están en la agenda. Sin hora = evento de todo el día. */
function fechaICS(f){ return f.replace(/-/g, ''); }
function sumarUnDia(f){ const d = new Date(f + 'T00:00:00'); d.setDate(d.getDate() + 1); return ymd(d); }
function escaparICS(s){ return String(s || '').replace(/\\/g,'\\\\').replace(/;/g,'\\;').replace(/,/g,'\\,').replace(/\n/g,'\\n'); }
function generarICS(actividades){
  const lineas = ['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//Despacho Digital//Agenda general//ES','CALSCALE:GREGORIAN'];
  const marca = new Date().toISOString().replace(/[-:]/g,'').split('.')[0] + 'Z';
  actividades.forEach(a => {
    lineas.push('BEGIN:VEVENT', 'UID:' + a.id + '@agenda-general', 'DTSTAMP:' + marca);
    const s = hm(a.horaInicio);
    if(s !== null){
      const e = hm(a.horaFin) !== null && hm(a.horaFin) > s ? hm(a.horaFin) : Math.min(s + 60, 23 * 60 + 59);
      lineas.push('DTSTART:' + fechaICS(a.fecha) + 'T' + minAHora(s).replace(':','') + '00', 'DTEND:' + fechaICS(a.fecha) + 'T' + minAHora(e).replace(':','') + '00');
    } else {
      lineas.push('DTSTART;VALUE=DATE:' + fechaICS(a.fecha), 'DTEND;VALUE=DATE:' + fechaICS(sumarUnDia(a.fecha)));
    }
    lineas.push('SUMMARY:' + escaparICS('[' + agUnidadCorto(a.unidadId) + '] ' + a.actividad));
    if(a.ubicacion) lineas.push('LOCATION:' + escaparICS(a.ubicacion));
    lineas.push('DESCRIPTION:' + escaparICS('Dependencia: ' + nombreUnidad(a.unidadId) + '\nPrioridad: ' + PRIORIDAD_LABEL[a.prioridad || 'media'] + '\n' + (a.estado === 'realizada' ? 'Realizada' : 'Pendiente')));
    lineas.push('END:VEVENT');
  });
  lineas.push('END:VCALENDAR');
  return lineas.join('\r\n');
}
function exportarAgendaICS(){
  _agUnidades = null;
  const actividades = agFiltradas();
  if(!actividades.length){ showToast('No hay actividades para exportar.'); return; }
  const blob = new Blob([generarICS(actividades)], { type: 'text/calendar;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'agenda-' + (agendaUnidadSel || 'general') + '-' + ymd(new Date()) + '.ics';
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  showToast('Agenda exportada — ábrela con Google Calendar, Outlook o el calendario del teléfono.');
}

/* ---- controles de la agenda ---- */
function agMover(dir){
  const f = agFecha();
  let n;
  if(agendaVista === 'mes') n = new Date(f.getFullYear(), f.getMonth() + dir, 1);
  else if(agendaVista === 'semana') n = new Date(f.getFullYear(), f.getMonth(), f.getDate() + 7 * dir);
  else n = new Date(f.getFullYear(), f.getMonth(), f.getDate() + dir);
  agendaFechaSel = ymd(n);
  reprogramandoId = null;
  renderAgenda();
}
document.getElementById('ag-prev').addEventListener('click', () => agMover(-1));
document.getElementById('ag-next').addEventListener('click', () => agMover(1));
document.getElementById('ag-hoy').addEventListener('click', () => { agendaFechaSel = ymd(new Date()); renderAgenda(); });
document.querySelectorAll('[data-ag-vista]').forEach(b => b.addEventListener('click', () => { agendaVista = b.dataset.agVista; reprogramandoId = null; renderAgenda(); }));
document.getElementById('agenda-unidad').addEventListener('change', (e) => { agendaUnidadSel = e.target.value; reprogramandoId = null; renderAgenda(); });
document.getElementById('agenda-exportar-ics').addEventListener('click', exportarAgendaICS);
document.getElementById('ag-nueva').addEventListener('click', () => abrirFormAgenda(null));
document.getElementById('view-agenda').addEventListener('click', (e) => {
  if(e.target.closest('[data-ag-nueva]')){ abrirFormAgenda(null); return; }
  const ir = e.target.closest('[data-fecha]');
  if(!ir) return;
  if(ir.closest('#ag-mes-grid') || ir.closest('#ag-semana')){
    agendaFechaSel = ir.dataset.fecha;
    agendaVista = 'dia';
    renderAgenda();
  }
});
document.getElementById('ag-mes-grid').addEventListener('keydown', (e) => {
  if(e.key !== 'Enter' && e.key !== ' ') return;
  const c = e.target.closest('.ag-celda');
  if(!c) return;
  e.preventDefault();
  agendaFechaSel = c.dataset.fecha;
  agendaVista = 'dia';
  renderAgenda();
});

/* ============ RELOJ Y AVISOS DE LA AGENDA ============
   El sistema mira la fecha y la hora de tu equipo. Dos horas antes de cada actividad aparece un aviso
   (tarjeta en pantalla + sonido + notificación del navegador si la activaste). Cada actividad avisa una sola vez.
   Los avisos funcionan mientras el sistema esté abierto en el navegador. */
const ALARMA_MIN = 120;
let alarmasVistas = null;
let sonidoCtx = null;
let tituloOriginal = document.title;

function claveAlarmas(){
  const u = firebaseAuthInstance && firebaseAuthInstance.currentUser;
  return 'despacho-alarmas-' + (u ? u.email : 'local');
}
function cargarAlarmas(){
  try{ alarmasVistas = new Set(JSON.parse(localStorage.getItem(claveAlarmas()) || '[]')); }
  catch(e){ alarmasVistas = new Set(); }
}
function guardarAlarmas(){
  try{ localStorage.setItem(claveAlarmas(), JSON.stringify(Array.from(alarmasVistas).slice(-500))); }catch(e){}
}
function inicioDe(a){
  if(!a || !a.fecha || !/^\d{2}:\d{2}$/.test(a.horaInicio || '')) return null;
  const f = a.fecha.split('-').map(Number), h = a.horaInicio.split(':').map(Number);
  const d = new Date(f[0], f[1] - 1, f[2], h[0], h[1]);
  return isNaN(d.getTime()) ? null : d;
}
function finDe(a){
  const ini = inicioDe(a);
  if(!ini) return null;
  const m = hm(a.horaFin);
  const s = hm(a.horaInicio);
  const dur = m !== null && m > s ? (m - s) : 60;
  return new Date(ini.getTime() + dur * 60000);
}
function textoFalta(ms){
  const m = Math.round(ms / 60000);
  if(m < 1) return 'menos de 1 minuto';
  if(m < 60) return m + (m === 1 ? ' minuto' : ' minutos');
  const h = Math.floor(m / 60), r = m % 60;
  return h + (h === 1 ? ' hora' : ' horas') + (r ? ' y ' + r + ' min' : '');
}
function horaCorta(d){ return d.toLocaleTimeString('es-VE', {hour:'numeric', minute:'2-digit'}); }

// Actividades que vienen (o están en curso) dentro de las próximas "horas"
function proximasActividades(horas){
  const ahora = Date.now();
  return AGENDAS.filter(a => a.estado !== 'realizada').map(a => ({a, ini:inicioDe(a), fin:finDe(a)}))
    .filter(x => x.ini && x.fin && x.fin.getTime() > ahora && x.ini.getTime() - ahora <= horas * 3600000)
    .sort((x, y) => x.ini - y.ini);
}

function sonidoAviso(){
  try{
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if(!Ctx) return;
    const ctx = sonidoCtx || (sonidoCtx = new Ctx());
    if(ctx.state === 'suspended') ctx.resume();
    [660, 880, 660].forEach((f, i) => {
      const o = ctx.createOscillator(), g = ctx.createGain();
      const t = ctx.currentTime + i * 0.25;
      o.type = 'sine'; o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.22, t + 0.03);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.5);
      o.connect(g); g.connect(ctx.destination);
      o.start(t); o.stop(t + 0.55);
    });
  }catch(e){ /* sin sonido: el aviso en pantalla igual sale */ }
}

function contenedorAlarmas(){
  let c = document.getElementById('alarmas');
  if(!c){
    c = document.createElement('div');
    c.id = 'alarmas';
    c.setAttribute('aria-live', 'assertive');
    document.body.appendChild(c);
  }
  return c;
}

function mostrarTarjetaAlarma(a, faltaMs, k){
  const ini = inicioDe(a) || new Date();
  _agUnidades = null;
  const lugar = a.ubicacion || (a.geo && a.geo.direccion) || '';
  const el = document.createElement('div');
  el.className = 'alarma';
  el.setAttribute('role', 'alert');
  el.innerHTML = '<div class="alarma-ico">⏰</div>' +
    '<div class="alarma-txt"><span class="alarma-falta">' + (faltaMs > 0 ? 'Empieza en ' + textoFalta(faltaMs) : 'Empieza ahora') + '</span>' +
    '<b>' + escapeHtml(a.actividad) + '</b>' +
    '<span class="alarma-det">🏛 ' + escapeHtml(agUnidadCorto(a.unidadId)) + ' · 🕒 ' + escapeHtml(agRango(a)) + (lugar ? ' · 📍 ' + escapeHtml(lugar) : '') + '</span>' +
    '<span class="alarma-botones"><button type="button" class="btn small primary" data-alarma-ver>Ver en la agenda</button>' +
    (a.geo ? '<button type="button" class="btn small" data-alarma-ruta>Cómo llegar</button>' : '') + '</span></div>' +
    '<button type="button" class="btn-icono alarma-x" data-alarma-cerrar aria-label="Cerrar aviso">×</button>';
  el.addEventListener('click', (e) => {
    if(e.target.closest('[data-alarma-cerrar]')){ el.remove(); return; }
    if(e.target.closest('[data-alarma-ver]')){
      agendaFechaSel = a.fecha; agendaVista = 'dia';
      if(!document.getElementById('view-agenda').classList.contains('active')) irAVista('agenda');
      renderAgenda();
      el.remove();
      return;
    }
    if(e.target.closest('[data-alarma-ruta]')){ abrirRuta(a.id); }
  });
  const cont = contenedorAlarmas();
  cont.prepend(el);
  while(cont.children.length > 4) cont.lastChild.remove();
}

function notificarNavegador(a, faltaMs, k){
  try{
    if(!('Notification' in window) || Notification.permission !== 'granted') return;
    _agUnidades = null;
    const n = new Notification('⏰ ' + (faltaMs > 0 ? 'En ' + textoFalta(faltaMs) : 'Ahora') + ': ' + a.actividad, {
      body: agUnidadCorto(a.unidadId) + ' · ' + agRango(a) + ((a.ubicacion || (a.geo && a.geo.direccion)) ? '\n📍 ' + (a.ubicacion || a.geo.direccion) : ''),
      tag: k, requireInteraction: true, icon: 'assets/logo-gobernacion-banner.png'
    });
    n.onclick = () => { window.focus(); agendaFechaSel = a.fecha; agendaVista = 'dia'; irAVista('agenda'); renderAgenda(); n.close(); };
  }catch(e){ /* algunos navegadores solo permiten notificaciones desde un service worker */ }
}

function parpadeoTitulo(texto){
  if(!document.hidden) return;
  document.title = '⏰ ' + texto;
  const quitar = () => { document.title = tituloOriginal; window.removeEventListener('focus', quitar); };
  window.addEventListener('focus', quitar);
}

function dispararAlarma(a, faltaMs, k){
  mostrarTarjetaAlarma(a, faltaMs, k);
  sonidoAviso();
  notificarNavegador(a, faltaMs, k);
  parpadeoTitulo('Aviso: ' + a.actividad);
}

function revisarAlarmas(){
  if(!alarmasVistas) cargarAlarmas();
  const ahora = Date.now();
  let cambio = false;
  AGENDAS.forEach(a => {
    if(a.estado === 'realizada') return;
    const ini = inicioDe(a);
    if(!ini) return;
    const falta = ini.getTime() - ahora;
    if(falta <= -60000 || falta > ALARMA_MIN * 60000) return;     // todavía no toca, o ya empezó hace rato
    const k = a.id + '|' + a.fecha + '|' + a.horaInicio;         // si cambia la hora, vuelve a avisar
    if(alarmasVistas.has(k)) return;
    alarmasVistas.add(k);
    cambio = true;
    dispararAlarma(a, falta, k);
  });
  if(cambio) guardarAlarmas();
}

function relojTick(){
  const reloj = document.getElementById('ag-reloj-hora');
  if(!reloj) return;
  const ahora = new Date();
  const f = ahora.toLocaleDateString('es-VE', {weekday:'long', day:'numeric', month:'long'});
  reloj.textContent = f.charAt(0).toUpperCase() + f.slice(1) + ' · ' + horaCorta(ahora);
  const prox = proximasActividades(24);
  const btn = document.getElementById('ag-proximo');
  if(prox.length){
    const x = prox[0];
    const enCurso = x.ini.getTime() <= ahora.getTime();
    _agUnidades = null;
    btn.hidden = false;
    btn.className = 'ag-proximo' + (enCurso ? ' curso' : '');
    btn.textContent = (enCurso ? 'En curso: ' : 'Próxima en ' + textoFalta(x.ini.getTime() - ahora.getTime()) + ': ') + x.a.horaInicio + ' ' + agUnidadCorto(x.a.unidadId);
    btn.dataset.fecha = x.a.fecha;
  } else btn.hidden = true;
  const n = document.getElementById('ag-campana-n');
  if(n){ n.textContent = prox.length; n.hidden = !prox.length; }
}

function tickAvisos(){
  if(typeof appDataCargada === 'undefined' || !appDataCargada) return;
  relojTick();
  revisarAlarmas();
}
setInterval(tickAvisos, 20000);
document.addEventListener('visibilitychange', () => { if(!document.hidden) tickAvisos(); });

/* ---- panel de avisos (campana) ---- */
function renderPanelAvisos(){
  const cont = document.getElementById('avisos-cuerpo');
  const permiso = ('Notification' in window) ? Notification.permission : 'no';
  let estado;
  if(permiso === 'granted') estado = '<div class="avisos-estado ok">✓ Avisos del navegador activados</div>';
  else if(permiso === 'denied') estado = '<div class="avisos-estado err">Los avisos del navegador están bloqueados. Actívalos con el candado de la barra de direcciones. Mientras tanto verás la tarjeta y oirás el sonido dentro del sistema.</div>';
  else if(permiso === 'default') estado = '<div class="avisos-estado"><span>Activa los avisos para que el navegador te notifique aunque estés en otra pestaña.</span><button type="button" class="btn small primary" id="avisos-activar">Activar avisos</button></div>';
  else estado = '<div class="avisos-estado err">Este navegador no permite notificaciones. Verás la tarjeta y oirás el sonido dentro del sistema.</div>';
  _agUnidades = null;
  const prox = proximasActividades(48);
  cont.innerHTML = estado +
    '<p class="avisos-nota">Recibes un aviso <b>2 horas antes</b> de cada actividad, mientras el sistema esté abierto.</p>' +
    '<h4 class="ar-sec">Próximas 48 horas <span>' + prox.length + '</span></h4>' +
    (prox.length ? prox.map(x => {
      const aviso = new Date(x.ini.getTime() - ALARMA_MIN * 60000);
      const yaAviso = alarmasVistas && alarmasVistas.has(x.a.id + '|' + x.a.fecha + '|' + x.a.horaInicio);
      return '<div class="aviso-fila"><div class="aviso-hora"><b>' + escapeHtml(x.a.horaInicio) + '</b><small>' + escapeHtml(fmtDate(x.a.fecha)) + '</small></div>' +
        '<div class="aviso-info"><b>' + escapeHtml(x.a.actividad) + '</b><small>' + escapeHtml(agUnidadCorto(x.a.unidadId)) + '</small></div>' +
        '<div class="aviso-cuando">' + (x.ini <= new Date() ? 'En curso' : 'en ' + textoFalta(x.ini - Date.now())) + '<small>' + (yaAviso ? 'ya se avisó' : 'aviso a las ' + horaCorta(aviso)) + '</small></div></div>';
    }).join('') : '<p class="per-vacio">No hay actividades en las próximas 48 horas.</p>') +
    '<div class="form-actions"><button type="button" class="btn" id="avisos-probar">🔔 Probar un aviso</button></div>';
}
document.getElementById('ag-campana').addEventListener('click', () => { if(!alarmasVistas) cargarAlarmas(); renderPanelAvisos(); abrirSheet('sheet-avisos'); });
document.getElementById('sheet-avisos').addEventListener('click', async (e) => {
  if(e.target.closest('#avisos-activar')){
    try{ await Notification.requestPermission(); }catch(err){}
    renderPanelAvisos();
  }
  if(e.target.closest('#avisos-probar')){
    const demo = {id:'prueba', unidadId:agendaUnidadSel || 'org-fundesta', fecha:ymd(new Date()), horaInicio:horaCorta(new Date(Date.now() + 2 * 3600000)).replace(/\s?[ap]\.?\s?m\.?/i, ''), actividad:'Así se verá el aviso de una actividad', estado:'pendiente'};
    const ahora = new Date(Date.now() + 2 * 3600000);
    demo.horaInicio = String(ahora.getHours()).padStart(2, '0') + ':' + String(ahora.getMinutes()).padStart(2, '0');
    dispararAlarma(demo, 2 * 3600000, 'prueba|' + Date.now());
  }
});
document.getElementById('ag-proximo').addEventListener('click', (e) => {
  const f = e.currentTarget.dataset.fecha;
  if(f){ agendaFechaSel = f; agendaVista = 'dia'; renderAgenda(); }
});

/* ============ ESTADÍSTICAS: dinero, tiempos de respuesta y a quién no se le ha respondido ============
   Todo se calcula en vivo con los datos reales del sistema (peticiones, documentos, ayudas y presupuesto). */
let esTab = 'panorama';
let esDineroVista = 'perdida';   // dentro de Dinero: dinero recibido y pérdida, o presupuesto por área
let esPeriodo = 30;          // días; 0 = todo
let esAnimar = true;
let esCsv = {nombre:'estadisticas', filas:[]};
const MS_DIA = 86400000;
const ES_COLOR = {gold:'#0A3FA8', azul:'#4A86E0', verde:'#A9CBF4', gris:'#C9D8EE', rojo:'#D0112B', blanco:'#FFFFFF', claro:'#DCE8F8'};

function esMs(iso){
  const d = parseFecha(iso);
  const t = d ? d.getTime() : NaN;
  return isNaN(t) ? null : t;
}
function fmtDias(d){
  if(d === null || d === undefined || isNaN(d)) return '—';
  if(d < 1) return Math.max(1, Math.round(d * 24)) + ' h';
  const r = Math.round(d * 10) / 10;
  return (Number.isInteger(r) ? r : r.toFixed(1)) + ' d';
}
function mediana(a){
  if(!a.length) return null;
  const s = a.slice().sort((x, y) => x - y);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
function promedio(a){ return a.length ? a.reduce((s, x) => s + x, 0) / a.length : null; }
function esDecisionMs(d){
  const h = d.historial || [];
  for(let i = h.length - 1; i >= 0; i--) if(/por el Gobernador/i.test(h[i].accion || '')) return esMs(h[i].fecha);
  return null;
}

function esDatos(){
  const ahora = Date.now();
  const desde = esPeriodo ? ahora - esPeriodo * MS_DIA : 0;
  const pets = PETICIONES.map(p => ({p, t0:esMs(p.fecha), t1:p.fechaRespuesta ? esMs(p.fechaRespuesta) : null}));
  const respondidas = pets.filter(x => x.t0 !== null && x.t1 !== null && x.t1 >= desde);
  const tiemposResp = respondidas.map(x => (x.t1 - x.t0) / MS_DIA).filter(d => d >= 0);
  const sinResp = pets.filter(x => x.p.estado === 'recibida' || x.p.estado === 'en_atencion')
    .map(x => ({p:x.p, dias:x.t0 !== null ? Math.max(0, (ahora - x.t0) / MS_DIA) : 0})).sort((a, b) => b.dias - a.dias);
  const docs = DOCS.map(d => ({d, t0:esMs(d.recibido), t1:esDecisionMs(d)}));
  const decididos = docs.filter(x => x.t0 !== null && x.t1 !== null && x.t1 >= desde);
  const tiemposDoc = decididos.map(x => (x.t1 - x.t0) / MS_DIA).filter(d => d >= 0);
  const pendDocs = DOCS.filter(d => d.estado === 'en_despacho').map(d => ({d, dias:Math.max(0, (ahora - (esMs(d.recibido) || ahora)) / MS_DIA)})).sort((a, b) => b.dias - a.dias);
  const ayudasPend = AYUDAS.filter(a => a.estado === 'pendiente').map(a => ({a, dias:Math.max(0, (ahora - (esMs(a.fecha) || ahora)) / MS_DIA)})).sort((a, b) => b.dias - a.dias);
  const ayudasEj = AYUDAS.filter(a => a.estado === 'ejecutada' && (esMs(a.fecha) || 0) >= desde);
  const units = getAllUnits();
  const asignado = units.reduce((s, u) => s + u.presupuestoAsignado, 0);
  const ejecutado = units.reduce((s, u) => s + presupuestoEjecutado(u), 0);
  const comprometido = units.reduce((s, u) => s + presupuestoComprometido(u), 0);
  return {ahora, desde, pets, respondidas, tiemposResp, sinResp, docs, decididos, tiemposDoc, pendDocs, ayudasPend, ayudasEj, units, asignado, ejecutado, comprometido};
}

/* ---- piezas visuales ---- */
function esKpi(titulo, valor, fmt, detalle, tono){
  return '<article class="es-kpi" data-tono="' + (tono || '') + '"><span class="es-kpi-t">' + escapeHtml(titulo) + '</span>' +
    '<b class="es-kpi-v" data-count="' + (valor === null ? '' : valor) + '" data-fmt="' + fmt + '">' + esFormato(valor, fmt) + '</b>' +
    '<small>' + detalle + '</small></article>';
}
function esFormato(v, fmt){
  if(v === null || v === undefined || isNaN(v)) return '—';
  if(fmt === 'money') return fmtMoney(v);
  if(fmt === 'dias') return fmtDias(v);
  if(fmt === 'pct') return v.toFixed(1) + '%';
  if(fmt === 'bs') return fmtBs(v, 0);
  if(fmt === 'tasa') return fmtTasa(v);
  return Math.round(v).toLocaleString('en-US');
}
function esPanel(titulo, sub, cuerpo, clase){
  return '<section class="es-panel ' + (clase || '') + '"><header><h3>' + escapeHtml(titulo) + '</h3>' + (sub ? '<p>' + sub + '</p>' : '') + '</header><div class="es-cuerpo">' + cuerpo + '</div></section>';
}
// Barras verticales (1 o 2 series). items: [{label, v:[a,b]}]
function esBarras(items, series){
  const max = Math.max(1, ...items.map(i => Math.max(...i.v))) * 1.1;
  const leyenda = '<div class="es-leyenda">' + series.map(s => '<span><i style="background:' + s.color + '"></i>' + escapeHtml(s.nombre) + '</span>').join('') + '</div>';
  return leyenda + '<div class="es-barras" style="--n:' + items.length + '">' + items.map(it =>
    '<div class="es-col" title="' + aAttr(it.label + ' · ' + series.map((s, k) => s.nombre + ': ' + (s.fmt ? s.fmt(it.v[k]) : it.v[k])).join(' · ')) + '">' +
    '<div class="es-pilares">' + it.v.map((val, k) => '<span class="es-pilar" style="height:' + (val / max * 100) + '%;background:' + series[k].color + '"><em>' + (val ? (series[k].fmt ? series[k].fmt(val) : val) : '') + '</em></span>').join('') + '</div>' +
    '<span class="es-eje">' + escapeHtml(it.label) + '</span></div>').join('') + '</div>';
}
function esDonut(partes, centro, etiqueta){
  const total = partes.reduce((s, p) => s + p.v, 0) || 1;
  let acum = 0;
  const arcos = partes.map(p => {
    const r = p.v / total * 100;
    const el = '<circle cx="62" cy="62" r="47" pathLength="100" fill="none" stroke="' + p.color + '" stroke-width="14" stroke-dasharray="' + Math.max(0, r - 1.2) + ' 100" stroke-dashoffset="' + (-acum) + '"><title>' + escapeHtml(p.label) + ': ' + p.v + '</title></circle>';
    acum += r;
    return el;
  }).join('');
  return '<div class="es-donut"><div class="es-anillo"><svg viewBox="0 0 124 124" aria-hidden="true"><circle cx="62" cy="62" r="47" fill="none" stroke="#E3EEFB" stroke-width="14"/><g transform="rotate(-90 62 62)">' + arcos + '</g></svg>' +
    '<div class="es-anillo-c"><b>' + centro + '</b><span>' + escapeHtml(etiqueta) + '</span></div></div>' +
    '<ul class="es-donut-lista">' + partes.map(p => '<li><i style="background:' + p.color + '"></i><span>' + escapeHtml(p.label) + '</span><b>' + p.v + '</b></li>').join('') + '</ul></div>';
}
function esHBarras(filas){
  return '<div class="es-hbarras">' + filas.map(f => {
    const total = f.partes.reduce((s, p) => s + Math.max(0, p.v), 0) || 1;
    return '<div class="es-hfila"><span class="es-hnombre" title="' + aAttr(f.label) + '">' + escapeHtml(f.label) + '</span>' +
      '<span class="es-hpista">' + f.partes.map(p => '<i style="width:' + (Math.max(0, p.v) / total * 100) + '%;background:' + p.color + '" title="' + aAttr(p.nombre + ': ' + fmtMoney(p.v)) + '"></i>').join('') + '</span>' +
      '<b>' + escapeHtml(f.texto) + '</b></div>';
  }).join('') + '</div>';
}
function esBuckets(d){
  // 6 grupos (7 días: uno por día). Fin = ahora.
  const n = esPeriodo === 7 ? 7 : 6;
  let desde = d.desde;
  if(!desde){
    const ts = d.pets.map(x => x.t0).concat(d.docs.map(x => x.t0)).filter(t => t !== null);
    desde = ts.length ? Math.min(...ts) : d.ahora - 30 * MS_DIA;
  }
  const tam = Math.max(MS_DIA, (d.ahora - desde) / n);
  const b = Array.from({length:n}, (_, i) => ({ini:desde + i * tam, fin:desde + (i + 1) * tam, llegaron:0, resueltos:0, dinero:0}));
  const poner = (t, campo, v) => { if(t === null || t < desde || t > d.ahora) return; const i = Math.min(n - 1, Math.floor((t - desde) / tam)); b[i][campo] += v; };
  d.pets.forEach(x => { poner(x.t0, 'llegaron', 1); poner(x.t1, 'resueltos', 1); });
  d.docs.forEach(x => { poner(x.t0, 'llegaron', 1); poner(x.t1, 'resueltos', 1); });
  d.ayudasEj.forEach(a => poner(esMs(a.fecha), 'dinero', a.monto));
  b.forEach(x => { x.label = new Date(x.fin - 1).toLocaleDateString('es-VE', {day:'numeric', month:'short'}); });
  return b;
}

/* ---- pestañas: cada una cabe en una sola pantalla y explica con palabras sencillas ---- */
function esEnPalabras(html){ return '<p class="es-resumen">' + html + '</p>'; }
function esPlural(n, s, p){ return n + ' ' + (n === 1 ? s : p); }

function esPanorama(d){
  const masVieja = d.sinResp[0];
  const pctRapido = d.tiemposResp.length ? d.tiemposResp.filter(x => x <= 7).length / d.tiemposResp.length * 100 : null;
  const venc = d.pendDocs.filter(x => isOverdue(x.d)).length;
  const pctEj = d.asignado ? d.ejecutado / d.asignado * 100 : 0;
  const montoAy = d.ayudasEj.reduce((s, a) => s + a.monto, 0);
  const buckets = esBuckets(d);
  esCsv = {nombre:'estadisticas-panorama', filas:[['Indicador','Valor'],
    ['Peticiones sin respuesta', d.sinResp.length], ['Petición más antigua sin respuesta (días)', masVieja ? Math.round(masVieja.dias) : 0],
    ['Tiempo medio de respuesta a peticiones (días)', d.tiemposResp.length ? promedio(d.tiemposResp).toFixed(1) : ''],
    ['Respondidas en 7 días o menos (%)', pctRapido === null ? '' : pctRapido.toFixed(1)],
    ['Documentos por decidir en la Bandeja', d.pendDocs.length], ['Documentos vencidos', venc],
    ['Ayudas entregadas en el periodo (USD)', montoAy], ['Presupuesto ejecutado (%)', pctEj.toFixed(1)]]};
  const atencion = d.sinResp.slice(0, 5).map(x => ({tipo:'Petición', t:personaLink(x.p.cedula, nombreCompletoPeticion(x.p).trim()), s:escapeHtml(x.p.asunto), dias:x.dias}))
    .concat(d.pendDocs.filter(x => isOverdue(x.d)).slice(0, 5).map(x => ({tipo:'Documento vencido', t:'<span class="es-doc">' + escapeHtml(x.d.tracking) + '</span>', s:escapeHtml(x.d.asunto), dias:x.dias})))
    .sort((a, b) => b.dias - a.dias).slice(0, 6);
  const frase = (d.sinResp.length ? 'Hay <b>' + esPlural(d.sinResp.length, 'petición', 'peticiones') + '</b> sin respuesta' + (masVieja ? ' (la más antigua lleva <b>' + fmtDias(masVieja.dias) + '</b>)' : '') : 'No hay peticiones sin respuesta') +
    ' y <b>' + esPlural(d.pendDocs.length, 'documento', 'documentos') + '</b> esperando al Gobernador. Se ha ejecutado el <b>' + pctEj.toFixed(1) + '%</b> del presupuesto.';
  return esEnPalabras(frase) +
    '<div class="es-kpis cuatro">' +
    esKpi('Peticiones sin respuesta', d.sinResp.length, 'num', masVieja ? 'la más antigua lleva <b>' + fmtDias(masVieja.dias) + '</b>' : 'todo al día', d.sinResp.length ? 'alerta' : 'ok') +
    esKpi('Tiempo en responder', d.tiemposResp.length ? promedio(d.tiemposResp) : null, 'dias', d.tiemposResp.length ? Math.round(pctRapido) + '% se responde en 7 días' : 'sin respuestas en el periodo', 'gold') +
    esKpi('Por decidir (Gobernador)', d.pendDocs.length, 'num', venc ? '<b>' + esPlural(venc, 'vencido', 'vencidos') + '</b>' : 'ninguno vencido', venc ? 'alerta' : '') +
    esKpi('Presupuesto ejecutado', pctEj, 'pct', fmtMoney(d.ejecutado) + ' de ' + fmtMoney(d.asignado), pctEj >= 95 ? 'alerta' : '') +
    '</div><div class="es-fila dos">' +
    esPanel('Lo que llegó y lo que se resolvió', 'Peticiones y documentos, en el periodo elegido', esBarras(buckets.map(b => ({label:b.label, v:[b.llegaron, b.resueltos]})), [{nombre:'Llegaron', color:ES_COLOR.gold}, {nombre:'Resueltos', color:ES_COLOR.verde}])) +
    esPanel('Necesita atención ahora', 'Lo más atrasado, primero', atencion.length ? '<ul class="es-atencion">' + atencion.map(a =>
      '<li><span class="es-etiqueta">' + a.tipo + '</span><span class="es-texto"><b>' + a.t + '</b><small>' + a.s + '</small></span><b class="es-dias ' + (a.dias >= 7 ? 'rojo' : '') + '">' + fmtDias(a.dias) + '</b></li>').join('') + '</ul>' : '<p class="es-vacio">Nada atrasado. Todo está al día.</p>') +
    '</div>';
}

function esPresupuesto(d){
  const unidades = d.units.filter(u => u.presupuestoAsignado > 0);
  const porFuente = Object.keys(FUENTE_LABELS).map(f => ({f, total:AYUDAS.filter(a => a.fuente === f).reduce((s, a) => s + a.monto, 0), ej:AYUDAS.filter(a => a.fuente === f && a.estado === 'ejecutada').reduce((s, a) => s + a.monto, 0)}));
  const maxF = Math.max(1, ...porFuente.map(x => x.total));
  const partidas = PARTIDAS.filter(p => p.estado === 'pendiente');
  const montoPart = partidas.reduce((s, p) => s + p.montoSolicitado, 0);
  const disponible = d.asignado - d.ejecutado - d.comprometido;
  const meses = [];
  for(let i = 5; i >= 0; i--){
    const f = new Date(); f.setDate(1); f.setMonth(f.getMonth() - i);
    meses.push({label:f.toLocaleDateString('es-VE', {month:'short'}), a:f.getFullYear(), m:f.getMonth(), v:0});
  }
  AYUDAS.filter(a => a.estado === 'ejecutada').forEach(a => { const t = esMs(a.fecha); if(t === null) return; const dt = new Date(t); const x = meses.find(k => k.a === dt.getFullYear() && k.m === dt.getMonth()); if(x) x.v += a.monto; });
  const totalAy = AYUDAS.filter(a => a.estado === 'ejecutada').reduce((s, a) => s + a.monto, 0);
  esCsv = {nombre:'estadisticas-dinero', filas:[['Dependencia','Asignado (USD)','Ejecutado (USD)','Comprometido (USD)','Disponible (USD)']].concat(unidades.map(u => [u.isSub ? u.nombre + ' (' + u.parentNombre + ')' : u.nombre, u.presupuestoAsignado, presupuestoEjecutado(u), presupuestoComprometido(u), presupuestoDisponible(u)]))
    .concat([[], ['Ayudas por fuente','Total (USD)','Ejecutado (USD)']], porFuente.map(x => [FUENTE_LABELS[x.f], x.total, x.ej]))};
  const frase = 'De <b>' + fmtMoney(d.asignado) + '</b> asignados se han ejecutado <b>' + fmtMoney(d.ejecutado) + '</b> (' + (d.asignado ? (d.ejecutado / d.asignado * 100).toFixed(1) : 0) + '%) y quedan <b>' + fmtMoney(disponible) + '</b> disponibles.' + (partidas.length ? ' Hay <b>' + esPlural(partidas.length, 'partida', 'partidas') + '</b> por autorizar (' + fmtMoney(montoPart) + ').' : '');
  return '<div class="tasa-top">' + esEnPalabras(frase) + '<div class="tasa-acciones">' + esDineroSeg() + '</div></div>' +
    '<div class="es-kpis cuatro">' +
    esKpi('Asignado', d.asignado, 'money', 'presupuesto de todas las áreas', '') +
    esKpi('Ejecutado', d.ejecutado, 'money', 'ya gastado', 'gold') +
    esKpi('Reservado', d.comprometido, 'money', 'contrataciones en proceso', '') +
    esKpi('Disponible', disponible, 'money', 'lo que aún se puede usar', 'ok') +
    '</div><div class="es-fila tres">' +
    esPanel('Cómo va cada área', 'Lo ejecutado frente a lo asignado', '<div class="es-leyenda"><span><i style="background:' + ES_COLOR.gold + '"></i>Ejecutado</span><span><i style="background:' + ES_COLOR.azul + '"></i>Reservado</span><span><i style="background:#D5E3F7"></i>Disponible</span></div>' +
      esHBarras(unidades.map(u => ({label:u.isSub ? u.nombre + ' (' + u.parentNombre + ')' : u.nombre, texto:fmtMoney(presupuestoEjecutado(u)) + ' / ' + fmtMoney(u.presupuestoAsignado), partes:[{nombre:'Ejecutado', v:presupuestoEjecutado(u), color:ES_COLOR.gold}, {nombre:'Reservado', v:presupuestoComprometido(u), color:ES_COLOR.azul}, {nombre:'Disponible', v:Math.max(0, presupuestoDisponible(u)), color:'#D5E3F7'}]})))) +
    esPanel('Ayudas por mes', 'Entregadas: ' + fmtMoney(totalAy), esBarras(meses.map(m => ({label:m.label, v:[m.v]})), [{nombre:'USD entregados', color:ES_COLOR.gold, fmt:fmtMoney}])) +
    esPanel('De dónde sale el dinero', 'Fuente de las ayudas', '<div class="es-leyenda"><span><i style="background:' + ES_COLOR.gold + '"></i>Entregado</span><span><i style="background:#D5E3F7"></i>Pendiente</span></div><div class="es-hbarras vertical">' + porFuente.map(x =>
      '<div class="es-hfila apilada"><span class="es-hnombre" title="' + aAttr(FUENTE_LABELS[x.f]) + '">' + escapeHtml(FUENTE_LABELS[x.f]) + '</span><b>' + fmtMoney(x.total) + '</b><span class="es-hpista"><i style="width:' + (x.ej / maxF * 100) + '%;background:' + ES_COLOR.gold + '"></i><i style="width:' + ((x.total - x.ej) / maxF * 100) + '%;background:#D5E3F7"></i></span></div>').join('') + '</div>') +
    '</div>';
}

function esRespuesta(d){
  const t = d.tiemposResp;
  const rangos = [['0–2 d', 2], ['3–7 d', 7], ['8–15 d', 15], ['16–30 d', 30], ['+30 d', Infinity]];
  const conteo = rangos.map(() => 0);
  t.forEach(x => { const i = rangos.findIndex(r => x <= r[1]); conteo[i === -1 ? rangos.length - 1 : i]++; });
  const histo = rangos.map((r, i) => ({label:r[0], v:[conteo[i]]}));
  const porEnte = {};
  d.pets.forEach(x => {
    const k = x.p.organismoId || '__none';
    const e = porEnte[k] || (porEnte[k] = {nombre:x.p.organismoId ? nombreUnidad(x.p.organismoId) : 'Sin ente asignado', total:0, resp:0, sin:0, tiempos:[]});
    e.total++;
    if(x.p.estado === 'recibida' || x.p.estado === 'en_atencion') e.sin++;
    else { e.resp++; if(x.t0 !== null && x.t1 !== null && x.t1 >= x.t0) e.tiempos.push((x.t1 - x.t0) / MS_DIA); }
  });
  const entes = Object.values(porEnte).sort((a, b) => b.sin - a.sin || b.total - a.total);
  const estados = ['recibida', 'en_atencion', 'respondida', 'archivada'].map((k, i) => ({label:PETICION_ESTADO_LABELS[k], v:PETICIONES.filter(p => p.estado === k).length, color:[ES_COLOR.gold, ES_COLOR.azul, ES_COLOR.verde, ES_COLOR.gris][i]}));
  esCsv = {nombre:'estadisticas-respuesta', filas:[['Ente','Peticiones','Respondidas','Sin respuesta','Tiempo medio (días)']].concat(entes.map(e => [e.nombre, e.total, e.resp, e.sin, e.tiempos.length ? promedio(e.tiempos).toFixed(1) : '']))};
  const pct7 = t.length ? t.filter(x => x <= 7).length / t.length * 100 : null;
  const frase = t.length ? 'En promedio respondemos en <b>' + fmtDias(promedio(t)) + '</b>; <b>' + Math.round(pct7) + '%</b> se responde en una semana o menos. Hoy hay <b>' + esPlural(d.sinResp.length, 'petición', 'peticiones') + '</b> esperando.' : 'Todavía no hay peticiones respondidas en este periodo. Hoy hay <b>' + esPlural(d.sinResp.length, 'petición', 'peticiones') + '</b> esperando.';
  return esEnPalabras(frase) +
    '<div class="es-kpis cuatro">' +
    esKpi('Tiempo medio', t.length ? promedio(t) : null, 'dias', t.length ? 'de ' + esPlural(t.length, 'petición respondida', 'peticiones respondidas') : 'sin respuestas en el periodo', 'gold') +
    esKpi('Se responde en 7 días', pct7, 'pct', 'meta: la mayoría en una semana', pct7 !== null && pct7 < 50 ? 'alerta' : 'ok') +
    esKpi('Decisión del Gobernador', d.tiemposDoc.length ? promedio(d.tiemposDoc) : null, 'dias', 'tiempo medio en documentos', '') +
    esKpi('Sin respuesta hoy', d.sinResp.length, 'num', d.sinResp.length ? 'la más antigua: <b>' + fmtDias(d.sinResp[0].dias) + '</b>' : 'todo al día', d.sinResp.length ? 'alerta' : 'ok') +
    '</div><div class="es-fila tres">' +
    esPanel('Cuánto tardamos', 'Peticiones respondidas', t.length ? esBarras(histo, [{nombre:'Peticiones', color:ES_COLOR.gold}]) : '<p class="es-vacio">Aún no hay respuestas en este periodo.</p>') +
    esPanel('Peticiones por estado', 'Todas las registradas', esDonut(estados, PETICIONES.length, 'peticiones')) +
    esPanel('Por ente', 'Quién tiene más sin responder', entes.length ? '<div class="es-tabla-caja"><table class="es-tabla"><thead><tr><th>Ente</th><th>Sin responder</th><th>Respondidas</th><th>Tiempo medio</th></tr></thead><tbody>' +
      entes.map(e => '<tr><td>' + escapeHtml(e.nombre) + '</td><td>' + (e.sin ? '<b class="es-dias rojo">' + e.sin + '</b>' : '0') + '</td><td>' + e.resp + '</td><td>' + (e.tiempos.length ? fmtDias(promedio(e.tiempos)) : '—') + '</td></tr>').join('') + '</tbody></table></div>' : '<p class="es-vacio">Aún no hay peticiones.</p>') +
    '</div>';
}

function esPendientes(d){
  const fila = [['Tipo','Quién / qué','Cédula','Asunto','Ente','Días esperando']];
  d.sinResp.forEach(x => fila.push(['Petición', nombreCompletoPeticion(x.p).trim(), x.p.cedula, x.p.asunto, x.p.organismoId ? nombreUnidad(x.p.organismoId) : '', Math.round(x.dias)]));
  d.pendDocs.forEach(x => fila.push(['Documento por decidir', x.d.tracking, '', x.d.asunto, x.d.remitente, Math.round(x.dias)]));
  d.ayudasPend.forEach(x => fila.push(['Ayuda pendiente', x.a.beneficiario || '', x.a.cedula || '', x.a.descripcion, nombreUnidad(x.a.dependenciaId), Math.round(x.dias)]));
  esCsv = {nombre:'estadisticas-sin-respuesta', filas:fila};
  const cls = (dd) => dd >= 7 ? 'rojo' : dd >= 3 ? 'ambar' : '';
  const item = (t, s, m, dias) => '<li class="es-item"><span class="es-item-t"><b>' + t + '</b><small>' + s + '</small>' + (m ? '<small>' + m + '</small>' : '') + '</span><b class="es-dias ' + cls(dias) + '">' + fmtDias(dias) + '</b></li>';
  const venc = d.pendDocs.filter(x => isOverdue(x.d)).length;
  const frase = '<b>' + esPlural(d.sinResp.length, 'ciudadano espera', 'ciudadanos esperan') + '</b> respuesta, <b>' + esPlural(d.pendDocs.length, 'documento espera', 'documentos esperan') + '</b> al Gobernador' + (venc ? ' (' + venc + ' vencido' + (venc === 1 ? '' : 's') + ')' : '') + ' y <b>' + esPlural(d.ayudasPend.length, 'ayuda está', 'ayudas están') + '</b> sin entregar. Lo más atrasado va primero.';
  return esEnPalabras(frase) +
    '<div class="es-kpis tres">' +
    esKpi('Ciudadanos esperando', d.sinResp.length, 'num', d.sinResp.length ? 'la más antigua: ' + fmtDias(d.sinResp[0].dias) : 'todo al día', d.sinResp.length ? 'alerta' : 'ok') +
    esKpi('Documentos por decidir', d.pendDocs.length, 'num', venc + ' vencidos', venc ? 'alerta' : '') +
    esKpi('Ayudas sin entregar', d.ayudasPend.length, 'num', fmtMoney(d.ayudasPend.reduce((s, x) => s + x.a.monto, 0)) + ' por entregar', 'gold') +
    '</div><div class="es-fila tres iguales">' +
    esPanel('Ciudadanos', 'Esperando respuesta', d.sinResp.length ? '<ul class="es-lista">' + d.sinResp.slice(0, 60).map(x => item(personaLink(x.p.cedula, nombreCompletoPeticion(x.p).trim()), escapeHtml(x.p.asunto), x.p.organismoId ? escapeHtml(nombreUnidad(x.p.organismoId)) : 'Sin ente asignado', x.dias)).join('') + '</ul>' : '<p class="es-vacio">Ninguna petición espera respuesta.</p>') +
    esPanel('Documentos', 'Esperando al Gobernador', d.pendDocs.length ? '<ul class="es-lista">' + d.pendDocs.slice(0, 60).map(x => item('<span class="es-doc">' + escapeHtml(x.d.tracking) + '</span>', escapeHtml(x.d.asunto), escapeHtml(x.d.remitente) + (x.d.vencimiento ? ' · vence ' + fmtDate(x.d.vencimiento) : ''), x.dias)).join('') + '</ul>' : '<p class="es-vacio">La Bandeja está al día.</p>') +
    esPanel('Ayudas', 'Sin entregar', d.ayudasPend.length ? '<ul class="es-lista">' + d.ayudasPend.slice(0, 60).map(x => item((x.a.cedula || x.a.beneficiario) ? personaLink(x.a.cedula, x.a.beneficiario) : 'Sin beneficiario', escapeHtml(x.a.descripcion), escapeHtml(nombreUnidad(x.a.dependenciaId)) + ' · ' + fmtMoney(x.a.monto), x.dias)).join('') + '</ul>' : '<p class="es-vacio">No hay ayudas pendientes.</p>') +
    '</div>';
}

function renderEstadisticas(){
  const stage = document.getElementById('es-stage');
  if(!stage) return;
  document.querySelectorAll('[data-es-tab]').forEach(b => { const on = b.dataset.esTab === esTab; b.classList.toggle('on', on); b.setAttribute('aria-selected', on ? 'true' : 'false'); });
  document.querySelectorAll('[data-es-periodo]').forEach(b => { const on = Number(b.dataset.esPeriodo) === esPeriodo; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on ? 'true' : 'false'); });
  document.getElementById('es-periodo').style.visibility = (esTab === 'pendientes' || esTab === 'tasa') ? 'hidden' : 'visible';
  const d = esDatos();
  stage.innerHTML = '<div class="es-contenido">' + (esTab === 'dinero' ? esDinero(d) : esTab === 'tasa' ? esTasa(d) : esTab === 'respuesta' ? esRespuesta(d) : esTab === 'pendientes' ? esPendientes(d) : esPanorama(d)) + '</div>';
  stage.classList.toggle('es-anim', esAnimar);
  if(esAnimar){
    const reducido = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if(!reducido){
      stage.querySelectorAll('[data-count]').forEach((el, i) => {
        const fin = Number(el.dataset.count);
        if(el.dataset.count === '' || isNaN(fin)) return;
        const t0 = performance.now() + i * 60;
        const paso = (t) => {
          const k = Math.min(1, Math.max(0, (t - t0) / 800));
          el.textContent = esFormato(fin * (1 - Math.pow(1 - k, 3)), el.dataset.fmt);
          if(k < 1 && el.isConnected) requestAnimationFrame(paso); else el.textContent = esFormato(fin, el.dataset.fmt);
        };
        requestAnimationFrame(paso);
      });
    }
  }
  esAnimar = false;
}

function esCsvBajar(){
  const filas = esCsv.filas;
  if(!filas.length){ showToast('No hay datos para exportar'); return; }
  const csv = '﻿' + filas.map(f => f.map(c => '"' + String(c == null ? '' : c).replace(/"/g, '""') + '"').join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob([csv], {type:'text/csv;charset=utf-8'}));
  const a = document.createElement('a');
  a.href = url;
  a.download = esCsv.nombre + '-' + ymd(new Date()) + '.csv';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 500);
  showToast('Exportado: ' + a.download);
}

document.querySelectorAll('[data-es-tab]').forEach(b => b.addEventListener('click', () => { esTab = b.dataset.esTab; esAnimar = true; renderEstadisticas(); }));
document.querySelectorAll('[data-es-periodo]').forEach(b => b.addEventListener('click', () => { esPeriodo = Number(b.dataset.esPeriodo); esAnimar = true; renderEstadisticas(); }));
document.getElementById('es-csv').addEventListener('click', esCsvBajar);
document.addEventListener('click', (e) => { if(e.target.closest('.navitem[data-view="estadisticas"]')){ esAnimar = true; setTimeout(renderEstadisticas, 0); } });

/* ============ TASA DEL DÓLAR: cuánto valen en bolívares los dólares del año y cuánto se gana o se pierde ============
   - Asignación = dólares que le dan a la Gobernación y la tasa del día en que los reciben.
   - Tasa = bolívares por 1 dólar de cada día (se escribe o se trae del BCV).
   - Pérdida = dólares recibidos − lo que esos mismos bolívares valen hoy en dólares. */
function numLatino(s){
  s = String(s == null ? '' : s).trim().replace(/[^0-9.,-]/g, '');
  if(!s) return NaN;
  if(s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  else if(/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '');
  return parseFloat(s);
}
function fmtBs(n, dec){
  const d = dec === undefined ? 2 : dec;
  return 'Bs ' + Number(n || 0).toLocaleString('es-VE', {minimumFractionDigits:d, maximumFractionDigits:d});
}
function fmtTasa(n){ return 'Bs ' + Number(n || 0).toLocaleString('es-VE', {minimumFractionDigits:2, maximumFractionDigits:4}); }
function fmtUsd2(n){ return (n < 0 ? '-$' : '$') + Math.abs(Math.round(n || 0)).toLocaleString('en-US'); }
function tasasOrdenadas(){ return (STATE.tasas || []).slice().sort((a, b) => a.fecha < b.fecha ? -1 : a.fecha > b.fecha ? 1 : 0); }
/* ---- Calculadora: tasa exacta de una fecha y margen de pérdida o ganancia hasta hoy ---- */
let esCalc = {fecha:'', usd:'', tasa:'', tocada:false};
function tcPanel(){
  return '<div class="tc-campos">' +
    '<div class="field"><label for="tc-fecha">Fecha</label><input type="date" id="tc-fecha" value="' + aAttr(esCalc.fecha) + '"></div>' +
    '<div class="field"><label for="tc-usd">Monto en dólares (opcional)</label><input type="text" id="tc-usd" inputmode="decimal" placeholder="Ej. 500.000" value="' + aAttr(esCalc.usd) + '" autocomplete="off"></div>' +
    '<div class="field"><label for="tc-tasa">Tasa de ese día (Bs)</label><input type="text" id="tc-tasa" inputmode="decimal" placeholder="Sale sola; la puedes cambiar" value="' + aAttr(esCalc.tasa) + '" autocomplete="off"></div></div>' +
    '<div id="tc-res">' + tcResultado() + '</div>';
}
function tcResultado(){
  const f = esCalc.fecha, hoy = ymd(new Date());
  if(!f) return '<p class="tasa-nota">Elige una fecha: te doy la tasa exacta de ese día y cuánto se ha ganado o perdido desde entonces. Si escribes un monto en dólares, también lo calculo en bolívares.</p>';
  const inf = tasaDeDiaInfo(f);
  const tasa = numLatino(esCalc.tasa);
  const hInf = tasaDeDiaInfo(hoy), tHoy = hInf ? hInf.t : null;
  let h = '<div class="tc-linea"><span>' + escapeHtml(fmtDiaLargo(f)) + '</span>' + (tasa > 0 ? '<b>' + fmtTasa(tasa) + '</b>' : '<b class="sin">Sin tasa</b>') +
    '<small>' + (esCalc.tocada ? 'Tasa escrita por ti' : inf ? escapeHtml(tasaNotaTipo(inf)) + ' · ' + escapeHtml(inf.t.fuente || 'Manual') : 'No hay tasa publicada para ese día: escríbela en el cuadro de arriba') + '</small></div>';
  if(!(tasa > 0)) return h;
  if(!tHoy) return h + '<p class="tasa-nota">Falta la tasa de hoy para calcular la diferencia.</p>';
  const margen = (tHoy.tasa - tasa) / tHoy.tasa * 100;   // positivo = pérdida
  const usd = numLatino(esCalc.usd);
  h += '<div class="tc-hoy">Tasa de hoy (' + escapeHtml(fmtDate(tHoy.fecha)) + '): <b>' + fmtTasa(tHoy.tasa) + '</b>. Desde ese día el dólar ' + (tHoy.tasa > tasa ? 'subió' : tHoy.tasa < tasa ? 'bajó' : 'no ha cambiado') + (tHoy.tasa !== tasa ? ' <b>' + Math.abs((tHoy.tasa / tasa - 1) * 100).toFixed(2) + '%</b>' : '') + '.</div>';
  h += '<div class="tc-margen ' + (margen > 0.005 ? 'perd' : margen < -0.005 ? 'gan' : '') + '"><span>' + (margen > 0.005 ? 'Margen de pérdida' : margen < -0.005 ? 'Margen de ganancia' : 'Sin diferencia') + '</span><b>' + Math.abs(margen).toFixed(2) + '%</b><small>de cada dólar recibido ese día</small></div>';
  if(usd > 0){
    const bs = usd * tasa, usdHoy = bs / tHoy.tasa, per = usd - usdHoy, falt = usd * tHoy.tasa - bs;
    h += '<div class="tc-grid"><div><small>Bolívares recibidos</small><b>' + fmtBs(bs, 2) + '</b></div><div><small>Hoy esos bolívares valen</small><b>' + fmtUsd2(usdHoy) + '</b></div>' +
      '<div class="' + (per > 0.005 ? 'perd' : per < -0.005 ? 'gan' : '') + '"><small>' + (per > 0.005 ? 'Pérdida' : per < -0.005 ? 'Ganancia' : 'Diferencia') + '</small><b>' + fmtUsd2(Math.abs(per)) + '</b></div>' +
      '<div><small>' + (falt >= 0 ? 'Bolívares que faltan' : 'Bolívares que sobran') + '</small><b>' + fmtBs(Math.abs(falt), 2) + '</b></div></div>';
    if(f <= hoy) h += '<button type="button" class="btn primary small" data-tasa-accion="calc-registrar">Registrar este monto en esa fecha</button>';
  }
  return h;
}
document.addEventListener('input', (e) => {
  const id = e.target && e.target.id;
  if(!id || id.indexOf('tc-') !== 0) return;
  if(id === 'tc-fecha'){
    esCalc.fecha = e.target.value;
    esCalc.tocada = false;
    const inf = tasaDeDiaInfo(esCalc.fecha);
    esCalc.tasa = inf ? String(inf.t.tasa).replace('.', ',') : '';
    document.getElementById('tc-tasa').value = esCalc.tasa;
  } else if(id === 'tc-usd'){
    esCalc.usd = e.target.value;
  } else if(id === 'tc-tasa'){
    esCalc.tasa = e.target.value;
    esCalc.tocada = e.target.value.trim() !== '';
  }
  document.getElementById('tc-res').innerHTML = tcResultado();
});
async function tcRegistrar(){
  const usd = numLatino(esCalc.usd), tasa = numLatino(esCalc.tasa), f = esCalc.fecha;
  if(!f || !(usd > 0) || !(tasa > 0)){ showToast('Falta la fecha, el monto o la tasa', 3000); return; }
  if(f > ymd(new Date())){ showToast('La fecha del dinero recibido no puede ser futura', 3200); return; }
  const rep = (STATE.asignaciones || []).some(a => a.fecha === f && a.usd === usd && a.tasa === tasa);
  if(rep && !confirm('Ya hay un registro igual en esa fecha. ¿Registrarlo otra vez?')) return;
  const inf = tasaDeDiaInfo(f);
  STATE.asignaciones.push({id:'as' + Date.now().toString(36), fecha:f, usd, tasa:Math.round(tasa * 10000) / 10000, nota:''});
  if(!(STATE.tasas || []).some(x => x.fecha === f)) STATE.tasas.push({fecha:f, tasa:Math.round(tasa * 10000) / 10000, fuente:(!esCalc.tocada && inf) ? (inf.t.fuente || 'BCV oficial') : 'Manual'});
  await persist();
  esCalc.usd = '';
  renderAll();
  showToast('Registrado: ' + fmtUsd2(usd) + ' del ' + fmtDate(f) + ' = ' + fmtBs(usd * tasa, 0), 3400);
}

/* ---- Tasas oficiales del BCV de todos los días (para buscar cualquier fecha) ---- */
let TASAS_HIST = [];
function tasasTodas(){
  const m = new Map();
  TASAS_HIST.forEach(x => m.set(x.fecha, {fecha:x.fecha, tasa:x.tasa, fuente:'BCV oficial'}));
  (STATE.tasas || []).forEach(x => m.set(x.fecha, x));   // lo registrado en el sistema manda
  return Array.from(m.values()).sort((a, b) => a.fecha < b.fecha ? -1 : a.fecha > b.fecha ? 1 : 0);
}
async function tasaHistCargar(){
  const hoy = ymd(new Date());
  try{
    const raw = localStorage.getItem('despacho-tasas-bcv');
    if(raw){
      const o = JSON.parse(raw);
      if(o && Array.isArray(o.d)){ TASAS_HIST = o.d.map(p => ({fecha:p[0], tasa:p[1]})); if(o.h === hoy) return true; }
    }
  }catch(e){}
  if(!navigator.onLine) return TASAS_HIST.length > 0;
  try{
    const r = await fetch('https://ve.dolarapi.com/v1/historicos/dolares/oficial', {cache:'no-store'});
    if(!r.ok) return false;
    const j = await r.json();
    const l = (Array.isArray(j) ? j : []).filter(x => x && x.fuente === 'oficial' && /^\d{4}-\d{2}-\d{2}$/.test(x.fecha || '') && Number(x.promedio) > 0)
      .map(x => ({fecha:x.fecha, tasa:Math.round(Number(x.promedio) * 10000) / 10000}));
    if(l.length){
      TASAS_HIST = l;
      try{ localStorage.setItem('despacho-tasas-bcv', JSON.stringify({h:hoy, d:l.map(x => [x.fecha, x.tasa])})); }catch(e){}
      return true;
    }
  }catch(e){}
  return false;
}

/* Regla del BCV: los viernes publica la tasa del lunes y esa es la que se toma para el sábado y el domingo. */
function esFinde(f){ const n = new Date(f + 'T00:00:00').getDay(); return n === 0 || n === 6; }
function lunesSiguiente(f){
  const dt = new Date(f + 'T00:00:00');
  dt.setDate(dt.getDate() + (dt.getDay() === 6 ? 2 : dt.getDay() === 0 ? 1 : 0));
  return ymd(dt);
}
// Qué tasa vale un día, y por qué: {t, tipo:'exacta'|'lunes'|'anterior'}
function tasaDeDiaInfo(f){
  const l = tasasTodas();
  if(!l.length || !f) return null;
  if(esFinde(f)){
    const lun = lunesSiguiente(f);
    const m = l.find(x => x.fecha === lun);
    if(m) return {t:m, tipo:'lunes'};
  }
  const ex = l.find(x => x.fecha === f);
  if(ex) return {t:ex, tipo:'exacta'};
  const antes = l.filter(x => x.fecha < f);
  return antes.length ? {t:antes[antes.length - 1], tipo:'anterior'} : null;
}
function tasaDeDia(f){ const i = tasaDeDiaInfo(f); return i ? i.t : null; }
function tasaVigente(){ return tasaDeDia(ymd(new Date())); }
// Última fecha cuya tasa ya cuenta (el fin de semana cuenta la del lunes que viene)
function tasaLimite(){ const h = ymd(new Date()); return esFinde(h) ? lunesSiguiente(h) : h; }
// Último día hábil (si hoy es fin de semana, el viernes): la tasa registrada no debería ser más vieja
function diaHabilRef(){
  const dt = new Date();
  while(dt.getDay() === 0 || dt.getDay() === 6) dt.setDate(dt.getDate() - 1);
  return ymd(dt);
}
async function tasaBcvLeer(){
  const r = await fetch('https://ve.dolarapi.com/v1/dolares/oficial', {cache:'no-store'});
  if(!r.ok) throw new Error('http ' + r.status);
  const j = await r.json();
  const n = Math.round(Number(j.promedio) * 10000) / 10000;
  if(!(n > 0)) throw new Error('sin dato');
  // La fecha que publica el BCV es el día en que la tasa empieza a valer (el viernes trae la del lunes)
  const f = String(j.fechaActualizacion || '').slice(0, 10);
  return {tasa:n, fecha:/^\d{4}-\d{2}-\d{2}$/.test(f) ? f : ymd(new Date())};
}


function tasaCalculo(){
  const t = tasaVigente();
  const filas = (STATE.asignaciones || []).slice().sort((a, b) => a.fecha < b.fecha ? 1 : -1).map(a => {
    const bs = a.usd * a.tasa;
    const tHoy = t ? t.tasa : a.tasa;
    const usdHoy = bs / tHoy;
    return {a, bs, usdHoy, perdida:a.usd - usdHoy, pct:a.usd ? (a.usd - usdHoy) / a.usd * 100 : 0, reponer:a.usd * tHoy, faltan:a.usd * tHoy - bs};
  });
  const sum = (k) => filas.reduce((s, f) => s + f[k], 0);
  const usd = filas.reduce((s, f) => s + f.a.usd, 0);
  const tot = {usd, bs:sum('bs'), usdHoy:sum('usdHoy'), perdida:sum('perdida'), reponer:sum('reponer'), faltan:sum('faltan')};
  tot.pct = usd ? tot.perdida / usd * 100 : 0;
  tot.tasaProm = usd ? tot.bs / usd : 0;
  return {t, filas, tot};
}
// Pérdida acumulada en cada día en que se registró la tasa
function tasaSerie(){
  const asig = STATE.asignaciones || [];
  if(!asig.length) return [];
  const primera = asig.map(a => a.fecha).sort()[0];
  return tasasOrdenadas().filter(x => x.fecha >= primera && x.fecha <= tasaLimite()).map(x => {
    let usd = 0, usdHoy = 0;
    asig.forEach(a => { if(a.fecha <= x.fecha){ usd += a.usd; usdHoy += a.usd * a.tasa / x.tasa; } });
    return {fecha:x.fecha, tasa:x.tasa, perdida:usd - usdHoy};
  });
}
function esLineaTasa(pts, ref){
  if(!pts.length) return '<p class="es-vacio">Registra la tasa de cada día para ver cómo se mueve.</p>';
  const vals = pts.map(p => p.tasa).concat(ref ? [ref] : []);
  let mn = Math.min(...vals), mx = Math.max(...vals);
  if(mx - mn < 1e-9){ mn -= 1; mx += 1; }
  const pad = (mx - mn) * 0.15; mn -= pad; mx += pad;
  const X = (i) => pts.length === 1 ? 50 : 4 + i * 92 / (pts.length - 1);
  const Y = (v) => 96 - (v - mn) / (mx - mn) * 92;
  const linea = pts.map((p, i) => X(i).toFixed(2) + ',' + Y(p.tasa).toFixed(2)).join(' ');
  const area = pts.length > 1 ? '<polygon points="' + X(0).toFixed(2) + ',100 ' + linea + ' ' + X(pts.length - 1).toFixed(2) + ',100" fill="#DCE8F8" opacity=".7"/>' : '';
  const puntos = pts.map((p, i) => '<circle cx="' + X(i).toFixed(2) + '" cy="' + Y(p.tasa).toFixed(2) + '" r="1.6" fill="#0A3FA8"><title>' + escapeHtml(fmtDate(p.fecha) + ': ' + fmtTasa(p.tasa)) + '</title></circle>').join('');
  const refL = ref ? '<line x1="0" x2="100" y1="' + Y(ref).toFixed(2) + '" y2="' + Y(ref).toFixed(2) + '" stroke="#D0112B" stroke-width="1" stroke-dasharray="3 2" vector-effect="non-scaling-stroke"/>' : '';
  return '<div class="tasa-linea"><div class="tasa-ejey"><b>' + fmtTasa(Math.max(...pts.map(p => p.tasa), ref || 0)) + '</b><b>' + fmtTasa(Math.min(...pts.map(p => p.tasa), ref || Infinity)) + '</b></div>' +
    '<svg viewBox="0 0 100 100" preserveAspectRatio="none" role="img" aria-label="Tasa del dólar por día">' + area + refL +
    (pts.length > 1 ? '<polyline points="' + linea + '" fill="none" stroke="#0A3FA8" stroke-width="2" vector-effect="non-scaling-stroke" stroke-linejoin="round"/>' : '') + puntos + '</svg>' +
    '<div class="tasa-ejex"><span>' + escapeHtml(fmtDate(pts[0].fecha)) + '</span>' + (ref ? '<span class="ref"><i></i>tasa de la asignación</span>' : '') + '<span>' + escapeHtml(fmtDate(pts[pts.length - 1].fecha)) + '</span></div></div>';
}

function esPerdida(d){
  const {t, filas, tot} = tasaCalculo();
  const hoy = ymd(new Date());
  const acciones = '<div class="tasa-acciones">' + esDineroSeg() + '<button type="button" class="btn primary small" data-tasa-accion="asignacion">+ Dinero recibido</button></div>';
  const faltaHoy = !t || t.fecha < diaHabilRef();
  const aviso = faltaHoy ? '<span class="tasa-falta">' + (t ? 'Falta la tasa de hoy; mira la pestaña Tasa del día (la última es del ' + escapeHtml(fmtDate(t.fecha)) + ').' : 'Todavía no hay ninguna tasa registrada.') + '</span> ' : '';
  const serie = tasaSerie();
  const hist = tasasOrdenadas();
  esCsv = {nombre:'estadisticas-tasa-dolar', filas:[['Fecha','Concepto','Dólares recibidos','Tasa del día','Bolívares recibidos','Hoy valen (USD)','Pérdida (+) / ganancia (-) USD','Variación %','Bolívares para reponer','Bolívares que faltan']]
    .concat(filas.map(f => [f.a.fecha, f.a.nota || '', f.a.usd, f.a.tasa, f.bs.toFixed(2), f.usdHoy.toFixed(2), f.perdida.toFixed(2), f.pct.toFixed(2), f.reponer.toFixed(2), f.faltan.toFixed(2)]))
    .concat([[], ['Fecha','Tasa (Bs por USD)','Fuente']], hist.map(x => [x.fecha, x.tasa, x.fuente || '']))};
  if(!filas.length){
    return '<div class="tasa-top"><p class="es-resumen">' + aviso + 'Aquí se ve cuánto valen en bolívares los dólares que le dan a la Gobernación y cuánto se gana o se pierde cuando cambia la tasa. Empieza con <b>+ Dinero recibido</b>.</p>' + acciones + '</div>' +
      '<div class="es-kpis cuatro">' + esKpi('Dólares recibidos', 0, 'money', 'sin registrar', '') + esKpi('Bolívares recibidos', 0, 'bs', 'al cambio del día', '') + esKpi('Tasa vigente', t ? t.tasa : null, 'tasa', t ? escapeHtml(fmtDate(t.fecha)) : 'sin registrar', 'gold') + esKpi('Pérdida o ganancia', 0, 'money', 'sin datos todavía', '') + '</div>' +
      esPanel('Cómo funciona', 'Un ejemplo', '<p class="tasa-ejemplo">Si te dan <b>$500.000</b> cuando el dólar está a <b>Bs 990,00</b>, recibes <b>Bs 495.000.000</b>. Si mañana el dólar sube a <b>Bs 1.100,00</b>, esos bolívares solo valen <b>$450.000</b>: la pérdida es de <b>$50.000</b> (10%). El sistema hace esta cuenta solo cada vez que registras la tasa del día.</p>');
  }
  const perdio = tot.perdida > 0.005, gano = tot.perdida < -0.005;
  const verbo = perdio ? 'una <b>pérdida</b>' : gano ? 'una <b>ganancia</b>' : '<b>ninguna diferencia</b>';
  const frase = aviso + 'Han dado <b>' + fmtUsd2(tot.usd) + '</b> a un promedio de <b>' + fmtTasa(tot.tasaProm) + '</b> = <b>' + fmtBs(tot.bs, 0) + '</b>. ' +
    (t ? 'Con la tasa de hoy (<b>' + fmtTasa(t.tasa) + '</b>) esos bolívares valen <b>' + fmtUsd2(tot.usdHoy) + '</b>: ' + verbo + (perdio || gano ? ' de <b>' + fmtUsd2(Math.abs(tot.perdida)) + '</b> (' + Math.abs(tot.pct).toFixed(1) + '%)' : '') + '. ' +
      (perdio ? 'Para comprar hoy lo mismo harían falta <b>' + fmtBs(tot.reponer, 0) + '</b>; faltan <b>' + fmtBs(tot.faltan, 0) + '</b>.' : gano ? 'Hoy sobran <b>' + fmtBs(Math.abs(tot.faltan), 0) + '</b> frente a lo necesario.' : '') : 'Registra la tasa de hoy para calcular la diferencia.');
  const hayPerd = serie.some(p => p.perdida > 0.005), hayGan = serie.some(p => p.perdida < -0.005);
  const tabla = '<div class="es-tabla-caja"><table class="es-tabla tasa-tabla"><thead><tr><th>Fecha</th><th>Dólares</th><th>Tasa</th><th>Bolívares</th><th>Hoy valen</th><th>Pérdida</th><th></th></tr></thead><tbody>' +
    filas.map(f => '<tr><td>' + escapeHtml(fmtDate(f.a.fecha)) + (f.a.nota ? '<small>' + escapeHtml(f.a.nota) + '</small>' : '') + '</td><td>' + fmtUsd2(f.a.usd) + '</td><td>' + fmtTasa(f.a.tasa) + '</td><td>' + fmtBs(f.bs, 0) + '</td><td>' + fmtUsd2(f.usdHoy) + '</td>' +
      '<td><b class="es-dias ' + (f.perdida > 0.005 ? 'rojo' : f.perdida < -0.005 ? 'azul' : '') + '">' + (f.perdida > 0.005 ? '-' : f.perdida < -0.005 ? '+' : '') + fmtUsd2(Math.abs(f.perdida)).replace('$', '$') + '</b><small>' + (f.pct > 0 ? '-' : f.pct < 0 ? '+' : '') + Math.abs(f.pct).toFixed(1) + '%</small></td>' +
      '<td class="tasa-acc"><button type="button" class="btn-icono tasa-editar" data-tasa-editar-asig="' + aAttr(f.a.id) + '" title="Editar fecha, monto o tasa" aria-label="Editar este registro">✎</button><button type="button" class="btn-icono tasa-quitar" data-tasa-quitar-asig="' + aAttr(f.a.id) + '" title="Quitar este registro" aria-label="Quitar este registro">×</button></td></tr>').join('') + '</tbody></table></div>';
  return '<div class="tasa-top"><p class="es-resumen">' + frase + '</p>' + acciones + '</div>' +
    '<div class="es-kpis cuatro">' +
    esKpi('Dólares recibidos', tot.usd, 'money', esPlural(filas.length, 'entrega registrada', 'entregas registradas'), '') +
    esKpi('Bolívares recibidos', tot.bs, 'bs', 'al cambio de cada día', 'gold') +
    esKpi('Tasa de hoy', t ? t.tasa : null, 'tasa', t ? (tot.tasaProm ? (t.tasa >= tot.tasaProm ? 'sube ' : 'baja ') + Math.abs((t.tasa / tot.tasaProm - 1) * 100).toFixed(1) + '% desde que llegó el dinero' : '') + ' · ' + escapeHtml(fmtDate(t.fecha)) : 'sin registrar', 'gold') +
    esKpi(perdio ? 'Pérdida por la tasa' : gano ? 'Ganancia por la tasa' : 'Sin diferencia', Math.abs(tot.perdida), 'money', t ? Math.abs(tot.pct).toFixed(1) + '% de lo recibido · ' + (perdio ? 'faltan ' : 'sobran ') + fmtBs(Math.abs(tot.faltan), 0) : 'falta la tasa de hoy', perdio ? 'alerta' : gano ? 'ok' : '') +
    '</div><div class="es-fila dos">' +
    esPanel('Dinero recibido', 'Lo que valía al llegar y lo que vale hoy', tabla) +
    '<div class="tasa-col">' +
    esPanel('Tasa y pérdida de cada día', 'La línea es la tasa; abajo, lo que se va ganando o perdiendo', esLineaTasa(serie.length ? serie.map(p => ({fecha:p.fecha, tasa:p.tasa})) : hist, tot.tasaProm) +
      (serie.length > 1 ? '<div class="tasa-chips">' + serie.slice(-6).map(p => '<span class="tasa-chip ' + (p.perdida > 0.005 ? 'perd' : p.perdida < -0.005 ? 'gan' : '') + '" title="' + aAttr(fmtTasa(p.tasa)) + '"><small>' + escapeHtml(new Date(p.fecha + 'T00:00:00').toLocaleDateString('es-VE', {day:'numeric', month:'short'})) + '</small><b>' + (p.perdida > 0.005 ? '-' : p.perdida < -0.005 ? '+' : '') + fmtUsd2(Math.abs(p.perdida)) + '</b></span>').join('') + '</div>' : '<p class="tasa-nota">Registra la tasa en más días para ver cómo evoluciona.</p>')) +
    '</div></div>';
}

/* ---- Dinero: presupuesto y dinero recibido con su pérdida, en una sola pestaña ---- */
function esDineroSeg(){
  return '<div class="ag-seg" role="group" aria-label="Qué parte del dinero ver">' +
    '<button type="button" data-es-dv="perdida" class="' + (esDineroVista === 'perdida' ? 'on' : '') + '">Dinero recibido y pérdida</button>' +
    '<button type="button" data-es-dv="presupuesto" class="' + (esDineroVista === 'presupuesto' ? 'on' : '') + '">Presupuesto por área</button></div>';
}
function esDinero(d){ return esDineroVista === 'presupuesto' ? esPresupuesto(d) : esPerdida(d); }
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-es-dv]');
  if(!b) return;
  esDineroVista = b.dataset.esDv;
  esAnimar = true;
  renderEstadisticas();
});

/* ---- Tasa del día: la de hoy, el historial y buscar un día anterior ---- */
let esTasaBuscar = '';
function tasaNotaTipo(inf){
  if(!inf) return '';
  if(inf.tipo === 'exacta') return 'Tasa de ese día';
  if(inf.tipo === 'lunes') return 'Fin de semana: se toma la tasa del lunes (' + fmtDate(inf.t.fecha) + ')';
  return 'Ese día no tiene tasa propia: se toma la última anterior (' + fmtDate(inf.t.fecha) + ')';
}
function tasaBuscarHtml(f){
  if(!f) return '<p class="tasa-nota">Elige una fecha y aquí aparece la tasa de ese día.</p>';
  const inf = tasaDeDiaInfo(f);
  if(!inf) return '<div class="tasa-res vacio"><span>' + escapeHtml(fmtDiaLargo(f)) + '</span><b>Sin tasa registrada</b><button type="button" class="btn small" data-tasa-accion="tasa-fecha" data-fecha="' + f + '">Registrar la tasa de ese día</button></div>';
  return '<div class="tasa-res"><span>' + escapeHtml(fmtDiaLargo(f)) + '</span><b>' + fmtTasa(inf.t.tasa) + '</b><small>' + escapeHtml(tasaNotaTipo(inf)) + ' · ' + escapeHtml(inf.t.fuente || 'Manual') + '</small>' +
    (inf.tipo !== 'exacta' ? '<button type="button" class="btn small" data-tasa-accion="tasa-fecha" data-fecha="' + f + '">Registrar la de ese día</button>' : '') + '</div>';
}
function esTasa(d){
  const hoy = ymd(new Date());
  const hist = tasasTodas().filter(x => x.fecha <= tasaLimite());
  const inf = tasaDeDiaInfo(hoy);
  const t = inf ? inf.t : null;
  const idx = t ? hist.findIndex(x => x.fecha === t.fecha) : -1;
  const previa = idx > 0 ? hist[idx - 1] : null;
  const cambio = (t && previa) ? (t.tasa / previa.tasa - 1) * 100 : null;
  const hace30 = t ? hist.filter(x => x.fecha <= t.fecha && (new Date(t.fecha + 'T00:00:00') - new Date(x.fecha + 'T00:00:00')) / MS_DIA <= 30)[0] : null;
  const cambio30 = (t && hace30 && hace30.fecha !== t.fecha) ? (t.tasa / hace30.tasa - 1) * 100 : null;
  const faltaHoy = !t || t.fecha < diaHabilRef();
  const proxima = tasasTodas().find(x => x.fecha > hoy);
  esCsv = {nombre:'estadisticas-tasas', filas:[['Fecha','Tasa (Bs por USD)','Fuente']].concat(hist.slice().reverse().map(x => [x.fecha, x.tasa, x.fuente || 'Manual']))};
  const frase = (faltaHoy ? '<span class="tasa-falta">' + (t ? 'Falta la tasa de hoy (la última es del ' + escapeHtml(fmtDate(t.fecha)) + ').' : 'Todavía no hay ninguna tasa registrada.') + '</span> ' : '') +
    (t ? 'La tasa de hoy es <b>' + fmtTasa(t.tasa) + '</b> por dólar' + (inf.tipo === 'lunes' ? ' (es la del lunes: los viernes el BCV publica la del lunes y esa vale para el fin de semana)' : inf.tipo === 'anterior' ? ' (la última publicada)' : '') + '. Se trae sola del Banco Central cada día.' : 'Se trae sola del Banco Central cuando hay internet, o la puedes escribir.') +
    (proxima && inf && inf.tipo !== 'lunes' ? ' Ya está publicada la del <b>' + escapeHtml(fmtDate(proxima.fecha)) + '</b>: <b>' + fmtTasa(proxima.tasa) + '</b>.' : '');
  const acciones = '<div class="tasa-acciones"><button type="button" class="btn primary small" data-tasa-accion="tasa">+ Escribir la tasa de un día</button>' +
    '<button type="button" class="btn small" data-tasa-accion="bcv" title="Trae la tasa oficial del BCV (necesita internet)">⟳ Traer tasa del BCV</button></div>';
  const filas = hist.slice().reverse().slice(0, 120);
  const tabla = filas.length ? '<div class="es-tabla-caja"><table class="es-tabla tasa-tabla"><thead><tr><th>Día</th><th>Tasa</th><th>Cambio</th><th>Fuente</th></tr></thead><tbody>' + filas.map((x, i) => {
    const ant = filas[i + 1];
    const c = ant ? (x.tasa / ant.tasa - 1) * 100 : null;
    const dia = new Date(x.fecha + 'T00:00:00').toLocaleDateString('es-VE', {weekday:'short', day:'numeric', month:'short', year:'numeric'});
    return '<tr' + (t && x.fecha === t.fecha ? ' class="tasa-hoy"' : '') + '><td style="text-transform:capitalize">' + escapeHtml(dia) + '</td><td><b>' + fmtTasa(x.tasa) + '</b></td><td>' +
      (c === null ? '—' : '<b class="es-dias ' + (c > 0.005 ? 'rojo' : c < -0.005 ? 'azul' : '') + '">' + (c > 0 ? '▲ +' : c < 0 ? '▼ ' : '') + c.toFixed(2) + '%</b>') + '</td><td>' + escapeHtml(x.fuente || 'Manual') + '</td></tr>';
  }).join('') + '</tbody></table></div>' : '<p class="es-vacio">Todavía no hay tasas registradas.</p>';
  return '<div class="tasa-top"><p class="es-resumen">' + frase + '</p>' + acciones + '</div>' +
    '<div class="es-kpis tres">' +
    esKpi('Tasa de hoy', t ? t.tasa : null, 'tasa', t ? (inf.tipo === 'exacta' ? 'del ' : 'vigente: la del ') + escapeHtml(fmtDate(t.fecha)) : 'sin registrar', 'gold') +
    esKpi('Cambio frente al día anterior', cambio, 'pct', previa ? 'antes: ' + fmtTasa(previa.tasa) + ' (' + escapeHtml(fmtDate(previa.fecha)) + ')' : 'aún no hay día anterior', cambio !== null && cambio > 0.005 ? 'alerta' : '') +
    esKpi('Cambio en 30 días', cambio30, 'pct', hace30 && cambio30 !== null ? 'desde ' + fmtTasa(hace30.tasa) + ' (' + escapeHtml(fmtDate(hace30.fecha)) + ')' : 'aún no hay 30 días de historia', cambio30 !== null && cambio30 > 0.005 ? 'alerta' : '') +
    '</div><div class="es-fila dos">' +
    esPanel('Tasa de cualquier fecha y su pérdida', 'Elige un día y, si quieres, un monto', tcPanel(), 'tc-panel') +
    esPanel('Historial de tasas', 'Oficiales del BCV, de la más reciente a la más antigua', tabla) +
    '</div>';
}
async function tasaGuardar(fecha, tasa, fuente){
  if(!/^\d{4}-\d{2}-\d{2}$/.test(fecha) || !(tasa > 0)){ showToast('Revisa la fecha y la tasa'); return false; }
  STATE.tasas = (STATE.tasas || []).filter(x => x.fecha !== fecha);
  STATE.tasas.push({fecha, tasa:Math.round(tasa * 10000) / 10000, fuente:fuente || 'Manual'});
  await persist();
  renderAll();
  return true;
}
async function tasaNueva(fechaIni){
  const t = tasaVigente();
  const v = await abrirFormModal('Tasa del día', [
    {id:'fecha', label:'Fecha', type:'date', value:fechaIni || ymd(new Date())},
    {id:'tasa', label:'Bolívares por 1 dólar', type:'text', placeholder:'Ej. 1100,00', value:t ? String(t.tasa).replace('.', ',') : undefined}
  ]);
  if(!v) return;
  const n = numLatino(v.tasa);
  if(await tasaGuardar(v.fecha, n, 'Manual')) showToast('Tasa guardada: ' + fmtTasa(n));
}
async function tasaTraerBCV(){
  showToast('Buscando la tasa oficial…');
  try{
    const b = await tasaBcvLeer();
    if(await tasaGuardar(b.fecha, b.tasa, 'BCV oficial')) showToast('Tasa BCV del ' + fmtDate(b.fecha) + ': ' + fmtTasa(b.tasa), 3200);
  }catch(err){
    showToast('No se pudo traer la tasa. Escríbela con "+ Tasa de hoy".', 3600);
  }
}
// Cada día se trae sola la tasa oficial del Banco Central (BCV). bcv.org.ve no deja leerla desde el navegador,
// así que se usa un servicio que publica esa misma tasa oficial. Se revisa al entrar y cada 30 minutos.
let tasaAutoOcupada = false;
async function tasaAutoActualizar(){
  if(tasaAutoOcupada || !navigator.onLine) return;
  tasaAutoOcupada = true;
  try{
    const b = await tasaBcvLeer();
    const ya = (STATE.tasas || []).find(x => x.fecha === b.fecha);
    if(ya && Math.abs(ya.tasa - b.tasa) < 0.00005 && ya.fuente === 'BCV oficial') return;
    if(ya && ya.fuente === 'Manual') return;   // lo que el Despacho escribió a mano se respeta
    await tasaGuardar(b.fecha, b.tasa, 'BCV oficial');
  }catch(e){ /* sin internet: queda la última tasa registrada */ }
  finally{ tasaAutoOcupada = false; }
}
setInterval(() => { if(appDataCargada && !modoUnidad) tasaAutoActualizar(); }, 30 * 60 * 1000);

async function tasaAsignacionNueva(){
  const t = tasaVigente();
  const pm = abrirFormModal('Dinero recibido', [
    {id:'fecha', label:'Fecha en que lo recibieron', type:'date', value:ymd(new Date())},
    {id:'usd', label:'Dólares recibidos', type:'text', placeholder:'Ej. 500.000'},
    {id:'tasa', label:'Tasa de ese día (Bs por dólar)', type:'text', placeholder:'Ej. 990,00', value:t ? String(t.tasa).replace('.', ',') : undefined},
    {id:'nota', label:'Concepto (opcional)', type:'text', placeholder:'Ej. Situado constitucional 2026'}
  ]);
  {
    const fi = document.getElementById('fm-fecha'), ti = document.getElementById('fm-tasa');
    let tocada = false;
    ti.addEventListener('input', () => { tocada = true; });
    fi.max = ymd(new Date());
    fi.addEventListener('change', () => {
      if(tocada && ti.value.trim()) return;
      const inf = tasaDeDiaInfo(fi.value);
      ti.value = inf ? String(inf.t.tasa).replace('.', ',') : '';
    });
  }
  const v = await pm;
  if(!v) return;
  const usd = numLatino(v.usd), tasa = numLatino(v.tasa);
  if(v.fecha > ymd(new Date())){ showToast('La fecha del dinero recibido no puede ser futura', 3200); return; }
  if(!(usd > 0) || !(tasa > 0) || !/^\d{4}-\d{2}-\d{2}$/.test(v.fecha)){ showToast('Revisa la fecha, los dólares y la tasa', 3000); return; }
  STATE.asignaciones.push({id:'as' + Date.now().toString(36), fecha:v.fecha, usd, tasa:Math.round(tasa * 10000) / 10000, nota:v.nota || ''});
  if(!(STATE.tasas || []).some(x => x.fecha === v.fecha)) STATE.tasas.push({fecha:v.fecha, tasa:Math.round(tasa * 10000) / 10000, fuente:'Al recibir el dinero'});
  await persist();
  renderAll();
  showToast('Registrado: ' + fmtUsd2(usd) + ' = ' + fmtBs(usd * tasa, 0), 3200);
}
async function tasaEditarAsignacion(id){
  const a = (STATE.asignaciones || []).find(x => x.id === id);
  if(!a) return;
  const pm = abrirFormModal('Editar dinero recibido', [
    {id:'fecha', label:'Fecha en que lo recibieron', type:'date', value:a.fecha},
    {id:'usd', label:'Dólares recibidos', type:'text', value:String(a.usd)},
    {id:'tasa', label:'Tasa de ese día (Bs por dólar)', type:'text', value:String(a.tasa).replace('.', ',')},
    {id:'nota', label:'Concepto (opcional)', type:'text', value:escapeHtml(a.nota || '').replace(/"/g, '&quot;')}
  ]);
  {
    const fi = document.getElementById('fm-fecha'), ti = document.getElementById('fm-tasa');
    let tocada = false;
    ti.addEventListener('input', () => { tocada = true; });
    fi.max = ymd(new Date());
    fi.addEventListener('change', () => {
      if(tocada) return;
      const inf = tasaDeDiaInfo(fi.value);
      if(inf) ti.value = String(inf.t.tasa).replace('.', ',');
    });
  }
  const v = await pm;
  if(!v) return;
  const usd = numLatino(v.usd), tasa = numLatino(v.tasa);
  if(!(usd > 0) || !(tasa > 0) || !/^d{4}-d{2}-d{2}$/.test(v.fecha)){ showToast('Revisa la fecha, los dólares y la tasa', 3000); return; }
  if(v.fecha > ymd(new Date())){ showToast('La fecha del dinero recibido no puede ser futura', 3200); return; }
  a.fecha = v.fecha; a.usd = usd; a.tasa = Math.round(tasa * 10000) / 10000; a.nota = v.nota || '';
  await persist();
  renderAll();
  showToast('Registro actualizado: ' + fmtUsd2(usd) + ' del ' + fmtDate(v.fecha), 3200);
}
async function tasaQuitarAsignacion(id){
  const a = (STATE.asignaciones || []).find(x => x.id === id);
  if(!a) return;
  if(!confirm('¿Quitar este registro de ' + fmtUsd2(a.usd) + ' del ' + fmtDate(a.fecha) + '?')) return;
  STATE.asignaciones = STATE.asignaciones.filter(x => x.id !== id);
  await persist();
  renderAll();
  showToast('Registro quitado');
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-tasa-accion]');
  if(b){
    const k = b.dataset.tasaAccion;
    if(k === 'tasa') tasaNueva(); else if(k === 'calc-registrar') tcRegistrar(); else if(k === 'bcv') tasaTraerBCV(); else tasaAsignacionNueva();
    return;
  }
  const ed = e.target.closest('[data-tasa-editar-asig]');
  if(ed){ tasaEditarAsignacion(ed.dataset.tasaEditarAsig); return; }
  const q = e.target.closest('[data-tasa-quitar-asig]');
  if(q) tasaQuitarAsignacion(q.dataset.tasaQuitarAsig);
});

// Tarjeta del Resumen
function resumenTasa(){
  const el = document.getElementById('stat-tasa');
  if(!el) return;
  const {t, filas, tot} = tasaCalculo();
  let valor, sub, cls = '';
  if(!t){ valor = '—'; sub = 'Registra la tasa del día'; }
  else if(!filas.length){ valor = fmtTasa(t.tasa); sub = 'Bs por dólar · registra el dinero recibido'; }
  else if(tot.perdida > 0.005){ valor = '-' + fmtUsd2(tot.perdida); sub = Math.abs(tot.pct).toFixed(1) + '% perdido por la tasa (' + fmtTasa(t.tasa) + ')'; cls = 'perdida'; }
  else if(tot.perdida < -0.005){ valor = '+' + fmtUsd2(-tot.perdida); sub = Math.abs(tot.pct).toFixed(1) + '% ganado por la tasa (' + fmtTasa(t.tasa) + ')'; cls = 'ganancia'; }
  else { valor = fmtUsd2(0); sub = 'Sin diferencia · ' + fmtTasa(t.tasa); }
  el.classList.toggle('es-perdida', cls === 'perdida');
  el.classList.toggle('es-ganancia', cls === 'ganancia');
  el.innerHTML = '<div class="stat-card-head">' + statIcon('tasa') + '<div class="label">Dólar: pérdida o ganancia</div></div><div class="value">' + valor + '</div><div class="sub">' + sub + '</div>';
}

/* ============ DECISIONES DEL GOBERNADOR: a cuál actividad va y días cerrados ============
   - El Despacho confirma "Asistirá" o "No asistirá" en cada actividad; la dependencia lo ve al instante.
   - Si cambian la fecha o la hora de una actividad ya confirmada, la confirmación deja de valer y vuelve a "por confirmar".
   - El Despacho puede cerrar días (ej. 2 de diciembre): ese día las dependencias no pueden cargar actividades. */
let BLOQUEOS = {};
let bloqueosCol = null;
let unsubBloqueos = null;
let decisionPrev = null;

function asistenciaDe(a){
  if(!a.asistencia) return {estado:'pendiente', nota:'', delegado:'', cambio:false};
  if(a.asistenciaRef !== (a.fecha + '|' + (a.horaInicio || ''))) return {estado:'pendiente', nota:'', delegado:'', cambio:true};
  return {estado:a.asistencia, nota:a.asistenciaNota || '', delegado:a.delegadoNombre || '', cambio:false};
}
function marcaDec(a){ const e = asistenciaDe(a).estado; return e === 'si' ? ' dec-si' : e === 'no' ? ' dec-no' : ''; }
function diaCerrado(f){ return BLOQUEOS[f] || null; }

function suscribirBloqueos(){
  if(!(FIREBASE_ENABLED && window.firebase && firebase.firestore)) return;
  if(unsubBloqueos){ unsubBloqueos(); unsubBloqueos = null; }
  bloqueosCol = firebase.firestore().collection('bloqueos');
  unsubBloqueos = bloqueosCol.onSnapshot((snap) => {
    const m = {};
    snap.docs.forEach(d => { m[d.id] = d.data(); });
    BLOQUEOS = m;
    renderAgenda();
    if(!document.getElementById('sheet-decisiones').hidden) renderDecisiones();
  }, (err) => {
    if(firebaseAuthInstance && firebaseAuthInstance.currentUser) console.error('No se pudieron leer los días cerrados', err);
  });
}
async function guardarBloqueos(fechas, motivo){
  const datos = (f) => ({fecha:f, motivo, creadoEn:ahoraISO(), creadoPor:ADMIN_EMAIL});
  if(bloqueosCol){
    const lote = firebase.firestore().batch();
    fechas.forEach(f => lote.set(bloqueosCol.doc(f), datos(f)));
    await lote.commit();
  } else {
    if(!STATE.diasCerrados) STATE.diasCerrados = {};
    fechas.forEach(f => { STATE.diasCerrados[f] = datos(f); });
    BLOQUEOS = STATE.diasCerrados;
    await persist();
  }
}
async function quitarBloqueo(f){
  if(bloqueosCol) await bloqueosCol.doc(f).delete();
  else { if(STATE.diasCerrados) delete STATE.diasCerrados[f]; BLOQUEOS = STATE.diasCerrados || {}; await persist(); }
}

/* ---- asistencia del Gobernador ---- */
// A quién puede delegar el Gobernador: los responsables ya registrados en el organigrama.
function listaResponsables(){
  return getAllOrganismos().map(o => (o.responsable || '').trim())
    .filter(r => r && r !== 'Por definir' && r !== '—' && r !== 'Sin asignar')
    .filter((v, i, arr) => arr.indexOf(v) === i)
    .sort((a, b) => a.localeCompare(b, 'es'));
}
async function decidirAsistencia(id, valor){
  if(modoUnidad) return;
  const a = AGENDAS.find(x => x.id === id);
  if(!a) return;
  if(valor === null){
    ['asistencia','asistenciaNota','asistenciaFecha','asistenciaRef','asistenciaPor','delegadoNombre'].forEach(k => { delete a[k]; });
    if(!Array.isArray(a.historial)) a.historial = [];
    a.historial.push({fecha:ahoraISO(), accion:'Se quitó la decisión de asistencia del Gobernador'});
  } else {
    _agUnidades = null;
    const campos = valor === 'si'
      ? [{id:'nota', label:'Nota para ' + agUnidadCorto(a.unidadId) + ' (opcional, ellos lo verán)', type:'textarea', placeholder:'Ej. Intervendrá 15 minutos. Llegar con 30 min de anticipación.'}]
      : [{id:'delegado', label:'¿En quién delega? (elige de la lista del organigrama o escribe otra persona)', type:'text', placeholder:'Nombre de quien asistirá en su lugar', opciones:listaResponsables()},
         {id:'nota', label:'Instrucciones para ' + agUnidadCorto(a.unidadId) + ' (opcional, ellos lo verán)', type:'textarea', placeholder:'Ej. Coordinar con el delegado antes del evento.'}];
    const v = await abrirFormModal(valor === 'si' ? 'El Gobernador asistirá' : 'El Gobernador delega esta actividad', campos);
    if(!v) return;
    a.asistencia = valor;
    a.asistenciaNota = v.nota || '';
    a.delegadoNombre = valor === 'no' ? (v.delegado || '') : '';
    a.asistenciaFecha = ahoraISO();
    a.asistenciaRef = a.fecha + '|' + (a.horaInicio || '');
    a.asistenciaPor = ADMIN_EMAIL;
    if(!Array.isArray(a.historial)) a.historial = [];
    a.historial.push({fecha:ahoraISO(), accion:valor === 'si' ? 'El Gobernador confirmó que asistirá' + (v.nota ? ': ' + v.nota : '') : 'El Gobernador delegó' + (v.delegado ? ' en ' + v.delegado : '') + (v.nota ? ': ' + v.nota : '')});
  }
  const ok = await agGuardarDoc(a);
  if(ok) showToast(valor === null ? 'Decisión quitada' : (valor === 'si' ? 'Confirmado: el Gobernador asistirá' : 'Delegado' + (a.delegadoNombre ? ' en ' + a.delegadoNombre : '')));
  renderAgenda();
  if(!document.getElementById('sheet-decisiones').hidden) renderDecisiones();
}

function decisionHtml(a){
  const d = asistenciaDe(a);
  let estado;
  if(d.estado === 'si') estado = '<span class="dec-pill si">✓ El Gobernador asistirá</span>';
  else if(d.estado === 'no') estado = '<span class="dec-pill no">🤝 Delega' + (d.delegado ? ' en ' + escapeHtml(d.delegado) : '') + '</span>';
  else estado = '<span class="dec-pill pend">⏳ Por confirmar</span>';
  let h = '<div class="ag-asist">' + estado;
  if(d.cambio) h += '<small class="dec-cambio">Cambió la fecha u hora: hay que confirmar de nuevo.</small>';
  if(d.nota) h += '<small class="dec-nota">' + escapeHtml(d.nota) + '</small>';
  if(!modoUnidad){
    h += '<span class="dec-botones"><button type="button" class="btn small' + (d.estado === 'si' ? ' on-si' : '') + '" data-dec-si="' + a.id + '">✓ Asistirá</button>' +
      '<button type="button" class="btn small' + (d.estado === 'no' ? ' on-no' : '') + '" data-dec-no="' + a.id + '">🤝 Delegar</button>' +
      (d.estado !== 'pendiente' ? '<button type="button" class="btn small ghost" data-dec-quitar="' + a.id + '">Quitar</button>' : '') + '</span>';
  }
  return h + '</div>';
}

function actualizarBadgeDecisiones(){
  const n = document.getElementById('ag-decisiones-n');
  if(!n) return;
  const hoy = ymd(new Date());
  const c = AGENDAS.filter(a => a.estado !== 'realizada' && a.fecha >= hoy && asistenciaDe(a).estado === 'pendiente').length;
  n.textContent = c;
  n.hidden = !c;
}

function renderDecisiones(){
  const cont = document.getElementById('dec-cuerpo');
  if(!cont) return;
  _agUnidades = null;
  const hoy = ymd(new Date());
  const futuras = AGENDAS.filter(a => a.estado !== 'realizada' && a.fecha >= hoy).sort((x, y) => (x.fecha + (x.horaInicio || '')).localeCompare(y.fecha + (y.horaInicio || '')));
  const pend = futuras.filter(a => asistenciaDe(a).estado === 'pendiente');
  const hechas = futuras.filter(a => asistenciaDe(a).estado !== 'pendiente');
  const cerrados = Object.keys(BLOQUEOS).filter(f => f >= hoy).sort();
  const fila = (a) => {
    const d = asistenciaDe(a);
    const lugar = a.ubicacion || (a.geo && a.geo.direccion) || '';
    return '<div class="dec-fila"><div class="dec-cuando"><b>' + escapeHtml(a.horaInicio || 'Todo el día') + '</b><small>' + escapeHtml(fmtDate(a.fecha)) + '</small></div>' +
      '<div class="dec-info"><b>' + escapeHtml(a.actividad) + '</b><small><i class="ag-dot" style="background:' + colorUnidad(a.unidadId) + '"></i>' + escapeHtml(agUnidadCorto(a.unidadId)) + (lugar ? ' · ' + escapeHtml(lugar) : '') + '</small>' +
      (d.estado !== 'pendiente' ? '<span class="dec-pill ' + d.estado + '">' + (d.estado === 'si' ? '✓ Asistirá' : '🤝 Delega' + (d.delegado ? ' en ' + escapeHtml(d.delegado) : '')) + '</span>' : '') + '</div>' +
      '<div class="dec-acc"><button type="button" class="btn small' + (d.estado === 'si' ? ' on-si' : '') + '" data-dec-si="' + a.id + '">✓ Asistirá</button><button type="button" class="btn small' + (d.estado === 'no' ? ' on-no' : '') + '" data-dec-no="' + a.id + '">🤝 Delegar</button></div></div>';
  };
  cont.innerHTML =
    '<h4 class="ar-sec">Por confirmar <span>' + pend.length + '</span></h4>' +
    (pend.length ? pend.slice(0, 40).map(fila).join('') : '<p class="per-vacio">No hay actividades esperando tu decisión.</p>') +
    '<h4 class="ar-sec">Días cerrados <span>' + cerrados.length + '</span><button type="button" class="btn small primary dec-cerrar-btn" data-abrir-cerrar-dias>+ Cerrar días</button></h4>' +
    (cerrados.length ? cerrados.map(f => '<div class="dec-fila cerrado"><div class="dec-cuando"><b>' + escapeHtml(fmtDate(f)) + '</b><small>' + escapeHtml(fmtDiaLargo(f).split(',')[0]) + '</small></div><div class="dec-info"><b>🚫 ' + escapeHtml(BLOQUEOS[f].motivo || 'Día cerrado') + '</b><small>Las dependencias no pueden cargar actividades</small></div><div class="dec-acc"><button type="button" class="btn small" data-dia-reabrir="' + f + '">Reabrir</button></div></div>').join('') : '<p class="per-vacio">No hay días cerrados.</p>') +
    '<h4 class="ar-sec">Ya decididas <span>' + hechas.length + '</span></h4>' +
    (hechas.length ? hechas.slice(0, 30).map(fila).join('') : '<p class="per-vacio">Todavía no has confirmado ninguna.</p>');
}

function abrirCerrarDias(f){
  const hoy = ymd(new Date());
  const desde = f && f >= hoy ? f : (agendaFechaSel >= hoy ? agendaFechaSel : hoy);
  document.getElementById('cd-desde').value = desde;
  document.getElementById('cd-hasta').value = '';
  document.getElementById('cd-motivo').value = '';
  document.getElementById('cd-error').textContent = '';
  document.getElementById('cd-desde').min = hoy;
  document.getElementById('sheet-cerrar-dias').hidden = false;
  document.body.classList.add('sheet-open');
  setTimeout(() => document.getElementById('cd-motivo').focus(), 60);
}

let cerrandoDias = false;
document.getElementById('form-cerrar-dias').addEventListener('submit', async (e) => {
  e.preventDefault();
  if(cerrandoDias || modoUnidad) return;
  const err = (m) => { document.getElementById('cd-error').textContent = m; };
  const hoy = ymd(new Date());
  const desde = document.getElementById('cd-desde').value;
  const hasta = document.getElementById('cd-hasta').value || desde;
  const motivo = document.getElementById('cd-motivo').value.trim();
  if(!desde) return err('Elige el día (o el primer día).');
  if(desde < hoy) return err('Elige hoy o un día futuro.');
  if(hasta < desde) return err('El último día no puede ser antes del primero.');
  if(motivo.length < 3) return err('Escribe el motivo (mínimo 3 letras). Las dependencias lo verán.');
  const fechas = [];
  const p = desde.split('-').map(Number);
  for(let i = 0; i < 62; i++){
    const f = ymd(new Date(p[0], p[1] - 1, p[2] + i));
    if(f > hasta) break;
    fechas.push(f);
  }
  if(fechas[fechas.length - 1] !== hasta) return err('Máximo 60 días seguidos.');
  err('');
  cerrandoDias = true;
  try{
    await guardarBloqueos(fechas, motivo);
    const conActividad = AGENDAS.filter(a => fechas.includes(a.fecha)).length;
    document.getElementById('sheet-cerrar-dias').hidden = true;
    if(!document.querySelector('.sheet-overlay:not([hidden])')) document.body.classList.remove('sheet-open');
    showToast((fechas.length === 1 ? 'Día cerrado' : fechas.length + ' días cerrados') + '.' + (conActividad ? ' Ya hay ' + conActividad + ' actividad' + (conActividad === 1 ? '' : 'es') + ' cargada' + (conActividad === 1 ? '' : 's') + ' esos días: pídeles reprogramar.' : ''), conActividad ? 6000 : 3000);
    renderAgenda();
    if(!document.getElementById('sheet-decisiones').hidden) renderDecisiones();
  }catch(ex){
    console.error('No se pudieron cerrar los días', ex);
    err('No se pudo cerrar. Revisa la conexión e inténtalo otra vez.');
  }finally{ cerrandoDias = false; }
});

// aviso dentro del formulario de la actividad cuando el día elegido está cerrado
function actualizarAvisoDia(){
  const el = document.getElementById('ag-dia-aviso');
  if(!el) return;
  const f = document.getElementById('ag-fecha').value;
  const b = f ? diaCerrado(f) : null;
  el.textContent = b ? '🚫 Día cerrado por el Despacho: ' + (b.motivo || '') + (modoUnidad ? '. Elige otra fecha.' : '. Tú puedes cargarla igual.') : '';
  el.hidden = !b;
}
// Próximos días en que la institución sí puede cargar actividades
function renderDiasLibres(){
  const el = document.getElementById('ag-dias-libres');
  if(!el) return;
  if(!modoUnidad){ el.hidden = true; el.innerHTML = ''; return; }
  const libres = [];
  const hoyD = new Date();
  for(let i = 0; i < 90 && libres.length < 7; i++){
    const d = new Date(hoyD.getFullYear(), hoyD.getMonth(), hoyD.getDate() + i);
    const f = ymd(d);
    if(!diaCerrado(f)) libres.push({f, d});
  }
  const actual = document.getElementById('ag-fecha').value;
  el.innerHTML = '<span>Días disponibles:</span>' + libres.map(x => '<button type="button" class="ag-dia-libre' + (x.f === actual ? ' on' : '') + '" data-ag-dia-libre="' + x.f + '">' + escapeHtml(x.d.toLocaleDateString('es-VE', {weekday:'short', day:'numeric', month:'short'})) + '</button>').join('');
  el.hidden = false;
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-ag-dia-libre]');
  if(!b) return;
  document.getElementById('ag-fecha').value = b.dataset.agDiaLibre;
  actualizarAvisoDia();
  renderDiasLibres();
});
document.getElementById('ag-fecha').addEventListener('input', renderDiasLibres);
document.getElementById('ag-fecha').addEventListener('change', renderDiasLibres);
document.getElementById('ag-fecha').addEventListener('input', actualizarAvisoDia);
document.getElementById('ag-fecha').addEventListener('change', actualizarAvisoDia);

document.getElementById('ag-decisiones').addEventListener('click', () => { renderDecisiones(); abrirSheet('sheet-decisiones'); });
document.addEventListener('click', (e) => {
  const si = e.target.closest('[data-dec-si]');
  if(si){ decidirAsistencia(Number(si.dataset.decSi), 'si'); return; }
  const no = e.target.closest('[data-dec-no]');
  if(no){ decidirAsistencia(Number(no.dataset.decNo), 'no'); return; }
  const qt = e.target.closest('[data-dec-quitar]');
  if(qt){ decidirAsistencia(Number(qt.dataset.decQuitar), null); return; }
  const ab = e.target.closest('[data-abrir-cerrar-dias]');
  if(ab){ abrirCerrarDias(); return; }
  const cd = e.target.closest('[data-ag-cerrar-dia]');
  if(cd){ abrirCerrarDias(agendaFechaSel); return; }
  const re = e.target.closest('[data-dia-reabrir]');
  if(re){
    const f = re.dataset.diaReabrir;
    if(!confirm('¿Reabrir el ' + fmtDate(f) + '? Las dependencias podrán cargar actividades ese día.')) return;
    quitarBloqueo(f).then(() => { showToast('Día reabierto'); renderAgenda(); if(!document.getElementById('sheet-decisiones').hidden) renderDecisiones(); })
      .catch(() => showToast('No se pudo reabrir el día. Inténtalo otra vez.'));
  }
});

/* ============ PERSONAS: lo que ha pedido y recibido cada ciudadano ============ */
function normTxt(s){
  return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
}
function setBadge(id, n){
  const el = document.getElementById(id);
  if(!el) return;
  el.textContent = n;
  if(n) el.removeAttribute('data-cero'); else el.setAttribute('data-cero', '');
}
// Une peticiones y ayudas por número de cédula (solo los dígitos, así V-12.345.678 y 12345678 son la misma persona)
function personasIndex(){
  const mapa = new Map();
  const obtener = (cedula, nombre) => {
    const k = cedulaNorm(cedula) || ('n:' + normTxt(nombre));
    if(!mapa.has(k)) mapa.set(k, {k, cedula:'', nombre:'', telefono:'', correo:'', direccion:'', peticiones:[], ayudas:[]});
    const p = mapa.get(k);
    if(!p.cedula && cedula) p.cedula = cedula;
    if(!p.nombre && nombre) p.nombre = nombre;
    return p;
  };
  (CIUDADANOS || []).forEach(c => {
    const p = obtener(c.cedula, nombreCiudadano(c));
    p.registro = c;
    p.telefono = c.telefono || p.telefono;
    p.correo = c.correo || p.correo;
    p.direccion = c.direccion || p.direccion;
  });
  PETICIONES.forEach(pe => {
    const p = obtener(pe.cedula, nombreCompletoPeticion(pe).trim());
    if(!p.base) p.base = {nombres:pe.nombres, apellidos:pe.apellidos, sector:pe.sector};
    p.peticiones.push(pe);
    if(pe.telefono && !p.registro) p.telefono = pe.telefono;
    if(pe.correo && !p.registro) p.correo = pe.correo;
    if(pe.direccion && !p.registro) p.direccion = pe.direccion;
  });
  AYUDAS.forEach(a => {
    if(!a.cedula && !a.beneficiario) return;
    obtener(a.cedula, (a.beneficiario || '').trim()).ayudas.push(a);
  });
  return Array.from(mapa.values());
}
function personaLink(cedula, nombre){
  const txt = (nombre || cedula || '').trim() || '—';
  return '<a href="#" class="link-persona" data-persona="' + aAttr(cedula || nombre) + '" title="Ver todo lo de esta persona">' + escapeHtml(txt) + '</a>';
}
function buscarPersonas(q){
  const qn = normTxt(q);
  const qd = cedulaNorm(q);
  const tokens = qn.split(' ').filter(Boolean);
  return personasIndex().filter(p => {
    if(qd.length >= 3 && cedulaNorm(p.cedula).includes(qd)) return true;
    const nn = normTxt(p.nombre);
    return tokens.length > 0 && tokens.every(t => nn.includes(t));
  }).sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
}

function renderPersonas(){
  const cont = document.getElementById('cc-persona-res');
  const q = document.getElementById('cc-buscar-persona').value.trim();
  if(!cont) return;
  if(q.length < 2){ cont.innerHTML = '<div class="empty-state" style="padding:26px;">Escribe una cédula (solo números) o el nombre de la persona.</div>'; return; }
  const res = buscarPersonas(q);
  if(!res.length){
    cont.innerHTML = '<div class="empty-state" style="padding:26px;">No se encontró a nadie con «' + escapeHtml(q) + '».<br><span style="font-size:12.5px;">Revisa la cédula (solo números) o prueba con un solo apellido.</span></div>';
    return;
  }
  const abrir = res.length <= 3;
  cont.innerHTML = '<p class="per-cuenta">' + res.length + (res.length === 1 ? ' persona encontrada' : ' personas encontradas') + '</p>' + res.slice(0, 25).map(p => {
    const entregado = p.ayudas.filter(a => a.estado === 'ejecutada').reduce((s, a) => s + a.monto, 0);
    const enTramite = p.ayudas.filter(a => a.estado !== 'ejecutada').reduce((s, a) => s + a.monto, 0);
    const ayudasT = p.ayudas.length
      ? '<table class="per-tabla"><thead><tr><th>Fecha</th><th>Ayuda</th><th>Entregada por</th><th>Fuente</th><th>Monto</th><th>Estado</th></tr></thead><tbody>' +
        p.ayudas.slice().sort((a, b) => new Date(b.fecha) - new Date(a.fecha)).map(a =>
          '<tr><td>' + fmtDate((a.fecha || '').slice(0, 10)) + '</td><td>' + escapeHtml(a.descripcion) + '</td><td>' + escapeHtml(nombreUnidad(a.dependenciaId)) + '</td><td>' + (FUENTE_LABELS[a.fuente] || '') + '</td><td>' + fmtMoney(a.monto) + '</td><td><span class="estado-pill estado-' + a.estado + '">' + AYUDA_ESTADO_LABELS[a.estado] + '</span></td></tr>').join('') + '</tbody></table>'
      : '<p class="per-vacio">No tiene ayudas registradas.</p>';
    const petT = p.peticiones.length
      ? '<table class="per-tabla"><thead><tr><th>Fecha</th><th>N° Seguimiento</th><th>Asunto</th><th>Ente</th><th>Estado</th></tr></thead><tbody>' +
        p.peticiones.slice().sort((a, b) => new Date(b.fecha) - new Date(a.fecha)).map(pe =>
          '<tr><td>' + fmtDate((pe.fecha || '').slice(0, 10)) + '</td><td><span class="stamp" style="font-size:10px;">' + pe.tracking + '</span></td><td>' + escapeHtml(pe.asunto) + '</td><td>' + (pe.organismoId ? escapeHtml(nombreUnidad(pe.organismoId)) : '—') + '</td><td><span class="estado-pill estado-pet-' + pe.estado + '">' + PETICION_ESTADO_LABELS[pe.estado] + '</span></td></tr>').join('') + '</tbody></table>'
      : '<p class="per-vacio">No ha hecho peticiones.</p>';
    return '<details class="per-card"' + (abrir ? ' open' : '') + '><summary>' +
      '<span class="per-nombre">' + escapeHtml(p.nombre || 'Sin nombre') + '</span>' +
      '<span class="per-ced">' + (p.cedula ? 'C.I. ' + escapeHtml(p.cedula) : 'Sin cédula') + '</span>' +
      '<span class="per-chips"><b>' + p.ayudas.length + '</b> ayudas · <b>' + fmtMoney(entregado) + '</b> entregado' + (enTramite ? ' · ' + fmtMoney(enTramite) + ' en trámite' : '') + ' · <b>' + p.peticiones.length + '</b> peticiones</span></summary>' +
      '<div class="per-cuerpo">' +
        (p.registro
          ? fichaDatosCiudadano(p.registro) + '<div class="per-acc"><button type="button" class="btn small" data-cz-editar="' + p.registro.id + '">Editar datos</button></div>'
          : '<div class="per-contacto">' + (p.telefono ? '📞 ' + escapeHtml(p.telefono) + '   ' : '') + (p.correo ? '✉ ' + escapeHtml(p.correo) + '   ' : '') + (p.direccion ? '📍 ' + escapeHtml(p.direccion) : '') + '</div>' +
            (p.cedula ? '<div class="per-aviso">Esta persona todavía no tiene su ficha completa. <button type="button" class="btn small primary" data-cz-nuevo="' + aAttr(p.cedula) + '">Completar registro</button></div>' : '')) +
        '<h4 class="per-sec">Ayudas sociales recibidas</h4>' + ayudasT +
        '<h4 class="per-sec">Peticiones</h4>' + petT +
      '</div></details>';
  }).join('') + (res.length > 25 ? '<p class="per-cuenta">Se muestran 25. Escribe más datos para afinar.</p>' : '');
}

let ccVista = 'hub';
const CC_TITULOS = {peticiones:'Peticiones ciudadanas', ciudadanos:'Ciudadanos registrados', ayudas:'Ayudas sociales'};
function ccActualizarVistas(){
  const hub = document.getElementById('cc-hub');
  if(!hub) return;
  const enHub = ccVista === 'hub';
  hub.hidden = !enHub;
  document.getElementById('cc-listas').hidden = enHub;
  ['peticiones','ciudadanos','ayudas'].forEach(k => { document.getElementById('cc-pane-' + k).hidden = ccVista !== k; });
  if(!enHub){
    document.getElementById('cc-lista-titulo').textContent = CC_TITULOS[ccVista];
    document.getElementById('cc-lista-botones').innerHTML = ccVista === 'peticiones' ? '<button type="button" class="btn primary" data-cc-accion="pet">+ Nueva petición</button>'
      : ccVista === 'ayudas' ? '<button type="button" class="btn primary" data-sheet-abrir="sheet-ayuda">+ Registrar ayuda</button>'
      : '<button type="button" class="btn primary" data-cz-nuevo="">+ Registrar ciudadano</button>';
  }
  renderCiudadanos();
  document.getElementById('hub-pet').textContent = PETICIONES.filter(p => petEnTab(p, 'pendientes')).length;
  document.getElementById('hub-cz').textContent = CIUDADANOS.length;
  document.getElementById('hub-ay').textContent = AYUDAS.filter(a => a.estado === 'pendiente').length;
  if(!document.getElementById('sheet-persona').hidden) renderPersonas();
}
function ccIr(v){ ccVista = v; ccActualizarVistas(); window.scrollTo(0, 0); }
function abrirPersonas(q){
  document.getElementById('cc-buscar-persona').value = q || '';
  renderPersonas();
  abrirSheet('sheet-persona');
}

async function asignarBeneficiario(id){
  const a = AYUDAS.find(x => x.id === id);
  if(!a) return;
  const v = await abrirFormModal('¿Quién recibió esta ayuda?', [
    {id:'cedula', label:'Cédula del beneficiario', type:'text', placeholder:'V-12345678', value:aAttr(a.cedula || '')},
    {id:'nombre', label:'Nombres y apellidos', type:'text', value:aAttr(a.beneficiario || '')}
  ]);
  if(!v) return;
  const d = cedulaNorm(v.cedula);
  if(!v.nombre || d.length < 5 || d.length > 9){ showToast('Escribe el nombre y una cédula de 5 a 9 números'); return; }
  const ex = personasIndex().find(p => cedulaNorm(p.cedula) === d);
  if(ex && normTxt(ex.nombre) !== normTxt(v.nombre)){ showToast('Esa cédula ya está registrada a nombre de ' + ex.nombre, 4000); return; }
  a.cedula = v.cedula; a.beneficiario = v.nombre;
  await persist();
  renderAll();
  showToast('Beneficiario asignado');
}

/* ============ RENDER: AYUDAS SOCIALES ============ */
function renderAyudas(){
  setBadge('count-ayudas', AYUDAS.filter(a => a.estado === 'pendiente').length);

  const filterDep = document.getElementById('ayuda-filter-dep').value;
  const filterFuente = document.getElementById('ayuda-filter-fuente').value;
  const filterEstado = document.getElementById('ayuda-filter-estado').value;
  const search = normTxt(document.getElementById('ayuda-search').value);
  const searchDig = cedulaNorm(document.getElementById('ayuda-search').value);
  const filterAnio = document.getElementById('ayuda-filter-anio').value;
  const fechaDesde = document.getElementById('ayuda-fecha-desde').value;
  const fechaHasta = document.getElementById('ayuda-fecha-hasta').value;
  poblarSelectAnios(document.getElementById('ayuda-filter-anio'), AYUDAS, a => a.fecha);

  let filtered = AYUDAS.filter(a =>
    (!filterDep || a.dependenciaId === filterDep) &&
    (!filterFuente || a.fuente === filterFuente) &&
    (!filterEstado || a.estado === filterEstado) &&
    (!search || normTxt(a.descripcion + ' ' + (a.beneficiario || '')).includes(search) || (searchDig.length >= 3 && cedulaNorm(a.cedula).includes(searchDig))) &&
    coincideFiltroFecha(a.fecha, fechaDesde, fechaHasta, filterAnio)
  );
  filtered.sort((a,b) => new Date(b.fecha) - new Date(a.fecha));

  const totales = {};
  AYUDAS.forEach(a => { totales[a.fuente] = (totales[a.fuente] || 0) + a.monto; });
  const sinBenef = AYUDAS.filter(a => !a.cedula).length;
  document.getElementById('ayudas-summary').innerHTML = Object.keys(FUENTE_LABELS).map(f =>
    '<div class="ayuda-chip">' + FUENTE_LABELS[f] + ': <strong>' + fmtMoney(totales[f] || 0) + '</strong></div>'
  ).join('') + (sinBenef ? '<div class="ayuda-chip aviso">' + sinBenef + ' sin beneficiario registrado</div>' : '');

  const body = document.getElementById('ayudas-body');
  const pg = paginar('ay', filtered.length, 15);
  dibujarPager('ayudas-pager', pg, filtered.length === 1 ? 'ayuda' : 'ayudas');
  if(filtered.length === 0){
    body.innerHTML = '<tr><td colspan="7"><div class="empty-state">No hay ayudas sociales con esos criterios.</div></td></tr>';
    return;
  }
  body.innerHTML = filtered.slice(pg.ini, pg.fin).map(a =>
    '<tr><td>' + (a.cedula || a.beneficiario
      ? personaLink(a.cedula, a.beneficiario) + (a.cedula ? '<div class="tenue" style="font-style:normal;font-size:11px;">C.I. ' + escapeHtml(a.cedula) + '</div>' : '')
      : '<button type="button" class="btn small" onclick="asignarBeneficiario(' + a.id + ')">+ Asignar</button>') + '</td>' +
    '<td>' + escapeHtml(a.descripcion) + '</td>' +
    '<td>' + escapeHtml(nombreUnidad(a.dependenciaId)) + '</td>' +
    '<td>' + FUENTE_LABELS[a.fuente] + '</td>' +
    '<td>' + fmtMoney(a.monto) + '</td>' +
    '<td><span class="estado-pill estado-' + a.estado + '">' + AYUDA_ESTADO_LABELS[a.estado] + '</span></td>' +
    '<td style="white-space:nowrap;">' + fmtDateTime(a.fecha) + '</td></tr>'
  ).join('');
}

/* ============ REGISTRO DE CIUDADANOS (datos completos) ============ */
const ESTADOS_VE = ['Amazonas','Anzoátegui','Apure','Aragua','Barinas','Bolívar','Carabobo','Cojedes','Delta Amacuro','Distrito Capital','Falcón','Guárico','La Guaira','Lara','Mérida','Miranda','Monagas','Nueva Esparta','Portuguesa','Sucre','Táchira','Trujillo','Yaracuy','Zulia'];
const MUNICIPIOS_TACHIRA = ['Andrés Bello','Antonio Rómulo Costa','Ayacucho','Bolívar','Cárdenas','Córdoba','Fernández Feo','Francisco de Miranda','García de Hevia','Guásimos','Independencia','Jáuregui','José María Vargas','Junín','Libertad','Libertador','Lobatera','Michelena','Panamericano','Pedro María Ureña','Rafael Urdaneta','Samuel Darío Maldonado','San Cristóbal','San Judas Tadeo','Seboruco','Simón Rodríguez','Sucre','Torbes','Uribante'];
let ciudadanoEditId = null;

document.getElementById('cz-estado').innerHTML = ESTADOS_VE.map(e => '<option' + (e === 'Táchira' ? ' selected' : '') + '>' + e + '</option>').join('');

/* ---- Lugar de residencia: se elige de una lista y, si no aparece, se escribe ---- */
// Base de parroquias de Táchira (punto de partida; lo que se escriba nuevo se recuerda para la próxima vez).
const PARROQUIAS_TACHIRA = {
  'Andrés Bello':['Cordero'], 'Antonio Rómulo Costa':['Las Mesas'], 'Ayacucho':['Colón','Rivas Berti','San Pedro del Río'],
  'Bolívar':['San Antonio del Táchira','Palotal','Juan Vicente Gómez','Isaías Medina Angarita'], 'Cárdenas':['Táriba','Palmira','Amenodoro Ángel Lamus'],
  'Córdoba':['Santa Ana del Táchira'], 'Fernández Feo':['San Rafael del Piñal','Alberto Adriani','Santo Domingo'], 'Francisco de Miranda':['San José de Bolívar'],
  'García de Hevia':['La Fría','Boca de Grita','José Antonio Páez'], 'Guásimos':['Palmira'], 'Independencia':['Capacho Nuevo','Juan Germán Roscio','Román Cárdenas'],
  'Jáuregui':['La Grita','Emilio Constantino Guerrero','Monseñor Miguel Antonio Salas'], 'José María Vargas':['El Cobre'], 'Junín':['Rubio','Bramón','La Petrólea','Quinimarí'],
  'Libertad':['Capacho Viejo','Cipriano Castro','Manuel Felipe Rugeles'], 'Libertador':['Abejales','Doradas','Emeterio Ochoa','San Joaquín de Navay'],
  'Lobatera':['Lobatera','Constitución'], 'Michelena':['Michelena'], 'Panamericano':['Coloncito','La Palmita'], 'Pedro María Ureña':['Ureña','Nueva Arcadia'],
  'Rafael Urdaneta':['Delicias'], 'Samuel Darío Maldonado':['Boconó','Hernández'], 'San Cristóbal':['La Concordia','Pedro María Morantes','San Juan Bautista','San Sebastián','Dr. Francisco Romero Lobo'],
  'San Judas Tadeo':['Umuquena'], 'Seboruco':['Seboruco'], 'Simón Rodríguez':['San Simón'], 'Sucre':['Queniquea','San Pablo','Eleazar López Contreras'],
  'Torbes':['San Josecito'], 'Uribante':['Pregonero','Cárdenas','Potosí','Juan Pablo Peñaloza']
};
function lugarUnico(arr){ return Array.from(new Set(arr.filter(Boolean))).sort((a, b) => a.localeCompare(b, 'es')); }
function lugarAprendido(campo, filtro){ return (CIUDADANOS || []).filter(filtro).map(c => (c[campo] || '').trim()); }
function czVal(k){ return document.getElementById('cz-' + k).value.trim(); }

function comboLugar(campo, opciones){
  const sel = document.getElementById('cz-' + campo + '-sel'), inp = document.getElementById('cz-' + campo);
  const valor = inp.value.trim();
  sel.innerHTML = '<option value="">Elige…</option>' + opciones.map(o => '<option value="' + aAttr(o) + '">' + escapeHtml(o) + '</option>').join('') + '<option value="__otra">Otro (escribir)</option>';
  if(!opciones.length){ sel.hidden = true; inp.hidden = false; return; }
  sel.hidden = false;
  if(valor && opciones.includes(valor)){ sel.value = valor; inp.hidden = true; }
  else if(valor){ sel.value = '__otra'; inp.hidden = false; }
  else { sel.value = ''; inp.hidden = true; }
}
function czOpcionesMunicipio(){
  const est = czVal('estado');
  return lugarUnico((est === 'Táchira' ? MUNICIPIOS_TACHIRA : []).concat(lugarAprendido('municipio', c => c.estado === est)));
}
function czOpcionesParroquia(){
  const est = czVal('estado'), mun = czVal('municipio');
  if(!mun) return [];
  return lugarUnico((est === 'Táchira' ? (PARROQUIAS_TACHIRA[mun] || []) : []).concat(lugarAprendido('parroquia', c => c.estado === est && c.municipio === mun)));
}
function czOpcionesSector(){
  const est = czVal('estado'), mun = czVal('municipio'), par = czVal('parroquia');
  if(!mun) return [];
  return lugarUnico(lugarAprendido('sector', c => c.estado === est && c.municipio === mun && (!par || c.parroquia === par)));
}
function czRefrescarMunicipio(){ comboLugar('municipio', czOpcionesMunicipio()); czRefrescarParroquia(); }
function czRefrescarParroquia(){ comboLugar('parroquia', czOpcionesParroquia()); czRefrescarSector(); }
function czRefrescarSector(){ comboLugar('sector', czOpcionesSector()); }
function iniciarLugares(){ czRefrescarMunicipio(); }

['municipio', 'parroquia', 'sector'].forEach(campo => {
  const sel = document.getElementById('cz-' + campo + '-sel'), inp = document.getElementById('cz-' + campo);
  sel.addEventListener('change', () => {
    if(sel.value === '__otra'){ inp.value = ''; inp.hidden = false; inp.focus(); }
    else { inp.value = sel.value; inp.hidden = true; }
    if(campo === 'municipio'){ document.getElementById('cz-parroquia').value = ''; document.getElementById('cz-sector').value = ''; czRefrescarParroquia(); }
    else if(campo === 'parroquia'){ document.getElementById('cz-sector').value = ''; czRefrescarSector(); }
  });
  inp.addEventListener('change', () => {
    if(campo === 'municipio') czRefrescarParroquia();
    else if(campo === 'parroquia') czRefrescarSector();
  });
});
document.getElementById('cz-estado').addEventListener('change', () => {
  ['municipio', 'parroquia', 'sector'].forEach(k => { document.getElementById('cz-' + k).value = ''; });
  czRefrescarMunicipio();
});

function nombreCiudadano(c){ return ((c.nombres || '') + ' ' + (c.apellidos || '')).trim(); }
function edadDe(fecha){
  if(!fecha) return null;
  const n = new Date(fecha + 'T00:00:00'), h = new Date();
  if(isNaN(n.getTime())) return null;
  let e = h.getFullYear() - n.getFullYear();
  if(h.getMonth() < n.getMonth() || (h.getMonth() === n.getMonth() && h.getDate() < n.getDate())) e--;
  return e;
}
function ciudadanoPorCedula(ced, excluirId){
  const d = cedulaNorm(ced);
  return d ? (CIUDADANOS || []).find(c => cedulaNorm(c.cedula) === d && c.id !== excluirId) : null;
}

function abrirFormCiudadano(id, prefill){
  ciudadanoEditId = id || null;
  const c = id ? CIUDADANOS.find(x => x.id === id) : null;
  const v = c || prefill || {};
  const set = (k, val) => { document.getElementById('cz-' + k).value = val == null ? '' : val; };
  document.getElementById('cz-titulo').textContent = c ? 'Editar ciudadano' : 'Registrar ciudadano';
  document.getElementById('cz-guardar').textContent = c ? 'Guardar cambios' : 'Guardar ciudadano';
  const m = String(v.cedula || '').match(/^([VE])[-\s]?(.*)$/i);
  set('nac', m ? m[1].toUpperCase() : 'V');
  set('ced', m ? m[2] : (v.cedula || ''));
  set('nombres', v.nombres); set('apellidos', v.apellidos); set('fnac', v.fechaNac);
  set('lnac', v.lugarNac); set('sexo', v.sexo || ''); set('civil', v.estadoCivil || ''); set('ocupacion', v.ocupacion);
  set('correo', v.correo); set('tel', v.telefono); set('tel2', v.telefono2);
  set('estado', v.estado || 'Táchira'); set('municipio', v.municipio); set('parroquia', v.parroquia);
  set('sector', v.sector); set('direccion', v.direccion); set('referencia', v.referencia); set('obs', v.observaciones);
  document.getElementById('cz-error').textContent = '';
  iniciarLugares();
  document.getElementById('cz-fnac').max = ymd(new Date());
  abrirSheet('sheet-ciudadano');
}

document.getElementById('form-ciudadano').addEventListener('submit', async (e) => {
  e.preventDefault();
  const val = (k) => document.getElementById('cz-' + k).value.trim();
  const err = (m, campo) => { document.getElementById('cz-error').textContent = m; if(campo) document.getElementById('cz-' + campo).focus(); };
  const digitos = cedulaNorm(val('ced'));
  if(!val('nombres')) return err('Escribe los nombres.', 'nombres');
  if(!val('apellidos')) return err('Escribe los apellidos.', 'apellidos');
  if(digitos.length < 5 || digitos.length > 9) return err('La cédula debe tener entre 5 y 9 números.', 'ced');
  const cedula = val('nac') + '-' + digitos;
  const repetido = ciudadanoPorCedula(cedula, ciudadanoEditId);
  if(repetido) return err('Esa cédula ya está registrada a nombre de ' + nombreCiudadano(repetido) + '. Búscalo y edítalo en lugar de crear otro.', 'ced');
  const fnac = val('fnac');
  if(!fnac) return err('Escribe la fecha de nacimiento.', 'fnac');
  const edad = edadDe(fnac);
  if(edad === null || edad < 0 || edad > 120) return err('La fecha de nacimiento no es válida.', 'fnac');
  if(val('correo') && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(val('correo'))) return err('El correo no parece válido.', 'correo');
  const telOk = (t) => !t || cedulaNorm(t).length >= 7;
  if(!telOk(val('tel'))) return err('El teléfono debe tener al menos 7 números.', 'tel');
  if(!telOk(val('tel2'))) return err('El teléfono alterno debe tener al menos 7 números.', 'tel2');
  if(!val('estado')) return err('Elige el estado donde vive.', 'estado');
  if(!val('direccion')) return err('Escribe la dirección donde vive.', 'direccion');
  // Si ya existía en peticiones o ayudas con otro nombre, no se mezcla
  const previa = personasIndex().find(p => cedulaNorm(p.cedula) === digitos && !p.registro);
  const nuevoNombre = (val('nombres') + ' ' + val('apellidos')).trim();
  if(previa && previa.nombre && normTxt(previa.nombre) !== normTxt(nuevoNombre)){
    return err('Esa cédula ya aparece en peticiones o ayudas a nombre de «' + previa.nombre + '». Usa ese mismo nombre.', 'nombres');
  }
  const datos = {cedula, nombres:val('nombres'), apellidos:val('apellidos'), fechaNac:fnac, lugarNac:val('lnac'), sexo:val('sexo'), estadoCivil:val('civil'), ocupacion:val('ocupacion'),
    correo:val('correo'), telefono:val('tel'), telefono2:val('tel2'), estado:val('estado'), municipio:val('municipio'), parroquia:val('parroquia'), sector:val('sector'), direccion:val('direccion'), referencia:val('referencia'), observaciones:val('obs')};
  if(ciudadanoEditId){
    const c = CIUDADANOS.find(x => x.id === ciudadanoEditId);
    if(!c) return err('No se encontró el ciudadano.');
    Object.assign(c, datos, {actualizadoEn:ahoraISO()});
  } else {
    CIUDADANOS.unshift(Object.assign({id:Date.now(), creadoEn:ahoraISO()}, datos));
  }
  await persist();
  cerrarSheets();
  showToast(ciudadanoEditId ? 'Datos del ciudadano actualizados' : 'Ciudadano registrado');
  ciudadanoEditId = null;
  renderAll();
  // Se muestra su ficha
  abrirPersonas(cedula);
});

function renderCiudadanos(){
  const body = document.getElementById('ciudadanos-body');
  if(!body) return;
  setBadge('count-ciudadanos', CIUDADANOS.length);
  const lista = CIUDADANOS.slice().sort((a, b) => nombreCiudadano(a).localeCompare(nombreCiudadano(b), 'es'));
  const pg = paginar('cz', lista.length, 15);
  dibujarPager('cz-pager', pg, lista.length === 1 ? 'ciudadano' : 'ciudadanos');
  if(!lista.length){
    body.innerHTML = '<tr><td colspan="6"><div class="empty-state" style="padding:30px;"><div class="icon">👤</div>Todavía no hay ciudadanos registrados.<br><button type="button" class="btn primary" style="margin-top:12px;" data-cz-nuevo>+ Registrar ciudadano</button></div></td></tr>';
    return;
  }
  body.innerHTML = lista.slice(pg.ini, pg.fin).map(c =>
    '<tr><td style="white-space:nowrap;">' + escapeHtml(c.cedula) + '</td>' +
    '<td>' + personaLink(c.cedula, nombreCiudadano(c)) + '<div class="tenue" style="font-style:normal;font-size:11px;">' + (edadDe(c.fechaNac) != null ? edadDe(c.fechaNac) + ' años' : '') + '</div></td>' +
    '<td>' + escapeHtml(c.telefono || '—') + '</td>' +
    '<td>' + escapeHtml([c.municipio, c.sector].filter(Boolean).join(' · ') || '—') + '</td>' +
    '<td style="white-space:nowrap;">' + fmtDate((c.creadoEn || '').slice(0, 10)) + '</td>' +
    '<td><button type="button" class="btn small" data-cz-editar="' + c.id + '">Editar</button></td></tr>').join('');
}

function fichaDatosCiudadano(c){
  const f = (t, v) => '<div><dt>' + t + '</dt><dd>' + (v ? escapeHtml(v) : '—') + '</dd></div>';
  const edad = edadDe(c.fechaNac);
  return '<div class="per-datos">' +
    '<div class="per-bloque"><h5>Datos personales</h5><dl>' +
      f('Nació', (c.fechaNac ? fmtDate(c.fechaNac) + (edad != null ? ' (' + edad + ' años)' : '') : '') + (c.lugarNac ? ' · ' + c.lugarNac : '')) +
      f('Sexo / estado civil', [c.sexo === 'F' ? 'Femenino' : c.sexo === 'M' ? 'Masculino' : '', c.estadoCivil].filter(Boolean).join(' · ')) +
      f('Ocupación', c.ocupacion) + '</dl></div>' +
    '<div class="per-bloque"><h5>Contacto</h5><dl>' + f('Correo', c.correo) + f('Teléfono', c.telefono) + f('Teléfono alterno', c.telefono2) + '</dl></div>' +
    '<div class="per-bloque"><h5>Dónde vive</h5><dl>' + f('Estado / municipio', [c.estado, c.municipio].filter(Boolean).join(' · ')) + f('Parroquia / sector', [c.parroquia, c.sector].filter(Boolean).join(' · ')) + f('Dirección', c.direccion) + f('Referencia', c.referencia) + '</dl></div>' +
    (c.observaciones ? '<div class="per-bloque amplio"><h5>Observaciones</h5><p>' + escapeHtml(c.observaciones) + '</p></div>' : '') +
  '</div>';
}

document.addEventListener('click', (e) => {
  const nuevo = e.target.closest('[data-cz-nuevo]');
  if(nuevo){
    let pre = null;
    if(nuevo.dataset.czNuevo){
      const p = personasIndex().find(x => cedulaNorm(x.cedula) === cedulaNorm(nuevo.dataset.czNuevo));
      if(p){
        const b = p.base || {};
        pre = {cedula:p.cedula, nombres:b.nombres || p.nombre, apellidos:b.apellidos || '', correo:p.correo, telefono:p.telefono, direccion:p.direccion, sector:b.sector || ''};
      }
    }
    abrirFormCiudadano(null, pre);
    return;
  }
  const ed = e.target.closest('[data-cz-editar]');
  if(ed) abrirFormCiudadano(Number(ed.dataset.czEditar));
});
// Al escribir una cédula en una petición, se completan los datos de esa persona
document.getElementById('pet-cedula').addEventListener('input', () => {
  const d = cedulaNorm(document.getElementById('pet-cedula').value);
  if(d.length < 5) return;
  const p = personasIndex().find(x => cedulaNorm(x.cedula) === d);
  if(!p) return;
  const r = p.registro || {};
  const b = p.base || {};
  const poner = (id, val) => { const el = document.getElementById(id); if(el && !el.value.trim() && val) el.value = val; };
  poner('pet-nombres', r.nombres || b.nombres || p.nombre);
  poner('pet-apellidos', r.apellidos || b.apellidos);
  poner('pet-correo', r.correo || p.correo);
  poner('pet-telefono', r.telefono || p.telefono);
  poner('pet-direccion', r.direccion || p.direccion);
  poner('pet-sector', r.sector || b.sector);
});

/* ============ RENDER: CONTROL CIUDADANO ============ */
function togglePeticionDetail(id){
  expandedPeticion = expandedPeticion === id ? null : id;
  renderControlCiudadano();
}

function nextPeticionTracking(){
  const year = new Date().getFullYear();
  const count = PETICIONES.filter(p => p.tracking.includes('-' + year + '-')).length + 1;
  return 'PET-' + year + '-' + String(count).padStart(4,'0');
}

let petTab = 'pendientes';
const PET_TABS = [
  ['pendientes', 'Por atender'],
  ['recibida', 'Recibidas'],
  ['en_atencion', 'En atención'],
  ['respondida', 'Respondidas'],
  ['archivada', 'Archivadas'],
  ['todas', 'Todas']
];
function petEnTab(p, tab){
  if(tab === 'todas') return true;
  if(tab === 'pendientes') return p.estado === 'recibida' || p.estado === 'en_atencion';
  return p.estado === tab;
}

function renderControlCiudadano(){
  const pendCount = PETICIONES.filter(p => petEnTab(p, 'pendientes')).length;
  document.getElementById('count-ciudadano').textContent = pendCount;

  const search = document.getElementById('pet-search').value.toLowerCase().trim();
  const filterOrg = document.getElementById('pet-filter-organismo').value;
  const filterMedio = document.getElementById('pet-filter-medio').value;
  const filterAnio = document.getElementById('pet-filter-anio').value;
  const fechaDesde = document.getElementById('pet-fecha-desde').value;
  const fechaHasta = document.getElementById('pet-fecha-hasta').value;
  poblarSelectAnios(document.getElementById('pet-filter-anio'), PETICIONES, p => p.fecha);

  // Pestañas con su contador (son el filtro principal: así 100 peticiones no abruman)
  const total = PETICIONES.length;
  const resp = PETICIONES.filter(p => p.estado === 'respondida' || p.estado === 'archivada').length;
  document.getElementById('ciudadano-summary').innerHTML =
    PET_TABS.map(t => '<button type="button" class="cc-tab' + (petTab === t[0] ? ' on' : '') + (t[0] === 'pendientes' ? ' principal' : '') + '" data-pet-tab="' + t[0] + '">' + t[1] + ' <b>' + PETICIONES.filter(p => petEnTab(p, t[0])).length + '</b></button>').join('') +
    '<span class="cc-pct">Respondidas: <b>' + (total ? Math.round(resp / total * 100) : 0) + '%</b> del total</span>';

  const filtered = PETICIONES.filter(p =>
    petEnTab(p, petTab) &&
    (!filterOrg || (filterOrg === '__none' ? !p.organismoId : p.organismoId === filterOrg)) &&
    (!filterMedio || p.medioRecepcion === filterMedio) &&
    (!search || nombreCompletoPeticion(p).toLowerCase().includes(search) || p.asunto.toLowerCase().includes(search) || p.tracking.toLowerCase().includes(search) || (p.cedula||'').toLowerCase().includes(search)) &&
    coincideFiltroFecha(p.fecha, fechaDesde, fechaHasta, filterAnio)
  );
  // Lo pendiente: la más antigua primero (es la que más lleva esperando). El resto: la más reciente primero.
  const antiguaPrimero = petTab === 'pendientes' || petTab === 'recibida' || petTab === 'en_atencion';
  filtered.sort((a,b) => antiguaPrimero ? new Date(a.fecha) - new Date(b.fecha) : new Date(b.fecha) - new Date(a.fecha));

  const pg = paginar('pet', filtered.length, 15);
  dibujarPager('pet-pager', pg, filtered.length === 1 ? 'petición' : 'peticiones');

  const body = document.getElementById('peticiones-body');
  if(filtered.length === 0){
    body.innerHTML = '<tr><td colspan="6"><div class="empty-state">' + (petTab === 'pendientes' && !search && !filterOrg ? '✓ No hay peticiones por atender.' : 'No hay peticiones con esos criterios.') + '</div></td></tr>';
    return;
  }

  body.innerHTML = filtered.slice(pg.ini, pg.fin).map(p => {
    const pend = p.estado === 'recibida' || p.estado === 'en_atencion';
    const d = diasDesde(p.fecha);
    const edad = pend ? '<div class="edad ' + (d >= 7 ? 'alta' : d >= 3 ? 'media' : '') + '">' + (d === 0 ? 'hoy' : 'hace ' + d + (d === 1 ? ' día' : ' días')) + '</div>' : '';
    let rows = '<tr class="archrow" onclick="togglePeticionDetail(' + p.id + ')">' +
      '<td><span class="stamp" style="font-size:10.5px;">' + p.tracking + '</span></td>' +
      '<td>' + personaLink(p.cedula, nombreCompletoPeticion(p).trim()) + '</td>' +
      '<td class="cc-asunto">' + escapeHtml(p.asunto) + '</td>' +
      '<td>' + (p.organismoId ? escapeHtml(nombreUnidad(p.organismoId)) : '<span class="tenue">Sin asignar</span>') + '</td>' +
      '<td><span class="estado-pill estado-pet-' + p.estado + '">' + PETICION_ESTADO_LABELS[p.estado] + '</span></td>' +
      '<td>' + fmtDateTime(p.fecha) + edad + '</td></tr>';

    if(expandedPeticion === p.id){
      rows += '<tr class="detail-row"><td colspan="6">';
      rows += '<div style="font-size:12px;color:var(--slate);margin-bottom:8px;line-height:1.7;">';
      rows += '<strong>Cédula:</strong> ' + escapeHtml(p.cedula || '—') + ' · ';
      rows += '<strong>Correo:</strong> ' + escapeHtml(p.correo || '—') + ' · ';
      rows += '<strong>Teléfono:</strong> ' + escapeHtml(p.telefono || '—') + '<br>';
      rows += '<strong>Dirección:</strong> ' + escapeHtml(p.direccion || '—') + '<br>';
      rows += '<strong>Sector:</strong> ' + escapeHtml(p.sector || '—') + ' · ';
      rows += '<strong>Organismo:</strong> ' + escapeHtml(p.organismoId ? nombreUnidad(p.organismoId) : 'Sin asignar');
      rows += '</div>';
      if(p.respuesta){
        rows += '<div style="font-size:12px;margin-bottom:8px;"><strong>Respuesta (' + fmtDateTime(p.fechaRespuesta) + '):</strong> ' + escapeHtml(p.respuesta) + '</div>';
      }
      rows += '<div style="display:flex;gap:8px;flex-wrap:wrap;">';
      if(p.estado === 'recibida'){
        rows += '<button class="btn small" onclick="cambiarEstadoPeticion(' + p.id + ', \'en_atencion\')">Marcar en atención</button>';
      }
      if(p.estado !== 'respondida' && p.estado !== 'archivada'){
        rows += '<button class="btn small primary" onclick="responderPeticion(' + p.id + ')">Registrar respuesta</button>';
      }
      if(p.respuesta){
        rows += '<button class="btn small derive" onclick="notificarCiudadanoTelegram(' + p.id + ')">Notificar por Telegram</button>';
      }
      if(p.estado !== 'archivada'){
        rows += '<button class="btn small reject" onclick="cambiarEstadoPeticion(' + p.id + ', \'archivada\')">Archivar petición</button>';
      }
      rows += '</div>';

      rows += '<div class="oficio-box">';
      if(p.oficioGenerado){
        rows += '<div class="oficio-label">Oficio dirigido al Gobernador — ' + (p.oficioFuente === 'ia' ? 'redactado con IA' : 'generado automáticamente, revísalo antes de enviar') + ' · ' + fmtDateTime(p.oficioFecha) + '</div>';
        rows += '<textarea id="oficio-text-' + p.id + '" class="oficio-textarea">' + escapeHtml(p.oficioGenerado) + '</textarea>';
        rows += '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px;">';
        rows += '<button class="btn small" onclick="copiarOficio(' + p.id + ')">Copiar oficio</button>';
        rows += '<button class="btn small primary" onclick="enviarOficioABandeja(' + p.id + ')">Enviar a Bandeja del Gobernador</button>';
        rows += '<button class="btn small" onclick="descargarOficioPDF(' + p.id + ')">Descargar PDF</button>';
        rows += '<button class="btn small" onclick="generarOficio(' + p.id + ')">Regenerar con IA</button>';
        rows += '</div>';
        if(p.oficioEnviadoTracking){
          rows += '<div style="font-size:11.5px;color:var(--ok);margin-top:6px;">Enviado a la Bandeja del Gobernador como ' + escapeHtml(p.oficioEnviadoTracking) + '.</div>';
        }
      } else {
        rows += '<button class="btn small primary" onclick="generarOficio(' + p.id + ')">Generar oficio dirigido al Gobernador</button>';
        rows += '<div style="font-size:11px;color:var(--slate);margin-top:6px;">Redacta un oficio formal a partir del caso, reorganizando el lenguaje del ciudadano si fue escrito de forma coloquial.</div>';
      }
      rows += '</div>';

      rows += '</td></tr>';
    }
    return rows;
  }).join('');
}

// Limpia texto escrito de forma coloquial/desordenada: espacios, mayúscula inicial, punto final.
// No reescribe el contenido ni inventa datos — solo prolijidad básica de forma.
function limpiarTextoCiudadano(t){
  if(!t) return '';
  let s = t.trim().replace(/\s+/g, ' ');
  if(!s) return '';
  s = s.charAt(0).toUpperCase() + s.slice(1);
  if(!/[.!?…]$/.test(s)) s += '.';
  return s;
}

function oficioTemplateFallback(p){
  const organismo = ORGANISMOS.find(o => o.id === p.organismoId);
  const asuntoLimpio = limpiarTextoCiudadano(p.asunto);
  const contacto = [p.telefono, p.correo].filter(Boolean).join(' / ');

  let texto = 'Ciudadano\n' +
    'Dr. Freddy Bernal\n' +
    'Gobernador del Estado Táchira\n' +
    'Su Despacho.-\n\n' +
    'Me dirijo a usted en la oportunidad de someter a su consideración el caso planteado por el/la ciudadano(a) ' +
    nombreCompletoPeticion(p) + ', titular de la cédula de identidad ' + (p.cedula || 'no especificada') +
    (p.sector ? (', residente en el sector ' + p.sector) : (p.direccion ? (', domiciliado(a) en ' + p.direccion) : '')) +
    ', quien mediante petición N° ' + p.tracking + ', recibida en fecha ' + fmtDate(p.fecha) +
    ' por vía ' + p.medioRecepcion.toLowerCase() + ', expone lo siguiente:\n\n' +
    '"' + asuntoLimpio + '"\n\n';

  if(organismo){
    texto += 'En atención a la naturaleza del caso, el mismo ha sido referido a ' + organismo.nombre +
      ' como organismo competente, a fin de que se le brinde el seguimiento correspondiente.\n\n';
  }

  texto += 'Se eleva el presente caso a su digno Despacho para los fines pertinentes y las instrucciones que a bien tenga impartir.';

  if(contacto){
    texto += ' Para efectos de seguimiento, el/la ciudadano(a) puede ser contactado(a) a través de: ' + contacto + '.';
  }

  texto += '\n\nSin otro particular a que hacer referencia, y en espera de su valiosa atención, quedo de usted.';

  return texto;
}

async function generarOficio(id){
  const p = PETICIONES.find(p => p.id === id);
  if(!p) return;
  showToast('Generando oficio, un momento...');

  const promptText = 'Eres un asistente redactor del Despacho del Gobernador del Estado Táchira, Venezuela. ' +
    'Redacta un oficio formal dirigido al Dr. Freddy Bernal, Gobernador del Estado Táchira, presentando el siguiente caso ciudadano para su conocimiento e instrucciones. ' +
    'Usa español administrativo formal venezolano, con encabezado protocolar y despedida, en un máximo de 4 párrafos. ' +
    'Si la descripción del caso está redactada de forma coloquial, informal o desordenada, reorganízala con claridad y precisión, sin inventar hechos, cifras ni compromisos que no estén presentes en el texto original. ' +
    'No incluyas firma ni fecha de emisión, solo el cuerpo del oficio.\n\n' +
    'Datos del caso:\n' +
    '- Ciudadano: ' + nombreCompletoPeticion(p) + '\n' +
    '- Cédula: ' + (p.cedula || 'No especificada') + '\n' +
    '- Dirección: ' + (p.direccion || 'No especificada') + '\n' +
    '- Sector o comunidad: ' + (p.sector || 'No especificado') + '\n' +
    '- Fecha de recepción: ' + fmtDate(p.fecha) + '\n' +
    '- N° de seguimiento: ' + p.tracking + '\n' +
    '- Medio de recepción: ' + p.medioRecepcion + '\n' +
    '- Descripción del caso (tal como fue planteada por el ciudadano): "' + p.asunto + '"';

  try{
    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'claude-sonnet-4-6',
        max_tokens: 1000,
        messages: [{ role: 'user', content: promptText }]
      })
    });
    if(!response.ok) throw new Error('HTTP ' + response.status);
    const data = await response.json();
    const texto = (data.content || []).filter(item => item.type === 'text').map(item => item.text).join('\n').trim();
    if(!texto) throw new Error('Respuesta vacía');

    p.oficioGenerado = texto;
    p.oficioFuente = 'ia';
    p.oficioFecha = ahoraISO();
    await persist();
    renderAll();
    showToast('Oficio redactado con IA');
  }catch(e){
    console.error('No se pudo generar el oficio con IA:', e);
    p.oficioGenerado = oficioTemplateFallback(p);
    p.oficioFuente = 'plantilla';
    p.oficioFecha = ahoraISO();
    await persist();
    renderAll();
    showToast('El asistente de IA no está disponible aquí — se generó el oficio automáticamente, revísalo antes de enviar.');
  }
}

function getOficioTextareaValue(id){
  const el = document.getElementById('oficio-text-' + id);
  return el ? el.value : null;
}

async function copiarOficio(id){
  const texto = getOficioTextareaValue(id);
  if(!texto) return;
  const p = PETICIONES.find(p => p.id === id);
  if(p){ p.oficioGenerado = texto; await persist(); }
  try{
    await navigator.clipboard.writeText(texto);
    showToast('Oficio copiado al portapapeles');
  }catch(e){
    showToast('No se pudo copiar automáticamente — selecciona y copia el texto manualmente.');
  }
}

async function enviarOficioABandeja(id){
  const p = PETICIONES.find(p => p.id === id);
  if(!p) return;
  const texto = getOficioTextareaValue(id) || p.oficioGenerado;
  if(!texto) return;
  p.oficioGenerado = texto;

  const doc = {
    id: Date.now(),
    tracking: nextTrackingNumber(),
    remitente: 'Control Ciudadano — Petición ' + p.tracking,
    tipo: 'Oficio',
    asunto: 'Caso ciudadano: ' + p.asunto,
    direccion: 'Despacho del Gobernador',
    dependenciaId: p.organismoId,
    prioridad: 'media',
    vencimiento: null,
    notas: texto,
    estado: 'en_despacho',
    recibido: ahoraISO(),
    historial: [{fecha: ahoraISO(), accion: 'Oficio generado a partir de la petición ' + p.tracking + ' y enviado a la Bandeja del Gobernador'}]
  };
  DOCS.unshift(doc);
  p.oficioEnviadoTracking = doc.tracking;
  await persist();
  renderAll();
  showToast('Oficio enviado a la Bandeja del Gobernador: ' + doc.tracking);
}

function notificarCiudadanoTelegram(id){
  const p = PETICIONES.find(p => p.id === id);
  if(!p) return;
  const mensaje = 'Gobernación del Estado Táchira — Despacho del Gobernador\n' +
    'Estimado(a) ' + nombreCompletoPeticion(p) + ', en relación a su solicitud (' + p.tracking + '): ' + p.asunto + '\n\n' +
    'Respuesta: ' + (p.respuesta || 'En proceso de atención.');
  const link = buildTelegramLink('', mensaje);
  abrirModalMensaje('Notificar a ' + nombreCompletoPeticion(p), mensaje, link, 'Telegram');
}

/* ============ PDF GENERATION ============ */
let jsPdfLoadPromise = null;
function ensureJsPDF(){
  if(window.jspdf && window.jspdf.jsPDF) return Promise.resolve(true);
  if(jsPdfLoadPromise) return jsPdfLoadPromise;
  jsPdfLoadPromise = new Promise((resolve) => {
    let settled = false;
    const finish = (ok) => { if(settled) return; settled = true; resolve(ok); };
    const script = document.createElement('script');
    script.src = 'https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js';
    script.onload = () => finish(!!(window.jspdf && window.jspdf.jsPDF));
    script.onerror = () => finish(false);
    document.head.appendChild(script);
    setTimeout(() => finish(!!(window.jspdf && window.jspdf.jsPDF)), 8000);
  });
  return jsPdfLoadPromise;
}

function pdfLetterhead(doc, margin){
  try{
    const img = document.getElementById('img-banner-gobernacion');
    if(img) doc.addImage(img, 'PNG', margin, 10, 58, 21.5);
  }catch(e){ console.error('No se pudo insertar el membrete en el PDF:', e); }
  doc.setDrawColor(180, 200, 225);
  doc.setLineWidth(0.4);
  doc.line(margin, 35, doc.internal.pageSize.getWidth() - margin, 35);
  return 44;
}

function pdfFooter(doc, margin){
  const h = doc.internal.pageSize.getHeight();
  doc.setFontSize(8);
  doc.setTextColor(130);
  doc.text('Despacho del Gobernador del Estado Táchira — Sistema de Correspondencia Digital', margin, h - 12);
  doc.setTextColor(0);
}

async function descargarOficioPDF(id){
  const p = PETICIONES.find(p => p.id === id);
  if(!p) return;
  const texto = getOficioTextareaValue(id) || p.oficioGenerado;
  if(!texto){ showToast('Primero genera el oficio'); return; }

  showToast('Preparando PDF...');
  const ok = await ensureJsPDF();
  if(!ok){
    showToast('No se pudo cargar el generador de PDF (requiere conexión a internet). Usa "Copiar oficio" mientras tanto.');
    return;
  }

  try{
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ unit: 'mm', format: 'letter' });
    const margin = 22;
    const pageWidth = doc.internal.pageSize.getWidth();
    const usableWidth = pageWidth - margin * 2;
    let y = pdfLetterhead(doc, margin);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(12);
    doc.text('OFICIO N° ' + p.tracking, margin, y);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(10);
    doc.text('San Cristóbal, ' + fmtDate(new Date().toISOString().slice(0,10)), pageWidth - margin, y, { align: 'right' });
    y += 11;

    doc.setFontSize(11);
    const lines = doc.splitTextToSize(texto, usableWidth);
    doc.text(lines, margin, y, { lineHeightFactor: 1.5 });

    pdfFooter(doc, margin);
    doc.save('Oficio_' + p.tracking + '.pdf');
    showToast('PDF descargado');
  }catch(e){
    console.error('Fallo al generar el PDF del oficio:', e);
    showToast('No se pudo generar el PDF. Usa "Copiar oficio" como alternativa.');
  }
}
async function responderPeticion(id){
  const p = PETICIONES.find(p => p.id === id);
  if(!p) return;
  const valores = await abrirFormModal('Registrar respuesta', [
    {id:'respuesta', label:'Respuesta dada al ciudadano', type:'textarea'}
  ]);
  if(!valores) return;
  const respuesta = valores.respuesta;
  if(!respuesta){ showToast('Escribe la respuesta antes de guardar'); return; }
  p.respuesta = respuesta;
  p.estado = 'respondida';
  p.fechaRespuesta = ahoraISO();
  await persist();
  renderAll();
  showToast('Respuesta registrada');
}

async function cambiarEstadoPeticion(id, estado){
  const p = PETICIONES.find(p => p.id === id);
  if(!p) return;
  p.estado = estado;
  await persist();
  renderAll();
  if(estado === 'archivada'){
    showToast('Petición archivada. Sigue en el registro de Control Ciudadano (filtro "Archivada") — la sección Archivo del menú es solo para documentos, no para peticiones.', 4200);
  } else {
    showToast('Estado actualizado');
  }
}

/* ============ RENDER: BANDEJA ============ */
/* ============ BANDEJA: siempre el día de hoy; los demás días, por calendario ============ */
let bandejaDia = ymd(new Date());
let bandejaMes = new Date();
function diaLocal(f){
  if(!f) return '';
  return f.includes('T') ? ymd(new Date(f)) : f.slice(0, 10);
}
// Día en que el documento llegó a la Bandeja (la última vez que pasó a "En Despacho")
function diaEnBandeja(d){
  const h = d.historial || [];
  for(let i = h.length - 1; i >= 0; i--){
    if(/en despacho/i.test(h[i].accion || '')) return diaLocal(h[i].fecha);
  }
  return diaLocal(d.recibido);
}
function docsDeBandeja(){
  return DOCS.filter(d => d.estado === 'en_despacho' || d.estado === 'decidido' || (d.estado === 'archivado' && docDecision(d)));
}
function fmtDiaLargo(f){
  const [y, m, dd] = f.split('-').map(Number);
  const t = new Date(y, m - 1, dd).toLocaleDateString('es-VE', {weekday:'long', day:'numeric', month:'long', year:'numeric'});
  return t.charAt(0).toUpperCase() + t.slice(1);
}

function renderBandeja(){
  const list = document.getElementById('inbox-list');
  const hoy = ymd(new Date());
  const pendientesTodos = DOCS.filter(d => d.estado === 'en_despacho');
  document.getElementById('count-bandeja').textContent = pendientesTodos.length;
  const cc = document.getElementById('count-corr'); if(cc) cc.textContent = pendientesTodos.length;

  // Cabecera del día
  document.getElementById('bj-fecha-txt').innerHTML = (bandejaDia === hoy ? '<span class="bj-hoy">HOY</span> ' : '') + escapeHtml(fmtDiaLargo(bandejaDia));
  document.getElementById('bj-hoy').hidden = bandejaDia === hoy;

  const atrasados = pendientesTodos.filter(d => diaEnBandeja(d) < hoy);

  const q = document.getElementById('bandeja-search').value.toLowerCase().trim();
  const prio = document.getElementById('bandeja-prio').value;
  const delDia = docsDeBandeja().filter(d => diaEnBandeja(d) === bandejaDia);
  const filtra = (d) => (!prio || d.prioridad === prio) &&
    (!q || d.asunto.toLowerCase().includes(q) || d.remitente.toLowerCase().includes(q) || d.tracking.toLowerCase().includes(q));
  const porDecidir = delDia.filter(d => d.estado === 'en_despacho').filter(filtra);
  const decididos = delDia.filter(d => d.estado !== 'en_despacho').filter(filtra);
  const nPend = delDia.filter(d => d.estado === 'en_despacho').length;
  document.getElementById('bandeja-cuenta').textContent = delDia.length ? (nPend + ' por decidir · ' + (delDia.length - nPend) + ' decididos') : '';
  const masViejo = atrasados.length ? atrasados.map(diaEnBandeja).sort()[0] : '';
  const av = document.getElementById('bj-aviso');
  av.hidden = false;
  av.innerHTML = '<div class="bj-tile ' + (nPend ? 'pend' : 'ok') + '"><b>' + nPend + '</b><span>' + (nPend === 1 ? 'documento por decidir' : 'documentos por decidir') + (bandejaDia === hoy ? ' hoy' : ' este día') + '</span></div>' +
    (atrasados.length ? '<button type="button" class="bj-tile atras" id="bj-ver-atrasados" data-dia="' + masViejo + '"><b>' + atrasados.length + '</b><span>' + (atrasados.length === 1 ? 'documento de días anteriores sin decidir' : 'documentos de días anteriores sin decidir') + '</span><em>Verlos →</em></button>' : '<div class="bj-tile ok"><b>✓</b><span>Nada atrasado de días anteriores</span></div>');
  document.querySelector('.bj-barra').hidden = delDia.length <= 4;

  const pager = document.getElementById('bandeja-pager');
  if(delDia.length === 0){
    list.innerHTML = '<div class="empty-state"><div class="icon">' + (bandejaDia === hoy ? '✓' : '📅') + '</div>' + (bandejaDia === hoy ? 'Hoy no ha llegado ningún documento a la Bandeja.' : 'Ese día no llegó ningún documento a la Bandeja.') + '</div>';
    pager.innerHTML = '';
    return;
  }

  // Lo vencido primero, luego por prioridad y por fecha límite
  const prioOrder = {alta:0, media:1, baja:2};
  porDecidir.sort((a,b) => {
    if(isOverdue(a) !== isOverdue(b)) return isOverdue(a) ? -1 : 1;
    if(prioOrder[a.prioridad] !== prioOrder[b.prioridad]) return prioOrder[a.prioridad] - prioOrder[b.prioridad];
    if(!a.vencimiento) return 1;
    if(!b.vencimiento) return -1;
    return new Date(a.vencimiento) - new Date(b.vencimiento);
  });

  const pg = paginar('band', porDecidir.length, 10);
  dibujarPager('bandeja-pager', pg, porDecidir.length === 1 ? 'documento' : 'documentos');

  let html = porDecidir.slice(pg.ini, pg.fin).map(d => {
    const depTag = d.dependenciaId ? (' · ' + escapeHtml(nombreUnidad(d.dependenciaId))) : '';
    return '<div class="card inbox-item' + (isOverdue(d) ? ' vencido' : '') + '">' +
      '<div class="stamp">' + d.tracking + '</div>' +
      '<div class="inbox-main">' +
        '<div class="asunto">' + escapeHtml(d.asunto) + '</div>' +
        '<div class="meta">' + escapeHtml(d.remitente) + ' · ' + escapeHtml(d.tipo) + depTag + ' · recibido ' + fmtDateTime(d.recibido) + '</div>' +
        '<div class="inbox-actions">' +
          '<button class="btn primary bj-b" title="El Gobernador aprueba este documento" onclick="decidir(' + d.id + ', \'decidido\', \'Aprobado\')"><i>✓</i> Aprobar</button>' +
          '<button class="btn reject bj-b" title="El Gobernador rechaza este documento" onclick="decidir(' + d.id + ', \'decidido\', \'Rechazado\')"><i>✕</i> Rechazar</button>' +
          '<button class="btn derive bj-b" title="Enviarlo a otra dirección para que lo revise" onclick="derivar(' + d.id + ')"><i>↪</i> Derivar</button>' +
        '</div>' +
      '</div>' +
      '<div class="inbox-meta">' +
        '<span class="badge prio-' + d.prioridad + '">' + d.prioridad + '</span>' +
        '<div class="venc">' + (d.vencimiento ? ((isOverdue(d) ? '<span class="badge overdue">Vencido</span> ' : '') + 'Vence: ' + fmtDate(d.vencimiento)) : 'Sin vencimiento') + '</div>' +
      '</div>' +
    '</div>';
  }).join('');
  if(!porDecidir.length && nPend) html = '<div class="empty-state" style="padding:24px;">Ningún documento por decidir coincide con el filtro.</div>';
  else if(!nPend) html = '<div class="empty-state" style="padding:24px;"><div class="icon">✓</div>Todo lo de este día ya fue decidido.</div>';

  if(decididos.length){
    html += '<details class="bj-decididos"' + (nPend ? '' : ' open') + '><summary>Ya decididos este día (' + decididos.length + ')</summary>' +
      decididos.map(d => '<div class="bj-dec-fila"><span class="stamp" style="font-size:10px;">' + d.tracking + '</span><span class="bj-dec-asunto">' + escapeHtml(d.asunto) + '</span><span class="estado-pill ' + docEstadoClass(d) + '">' + docEstadoLabel(d) + '</span></div>').join('') + '</details>';
  }
  list.innerHTML = html;
}

function renderBandejaCalendario(){
  const grid = document.getElementById('bj-cal-grid');
  if(!grid) return;
  const anio = bandejaMes.getFullYear();
  const mes = bandejaMes.getMonth();
  document.getElementById('bj-mes-label').textContent = MESES_LARGO[mes] + ' ' + anio;
  const hoy = ymd(new Date());
  const porDia = {};
  docsDeBandeja().forEach(d => {
    const k = diaEnBandeja(d);
    const e = porDia[k] || (porDia[k] = {pend:0, dec:0});
    if(d.estado === 'en_despacho') e.pend++; else e.dec++;
  });
  const primero = new Date(anio, mes, 1);
  const inicio = lunesDeLaSemana(primero);
  const diasMes = new Date(anio, mes + 1, 0).getDate();
  const semanas = Math.ceil(((primero.getTime() - inicio.getTime()) / 86400000 + diasMes) / 7);
  let html = '';
  for(let i = 0; i < semanas * 7; i++){
    const d = new Date(inicio.getFullYear(), inicio.getMonth(), inicio.getDate() + i);
    const f = ymd(d);
    const e = porDia[f];
    const cls = ['bj-dia'];
    if(d.getMonth() !== mes) cls.push('fuera');
    if(f === hoy) cls.push('hoy');
    if(f === bandejaDia) cls.push('sel');
    if(e && e.pend) cls.push('con-pend');
    html += '<button type="button" class="' + cls.join(' ') + '" data-dia="' + f + '" aria-label="' + fmtDiaLargo(f) + (e ? ', ' + e.pend + ' por decidir, ' + e.dec + ' decididos' : ', sin documentos') + '">' +
      '<span class="bj-dia-num">' + d.getDate() + '</span>' +
      (e ? (e.pend ? '<span class="bj-pill pend">' + e.pend + '</span>' : '') + (e.dec ? '<span class="bj-pill dec">' + e.dec + '</span>' : '') : '') + '</button>';
  }
  grid.innerHTML = html;
}
function irADiaBandeja(f){
  bandejaDia = f;
  bandejaMes = new Date(Number(f.slice(0, 4)), Number(f.slice(5, 7)) - 1, 1);
  PAG.band = 1;
  renderBandeja();
}
function desplazarDiaBandeja(n){
  const [y, m, d] = bandejaDia.split('-').map(Number);
  irADiaBandeja(ymd(new Date(y, m - 1, d + n)));
}

async function decidir(id, nuevoEstado, decisionLabel){
  const doc = DOCS.find(d => d.id === id);
  if(!doc) return;
  doc.estado = nuevoEstado;
  doc.decision = decisionLabel === 'Aprobado' ? 'aprobado' : (decisionLabel === 'Rechazado' ? 'rechazado' : null);
  doc.historial.push({fecha: ahoraISO(), accion: decisionLabel + ' por el Gobernador'});
  await persist();
  renderAll();
  showToast(decisionLabel + ': ' + doc.tracking);
}

async function derivar(id){
  const doc = DOCS.find(d => d.id === id);
  if(!doc) return;
  const valores = await abrirFormModal('Derivar documento', [
    {id:'destino', label:'¿A qué dirección se deriva?', type:'text', value: escapeHtml(doc.direccion || '')}
  ]);
  if(!valores) return;
  const destino = valores.destino;
  doc.estado = 'en_revision';
  doc.direccion = destino || doc.direccion;
  doc.historial.push({fecha: ahoraISO(), accion: 'Derivado a ' + doc.direccion});
  await persist();
  renderAll();
  showToast('Derivado a ' + doc.direccion);
}

/* ============ RENDER: KANBAN ============ */
// Cada tarjeta avanza con un botón. La decisión del Gobernador NO se toma aquí: solo en la Bandeja.
const KB_AVANCE = {
  recibido:    {a:'en_revision', txt:'Pasar a revisión →'},
  en_revision: {a:'en_despacho', txt:'Elevar a la Bandeja →'},
  decidido:    {a:'archivado',   txt:'Archivar'}
};
const KB_RETROCESO = {en_revision:'recibido', en_despacho:'en_revision'};
const KB_PAGINA = 12;
const KB_DESC = {recibido:'Acaban de llegar', en_revision:'Se están revisando', en_despacho:'Esperan al Gobernador', decidido:'Ya tienen decisión', archivado:'Guardados'};
let kbEtapa = null;
let kbCuantos = KB_PAGINA;
let kbFirma = '';

function renderKanban(){
  const board = document.getElementById('kanban-board');
  const tiles = document.getElementById('kb-etapas');
  const q = document.getElementById('kb-search').value.toLowerCase().trim();
  const prio = document.getElementById('kb-prio').value;
  const soloVenc = document.getElementById('kb-vencidos').checked;
  const prioOrder = {alta:0, media:1, baja:2};
  const filtra = (d) =>
    (!prio || d.prioridad === prio) &&
    (!soloVenc || isOverdue(d)) &&
    (!q || d.asunto.toLowerCase().includes(q) || d.remitente.toLowerCase().includes(q) || d.tracking.toLowerCase().includes(q));
  const hayFiltro = !!(q || prio || soloVenc);
  const buscando = !!q;
  if(!kbEtapa || !ESTADOS.includes(kbEtapa)){
    kbEtapa = ['en_despacho', 'recibido', 'en_revision', 'decidido', 'archivado'].find(e => DOCS.some(d => d.estado === e)) || 'recibido';
  }
  const firma = q + '|' + prio + '|' + soloVenc + '|' + kbEtapa;
  if(firma !== kbFirma){ kbFirma = firma; kbCuantos = KB_PAGINA; }

  // Un botón por etapa
  tiles.innerHTML = ESTADOS.map(estado => {
    const todos = DOCS.filter(d => d.estado === estado);
    const n = todos.filter(filtra).length;
    const venc = todos.filter(isOverdue).length;
    const on = !buscando && estado === kbEtapa;
    return '<button type="button" class="kb-etapa e-' + estado + (on ? ' on' : '') + '" data-kb-etapa="' + estado + '" aria-pressed="' + (on ? 'true' : 'false') + '">' +
      '<span class="kb-n">' + (hayFiltro ? n + '<i> de ' + todos.length + '</i>' : n) + '</span>' +
      '<b>' + ESTADO_LABELS[estado] + '</b><small>' + KB_DESC[estado] + '</small>' +
      (venc ? '<em class="kb-venc">' + venc + (venc === 1 ? ' vencido' : ' vencidos') + '</em>' : '') + '</button>';
  }).join('');

  // Lista: la etapa elegida, o el resultado de buscar en todas
  const docs = (buscando ? DOCS : DOCS.filter(d => d.estado === kbEtapa)).filter(filtra);
  const reciente = (d) => d.estado === 'decidido' || d.estado === 'archivado';
  docs.sort((x, y) => {
    if(reciente(x) !== reciente(y)) return reciente(x) ? 1 : -1;
    if(!reciente(x)){
      if(isOverdue(x) !== isOverdue(y)) return isOverdue(x) ? -1 : 1;
      if(prioOrder[x.prioridad] !== prioOrder[y.prioridad]) return prioOrder[x.prioridad] - prioOrder[y.prioridad];
      return new Date(x.recibido) - new Date(y.recibido);
    }
    return new Date(y.recibido) - new Date(x.recibido);
  });
  const mostrar = docs.slice(0, kbCuantos);
  const cards = mostrar.map(d => {
    const estado = d.estado;
    const av = KB_AVANCE[estado];
    let acc = '';
    if(av) acc += '<button type="button" class="btn small ' + (estado === 'en_revision' ? 'primary' : '') + '" onclick="cambiarEstado(' + d.id + ', \'' + av.a + '\')">' + av.txt + '</button>';
    if(estado === 'en_despacho') acc += '<button type="button" class="btn small primary" onclick="irAVista(\'bandeja\')">Ir a la Bandeja</button>';
    if(KB_RETROCESO[estado]) acc += '<button type="button" class="btn small" title="Devolver a la etapa anterior" onclick="cambiarEstado(' + d.id + ', \'' + KB_RETROCESO[estado] + '\')">↩</button>';
    const decision = estado === 'decidido' ? '<span class="estado-pill ' + docEstadoClass(d) + '">' + docEstadoLabel(d) + '</span>' : '';
    return '<div class="kcard' + (isOverdue(d) ? ' vencido' : '') + '">' +
      '<div class="kc-top"><span class="stamp" style="font-size:10px;padding:2px 6px;">' + d.tracking + '</span>' +
      '<span class="badge prio-' + d.prioridad + '">' + d.prioridad + '</span>' +
      (isOverdue(d) ? '<span class="badge overdue">Vencido</span>' : '') +
      (buscando ? '<span class="kb-etapa-pill e-' + estado + '">' + ESTADO_LABELS[estado] + '</span>' : '') + '</div>' +
      '<div class="asunto" title="' + escapeHtml(d.asunto).replace(/"/g, '&quot;') + '">' + escapeHtml(d.asunto) + '</div>' +
      '<div class="meta">' + escapeHtml(d.remitente) + ' · ' + fmtDate((d.recibido || '').slice(0, 10)) + '</div>' +
      (decision ? '<div style="margin-bottom:6px;">' + decision + '</div>' : '') +
      (acc ? '<div class="kc-acc">' + acc + '</div>' : '') + '</div>';
  }).join('');
  const titulo = buscando ? 'Resultados de la búsqueda' : ESTADO_LABELS[kbEtapa];
  const vacio = '<p class="kc-vacio">' + (hayFiltro ? 'Ningún documento coincide con lo que buscas.' : 'No hay documentos en esta etapa.') + '</p>';
  const resto = docs.length - mostrar.length;
  board.innerHTML = '<div class="kb-lista-head"><h3>' + escapeHtml(titulo) + '</h3><span>' + esPlural(docs.length, 'documento', 'documentos') + '</span></div>' +
    (docs.length ? '<div class="kb-lista">' + cards + '</div>' : vacio) +
    (resto > 0 ? '<button type="button" class="btn kb-mas" data-kb-mas="1">Mostrar ' + Math.min(KB_PAGINA, resto) + ' más (' + resto + ' restantes) ▾</button>' : '');
  document.getElementById('kb-cuenta').textContent = hayFiltro ? (docs.length + ' resultado' + (docs.length === 1 ? '' : 's')) : (DOCS.length + ' documentos en total');
}
document.addEventListener('click', (e) => {
  const t = e.target.closest('[data-kb-etapa]');
  if(t){
    kbEtapa = t.dataset.kbEtapa;
    const s = document.getElementById('kb-search');
    if(s.value){ s.value = ''; }
    renderKanban();
    return;
  }
  const b = e.target.closest('[data-kb-mas]');
  if(!b) return;
  kbCuantos += KB_PAGINA;
  renderKanban();
});

async function cambiarEstado(id, nuevoEstado){
  const doc = DOCS.find(d => d.id === id);
  if(!doc) return;
  doc.estado = nuevoEstado;
  doc.historial.push({fecha: ahoraISO(), accion: 'Movido a: ' + ESTADO_LABELS[nuevoEstado]});
  await persist();
  renderAll();
  showToast(doc.tracking + ' → ' + ESTADO_LABELS[nuevoEstado]);
}

/* ============ ARCHIVO: se busca por día (calendario) o con el buscador; no se lista todo de golpe ============ */
let archMes = new Date();
let archDia = null;        // día abierto en el bloque (YYYY-MM-DD)
let archAbierto = null;    // documento con el historial desplegado

function diaArchivado(d){
  const h = d.historial || [];
  for(let i = h.length - 1; i >= 0; i--){
    if(/archivad/i.test(h[i].accion || '')) return diaLocal(h[i].fecha);
  }
  return d.estado === 'archivado' ? diaLocal(d.recibido) : '';
}
function archPorDia(){
  const m = {};
  const sitio = (f) => m[f] || (m[f] = {llegaron:[], archivados:[]});
  DOCS.forEach(d => {
    const a = diaLocal(d.recibido);
    if(a) sitio(a).llegaron.push(d);
    if(d.estado === 'archivado'){ const b = diaArchivado(d); if(b) sitio(b).archivados.push(d); }
  });
  return m;
}

function docDetalleHtml(d){
  let h = '<strong style="font-size:12.5px;">Historial de trazabilidad</strong><ul class="hist">' + (d.historial || []).map(x => '<li>' + fmtDateTime(x.fecha) + ' — ' + escapeHtml(x.accion) + '</li>').join('') + '</ul>';
  if(d.dependenciaId) h += '<div style="margin-top:8px;font-size:12px;color:var(--slate);"><strong>Dependencia relacionada:</strong> ' + escapeHtml(nombreUnidad(d.dependenciaId)) + '</div>';
  if(d.notas) h += '<div style="margin-top:8px;font-size:12px;color:var(--slate);"><strong>Notas:</strong> ' + escapeHtml(d.notas) + '</div>';
  h += '<div style="margin-top:10px;">';
  if(d.estado === 'recibido'){
    h += '<div style="font-size:11.5px;color:var(--slate);margin-bottom:6px;">Todavía no está en la Bandeja del Gobernador — primero pasa por revisión.</div><button class="btn small" onclick="cambiarEstado(' + d.id + ', \'en_revision\')">Marcar en revisión</button>';
  } else if(d.estado === 'en_revision'){
    h += '<div style="font-size:11.5px;color:var(--slate);margin-bottom:6px;">Ya fue revisado — este botón lo manda a la Bandeja del Gobernador.</div><button class="btn small primary" onclick="cambiarEstado(' + d.id + ', \'en_despacho\')">Elevar a Bandeja del Gobernador</button>';
  } else if(d.estado === 'en_despacho'){
    h += '<div style="font-size:11.5px;color:var(--ok);">Está en la Bandeja del Gobernador, esperando decisión.</div>';
  } else if(d.estado === 'decidido'){
    h += '<button class="btn small" onclick="cambiarEstado(' + d.id + ', \'archivado\')">Archivar</button>';
  }
  return h + '</div>';
}
function docTarjetaHtml(d){
  const abierto = archAbierto === d.id;
  return '<div class="ar-doc' + (abierto ? ' abierto' : '') + '">' +
    '<button type="button" class="ar-doc-cab" onclick="toggleDocDetalle(' + d.id + ')" aria-expanded="' + abierto + '">' +
      '<span class="stamp" style="font-size:10.5px;">' + d.tracking + '</span>' +
      '<span class="ar-doc-info"><b>' + escapeHtml(d.asunto) + '</b><small>' + escapeHtml(d.remitente) + ' · ' + escapeHtml(d.tipo || '') + ' · ' + fmtDateTime(d.recibido) + '</small></span>' +
      '<span class="estado-pill ' + docEstadoClass(d) + '">' + docEstadoLabel(d) + '</span></button>' +
    (abierto ? '<div class="ar-doc-det">' + docDetalleHtml(d) + '</div>' : '') + '</div>';
}
function toggleDocDetalle(id){
  archAbierto = archAbierto === id ? null : id;
  renderArchivo();
}

function renderArchivo(){
  const grid = document.getElementById('ar-mes-grid');
  if(!grid) return;
  const anio = archMes.getFullYear(), mes = archMes.getMonth();
  const l = MESES_LARGO[mes] + ' ' + anio;
  document.getElementById('ar-label').textContent = l.charAt(0).toUpperCase() + l.slice(1);
  const hoy = ymd(new Date());
  const porDia = archPorDia();
  const primero = new Date(anio, mes, 1);
  const inicio = lunesDeLaSemana(primero);
  const diasMes = new Date(anio, mes + 1, 0).getDate();
  const semanas = Math.ceil(((primero.getTime() - inicio.getTime()) / 86400000 + diasMes) / 7);
  grid.style.gridTemplateRows = 'repeat(' + semanas + ', minmax(0, 1fr))';
  let html = '';
  for(let i = 0; i < semanas * 7; i++){
    const d = new Date(inicio.getFullYear(), inicio.getMonth(), inicio.getDate() + i);
    const f = ymd(d);
    const e = porDia[f];
    const cls = ['ag-celda'];
    if(d.getMonth() !== mes) cls.push('fuera');
    if(f === hoy) cls.push('hoy');
    if(d.getDay() === 0 || d.getDay() === 6) cls.push('finde');
    html += '<div class="' + cls.join(' ') + '" data-dia="' + f + '" role="button" tabindex="0" aria-label="' + fmtDiaLargo(f) + (e ? ', ' + e.llegaron.length + ' llegaron, ' + e.archivados.length + ' archivados' : ', sin documentos') + '">' +
      '<span class="ag-num">' + d.getDate() + '</span>' +
      (e && e.llegaron.length ? '<span class="ar-chip in">' + e.llegaron.length + ' llegó' + (e.llegaron.length === 1 ? '' : 'ron') + '</span>' : '') +
      (e && e.archivados.length ? '<span class="ar-chip out">' + e.archivados.length + ' archivado' + (e.archivados.length === 1 ? '' : 's') + '</span>' : '') + '</div>';
  }
  grid.innerHTML = html;
  document.getElementById('ar-total').textContent = DOCS.length + (DOCS.length === 1 ? ' documento guardado' : ' documentos guardados');

  // Bloque del día
  if(archDia && !document.getElementById('sheet-arch-dia').hidden){
    const e = porDia[archDia] || {llegaron:[], archivados:[]};
    document.getElementById('arch-dia-titulo').textContent = fmtDiaLargo(archDia);
    const seccion = (t, lista, vacio) => '<h4 class="ar-sec">' + t + ' <span>' + lista.length + '</span></h4>' + (lista.length ? lista.map(docTarjetaHtml).join('') : '<p class="per-vacio">' + vacio + '</p>');
    document.getElementById('arch-dia-cuerpo').innerHTML =
      seccion('Llegaron este día', e.llegaron.slice().sort((a, b) => new Date(b.recibido) - new Date(a.recibido)), 'Ese día no llegó ningún documento.') +
      seccion('Se archivaron este día', e.archivados, 'Ese día no se archivó ningún documento.');
  }
  if(!document.getElementById('sheet-arch-buscar').hidden) renderArchivoBusqueda();
}

function abrirDiaArchivo(f){
  archDia = f;
  archAbierto = null;
  abrirSheet('sheet-arch-dia');
  renderArchivo();
}

function renderArchivoBusqueda(){
  const q = normTxt(document.getElementById('arch-search').value);
  const ente = normTxt(document.getElementById('arch-ente').value);
  const est = document.getElementById('arch-estado').value;
  const tipo = document.getElementById('arch-tipo').value;
  const desde = document.getElementById('arch-desde').value;
  const hasta = document.getElementById('arch-hasta').value;
  const cont = document.getElementById('arch-resultados');
  if(!(q || ente || est || tipo || desde || hasta)){
    cont.innerHTML = '<div class="empty-state" style="padding:26px;"><div class="icon">🔍</div>Escribe algo o elige un filtro para buscar.</div>';
    document.getElementById('arch-pager').innerHTML = '';
    return;
  }
  const lista = DOCS.filter(d => {
    if(q && !normTxt(d.asunto + ' ' + d.remitente + ' ' + d.tracking + ' ' + (d.notas || '')).includes(q)) return false;
    if(ente && !normTxt(d.remitente + ' ' + (d.dependenciaId ? nombreUnidad(d.dependenciaId) : '')).includes(ente)) return false;
    if(tipo && d.tipo !== tipo) return false;
    if(est === 'aprobado' && !(d.estado === 'decidido' && docDecision(d) === 'aprobado')) return false;
    if(est === 'rechazado' && !(d.estado === 'decidido' && docDecision(d) === 'rechazado')) return false;
    if(est && est !== 'aprobado' && est !== 'rechazado' && d.estado !== est) return false;
    const dia = diaLocal(d.recibido);
    if(desde && dia < desde) return false;
    if(hasta && dia > hasta) return false;
    return true;
  }).sort((a, b) => new Date(b.recibido) - new Date(a.recibido));
  const pg = paginar('arch', lista.length, 8);
  dibujarPager('arch-pager', pg, lista.length === 1 ? 'documento' : 'documentos');
  cont.innerHTML = lista.length ? lista.slice(pg.ini, pg.fin).map(docTarjetaHtml).join('') : '<div class="empty-state" style="padding:26px;">No se encontró ningún documento con eso.</div>';
}

function llenarEntesArchivo(){
  const set = new Set();
  DOCS.forEach(d => { if(d.remitente) set.add(d.remitente); if(d.dependenciaId) set.add(nombreUnidad(d.dependenciaId)); });
  document.getElementById('arch-entes').innerHTML = Array.from(set).sort((a, b) => a.localeCompare(b, 'es')).map(x => '<option value="' + aAttr(x) + '">').join('');
  const tipos = Array.from(new Set(DOCS.map(d => d.tipo).filter(Boolean))).sort();
  const sel = document.getElementById('arch-tipo');
  const prev = sel.value;
  sel.innerHTML = '<option value="">Todos los tipos</option>' + tipos.map(t => '<option>' + escapeHtml(t) + '</option>').join('');
  sel.value = prev;
}

document.getElementById('ar-prev').addEventListener('click', () => { archMes = new Date(archMes.getFullYear(), archMes.getMonth() - 1, 1); renderArchivo(); });
document.getElementById('ar-next').addEventListener('click', () => { archMes = new Date(archMes.getFullYear(), archMes.getMonth() + 1, 1); renderArchivo(); });
document.getElementById('ar-hoy').addEventListener('click', () => { archMes = new Date(); renderArchivo(); });
document.getElementById('ar-mes-grid').addEventListener('click', (e) => { const c = e.target.closest('[data-dia]'); if(c) abrirDiaArchivo(c.dataset.dia); });
document.getElementById('ar-mes-grid').addEventListener('keydown', (e) => {
  if(e.key !== 'Enter' && e.key !== ' ') return;
  const c = e.target.closest('[data-dia]');
  if(c){ e.preventDefault(); abrirDiaArchivo(c.dataset.dia); }
});
['arch-search','arch-ente'].forEach(id => document.getElementById(id).addEventListener('input', conReinicio('arch', renderArchivoBusqueda)));
['arch-estado','arch-tipo','arch-desde','arch-hasta'].forEach(id => document.getElementById(id).addEventListener('change', conReinicio('arch', renderArchivoBusqueda)));
document.getElementById('arch-limpiar').addEventListener('click', () => {
  ['arch-search','arch-ente','arch-estado','arch-tipo','arch-desde','arch-hasta'].forEach(id => { document.getElementById(id).value = ''; });
  PAG.arch = 1;
  renderArchivoBusqueda();
});
document.getElementById('ar-buscar-btn').addEventListener('click', () => { llenarEntesArchivo(); renderArchivoBusqueda(); abrirSheet('sheet-arch-buscar'); });

/* ============ SELECT POPULATION ============ */
function fillSelectPreservingValue(id, html){
  const el = document.getElementById(id);
  const previo = el.value;
  el.innerHTML = html;
  if(previo && el.querySelector('option[value="' + CSS.escape(previo) + '"]')){
    el.value = previo;
  }
}

// Todas las unidades del organigrama, agrupadas como en el organigrama (optgroup)
function opcionesUnidades(){
  const esc = (t) => escapeHtml(t).replace(/"/g,'&quot;');
  let html = '<optgroup label="Áreas del Despacho (con presupuesto)">' + getAllUnits().map(u =>
    '<option value="' + esc(u.id) + '">' + escapeHtml(u.isSub ? (u.nombre + ' (' + u.parentNombre + ')') : u.nombre) + '</option>').join('') + '</optgroup>';
  const orden = ['Consejos','Órganos directos del Gobernador','Secretaría General de Gobierno','Direcciones','Oficinas'].concat(ORG_GRUPOS_DESCENTRALIZADOS);
  const grupos = {};
  (ORGANISMOS || []).forEach(o => { (grupos[o.grupo || 'Otros registrados'] = grupos[o.grupo || 'Otros registrados'] || []).push(o); });
  orden.concat(Object.keys(grupos).filter(g => !orden.includes(g))).forEach(g => {
    if(!grupos[g]) return;
    html += '<optgroup label="' + esc(g) + '">' + grupos[g].map(o => '<option value="' + esc(o.id) + '">' + escapeHtml(o.nombre) + '</option>').join('') + '</optgroup>';
  });
  return html;
}

function populateSelects(){
  const options = opcionesUnidades();
  fillSelectPreservingValue('ay-dependencia', options);
  fillSelectPreservingValue('ayuda-filter-dep', '<option value="">Todas las dependencias y entes</option>' + options);
  fillSelectPreservingValue('f-dependencia', '<option value="">Sin asociar</option>' + options);
  fillSelectPreservingValue('pet-organismo', '<option value="">Sin asignar</option>' + options);
  fillSelectPreservingValue('pet-filter-organismo', '<option value="">Todos los entes</option><option value="__none">Sin asignar</option>' + options);
  fillSelectPreservingValue('agenda-unidad', '<option value="">Todas las dependencias</option>' + options);
  fillSelectPreservingValue('ag-unidad', '<option value="">Elige la dependencia…</option>' + options);
  const selEl = document.getElementById('agenda-unidad');
  if(selEl) selEl.value = agendaUnidadSel || '';
}

/* ============ RENDER ALL ============ */
function renderAll(){
  renderResumen();
  renderDependencias();
  renderOrganigrama();
  renderAgenda();
  renderAyudas();
  renderControlCiudadano();
  renderBandeja();
  renderKanban();
  renderArchivo();
  ccActualizarVistas();
  renderRegistro();
  renderEstadisticas();
}

/* ============ MENÚ LATERAL: se puede reducir a solo iconos para ganar espacio ============ */
const MENU_KEY = 'despacho-menu';
function aplicarMenu(chico){
  document.body.classList.toggle('menu-chico', chico);
  const b = document.getElementById('menu-toggle');
  b.textContent = chico ? '›' : '‹';
  b.setAttribute('aria-expanded', chico ? 'false' : 'true');
  b.setAttribute('aria-label', chico ? 'Ampliar el menú' : 'Reducir el menú');
  b.title = chico ? 'Ampliar el menú' : 'Reducir el menú';
  setTimeout(() => window.dispatchEvent(new Event('resize')), 300);   // los dibujos que se ajustan a la pantalla se recalculan
}
document.querySelectorAll('.navitem').forEach(n => { const t = n.querySelector('span'); if(t) n.title = t.textContent.trim(); });
{
  let guardado = null;
  try{ guardado = localStorage.getItem(MENU_KEY); }catch(e){}
  aplicarMenu(guardado ? guardado === 'chico' : window.innerWidth < 1500);
}
document.getElementById('menu-toggle').addEventListener('click', () => {
  const chico = !document.body.classList.contains('menu-chico');
  aplicarMenu(chico);
  try{ localStorage.setItem(MENU_KEY, chico ? 'chico' : 'normal'); }catch(e){}
});

/* ============ NAVIGATION ============ */
document.querySelectorAll('.navitem').forEach(item => {
  item.addEventListener('click', () => {
    document.querySelectorAll('.navitem').forEach(t => t.classList.remove('active'));
    document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));
    const marca = ['bandeja', 'kanban', 'archivo'].includes(item.dataset.view) ? document.querySelector('.navitem[data-view="nuevo"]') : item;
    marca.classList.add('active');
    document.getElementById('view-' + item.dataset.view).classList.add('active');
    document.querySelector('.main-content').scrollTop = 0;
    window.scrollTo(0, 0);
  });
});

/* ============ FORMS ============ */
/* ============ REGISTRAR DOCUMENTO: botón + bloque, y lo último que entró ============ */
let registrandoDoc = false;

function llenarEntesRegistro(){
  const set = new Set();
  getAllOrganismos().forEach(o => set.add(o.nombre));
  DOCS.forEach(d => { if(d.remitente) set.add(d.remitente); });
  document.getElementById('f-entes').innerHTML = Array.from(set).sort((a, b) => a.localeCompare(b, 'es')).map(x => '<option value="' + aAttr(x) + '">').join('');
}

function renderRegistro(){
  const cont = document.getElementById('reg-recientes');
  if(!cont) return;
  const pend = DOCS.filter(d => d.estado === 'en_despacho').length;
  const enProceso = DOCS.filter(d => d.estado === 'recibido' || d.estado === 'en_revision').length;
  document.getElementById('hub-bandeja').textContent = pend;
  document.getElementById('hub-proceso').textContent = enProceso;
  document.getElementById('hub-archivo').textContent = DOCS.length;
  const hoy = ymd(new Date());
  const delDia = DOCS.filter(d => diaLocal(d.recibido) === regDia).sort((x, y) => new Date(y.recibido) - new Date(x.recibido));
  document.getElementById('rg-fecha-txt').innerHTML = (regDia === hoy ? '<span class="bj-hoy">HOY</span> ' : '') + escapeHtml(fmtDiaLargo(regDia));
  document.getElementById('rg-hoy').hidden = regDia === hoy;
  document.getElementById('rg-cuenta').textContent = delDia.length ? esPlural(delDia.length, 'documento registrado', 'documentos registrados') : '';
  cont.innerHTML = delDia.length ? delDia.map(d =>
    '<div class="reg-fila"><span class="stamp" style="font-size:10.5px;">' + d.tracking + '</span>' +
    '<span class="reg-info"><b>' + escapeHtml(d.asunto) + '</b><small>' + escapeHtml(d.remitente) + ' · ' + escapeHtml(d.tipo || '') + '</small></span>' +
    '<span class="estado-pill ' + docEstadoClass(d) + '">' + docEstadoLabel(d) + '</span>' +
    '<span class="reg-hora">' + new Date(d.recibido).toLocaleTimeString('es-VE', {hour:'numeric', minute:'2-digit'}) + '</span></div>').join('')
    : '<div class="empty-state" style="padding:26px;"><div class="icon">' + (regDia === hoy ? '📄' : '📅') + '</div>' + (regDia === hoy ? 'Hoy todavía no se ha registrado ningún documento.' : 'Ese día no se registró ningún documento.') + '<br><span style="font-size:12.5px;">Usa las flechas o el calendario para ver otro día.</span></div>';
}

/* ---- Registrar documento: elegir el día que se quiere ver ---- */
let regDia = ymd(new Date());
let regMes = new Date();
function irADiaRegistro(f){
  regDia = f;
  regMes = new Date(Number(f.slice(0, 4)), Number(f.slice(5, 7)) - 1, 1);
  renderRegistro();
}
function desplazarDiaRegistro(n){
  const p = regDia.split('-').map(Number);
  irADiaRegistro(ymd(new Date(p[0], p[1] - 1, p[2] + n)));
}
function renderRegistroCalendario(){
  const grid = document.getElementById('rg-cal-grid');
  const anio = regMes.getFullYear(), mes = regMes.getMonth();
  const l = MESES_LARGO[mes] + ' ' + anio;
  document.getElementById('rg-mes-label').textContent = l.charAt(0).toUpperCase() + l.slice(1);
  const hoy = ymd(new Date());
  const cuenta = {};
  DOCS.forEach(d => { const k = diaLocal(d.recibido); if(k) cuenta[k] = (cuenta[k] || 0) + 1; });
  const primero = new Date(anio, mes, 1);
  const inicio = lunesDeLaSemana(primero);
  const diasMes = new Date(anio, mes + 1, 0).getDate();
  const semanas = Math.ceil(((primero.getTime() - inicio.getTime()) / 86400000 + diasMes) / 7);
  let html = '';
  for(let i = 0; i < semanas * 7; i++){
    const d = new Date(inicio.getFullYear(), inicio.getMonth(), inicio.getDate() + i);
    const f = ymd(d);
    const cls = ['bj-dia'];
    if(d.getMonth() !== mes) cls.push('fuera');
    if(f === hoy) cls.push('hoy');
    if(f === regDia) cls.push('sel');
    html += '<button type="button" class="' + cls.join(' ') + '" data-dia="' + f + '" aria-label="' + fmtDiaLargo(f) + (cuenta[f] ? ', ' + cuenta[f] + ' documentos' : ', sin documentos') + '"><span class="bj-dia-num">' + d.getDate() + '</span>' + (cuenta[f] ? '<span class="bj-pill reg">' + cuenta[f] + '</span>' : '') + '</button>';
  }
  grid.innerHTML = html;
}
document.getElementById('rg-prev').addEventListener('click', () => desplazarDiaRegistro(-1));
document.getElementById('rg-next').addEventListener('click', () => desplazarDiaRegistro(1));
document.getElementById('rg-hoy').addEventListener('click', () => irADiaRegistro(ymd(new Date())));
document.getElementById('rg-cal-btn').addEventListener('click', () => {
  const p = regDia.split('-').map(Number);
  regMes = new Date(p[0], p[1] - 1, 1);
  renderRegistroCalendario();
  abrirSheet('sheet-reg-cal');
});
document.getElementById('rg-mes-prev').addEventListener('click', () => { regMes = new Date(regMes.getFullYear(), regMes.getMonth() - 1, 1); renderRegistroCalendario(); });
document.getElementById('rg-mes-next').addEventListener('click', () => { regMes = new Date(regMes.getFullYear(), regMes.getMonth() + 1, 1); renderRegistroCalendario(); });
document.getElementById('rg-cal-grid').addEventListener('click', (e) => {
  const b = e.target.closest('[data-dia]');
  if(!b) return;
  cerrarSheets();
  irADiaRegistro(b.dataset.dia);
});

document.addEventListener('click', (e) => {
  const ir = e.target.closest('[data-ir-vista]');
  if(ir){ irAVista(ir.dataset.irVista); return; }
  const ab = e.target.closest('[data-sheet-abrir="sheet-documento"]');
  if(ab){
    llenarEntesRegistro();
    document.getElementById('f-error').textContent = '';
    document.getElementById('f-vencimiento').min = ymd(new Date());
  }
});

document.getElementById('form-nuevo').addEventListener('submit', async (e) => {
  e.preventDefault();
  if(registrandoDoc) return;
  const err = (m, campo) => { document.getElementById('f-error').textContent = m; if(campo) document.getElementById(campo).focus(); };
  const remitente = document.getElementById('f-remitente').value.trim();
  const asunto = document.getElementById('f-asunto').value.trim();
  const venc = document.getElementById('f-vencimiento').value;
  if(remitente.length < 3) return err('Escribe quién envía el documento.', 'f-remitente');
  if(asunto.length < 5) return err('Escribe de qué trata el documento (mínimo 5 letras).', 'f-asunto');
  if(venc && venc < ymd(new Date())) return err('La fecha límite no puede ser anterior a hoy.', 'f-vencimiento');
  // Evita registrar dos veces el mismo documento por un doble clic
  const repetido = DOCS.find(d => normTxt(d.asunto) === normTxt(asunto) && normTxt(d.remitente) === normTxt(remitente) && Date.now() - new Date(d.recibido).getTime() < 120000);
  if(repetido) return err('Ese documento ya se registró hace un momento (' + repetido.tracking + ').');
  err('');
  registrandoDoc = true;
  const doc = {
    id: Date.now(),
    tracking: nextTrackingNumber(),
    remitente: remitente,
    tipo: document.getElementById('f-tipo').value,
    asunto: asunto,
    direccion: 'Despacho del Gobernador',
    dependenciaId: document.getElementById('f-dependencia').value || null,
    prioridad: document.getElementById('f-prioridad').value,
    vencimiento: venc || null,
    notas: document.getElementById('f-notas').value.trim(),
    estado: 'recibido',
    recibido: ahoraISO(),
    historial: [{fecha: ahoraISO(), accion: 'Documento recibido y digitalizado'}]
  };
  DOCS.unshift(doc);
  await persist();
  registrandoDoc = false;
  regDia = ymd(new Date());
  cerrarSheets();
  e.target.reset();
  showToast('Registrado: ' + doc.tracking, 3500);
  renderAll();
});

document.getElementById('form-ayuda').addEventListener('submit', async (e) => {
  e.preventDefault();
  const monto = parseFloat(document.getElementById('ay-monto').value);
  const descripcion = document.getElementById('ay-descripcion').value.trim();
  if(!descripcion || isNaN(monto) || monto <= 0){
    showToast('Completa descripción y un monto válido');
    return;
  }
  const cedulaAy = document.getElementById('ay-cedula').value.trim();
  const benefAy = document.getElementById('ay-beneficiario').value.trim();
  const dAy = cedulaNorm(cedulaAy);
  if(!benefAy || dAy.length < 5 || dAy.length > 9){
    showToast('Escribe el nombre del beneficiario y su cédula (5 a 9 números)');
    return;
  }
  const exAy = personasIndex().find(p => cedulaNorm(p.cedula) === dAy);
  if(exAy && normTxt(exAy.nombre) !== normTxt(benefAy)){
    showToast('Esa cédula ya está registrada a nombre de ' + exAy.nombre + '. Usa ese nombre.', 4500);
    return;
  }
  const ayuda = {
    id: Date.now(),
    cedula: cedulaAy,
    beneficiario: benefAy,
    dependenciaId: document.getElementById('ay-dependencia').value,
    descripcion: descripcion,
    fuente: document.getElementById('ay-fuente').value,
    monto: monto,
    estado: document.getElementById('ay-estado').value,
    fecha: ahoraISO()
  };
  AYUDAS.unshift(ayuda);
  await persist();
  renderAll();
  showToast('Ayuda social registrada');
  cerrarSheets();
  e.target.reset();
  document.getElementById('ay-hint').textContent = '';
});

document.getElementById('form-organismo').addEventListener('submit', async (e) => {
  e.preventDefault();
  const nombre = document.getElementById('org-nombre').value.trim();
  if(!nombre){
    showToast('Ingresa un nombre para el organismo');
    return;
  }
  const organismo = {
    id: 'org-' + Date.now(),
    nombre: nombre,
    tipo: document.getElementById('org-tipo').value,
    responsable: document.getElementById('org-responsable').value.trim() || '—',
    telegramUsername: document.getElementById('org-telegram').value.trim()
  };
  ORGANISMOS.push(organismo);
  await persist();
  populateSelects();
  renderAll();
  showToast('Organismo registrado');
  cerrarSheets();
  e.target.reset();
});

document.getElementById('form-peticion').addEventListener('submit', async (e) => {
  e.preventDefault();
  const nombres = document.getElementById('pet-nombres').value.trim();
  const apellidos = document.getElementById('pet-apellidos').value.trim();
  const cedula = document.getElementById('pet-cedula').value.trim();
  const correo = document.getElementById('pet-correo').value.trim();
  const telefono = document.getElementById('pet-telefono').value.trim();
  const direccion = document.getElementById('pet-direccion').value.trim();
  const asunto = document.getElementById('pet-asunto').value.trim();

  if(!nombres || !apellidos || !cedula || !correo || !telefono || !direccion || !asunto){
    showToast('Completa todos los datos del ciudadano — son obligatorios');
    return;
  }

  const dPet = cedulaNorm(cedula);
  if(dPet.length < 5 || dPet.length > 9){ showToast('La cédula debe tener entre 5 y 9 números'); return; }
  const exPet = personasIndex().find(p => cedulaNorm(p.cedula) === dPet);
  const nomPet = (nombres + ' ' + apellidos).trim();
  if(exPet && normTxt(exPet.nombre) !== normTxt(nomPet)){
    showToast('Esa cédula ya está registrada a nombre de ' + exPet.nombre + '. Usa ese nombre.', 4500);
    return;
  }
  const peticion = {
    id: Date.now(),
    tracking: nextPeticionTracking(),
    nombres: nombres,
    apellidos: apellidos,
    cedula: cedula,
    correo: correo,
    telefono: telefono,
    direccion: direccion,
    sector: document.getElementById('pet-sector').value.trim(),
    organismoId: document.getElementById('pet-organismo').value || null,
    asunto: asunto,
    medioRecepcion: document.getElementById('pet-medio').value,
    fecha: ahoraISO(),
    estado: 'recibida',
    respuesta: '',
    fechaRespuesta: null
  };
  PETICIONES.unshift(peticion);
  await persist();
  renderAll();
  showToast('Petición registrada: ' + peticion.tracking);
  e.target.reset();
  petTab = 'pendientes'; PAG.pet = 1;
  mostrarFormPeticion(false);
  renderControlCiudadano();
});

PAG_RENDER.arch = renderArchivoBusqueda; PAG_RENDER.ay = renderAyudas; PAG_RENDER.pet = renderControlCiudadano; PAG_RENDER.band = renderBandeja;
['ayuda-filter-dep','ayuda-filter-fuente','ayuda-filter-estado','ayuda-filter-anio','ayuda-fecha-desde','ayuda-fecha-hasta'].forEach(id =>
  document.getElementById(id).addEventListener('change', conReinicio('ay', renderAyudas)));
document.getElementById('ayuda-search').addEventListener('input', conReinicio('ay', renderAyudas));
document.getElementById('pet-search').addEventListener('input', conReinicio('pet', renderControlCiudadano));
['pet-filter-organismo','pet-filter-medio','pet-filter-anio','pet-fecha-desde','pet-fecha-hasta'].forEach(id =>
  document.getElementById(id).addEventListener('change', conReinicio('pet', renderControlCiudadano)));
document.getElementById('bandeja-search').addEventListener('input', conReinicio('band', renderBandeja));
document.getElementById('bj-prev').addEventListener('click', () => desplazarDiaBandeja(-1));
document.getElementById('bj-next').addEventListener('click', () => desplazarDiaBandeja(1));
document.getElementById('bj-hoy').addEventListener('click', () => irADiaBandeja(ymd(new Date())));
document.getElementById('bj-cal-btn').addEventListener('click', () => {
  const [y, m] = bandejaDia.split('-').map(Number);
  bandejaMes = new Date(y, m - 1, 1);
  renderBandejaCalendario();
  abrirSheet('sheet-bj-cal');
});
document.getElementById('bj-mes-prev').addEventListener('click', () => { bandejaMes = new Date(bandejaMes.getFullYear(), bandejaMes.getMonth() - 1, 1); renderBandejaCalendario(); });
document.getElementById('bj-mes-next').addEventListener('click', () => { bandejaMes = new Date(bandejaMes.getFullYear(), bandejaMes.getMonth() + 1, 1); renderBandejaCalendario(); });
document.getElementById('bj-cal-grid').addEventListener('click', (e) => {
  const b = e.target.closest('[data-dia]');
  if(!b) return;
  cerrarSheets();
  irADiaBandeja(b.dataset.dia);
});
document.getElementById('bj-aviso').addEventListener('click', (e) => {
  const b = e.target.closest('#bj-ver-atrasados');
  if(b) irADiaBandeja(b.dataset.dia);
});

/* ---- Atención ciudadana: menú de botones y búsqueda de personas en un bloque ---- */
document.getElementById('cc-buscar-persona').addEventListener('input', renderPersonas);
document.addEventListener('click', (e) => {
  const ir = e.target.closest('[data-cc-ir]');
  if(ir){ ccIr(ir.dataset.ccIr); return; }
  if(e.target.closest('[data-cc-volver]')){ ccIr('hub'); return; }
  if(e.target.closest('[data-abrir-persona]')){ abrirPersonas(''); return; }
  if(e.target.closest('[data-cc-accion="pet"]')){ mostrarFormPeticion(true); return; }
  if(e.target.closest('.navitem[data-view="ciudadano"]')) ccIr('hub');
});
// El nombre de una persona (en cualquier tabla) abre todo lo suyo
document.addEventListener('click', (e) => {
  const a = e.target.closest('.link-persona');
  if(!a) return;
  e.preventDefault();
  e.stopPropagation();
  if(!document.getElementById('view-ciudadano').classList.contains('active')) irAVista('ciudadano');
  abrirPersonas(a.dataset.persona);
}, true);
// Al escribir la cédula de un beneficiario ya conocido, se completa su nombre
document.getElementById('ay-cedula').addEventListener('input', () => {
  const v = document.getElementById('ay-cedula').value;
  const hint = document.getElementById('ay-hint');
  const d = cedulaNorm(v);
  const p = d.length >= 5 ? personasIndex().find(x => cedulaNorm(x.cedula) === d) : null;
  if(p){
    const nom = document.getElementById('ay-beneficiario');
    if(!nom.value.trim()) nom.value = p.nombre;
    hint.textContent = 'Ya registrado: ' + p.nombre + ' — ' + p.ayudas.length + (p.ayudas.length === 1 ? ' ayuda' : ' ayudas') + ' y ' + p.peticiones.length + (p.peticiones.length === 1 ? ' petición' : ' peticiones') + '.';
  } else {
    hint.textContent = d.length >= 5 ? 'Persona nueva: se creará su ficha al guardar.' : '';
  }
});
document.getElementById('bandeja-prio').addEventListener('change', conReinicio('band', renderBandeja));
document.getElementById('kb-search').addEventListener('input', renderKanban);
document.getElementById('kb-prio').addEventListener('change', renderKanban);
document.getElementById('kb-vencidos').addEventListener('change', renderKanban);
document.addEventListener('click', (e) => {
  const t = e.target.closest('[data-pet-tab]');
  if(t){ petTab = t.dataset.petTab; PAG.pet = 1; renderControlCiudadano(); }
});
function mostrarFormPeticion(abrir){ if(abrir) abrirSheet('pet-form-card'); else cerrarSheets(); }
document.getElementById('pet-nueva-btn').addEventListener('click', () => mostrarFormPeticion(true));

/* ============ RESPALDO (compartir datos entre computadoras a mano) ============ */
function descargarRespaldo(){
  const json = JSON.stringify(STATE, null, 2);
  const blob = new Blob([json], {type: 'application/json'});
  const url = URL.createObjectURL(blob);
  const fecha = new Date().toISOString().slice(0,10);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'despacho-datos-' + fecha + '.json';
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  showToast('Datos descargados: ' + a.download);
}

async function cargarRespaldoArchivo(file){
  if(!file) return;
  const reader = new FileReader();
  reader.onload = async () => {
    let nuevoEstado;
    try{
      nuevoEstado = JSON.parse(reader.result);
    }catch(e){
      showToast('Ese archivo no se pudo leer como respaldo del Despacho Digital.');
      return;
    }
    const camposEsperados = ['documentos','dependencias','ayudas','partidas','organismos','peticiones'];
    const valido = camposEsperados.every(c => Array.isArray(nuevoEstado[c]));
    if(!valido){
      showToast('Ese archivo no tiene el formato de un respaldo del Despacho Digital.');
      return;
    }
    const advertencia = (FIREBASE_ENABLED && firestoreDocRef)
      ? 'Esto reemplaza los datos actuales por los del archivo PARA TODOS — el sistema está conectado a la base de datos compartida, así que cualquiera que tenga el enlace abierto va a ver este cambio también. ¿Continuar?'
      : 'Esto reemplaza todos los datos que ves ahora mismo por los del archivo. ¿Continuar?';
    if(!confirm(advertencia)) return;
    STATE = nuevoEstado;
    bindState();
    await persist();
    populateSelects();
    renderAll();
    showToast('Datos cargados desde el archivo');
  };
  reader.onerror = () => showToast('No se pudo leer el archivo.');
  reader.readAsText(file);
}

document.getElementById('respaldo-file-input').addEventListener('change', (e) => {
  cargarRespaldoArchivo(e.target.files[0]);
  e.target.value = '';
});

/* ============ LOGIN ============
   Autenticación real contra Firebase Auth (Email/Contraseña) — no hay clave
   fija escondida en el código. Las reglas de Firestore (ver firestore.rules)
   exigen una sesión válida, así que sin iniciar sesión aquí no hay acceso a
   los datos ni aunque alguien copie el código completo del sitio. */
let appDataCargada = false;

async function entrarAlSistema(user){
  document.getElementById('login-overlay').style.display = 'none';
  document.getElementById('login-error').style.display = 'none';
  if(appDataCargada) return;
  appDataCargada = true;
  const email = ((user && user.email) || '').toLowerCase();
  if(user && ACCESO === 'despacho' && email !== ADMIN_EMAIL){ await rechazarUsuario('Este enlace es solo para el Despacho. Las dependencias entran por su propio enlace.'); return; }
  if(user && ACCESO === 'dependencias' && email === ADMIN_EMAIL){ await rechazarUsuario('Este enlace es para las dependencias. El Despacho entra por su propio enlace.'); return; }
  if(email && email !== ADMIN_EMAIL){
    // Es una dependencia: solo entra si el Despacho le dio acceso
    try{
      const snap = await firebase.firestore().collection('usuarios').doc(email).get();
      if(!snap.exists){ await rechazarUsuario('Tu usuario aún no tiene una dependencia asignada. Pide acceso al Despacho.'); return; }
      await entrarComoUnidad(user, snap.data());
    }catch(e){
      console.error('No se pudo verificar el acceso', e);
      await rechazarUsuario('No se pudo verificar tu acceso. Intenta de nuevo.');
    }
    return;
  }
  await loadData();
  populateSelects();
  renderAll();
  initRealtimeSync();
  if(user && FIREBASE_ENABLED && firestoreDocRef){ suscribirAgenda(null); suscribirUsuarios(); suscribirBloqueos(); }
  tasaHistCargar().then(ok => { if(ok) renderAll(); });
  tasaAutoActualizar();
}

let loginComoDependencia = false;
function setLoginModo(dep){
  loginComoDependencia = dep;
  document.getElementById('login-user-campo').hidden = !dep;
  [['login-tab-despacho', !dep], ['login-tab-dep', dep]].forEach(p => {
    const b = document.getElementById(p[0]);
    b.classList.toggle('on', p[1]);
    b.setAttribute('aria-selected', p[1] ? 'true' : 'false');
  });
  document.getElementById('login-hint').textContent = dep ? 'Escribe el correo y la contraseña que te dio el Despacho.' : 'Escribe tu contraseña para entrar.';
  document.getElementById('login-error').style.display = 'none';
  (dep ? document.getElementById('login-user') : document.getElementById('login-pass')).focus();
}
/* Dos enlaces: /despacho (solo el Despacho) y /dependencias (solo las dependencias). El enlace normal muestra las dos opciones. */
const ACCESO = (() => {
  const p = location.pathname.toLowerCase().replace(/\/+$/, '');
  const q = (new URLSearchParams(location.search).get('acceso') || '').toLowerCase();
  if(p.endsWith('/despacho') || q === 'despacho') return 'despacho';
  if(p.endsWith('/dependencias') || p.endsWith('/dependencia') || q === 'dependencias' || q === 'dependencia') return 'dependencias';
  return null;
})();
function aplicarAcceso(){
  if(!ACCESO) return;
  const seg = document.querySelector('.login-seg');
  if(seg) seg.style.display = 'none';
  setLoginModo(ACCESO === 'dependencias');
  document.getElementById('login-titulo').textContent = ACCESO === 'despacho' ? 'Acceso del Despacho' : 'Acceso de las dependencias';
  document.getElementById('login-hint').textContent = ACCESO === 'despacho' ? 'Escribe la contraseña del Despacho para entrar.' : 'Escribe el correo y la contraseña que te dio el Despacho.';
  document.title = (ACCESO === 'despacho' ? 'Despacho' : 'Dependencias') + ' — Despacho Digital';
}
document.getElementById('login-tab-despacho').addEventListener('click', () => setLoginModo(false));
document.getElementById('login-tab-dep').addEventListener('click', () => setLoginModo(true));
aplicarAcceso();

document.getElementById('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const correo = loginComoDependencia ? document.getElementById('login-user').value.trim() : ADMIN_EMAIL;
  const pass = document.getElementById('login-pass').value;
  const errorEl = document.getElementById('login-error');
  const btn = e.target.querySelector('.login-submit');
  errorEl.style.display = 'none';
  if(!firebaseAuthInstance){
    errorEl.textContent = 'No se pudo conectar con el sistema de acceso. Verifica tu conexión e intenta de nuevo.';
    errorEl.style.display = 'block';
    return;
  }
  btn.disabled = true;
  btn.textContent = 'Verificando...';
  try{
    await firebaseAuthInstance.signInWithEmailAndPassword(correo, pass);
    // onAuthStateChanged (más abajo) se encarga de ocultar el overlay y cargar los datos.
  }catch(err){
    errorEl.textContent = loginComoDependencia ? 'Correo o contraseña incorrectos.' : 'Contraseña incorrecta.';
    errorEl.style.display = 'block';
  }finally{
    btn.disabled = false;
    btn.textContent = 'Ingresar';
  }
});

function cerrarSesion(){
  if(unsubscribeRealtimeSync){ unsubscribeRealtimeSync(); unsubscribeRealtimeSync = null; }
  if(unsubAgenda){ unsubAgenda(); unsubAgenda = null; }
  appDataCargada = false;
  try{ localStorage.removeItem(STORAGE_KEY); }catch(e){}   // no se deja una copia de los datos en este equipo
  const salir = firebaseAuthInstance ? firebaseAuthInstance.signOut() : Promise.resolve();
  Promise.resolve(salir).finally(() => location.reload());  // pantalla limpia: nada del usuario anterior queda en memoria
}

document.getElementById('msg-modal-open-btn').addEventListener('click', () => {
  if(modalMensajeLink) window.open(modalMensajeLink, '_blank', 'noopener');
});

/* ============ INIT ============ */
(async function init(){
  document.getElementById('inbox-list').innerHTML = '<div class="loading">Cargando información del Despacho...</div>';
  const firebaseOk = await ensureFirebase();
  updateGuiaPersistenciaText();

  if(!firebaseOk || !firebaseAuthInstance){
    // Sin Firebase disponible no hay forma de autenticar de verdad — en vez de
    // reabrir un login falso, el sistema queda en modo solo-local sin pedir clave.
    document.getElementById('login-overlay').style.display = 'none';
    await entrarAlSistema();
    return;
  }

  firebaseAuthInstance.onAuthStateChanged((user) => {
    if(user){
      entrarAlSistema(user);
    } else {
      document.getElementById('login-overlay').style.display = 'flex';
    }
  });
})();