import { AcApDocManager, AcApSettingManager, AcEdOpenMode, acedApplyUiTheme, eventBus, refreshMeasurementValueLabels, setMeasurementUnitOverride, type AcApOpenDatabaseOptions } from '@mlightcad/cad-simple-viewer';
import { AcDbDatabaseConverterManager, AcDbFileType, AcDbMText, AcDbText, AcGeBox2d, type AcDbDatabase } from '@mlightcad/data-model';
import { AcDbLibreDwgConverter } from '@mlightcad/libredwg-converter';
import { acuiRegisterSimpleUiPlugin } from '@mlightcad/cad-simple-ui-plugin/register';
import { emptyTitleBlock, type TitleBlockData, type SheetFormat, type SheetOrientation } from '$lib/utils/sheetFrame';
import { installNativeHooks, isNativeApp } from '$lib/native/appBridge';
import { onLaunchFiles, pickLaunchFile } from '$lib/native/launchFiles';
import { SystemBars } from '@capacitor/core';
import { PLOT_SCALES, drawingExtents, isUsableBox, planPlot, plotDrawing, plotFileName, type Box2, type DrawingUnitChoice, type PlotArea, type PlotOptions } from './plot';
import { applyPortuguese } from './i18nPt';
import { registerEditorCommands } from './commands/register';
import { draftingToolbarItems } from './toolbar';
import { dwgWriterAvailable, dxfToDwg } from './dwgWriter';
import { installPropertiesPanel, keepDraft, loadDraft, setupForScale, templateFor, type NewUnit } from './workspace';
import { decideDrawingUnit, INSUNITS, measurePrecision, setPrecisionChoice, UNIT_LABEL, unitOfInsunits, type DrawingUnit } from './units';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const container = $<HTMLDivElement>('cad-container');
const viewerPane = $<HTMLElement>('viewerPane');
const emptyState = $<HTMLDivElement>('emptyState');
const fileInput = $<HTMLInputElement>('fileInput');
const fileNameLabel = $<HTMLSpanElement>('fileName');
const plotBtn = $<HTMLButtonElement>('plotBtn');
const saveBtn = $<HTMLButtonElement>('saveBtn');
const dialog = $<HTMLDialogElement>('plotDialog');
const form = $<HTMLFormElement>('plotForm');
const plotStatus = $<HTMLDivElement>('plotStatus');
const toastEl = $<HTMLDivElement>('toast');

const CDN_FONTS = 'https://cdn.jsdelivr.net/gh/mlightcad/cad-data@main/';
const LOCAL_FONTS = new URL('./cad-data/', location.href).href;

let initialized: Promise<void> | null = null;
let currentFile = '';

function toast(text: string, kind: 'ok' | 'error' | 'info' = 'info', ms = 4500) {
  toastEl.textContent = text;
  toastEl.className = kind;
  toastEl.style.display = 'block';
  clearTimeout((toast as unknown as { t?: number }).t);
  (toast as unknown as { t?: number }).t = window.setTimeout(() => { toastEl.style.display = 'none'; }, ms);
}

function openOptions(): AcApOpenDatabaseOptions {
  return { minimumChunkSize: 1000, mode: AcEdOpenMode.Write, progressiveRendering: false, sysVars: { lwdisplay: false } } as AcApOpenDatabaseOptions;
}

/** Uses the CDN fonts only when they actually answer: a phone can report "online" on a dead network. */
async function fontBaseUrl(): Promise<string> {
  if (!navigator.onLine) return LOCAL_FONTS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3500);
  try {
    const response = await fetch(`${CDN_FONTS}fonts/fonts.json`, { signal: controller.signal, cache: 'force-cache' });
    return response.ok ? CDN_FONTS : LOCAL_FONTS;
  } catch { return LOCAL_FONTS; }
  finally { clearTimeout(timer); }
}

/** Starts the CAD engine once: DWG converter, fonts, toolbar and Portuguese labels. */
function initialize(): Promise<void> {
  if (initialized) return initialized;
  initialized = (async () => {
    const fontBase = await fontBaseUrl();
    acedApplyUiTheme('dark', document.documentElement);
    acedApplyUiTheme('dark', viewerPane);
    AcApSettingManager.configure({ storageKey: 'openplan3d.cad.settings' });
    const dwgParserUrl = new URL('./workers/libredwg-parser-worker.js', location.href).href;
    AcDbDatabaseConverterManager.instance.register(AcDbFileType.DWG, new AcDbLibreDwgConverter({ convertByEntityType: false, useWorker: true, parserWorkerUrl: dwgParserUrl }));
    AcApDocManager.createInstance({
      container,
      busyIndicatorHost: viewerPane,
      autoResize: true,
      // Original fonts from the library's CDN when online (cached by the installed app);
      // an open font (SIL OFL) answers for the usual font names when offline.
      baseUrl: fontBase,
      useMainThreadDraw: true,
      openDocumentDefaults: () => openOptions(),
      webworkerFileUrls: {
        mtextRender: new URL('./workers/mtext-renderer-worker.js', location.href).href,
        dwgParser: dwgParserUrl,
      },
    });
    await acuiRegisterSimpleUiPlugin(AcApDocManager.instance.pluginManager, {
      host: viewerPane,
      dockPanel: { defaultOpen: false, defaultHeight: 240, defaultWidth: 280 },
      toolbar: { placement: 'right', items: 'default', collapsible: true, appendItems: draftingToolbarItems(), appendItemsBefore: 'zoom' },
      layouts: {
        phone: {
          toolbar: {
            // Drafting first; review markups stay available by command, to leave room on the phone.
            appendItems: draftingToolbarItems(), appendItemsBefore: 'zoom', excludeItems: ['annotation'],
            placement: 'bottom', showLabels: true, size: 'stretch', edgeOffset: 0, collapsible: false, inCanvasParent: true,
            subToolbar: { showLabels: true, showSeparators: false, size: 'stretch', overflow: 'wrap', replaceOnNested: true },
          },
        },
      },
    } as never);
    applyPortuguese();
    registerEditorCommands();
    // Automated tests read the drawing through this; it only exists with ?e2e in the address.
    if (new URLSearchParams(location.search).has('e2e')) (window as unknown as { __cad: unknown }).__cad = { AcApDocManager, AcGeBox2d };
    const docManager = AcApDocManager.instance;
    docManager.events.documentActivated.addEventListener(() => onDocumentShown());
    eventBus.on('failed-to-open-file', (event: { fileName: string }) => {
      toast(`Não foi possível abrir "${event.fileName}". Se for um DWG muito grande ou muito novo, salve-o como DXF no programa de origem.`, 'error', 9000);
    });
  })();
  return initialized;
}

let opening = false;

const props = installPropertiesPanel($<HTMLElement>('propsPanel'));
let stopDraft: (() => void) | null = null;
let draftDb: unknown = null;

function onDocumentShown() {
  // While a file opens, the viewer may announce the document before it is complete.
  if (opening) return;
  const doc = AcApDocManager.instance?.curDocument;
  if (!doc) return;
  currentFile = doc.fileName || doc.docTitle || 'desenho';
  fileNameLabel.textContent = currentFile;
  emptyState.classList.add('hide');
  setDrawingActions(true);
  extentsCache = null;
  if (unitsDb !== doc.database) settleUnits(doc.database);
  props.bind();
  props.refresh();
  // A draft of the drawing is kept on the device while it is edited.
  if (draftDb !== doc.database) {
    stopDraft?.();
    draftDb = doc.database;
    stopDraft = keepDraft(doc.database, () => currentFile, when => {
      fileNameLabel.title = `Rascunho guardado no aparelho às ${when.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`;
    });
  }
}

/* ------------------------------ Drawing units ------------------------------ */

const unitBtn = $<HTMLButtonElement>('unitBtn');
const unitDialog = $<HTMLDialogElement>('unitDialog');
const unitSelect = $<HTMLSelectElement>('unitSelect');
const precisionSelect = $<HTMLSelectElement>('precisionSelect');
const unitInfo = $<HTMLDivElement>('unitInfo');
/** The drawing whose units were settled, and what its file said (INSUNITS) before any change. */
let unitsDb: AcDbDatabase | null = null;
let declaredInsunits = 0;
let unitReason = '';
/** Shown with the "opened" message, which would otherwise replace it. */
let unitNotice = '';

/** Text heights of the model space (a sample is plenty), the evidence for the real unit. */
function textHeights(db: AcDbDatabase): number[] {
  const heights: number[] = [];
  const table = db.tables.blockTable;
  let seen = 0;
  for (const entity of table.modelSpace.newIterator()) {
    if (++seen > 50000 || heights.length >= 2000) break;
    if (entity instanceof AcDbText || entity instanceof AcDbMText) {
      const h = (entity as { height: number }).height;
      if (Number.isFinite(h) && h > 0) heights.push(h);
    }
  }
  return heights;
}

/** Measurements, dimensions and the properties line follow the drawing unit and precision. */
function applyUnits(db: AcDbDatabase, unit: DrawingUnit) {
  if (db.insunits !== INSUNITS[unit]) db.insunits = INSUNITS[unit];
  // Decimal lengths at the chosen precision: AutoCAD's LUPREC is often 0 in templates ("~2").
  setMeasurementUnitOverride({ lunits: 2, luprec: measurePrecision(unit) });
  const view = AcApDocManager.instance?.curView;
  try { if (view) refreshMeasurementValueLabels(view as never, db); } catch { /* no measurements yet */ }
  unitBtn.textContent = unit;
  unitBtn.disabled = false;
  unitBtn.title = `Desenho em ${UNIT_LABEL[unit]}, ${measurePrecision(unit)} casas decimais. Toque para mudar.`;
  props.refresh();
}

/** Once per drawing: trust the file's unit unless its texts and size contradict it. */
function settleUnits(db: AcDbDatabase) {
  unitsDb = db;
  declaredInsunits = db.insunits ?? 0;
  const box = currentExtents('all');
  const extent = box ? Math.max(box.max.x - box.min.x, box.max.y - box.min.y) : 0;
  const decision = decideDrawingUnit({ insunits: declaredInsunits, textHeights: textHeights(db), extent });
  unitReason = decision.reason;
  applyUnits(db, decision.unit);
  unitNotice = decision.corrected ? `${decision.reason} Medindo em ${UNIT_LABEL[decision.unit]}; para mudar, toque em "${decision.unit}" no topo.` : '';
}

unitBtn.addEventListener('click', () => {
  const db = AcApDocManager.instance?.curDocument?.database;
  if (!db) return;
  const unit = unitOfInsunits(db.insunits) ?? 'mm';
  unitSelect.value = unit;
  precisionSelect.value = String((precisionSelect.dataset.choice ?? 'auto'));
  const declared = unitOfInsunits(declaredInsunits);
  unitInfo.textContent = (unitReason || (declared ? `O arquivo diz ${UNIT_LABEL[declared]}.` : 'O arquivo não diz a unidade.'))
    + ' Ao salvar, o arquivo passa a dizer a unidade escolhida aqui.';
  unitDialog.showModal();
});
$('unitGo').addEventListener('click', () => {
  const db = AcApDocManager.instance?.curDocument?.database;
  if (!db) return;
  const choice = precisionSelect.value;
  precisionSelect.dataset.choice = choice;
  setPrecisionChoice(choice === 'auto' ? null : Number(choice));
  const unit = unitSelect.value as DrawingUnit;
  applyUnits(db, unit);
  unitDialog.close();
  toast(`Medidas em ${UNIT_LABEL[unit]}, ${measurePrecision(unit)} casas decimais.`, 'ok', 3000);
});

/** Main-drawing extents are worked out in the background; a plot waits for them. */
async function extentsReady() {
  currentExtents('extents');
  await extentsCache?.ready;
}

let extentsCache: { db: unknown; all: Box2 | null; main: Box2 | null; ready: Promise<void> } | null = null;
/** Extents for the plot area: the whole drawing, or its main part without far-off stray objects
 * (the viewer's smart extents, which cluster the drawing as "zoom smart" does). */
function currentExtents(area: PlotArea): Box2 | null {
  const db = AcApDocManager.instance?.curDocument?.database;
  if (!db) return null;
  if (!extentsCache || extentsCache.db !== db) {
    const cache: NonNullable<typeof extentsCache> = { db, all: drawingExtents(db), main: null, ready: Promise.resolve() };
    extentsCache = cache;
    cache.ready = computeMainExtents(cache);
  }
  return area === 'all' ? extentsCache.all : (extentsCache.main ?? extentsCache.all);
}

type SmartView = { resolveSmartFitBox?: () => Promise<Box2 | undefined> };
async function computeMainExtents(cache: NonNullable<typeof extentsCache>) {
  try {
    const view = AcApDocManager.instance?.curView as unknown as SmartView | undefined;
    const box = await view?.resolveSmartFitBox?.();
    if (!box || !isUsableBox(box) || extentsCache !== cache) return;
    cache.main = { min: { x: box.min.x, y: box.min.y }, max: { x: box.max.x, y: box.max.y } };
    if (dialog.open) updateStatus();
  } catch (error) { console.warn('smart extents failed', error); }
}

/** Main drawing on screen, as "zoom smart" does (far-off stray objects would leave it tiny). */
function zoomToDrawing() {
  const view = AcApDocManager.instance?.curView as unknown as { zoomToSmartExtents?: () => Promise<void>; zoomToFitDrawing?: () => void } | undefined;
  if (!view) return;
  const fit = () => { try { view.zoomToFitDrawing?.(); } catch (error) { console.warn('zoom extents failed', error); } };
  if (view.zoomToSmartExtents) view.zoomToSmartExtents().catch(fit);
  else fit();
}

async function openFile(file: File) {
  if (!/\.(dwg|dxf)$/i.test(file.name)) { toast('Escolha um arquivo DWG ou DXF.', 'error'); return; }
  await openBuffer(file.name, () => file.arrayBuffer(), `${file.name} aberto.`);
}

/** Opens drawing content under a file name; true when it opened. */
async function openBuffer(name: string, content: () => Promise<ArrayBuffer>, done: string, zoom = true): Promise<boolean> {
  await initialize();
  emptyState.classList.add('hide');
  fileNameLabel.textContent = `Abrindo ${name}…`;
  // No plotting or saving while the next drawing replaces the current one.
  setDrawingActions(false);
  opening = true;
  try {
    const ok = await AcApDocManager.instance.openDocument(name, await content(), openOptions()).finally(() => { opening = false; });
    if (ok) {
      onDocumentShown(); if (zoom) zoomToDrawing();
      toast(unitNotice ? `${done} ${unitNotice}` : done, unitNotice ? 'info' : 'ok', unitNotice ? 12000 : 2500);
      unitNotice = '';
      focusCommandLine();
    }
    else openFailed();
    return ok;
  } catch (error) {
    opening = false;
    console.error(error);
    toast(`Erro ao abrir ${name}.`, 'error');
    openFailed();
    return false;
  }
}

/* ------------------------------ Full screen ------------------------------ */

// Hides the phone's status bar and buttons (in the app) or uses the browser's full screen, for
// more drawing area; a swipe from the edge shows the Android buttons for a moment.
const fullBtn = $<HTMLButtonElement>('fullBtn');
let fullScreen = false;
function showFullScreenState(on: boolean) {
  fullScreen = on;
  fullBtn.classList.toggle('primary', on);
  fullBtn.title = on ? 'Sair da tela cheia' : 'Tela cheia: esconde a barra do celular';
}
async function setFullScreen(on: boolean) {
  if (isNativeApp()) {
    if (on) await SystemBars.hide(); else await SystemBars.show();
  } else if (on) {
    await document.documentElement.requestFullscreen?.({ navigationUI: 'hide' });
  } else if (document.fullscreenElement) {
    await document.exitFullscreen();
  }
  showFullScreenState(on);
}
fullBtn.addEventListener('click', () => {
  setFullScreen(!fullScreen).catch(error => { console.warn('full screen', error); toast('Este aparelho não permitiu a tela cheia.', 'error'); });
});
document.addEventListener('fullscreenchange', () => { if (!isNativeApp()) showFullScreenState(!!document.fullscreenElement); });

/* ------------------------------ New project and draft ------------------------------ */

const newDialog = $<HTMLDialogElement>('newDialog');
const newForm = $<HTMLFormElement>('newForm');
const NEW_KEY = 'o3d_cad_new';
for (const id of ['newBtn', 'emptyNewBtn']) $(id).addEventListener('click', () => {
  const last = readJSON(NEW_KEY);
  for (const key of ['unit', 'scale'] as const) {
    const el = newForm.elements.namedItem(key) as HTMLSelectElement;
    if (typeof last[key] === 'string' && [...el.options].some(o => o.value === last[key])) el.value = last[key] as string;
  }
  newDialog.showModal();
});
$('newGo').addEventListener('click', async () => {
  const value = (key: string) => (newForm.elements.namedItem(key) as HTMLInputElement | HTMLSelectElement).value;
  const unit = value('unit') as NewUnit;
  const scale = Number(value('scale'));
  const base = (value('name').trim() || 'projeto').replace(/[\\/:*?"<>|]+/g, '-').replace(/\.(dwg|dxf)$/i, '');
  const name = `${base}.dxf`;
  writeJSON(NEW_KEY, { unit, scale: String(scale) });
  newDialog.close();
  const ok = await openBuffer(name, () => templateFor(unit), `Projeto ${name} criado em ${unit === 'm' ? 'metros' : unit === 'cm' ? 'centímetros' : 'milímetros'}, escala 1:${scale}.`, false);
  if (!ok) return;
  const db = AcApDocManager.instance.curDocument.database;
  setupForScale(db, unit, scale);
  // The plot dialog starts at the chosen scale for this drawing.
  writeJSON(fileKey(name), { ...readJSON(fileKey(name)), scale: String(scale), units: 'auto', area: 'extents' });
  // Show an area about the size of the sheet at that scale (A3 drawing area).
  const k = unit === 'mm' ? scale : unit === 'cm' ? scale / 10 : scale / 1000;
  try { AcApDocManager.instance.curView.zoomTo(new AcGeBox2d({ x: 0, y: 0 }, { x: 380 * k, y: 230 * k })); } catch { /* keep default view */ }
});

const recoverBtn = $<HTMLButtonElement>('recoverBtn');
void loadDraft().then(draft => {
  if (!draft) return;
  const when = new Date(draft.savedAt).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  recoverBtn.textContent = `Recuperar rascunho de ${draft.name} (${when})`;
  recoverBtn.classList.remove('hide');
  recoverBtn.addEventListener('click', async () => {
    const bytes = typeof draft.dxf === 'string' ? new TextEncoder().encode(draft.dxf) : draft.dxf;
    const ok = await openBuffer(draft.name.replace(/\.dwg$/i, '.dxf'), async () => bytes.slice().buffer as ArrayBuffer, 'Rascunho recuperado. Salve em DXF para guardar uma cópia.');
    if (ok) recoverBtn.classList.add('hide');
  });
});

/** On computers, typing goes straight to the command line (on phones it would pop up the keyboard). */
function focusCommandLine() {
  if (!matchMedia('(pointer: fine)').matches) return;
  setTimeout(() => document.querySelector<HTMLInputElement>('.ml-cli-text')?.focus(), 50);
}

function setDrawingActions(enabled: boolean) {
  plotBtn.disabled = !enabled;
  saveBtn.disabled = !enabled;
}

/** The viewer keeps whatever drawing it still has; with none, back to the start screen. */
function openFailed() {
  const doc = AcApDocManager.instance?.curDocument;
  const name = doc?.fileName || '';
  if (name) { currentFile = name; fileNameLabel.textContent = name; setDrawingActions(true); extentsCache = null; return; }
  currentFile = '';
  fileNameLabel.textContent = 'Visualizador DWG/DXF';
  emptyState.classList.remove('hide');
}

// Android pickers filter by MIME type, and DWG files shared by WhatsApp or Drive usually arrive as
// application/octet-stream, which would show greyed out: list every file there and check the name.
if (/Android/i.test(navigator.userAgent) || isNativeApp()) fileInput.removeAttribute('accept');
for (const id of ['openBtn', 'emptyOpenBtn']) $(id).addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', () => {
  const file = fileInput.files?.[0];
  fileInput.value = '';
  if (file) void openFile(file);
});
// Drag and drop on computers.
window.addEventListener('dragover', event => { event.preventDefault(); });
window.addEventListener('drop', event => {
  event.preventDefault();
  const file = event.dataTransfer?.files?.[0];
  if (file) void openFile(file);
});
// Double click or "Abrir com" on a .dwg/.dxf in Windows (installed app or desktop app).
onLaunchFiles(files => {
  const file = pickLaunchFile(files, ['.dwg', '.dxf']);
  if (file) void openFile(file);
});

function download(bytes: Uint8Array | string, name: string, type: string) {
  const blob = new Blob([bytes as BlobPart], { type });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/* ------------------------------ Save (DWG or DXF) ------------------------------ */

const saveDialog = $<HTMLDialogElement>('saveDialog');
const saveFileForm = $<HTMLFormElement>('saveForm');
const saveFormat = $<HTMLSelectElement>('saveFormat');
const saveStatus = $<HTMLDivElement>('saveStatus');
const saveGo = $<HTMLButtonElement>('saveGo');
const SAVE_KEY = 'o3d_cad_save';
let dwgReady: Promise<boolean> | null = null;

saveBtn.addEventListener('click', async () => {
  const nameField = saveFileForm.elements.namedItem('name') as HTMLInputElement;
  nameField.value = currentFile.replace(/\.(dwg|dxf)$/i, '') || 'projeto';
  dwgReady ??= dwgWriterAvailable();
  const canDwg = await dwgReady;
  for (const option of [...saveFormat.options]) if (option.value.startsWith('dwg')) option.disabled = !canDwg;
  const last = readJSON(SAVE_KEY).format;
  saveFormat.value = !canDwg ? 'dxf' : typeof last === 'string' && [...saveFormat.options].some(o => o.value === last) ? last : 'dwg2013';
  saveStatus.className = 'status info' + (canDwg ? ' hide' : '');
  saveStatus.textContent = canDwg ? '' : 'Esta versão não traz o gravador DWG; salve em DXF (o AutoCAD e o DWG FastView abrem DXF).';
  saveGo.disabled = false;
  saveDialog.showModal();
});

saveGo.addEventListener('click', async () => {
  const db = AcApDocManager.instance?.curDocument?.database;
  if (!db) return;
  const format = saveFormat.value;
  const base = ((saveFileForm.elements.namedItem('name') as HTMLInputElement).value.trim() || 'projeto').replace(/[\\/:*?"<>|]+/g, '-').replace(/\.(dwg|dxf)$/i, '');
  writeJSON(SAVE_KEY, { format });
  saveGo.disabled = true;
  saveStatus.className = 'status info';
  saveStatus.textContent = format === 'dxf' ? 'Gerando DXF…' : 'Convertendo para DWG…';
  try {
    const dxf = db.dxfOut(undefined, 8);
    if (format === 'dxf') {
      download(dxf, `${base}.dxf`, 'application/dxf');
    } else {
      const dwg = await dxfToDwg(dxf, Number(format.slice(3)));
      download(dwg, `${base}.dwg`, 'application/acad');
    }
    saveDialog.close();
    toast(`Salvo como ${base}.${format === 'dxf' ? 'dxf' : 'dwg'}.`, 'ok');
  } catch (error) {
    console.error(error);
    saveStatus.className = 'status warn';
    saveStatus.textContent = `Não foi possível salvar em DWG (${error instanceof Error ? error.message : String(error)}). Salve em DXF: abre no AutoCAD e no DWG FastView.`;
    saveFormat.value = 'dxf';
  } finally {
    saveGo.disabled = false;
  }
});

/* ------------------------------ Plot dialog ------------------------------ */

const PERSONAL_KEY = 'o3d_sheet_personal';
const PERSONAL_FIELDS = ['company', 'responsible', 'registry', 'drawnBy'] as const;
const fileKey = (name: string) => `o3d_cad_plot_${name}`;

function readJSON(key: string): Record<string, unknown> {
  try { const v = JSON.parse(localStorage.getItem(key) ?? '{}'); return v && typeof v === 'object' ? v : {}; } catch { return {}; }
}
function writeJSON(key: string, value: unknown) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage unavailable */ }
}

const scaleSelect = $<HTMLSelectElement>('scaleSelect');
scaleSelect.innerHTML = `<option value="auto" selected>Automática</option><option value="fit">Ajustar à folha (sem escala)</option>`
  + PLOT_SCALES.map(s => `<option value="${s}">1:${s}</option>`).join('');

const field = (name: string) => form.elements.namedItem(name) as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

function readForm(): PlotOptions {
  const tb = emptyTitleBlock();
  for (const key of Object.keys(tb) as (keyof TitleBlockData)[]) {
    const el = field(key);
    if (el) tb[key] = el.value;
  }
  const scale = field('scale').value;
  return {
    format: field('format').value as SheetFormat,
    orientation: field('orientation').value as SheetOrientation,
    scale: scale === 'auto' || scale === 'fit' ? scale : Number(scale),
    units: field('units').value as DrawingUnitChoice,
    area: field('area').value as PlotArea,
    mono: field('mono').value === '1',
    lineweights: (field('lineweights') as HTMLInputElement).checked,
    titleBlock: tb,
  };
}

function fillForm() {
  const saved = readJSON(fileKey(currentFile));
  const personal = readJSON(PERSONAL_KEY);
  const tb = { ...emptyTitleBlock(), ...(saved.titleBlock as object ?? {}) } as TitleBlockData;
  for (const key of PERSONAL_FIELDS) if (!tb[key] && typeof personal[key] === 'string') tb[key] = personal[key] as string;
  for (const key of Object.keys(tb) as (keyof TitleBlockData)[]) { const el = field(key); if (el) el.value = tb[key] ?? ''; }
  for (const key of ['format', 'orientation', 'scale', 'units', 'area', 'mono'] as const) {
    if (typeof saved[key] === 'string' && [...(field(key) as HTMLSelectElement).options].some(o => o.value === saved[key])) field(key).value = saved[key] as string;
  }
  if (typeof saved.lineweights === 'boolean') (field('lineweights') as HTMLInputElement).checked = saved.lineweights;
}

function saveForm(options: PlotOptions) {
  writeJSON(fileKey(currentFile), {
    format: options.format, orientation: options.orientation, scale: String(options.scale), units: options.units,
    area: options.area, mono: options.mono ? '1' : '0', lineweights: options.lineweights, titleBlock: options.titleBlock,
  });
  const personal = readJSON(PERSONAL_KEY);
  for (const key of PERSONAL_FIELDS) if (options.titleBlock[key]) personal[key] = options.titleBlock[key];
  writeJSON(PERSONAL_KEY, personal);
}

function currentViewBox(): Box2 | null {
  const view = AcApDocManager.instance?.curView;
  if (!view || !view.width || !view.height) return null;
  const a = view.screenToWorld({ x: 0, y: 0 }), b = view.screenToWorld({ x: view.width, y: view.height });
  return { min: { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y) }, max: { x: Math.max(a.x, b.x), y: Math.max(a.y, b.y) } };
}

const UNIT_NAMES: Record<number, string> = { 0: 'sem unidade (lido como mm)', 1: 'polegadas', 2: 'pés', 4: 'milímetros', 5: 'centímetros', 6: 'metros' };

function updateStatus() {
  const db = AcApDocManager.instance?.curDocument?.database;
  if (!db) { plotStatus.textContent = 'Abra um desenho primeiro.'; plotStatus.className = 'status warn'; return; }
  const options = readForm();
  const plan = planPlot({ db, options, viewBox: currentViewBox(), extents: currentExtents(options.area) });
  if (!plan) { plotStatus.textContent = 'Não há nada para plotar nesta área.'; plotStatus.className = 'status warn'; return; }
  const units = `Unidade do arquivo: ${UNIT_NAMES[db.insunits ?? 0] ?? `código ${db.insunits}`}.`;
  if (!plan.scale) {
    plotStatus.textContent = `${options.scale === 'fit' ? 'Ajustado à folha, sem escala.' : 'Grande demais até para 1:10000 nesta folha: será ajustado, sem escala.'} ${units}`;
    plotStatus.className = 'status warn';
  } else if (!plan.fits) {
    plotStatus.textContent = `Em 1:${plan.scale}, só a parte central da área escolhida cabe na folha.${plan.suggested ? ` Para caber tudo use 1:${plan.suggested}` : ''} ou uma folha maior. ${units}`;
    plotStatus.className = 'status warn';
  } else {
    plotStatus.textContent = `Escala 1:${plan.scale} em ${options.format}. ${units} Se as medidas estiverem erradas, ajuste "Unidade do desenho".`;
    plotStatus.className = 'status ok';
  }
}

form.addEventListener('change', updateStatus);
plotBtn.addEventListener('click', () => {
  if (!AcApDocManager.instance?.curDocument) return;
  fillForm();
  updateStatus();
  dialog.showModal();
});

$('plotGo').addEventListener('click', async () => {
  const db = AcApDocManager.instance?.curDocument?.database;
  if (!db) return;
  const go = $<HTMLButtonElement>('plotGo');
  const options = readForm();
  go.disabled = true;
  go.textContent = 'Gerando…';
  try {
    if (options.area === 'extents') await extentsReady();
    const result = await plotDrawing({ db, options, viewBox: currentViewBox(), extents: currentExtents(options.area), fileName: currentFile, fontMapping: AcApSettingManager.instance.fontMapping as Record<string, string> });
    saveForm(options);
    download(result.bytes, plotFileName(currentFile, options, result.scale), 'application/pdf');
    dialog.close();
    toast(result.scale ? `PDF gerado na escala 1:${result.scale}.` : 'PDF gerado (ajustado à folha).', 'ok');
  } catch (error) {
    console.error(error);
    plotStatus.textContent = `Não foi possível gerar o PDF: ${error instanceof Error ? error.message : error}`;
    plotStatus.className = 'status warn';
  } finally {
    go.disabled = false;
    go.textContent = 'Gerar PDF';
  }
});

// Android app: downloads become "save + share"; Back closes dialogs.
if (isNativeApp()) void installNativeHooks();
// Start the engine right away so the first file opens faster.
void initialize();
