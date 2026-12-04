// Ajuste estas constantes caso o layout ou os valores da planilha mudem.
const COLUMN_BUCKET = "A";
const COLUMN_TSK = "B";
const COLUMN_TYPE = "D";
const COLUMN_STATUS = "E";
const COLUMN_PRIORITY = "GI";
const COLUMN_CM = "AK";
const TARGET_TYPE = "Planta Interna - Manutenção Corretiva";
const STATUS_VALUES = {
  started: "iniciada",
  cancelled: "cancelada",
  completed: "concluída",
  notStarted: "não iniciado",
  pending: "pendente"
};
// TSKs concluídas mais vezes que este limite ficam fora do report de encerradas.
const MAX_COMPLETIONS_PER_TSK = 2;
// Sites fora (Flag 1) do Genesis, servidos pelo TrocaIP.exe (o Genesis não libera leitura direta).
// A TMG fica dentro da regional TLE no Genesis; o TrocaIP faz essa troca.
const GENESIS_NE_DOWN_URL = "http://127.0.0.1:8765/genesis/ne-fora?regional=TMG";
// Folga para o usuário responder ao pedido de acesso à rede local do navegador.
const GENESIS_TIMEOUT_MS = 15000;
const COMMAND_CENTER_PREFIXES = ["COMMAND_CENTER", "CENTRALIZADO"];
const TECHNICIAN_LOCATION_ORDER = ["BHE", "JFA", "GVS", "URA", "ULA", "VGA", "DVL", "MCL"];

const OPEN_STATUSES = [STATUS_VALUES.started, STATUS_VALUES.notStarted, STATUS_VALUES.pending];
const STATUS_ORDER = [STATUS_VALUES.started, STATUS_VALUES.cancelled, STATUS_VALUES.completed, STATUS_VALUES.notStarted, STATUS_VALUES.pending];
const STATUS_LABELS = {
  [STATUS_VALUES.started]: "Iniciada",
  [STATUS_VALUES.cancelled]: "Cancelada",
  [STATUS_VALUES.completed]: "Concluída",
  [STATUS_VALUES.notStarted]: "Não iniciado",
  [STATUS_VALUES.pending]: "Pendente"
};

// Backlog (calculado em analyzeSelectedSheet):
// · ONLINE (agendadas): tipo acima (coluna D), estado Iniciado ou Não iniciado (coluna E), cada TSK uma vez só;
// · NÃO AGENDADAS: todas as linhas;
// nas duas, sem as abertas pela regra abaixo na coluna DJ ("Regra usuário criador").
const COLUMN_CREATOR_RULE = "DJ";
const BACKLOG_EXCLUDED_CREATOR_RULE = "DSOC MONITORACAO PREDITIVA";
// Página B2B (b2b.html): chamados da fila com o Grupo criador (coluna DJ) igual a um destes
// (sem diferenciar acento e caixa). Outros grupos ISOC (Monitoração, Suporte...) não são B2B.
const B2B_CREATOR_GROUPS = ["ISOC SERVICOS FIXO PREMIUM CLASS"];
function isB2BCreator(value) {
  return B2B_CREATOR_GROUPS.some((group) => normalizeText(value) === normalizeText(group));
}
const BACKLOG_SCHEDULED_STATUSES = ["Iniciado", "Iniciada", "Não iniciado"];
// Entrantes: mesmas regras do backlog, mas com as agendadas em qualquer estado (coluna E),
// e só as TSKs com a Criação do NTT (coluna AS, "dd/mm/aaaa hh:mm:ss") na data de hoje.
const COLUMN_NTT_CREATED = "AS";
// Tipo da falha (quadro "Falhas" do Report de fila).
const COLUMN_FAILURE_TYPE = "EB";
// Coluna Data: a ONLINE (agendadas) tem data nas atividades; a NÃO AGENDADAS vem com "-".
// É por ela que a planilha anexada no campo errado é recusada.
const COLUMN_DATE = "T";
// storageKey: onde a planilha fica guardada na sessão (shared-file.js) para voltar após o F5.
// A ONLINE usa a chave compartilhada com a Análise de técnicos; a NÃO AGENDADAS, uma só do Backlog.
const SOURCES = {
  online: { label: "Online", storageKey: SHARED_FILE_KEY, scheduled: true, sharedNote: "mesma planilha da Análise diária de técnicos" },
  unscheduled: { label: "Não agendadas", storageKey: "reportFilaTec.naoAgendadas", scheduled: false, sharedNote: "planilha já importada antes" }
};

const feedback = document.getElementById("feedback");
const results = document.getElementById("results");
const clearButton = document.getElementById("clear-button");
// O mesmo script atende backlog.html e fila.html (Report de fila: só o quadro de aging, com
// Falhas e a lista de TSKs). Cada página tem só os seus quadros; os listeners usam ?. para isso.
// b2b.html é o mesmo Report de fila, só com os chamados B2B (Grupo criador da coluna DJ).
const IS_B2B_PAGE = document.body?.dataset.page === "b2b";
const IS_FILA_PAGE = document.body?.dataset.page === "fila" || IS_B2B_PAGE;
const HAS_AGING = Boolean(document.getElementById("aging-section"));
// Estado de cada campo de upload (ONLINE e NÃO AGENDADAS).
const slots = Object.fromEntries(Object.keys(SOURCES).map((key) => [key, {
  key,
  input: document.getElementById(`file-input-${key}`),
  zone: document.getElementById(`drop-zone-${key}`),
  meta: document.getElementById(`file-meta-${key}`),
  pickerWrap: document.getElementById(`sheet-picker-wrap-${key}`),
  picker: document.getElementById(`sheet-picker-${key}`),
  workbook: null,
  fileName: "",
  // Arquivo recém-anexado: só vai para a sessão depois de conferir que é a planilha certa.
  pendingFile: null,
  error: ""
}]));
let currentAnalysis = null;
// Dados do gráfico "por grupo" exibido, usados pelo "Copiar gráfico".
let groupChartData = null;
let technicianQueueOnly = false;
let technicianSortOrder = "count";
let bucketViewStatus = STATUS_VALUES.completed;
let cmGroup = "technician";
// Aging das TSKs em backlog por ANF (código do CM na coluna AK; sem CM, tenta o bucket).
const BACKLOG_ANFS = [
  { label: "31", codes: ["BHE"] },
  { label: "32", codes: ["JFA"] },
  { label: "33", codes: ["GVS"] },
  { label: "34", codes: ["URA", "ULA"] },
  { label: "35", codes: ["VGA", "VGS"] },
  { label: "37", codes: ["DVL"] },
  { label: "38", codes: ["MCL"] }
];
const BACKLOG_ANF_ORDER = [...BACKLOG_ANFS.map(({ label }) => label), "Outros"];
function classifyAnf(...values) {
  for (const value of values) {
    const text = String(value ?? "").toLocaleUpperCase("pt-BR");
    if (!text.trim()) continue;
    const anf = BACKLOG_ANFS.find(({ codes }) => codes.some((code) => new RegExp(`(?:^|[^A-Z])${code}(?=$|[^A-Z])`).test(text)));
    if (anf) return anf.label;
  }
  return "Outros";
}
// Grupo escolhido nos botões do quadro de aging.
let currentAgingGroup = "all";
// ANFs escolhidas para a lista de TSKs paradas há mais de 1 dia (vazio = todas): pelo
// filtro "ANF" ou clicando nas linhas do quadro (Ctrl/Cmd + clique junta mais de uma).
let currentAgingAnfs = new Set();
// Ctrl + clique no Mac abre o menu de contexto em vez do clique: ali o contextmenu faz a
// seleção, e o clique que vier logo depois é ignorado.
let agingContextToggleAt = 0;
// Botão "Só mais de 1 dia": a lista mostra só as TSKs paradas há mais de 1 dia.
let agingStaleOnly = false;
// Botões de prioridade do quadro de aging (vazio = todas; vários podem ficar ligados).
let currentAgingPriorities = new Set();
// Ordenação da lista do aging: "days" (mais antiga primeiro), "cm" (CM A–Z) ou "failure" (por tipo de falha).
let currentAgingSort = "days";
// Botão "Sem 2G" do aging: tira as TSKs de 2G. Vale a coluna "Tipo de NE" da planilha; nas TSKs
// sem tipo, usa a base do Genesis (extração do Painel Online). Tecnologia = 1º caractere da coluna
// "tecnologia" + "G". Um site conta como 2G quando tem qualquer caso 2G no Genesis;
// a regra de qual TSK sai está em isGenesis2G.
const GENESIS_BASE_KEY = "reportFilaTec.genesis";
let agingHide2G = false;
let genesisBase = null; // { fileName, sites2G: Set, siteCount }

function genesisSiteKey(value) {
  return String(value ?? "").trim().toUpperCase().replace(/\s+/g, "");
}

async function readGenesisBase(file) {
  const workbook = /\.csv$/i.test(file.name)
    ? XLSX.read(new TextDecoder("utf-8").decode(await file.arrayBuffer()), { type: "string", raw: true })
    : XLSX.read(await file.arrayBuffer(), { type: "array", cellDates: false });
  for (const sheetName of workbook.SheetNames) {
    const rows = XLSX.utils.sheet_to_json(workbook.Sheets[sheetName], { header: 1, defval: "", raw: true, blankrows: false });
    const headerIndex = rows.slice(0, 30).findIndex((row) => row.some((cell) => normalizeText(cell) === "horario"));
    if (headerIndex < 0) continue;
    const header = rows[headerIndex].map(normalizeText);
    const siteIndex = header.indexOf("site");
    const techIndex = header.indexOf("tecnologia");
    if (siteIndex < 0 || techIndex < 0) continue;
    const techsBySite = new Map();
    for (const row of rows.slice(headerIndex + 1)) {
      const site = genesisSiteKey(row[siteIndex]);
      const first = String(row[techIndex] ?? "").trim().charAt(0).toUpperCase();
      if (!site || !first) continue;
      if (!techsBySite.has(site)) techsBySite.set(site, new Set());
      techsBySite.get(site).add(`${first}G`);
    }
    const sites2G = new Set([...techsBySite].filter(([, techs]) => techs.has("2G")).map(([site]) => site));
    return { fileName: file.name, sites2G, siteCount: techsBySite.size };
  }
  throw new Error('Não achei as colunas "horario", "site" e "tecnologia". Anexe a extração do Painel Online do Genesis.');
}

// Coluna "Tipo de NE" da planilha de atividades: tipos que contam como 2G.
// (BTS = 2G; BSC = controladora 2G; M-MGW = central de voz 2G.)
const NE_TYPES_2G = new Set(["BTS", "BSC", "M-MGW"]);

// Só a TSK do 2G sai; as de 3G/4G/5G do mesmo END_ID continuam.
// 1. Com "Tipo de NE" preenchido, vale ele;
// 2. sem ele, NE ID com prefixo de tecnologia vale pelo prefixo: "4G-STFS01" fica, "2G-…" sai;
// 3. NE ID sem prefixo ("STFS01") sai quando o site tem caso 2G no Genesis.
function isGenesis2G(ticket) {
  if (ticket.neType) return NE_TYPES_2G.has(ticket.neType.toUpperCase());
  if (!genesisBase) return false;
  const key = genesisSiteKey(ticket.site);
  const prefix = key.match(/^([2-5])G[-_]/);
  if (prefix) return prefix[1] === "2";
  return genesisBase.sites2G.has(key);
}
const AGING_NO_FAILURE = "Sem tipo";
const agingFailureOf = (ticket) => ticket.failureType || AGING_NO_FAILURE;
// Nomes do report para os tipos da coluna "Tipo da Falha" (chave normalizada → nome exibido).
const FAILURE_TYPE_RENAMES = { "sistema irradiante": "VSWR" };
const failureTypeName = (value) => {
  const text = String(value ?? "").trim();
  return FAILURE_TYPE_RENAMES[normalizeText(text)] || text;
};
// Botão "Falhas" do aging: mostra na tela a contagem por tipo de falha (a aba Falhas do Exportar aging).
let agingShowFailures = false;
// Contagem por tipo de falha, da maior para a menor ("Sem tipo" no fim): [[tipo, quantidade], ...].
function agingFailureRows(tickets) {
  const counts = new Map();
  for (const ticket of tickets) counts.set(agingFailureOf(ticket), (counts.get(agingFailureOf(ticket)) || 0) + 1);
  return [...counts].sort(([leftName, left], [rightName, right]) =>
    (leftName === AGING_NO_FAILURE) - (rightName === AGING_NO_FAILURE) || right - left || leftName.localeCompare(rightName, "pt-BR"));
}

// Aplica a ordenação escolhida à lista do aging (a entrada já vem da mais antiga para a mais recente).
function sortAgingList(tickets, mode = currentAgingSort) {
  if (mode === "failure") {
    // Por tipo de falha: tipos com mais TSKs primeiro; dentro do tipo, a mais antiga primeiro.
    const counts = new Map();
    for (const ticket of tickets) counts.set(agingFailureOf(ticket), (counts.get(agingFailureOf(ticket)) || 0) + 1);
    const rank = (ticket) => (ticket.failureType ? counts.get(ticket.failureType) : -1);
    return [...tickets].sort((left, right) => rank(right) - rank(left)
      || agingFailureOf(left).localeCompare(agingFailureOf(right), "pt-BR", { sensitivity: "base" })
      || (right.days ?? -1) - (left.days ?? -1));
  }
  if (mode !== "cm") return tickets;
  return [...tickets].sort((left, right) => {
    const leftCm = String(left.cm || "").trim();
    const rightCm = String(right.cm || "").trim();
    if (!leftCm !== !rightCm) return leftCm ? -1 : 1;
    return leftCm.localeCompare(rightCm, "pt-BR", { sensitivity: "base" }) || (right.days ?? -1) - (left.days ?? -1);
  });
}

// Comparações de tipo e status ignoram acentos, caixa e espaços excedentes.
function normalizeText(value) {
  return String(value ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .replace(/\s+/g, " ")
    .toLocaleLowerCase("pt-BR");
}

function columnIndex(columnLetters) {
  return columnLetters.toUpperCase().split("").reduce((index, letter) => index * 26 + letter.charCodeAt(0) - 64, 0) - 1;
}

function showFeedback(message, kind = "error") {
  const styles = kind === "error"
    ? "border-[color:var(--error-line)] bg-[color:var(--error-bg)] text-[color:var(--error-ink)]"
    : "border-[color:var(--ok-line)] bg-[color:var(--ok-bg)] text-[color:var(--ok-ink)]";
  feedback.className = `mt-4 rounded-sm border px-4 py-3 text-sm ${styles}`;
  feedback.textContent = message;
  feedback.classList.remove("hidden");
}

function hideFeedback() {
  feedback.textContent = "";
  feedback.className = "mt-4 hidden rounded-sm border px-4 py-3 text-sm";
}

function isSupportedFile(file) {
  return /\.(xlsx|xls|csv)$/i.test(file.name);
}

// Esvazia um campo de upload; a planilha guardada na sessão só sai quando clearStored é true.
function clearSlot(slot, clearStored = false) {
  slot.workbook = null;
  slot.fileName = "";
  slot.pendingFile = null;
  slot.error = "";
  slot.input.value = "";
  slot.meta.classList.add("hidden");
  slot.pickerWrap.classList.add("hidden");
  delete slot.zone.dataset.loaded;
  if (clearStored) clearSharedFile(SOURCES[slot.key].storageKey);
}

// true: a maioria das atividades tem data (ONLINE); false: sem data (NÃO AGENDADAS); null: aba vazia.
function isScheduledSheet(rows) {
  const dateIndex = columnIndex(COLUMN_DATE);
  const dataRows = rows.slice(1).filter((row) => row.some((cell) => String(cell ?? "").trim()));
  if (!dataRows.length) return null;
  const dated = dataRows.filter((row) => /\d/.test(String(row[dateIndex] ?? ""))).length;
  return dated > dataRows.length / 2;
}

// fromShared: planilha guardada na sessão (importada antes nesta ou na Análise de técnicos).
async function loadFile(slot, file, fromShared = false) {
  clearSlot(slot);
  if (!file) return analyzeSelectedSheet();
  slot.fileName = file.name;
  const label = SOURCES[slot.key].label;
  if (!isSupportedFile(file)) {
    slot.error = `${label}: arquivo inválido. Selecione uma planilha .xlsx, .xls ou .csv.`;
  } else if (file.size === 0) {
    slot.error = `${label}: o arquivo está vazio. Selecione uma planilha com dados.`;
  } else if (!window.XLSX) {
    slot.error = "Não foi possível carregar o leitor de planilhas. Verifique sua conexão e recarregue a página.";
  } else {
    try {
      slot.workbook = XLSX.read(await file.arrayBuffer(), { type: "array", cellDates: false });
      if (!slot.workbook.SheetNames.length) throw new Error("O arquivo não contém abas para leitura.");
    } catch (error) {
      slot.workbook = null;
      slot.error = `${label}: não foi possível ler o arquivo. Confirme se ele é uma planilha válida. ${error.message || ""}`.trim();
    }
  }
  if (!slot.workbook) return analyzeSelectedSheet();

  slot.pendingFile = fromShared ? null : file;
  slot.meta.textContent = `Arquivo: ${file.name}${fromShared ? ` · ${SOURCES[slot.key].sharedNote}` : ""}`;
  slot.meta.classList.remove("hidden");
  slot.zone.dataset.loaded = "true";
  if (slot.workbook.SheetNames.length > 1) {
    slot.picker.replaceChildren(...slot.workbook.SheetNames.map((name) => {
      const option = document.createElement("option");
      option.value = name;
      option.textContent = name;
      return option;
    }));
    // Extração do TOA: abre na aba "Page 1" quando ela existe.
    slot.picker.value = slot.workbook.SheetNames.find((name) => normalizeText(name) === "page 1") || slot.workbook.SheetNames[0];
    slot.pickerWrap.classList.remove("hidden");
  }
  analyzeSelectedSheet();
}

// Espaços, hífens e "_" são equivalentes: "COMMAND CENTER - FMM" = "COMMAND_CENTER_FMM".
function classifyBucket(bucket) {
  const unify = (value) => value.trim().toLocaleUpperCase("pt-BR").replace(/[\s_-]+/g, "_");
  const normalizedBucket = unify(bucket);
  const isCommandCenter = COMMAND_CENTER_PREFIXES.some((prefix) => normalizedBucket.startsWith(unify(prefix)))
    || normalizedBucket.includes("OPERADOR_CSM");

  return isCommandCenter
    ? "Command Center"
    : "Fila de técnicos";
}

function classifyTechnicianLocation(cm) {
  const normalizedCm = String(cm).toLocaleUpperCase("pt-BR");
  return TECHNICIAN_LOCATION_ORDER.find((location) => new RegExp(`(?:^|[^A-Z])${location}(?=$|[^A-Z])`).test(normalizedCm)) || "Outros";
}

function isDeactivatedTechnicianCm(cm) {
  return /(?:^|[^A-Z])VGS\d*(?=$|[^A-Z])/i.test(String(cm));
}

function groupTechnicianCms(technicianCms) {
  const groupedCms = new Map([...TECHNICIAN_LOCATION_ORDER, "Outros"].map((location) => [location, []]));
  for (const item of technicianCms) {
    groupedCms.get(classifyTechnicianLocation(item.cm)).push(item);
  }

  return [...groupedCms.entries()]
    .filter(([, cms]) => cms.length)
    .map(([location, cms]) => {
      cms.sort((left, right) => right.count - left.count || left.cm.localeCompare(right.cm, "pt-BR"));
      return {
        location,
        cms,
        total: cms.reduce((total, item) => total + item.count, 0)
      };
    });
}

function getTechnicianName(bucket) {
  // Aceita espaço em volta do hífen, como em "TLP- T3751680-…" ou "TLP-T3758368 - …".
  const match = String(bucket).trim().match(/^TLP\s*-\s*T?\d+\s*-(.+)$/i);
  return match ? match[1].trim() : String(bucket).trim();
}

function getTechnicianLocation(bucket, analysis, technicianCmsByBucket = analysis.technicianCmsByBucket) {
  const cms = technicianCmsByBucket.get(bucket) || [];
  const locations = cms.map(({ cm }) => classifyTechnicianLocation(cm));
  return TECHNICIAN_LOCATION_ORDER.find((location) => locations.includes(location)) || "Outros";
}

function getTechnicianSortCm(bucket, analysis, location, technicianCmsByBucket = analysis.technicianCmsByBucket) {
  return (technicianCmsByBucket.get(bucket) || [])
    .filter(({ cm }) => classifyTechnicianLocation(cm) === location)
    .sort((left, right) => right.count - left.count || left.cm.localeCompare(right.cm, "pt-BR", { sensitivity: "base" }))[0] || { cm: "", count: 0 };
}

// Encerradas e pendentes por região do CM em três visões: todas, fila técnica e centralizado.
function countByCmRegion(regionCounts, bucket, cm, field) {
  const cmLabel = String(cm ?? "").trim() || "(Sem CM)";
  if (isDeactivatedTechnicianCm(cmLabel)) return;
  const group = classifyBucket(bucket) === "Command Center" ? "commandCenter" : "technician";
  const region = classifyTechnicianLocation(cmLabel);
  for (const key of ["all", group]) {
    if (!regionCounts[key].has(region)) regionCounts[key].set(region, { completed: 0, pending: 0 });
    regionCounts[key].get(region)[field] += 1;
  }
}

// Soma as linhas das planilhas anexadas (ONLINE e NÃO AGENDADAS); com uma só, analisa apenas ela.
function analyzeSelectedSheet() {
  hideFeedback();
  const bucketIndex = columnIndex(COLUMN_BUCKET);
  const tskIndex = columnIndex(COLUMN_TSK);
  const typeIndex = columnIndex(COLUMN_TYPE);
  const statusIndex = columnIndex(COLUMN_STATUS);
  const priorityIndex = columnIndex(COLUMN_PRIORITY);
  const cmIndex = columnIndex(COLUMN_CM);
  const targetType = normalizeText(TARGET_TYPE);
  const creatorRuleIndex = columnIndex(COLUMN_CREATOR_RULE);
  const excludedCreatorRule = normalizeText(BACKLOG_EXCLUDED_CREATOR_RULE);
  const backlogStatuses = BACKLOG_SCHEDULED_STATUSES.map(normalizeText);
  const nttCreatedIndex = columnIndex(COLUMN_NTT_CREATED);
  const now = new Date();
  const today = [now.getDate(), now.getMonth() + 1, now.getFullYear()];
  // Aceita "17/11/2026 08:00:00" e "17/11/26"; compara só dia, mês e ano.
  const isCreatedToday = (value) => {
    const match = String(value ?? "").trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})\b/);
    if (!match) return false;
    const year = Number(match[3]) < 100 ? 2000 + Number(match[3]) : Number(match[3]);
    return Number(match[1]) === today[0] && Number(match[2]) === today[1] && year === today[2];
  };
  let backlogCount = 0;
  let entrantsCount = 0;
  // Mesmos números separados por planilha, para o quadro "Backlog e entrantes".
  const backlogBySource = { online: 0, unscheduled: 0 };
  const entrantsBySource = { online: 0, unscheduled: 0 };
  // Cada chamado do backlog, para o quadro de aging por ANF.
  const backlogTickets = [];
  // Linhas da ONLINE: o quadro "Contagem por status" mostra só as agendadas.
  const scheduledRows = new Set();
  const errors = [];
  const warnings = [];
  const sheetLabels = [];
  const fileNames = [];
  let allRows = [];
  let matchingRows = [];

  for (const slot of Object.values(slots)) {
    if (slot.error) errors.push(slot.error);
    if (!slot.workbook) continue;
    const { label, scheduled, storageKey } = SOURCES[slot.key];
    const sheetName = slot.workbook.SheetNames.includes(slot.picker.value) ? slot.picker.value : slot.workbook.SheetNames[0];
    const rows = XLSX.utils.sheet_to_json(slot.workbook.Sheets[sheetName], { header: 1, defval: "", raw: false, blankrows: false });
    // NE ID pelo cabeçalho (coluna "NE ID"; vazia, vale o END_ID, comum em preventivas e conjuntas).
    const headerIndex = (name) => (rows[0] || []).findIndex((cell) => normalizeText(cell) === normalizeText(name));
    const neIdIndex = headerIndex("NE ID");
    const endIdIndex = headerIndex("END_ID");
    // Tipo de falha: coluna EB da extração (quadro Falhas, lista e exportações).
    const failureTypeIndex = columnIndex(COLUMN_FAILURE_TYPE);
    const neTypeIndex = headerIndex("Tipo de NE");
    if (isScheduledSheet(rows) === !scheduled) {
      const other = Object.values(SOURCES).find((source) => source.scheduled !== scheduled);
      const fileName = slot.fileName;
      // A chave da ONLINE também é da Análise de técnicos: a planilha guardada lá não é apagada.
      clearSlot(slot, storageKey !== SHARED_FILE_KEY);
      errors.push(`${label}: o arquivo "${fileName}" parece ser a planilha ${other.label.toUpperCase()} `
        + `(coluna Data ${scheduled ? "sem data" : "com data"}). Anexe-o no campo ${other.label.toUpperCase()}.`);
      continue;
    }
    if (slot.pendingFile) saveSharedFile(slot.pendingFile, storageKey);
    slot.pendingFile = null;
    fileNames.push(slot.fileName);
    sheetLabels.push(`${label}: aba ${sheetName}`);
    allRows = allRows.concat(rows);
    const slotTypeRows = rows.slice(1).filter((row) => row.some((value) => String(value ?? "").trim() !== "") && normalizeText(row[typeIndex]) === targetType);
    if (rows.length < 2) {
      warnings.push(`${label}: a aba "${sheetName}" está vazia ou contém apenas o cabeçalho.`);
    } else if (!slotTypeRows.length) {
      warnings.push(`${label}: nenhuma linha do tipo "${TARGET_TYPE}" foi encontrada na aba "${sheetName}".`);
    }
    matchingRows = matchingRows.concat(slotTypeRows);
    if (scheduled) slotTypeRows.forEach((row) => scheduledRows.add(row));
    // Agendadas: tipo da coluna D; não agendadas: todas as linhas. Nas duas, sem a regra DSOC da coluna DJ.
    const sourceRows = (scheduled ? slotTypeRows : rows.slice(1).filter((row) => row.some((value) => String(value ?? "").trim() !== "")))
      .filter((row) => normalizeText(row[creatorRuleIndex]) !== excludedCreatorRule);
    // Agendadas: a TSK (coluna B) repetida em mais de uma linha conta uma vez só; linha sem TSK conta sozinha.
    const countTickets = (sourceRowsToCount) => scheduled
      ? new Set(sourceRowsToCount.map((row) => String(row[tskIndex] ?? "").trim() || row)).size
      : sourceRowsToCount.length;
    const backlogSourceRows = scheduled
      ? sourceRows.filter((row) => backlogStatuses.includes(normalizeText(row[statusIndex])))
      : sourceRows;
    backlogBySource[slot.key] = countTickets(backlogSourceRows);
    // Agendadas: cada TSK entra uma vez só, na primeira linha em que aparece.
    const seenBacklogTsks = new Set();
    for (const row of backlogSourceRows) {
      const tsk = String(row[tskIndex] ?? "").trim();
      if (scheduled && tsk) {
        if (seenBacklogTsks.has(tsk)) continue;
        seenBacklogTsks.add(tsk);
      }
      const bucket = String(row[bucketIndex] ?? "").trim();
      const cm = String(row[cmIndex] ?? "").trim();
      backlogTickets.push({
        tsk,
        source: label,
        anf: classifyAnf(cm, bucket),
        group: classifyBucket(bucket) === "Fila de técnicos" ? "technician" : "commandCenter",
        bucket,
        cm,
        status: String(row[statusIndex] ?? "").trim(),
        priority: String(row[priorityIndex] ?? "").trim(),
        createdAt: String(row[nttCreatedIndex] ?? "").trim(),
        site: String(row[neIdIndex] ?? "").trim() || String(row[endIdIndex] ?? "").trim(),
        neType: neTypeIndex >= 0 ? String(row[neTypeIndex] ?? "").trim() : "",
        failureType: failureTypeIndex >= 0 ? failureTypeName(row[failureTypeIndex]) : "",
        creatorGroup: String(row[creatorRuleIndex] ?? "").trim()
      });
    }
    entrantsBySource[slot.key] = countTickets(sourceRows.filter((row) => isCreatedToday(row[nttCreatedIndex])));
    backlogCount += backlogBySource[slot.key];
    entrantsCount += entrantsBySource[slot.key];
  }

  const hasFiles = Object.values(slots).some((slot) => slot.workbook || slot.error);
  clearButton.classList.toggle("hidden", !hasFiles);
  clearButton.classList.toggle("inline-flex", hasFiles);
  if (!matchingRows.length) {
    currentAnalysis = null;
    results.classList.add("hidden");
    if (errors.length || warnings.length) showFeedback([...errors, ...warnings].join(" "));
    return;
  }

  const completedStatus = normalizeText(STATUS_VALUES.completed);
  const completionsByTsk = new Map();
  for (const row of matchingRows) {
    const tsk = String(row[tskIndex] ?? "").trim();
    if (tsk && normalizeText(row[statusIndex]) === completedStatus) {
      completionsByTsk.set(tsk, (completionsByTsk.get(tsk) || 0) + 1);
    }
  }
  const repeatedCompletedTsks = new Map([...completionsByTsk.entries()].filter(([, count]) => count > MAX_COMPLETIONS_PER_TSK));
  let excludedCompletedCount = 0;

  const reportType = detectReportType(allRows, fileNames.join(" "));
  const statusCounts = Object.fromEntries(STATUS_ORDER.map((status) => [status, 0]));
  const scheduledStatusCounts = Object.fromEntries(STATUS_ORDER.map((status) => [status, 0]));
  // A extração do TOA traz "Iniciado"; no quadro de status ele conta como Iniciada.
  const startedAliases = [STATUS_VALUES.started, "Iniciado"].map(normalizeText);
  const priorityCounts = Object.fromEntries(["P1", "P2", "P3", "P4", "P5"].map((priority) => [priority, 0]));
  const pendingPriorityCounts = Object.fromEntries(["P1", "P2", "P3", "P4", "P5"].map((priority) => [priority, 0]));
  const unknownStatuses = new Map();
  const buckets = new Map();
  const technicianCmCounts = new Map();
  const technicianCmsByBucket = new Map();
  const pendingTechnicianCmCounts = new Map();
  const pendingTechnicianCmsByBucket = new Map();
  let cancelledCount = 0;
  let completedCount = 0;
  const pendingBuckets = new Map();
  let openCount = 0;
  const cmRegionCounts = { all: new Map(), technician: new Map(), commandCenter: new Map() };

  for (const row of matchingRows) {
    const normalizedStatus = normalizeText(row[statusIndex]);
    if (normalizedStatus === completedStatus && repeatedCompletedTsks.has(String(row[tskIndex] ?? "").trim())) {
      excludedCompletedCount += 1;
      continue;
    }
    const matchingStatus = STATUS_ORDER.find((status) => normalizeText(status) === normalizedStatus);
    if (scheduledRows.has(row)) {
      const scheduledStatus = startedAliases.includes(normalizedStatus) ? STATUS_VALUES.started : matchingStatus;
      if (scheduledStatus) scheduledStatusCounts[scheduledStatus] += 1;
    }
    if (matchingStatus) {
      statusCounts[matchingStatus] += 1;
    } else {
      const label = String(row[statusIndex] ?? "").trim() || "(vazio)";
      const existing = unknownStatuses.get(label) || 0;
      unknownStatuses.set(label, existing + 1);
    }
    const cmField = {
      [normalizeText(STATUS_VALUES.completed)]: "completed",
      [normalizeText(STATUS_VALUES.pending)]: "pending"
    }[normalizedStatus];
    if (cmField) {
      countByCmRegion(cmRegionCounts, String(row[bucketIndex] ?? "").trim() || "(Sem bucket)", row[cmIndex], cmField);
    }

    if (normalizedStatus === normalizeText(STATUS_VALUES.completed)) {
      completedCount += 1;
      const priority = normalizeText(row[priorityIndex]);
      if (["p1", "p2", "p3", "p4", "p5"].includes(priority)) {
        priorityCounts[priority.toUpperCase()] += 1;
      }
      const bucket = String(row[bucketIndex] ?? "").trim() || "(Sem bucket)";
      buckets.set(bucket, (buckets.get(bucket) || 0) + 1);
      if (classifyBucket(bucket) === "Fila de técnicos") {
        const cm = String(row[cmIndex] ?? "").trim() || "(Sem CM)";
        if (!isDeactivatedTechnicianCm(cm)) {
          technicianCmCounts.set(cm, (technicianCmCounts.get(cm) || 0) + 1);
          if (!technicianCmsByBucket.has(bucket)) technicianCmsByBucket.set(bucket, new Map());
          const bucketCms = technicianCmsByBucket.get(bucket);
          bucketCms.set(cm, (bucketCms.get(cm) || 0) + 1);
        }
      }
    } else if (normalizedStatus === normalizeText(STATUS_VALUES.cancelled)) {
      cancelledCount += 1;
    } else if (OPEN_STATUSES.some((status) => normalizedStatus === normalizeText(status))) {
      openCount += 1;
    }
    if (normalizedStatus === normalizeText(STATUS_VALUES.pending)) {
      const priority = normalizeText(row[priorityIndex]);
      if (["p1", "p2", "p3", "p4", "p5"].includes(priority)) {
        pendingPriorityCounts[priority.toUpperCase()] += 1;
      }
      const bucket = String(row[bucketIndex] ?? "").trim() || "(Sem bucket)";
      pendingBuckets.set(bucket, (pendingBuckets.get(bucket) || 0) + 1);
      if (classifyBucket(bucket) === "Fila de técnicos") {
        const cm = String(row[cmIndex] ?? "").trim() || "(Sem CM)";
        if (!isDeactivatedTechnicianCm(cm)) {
          pendingTechnicianCmCounts.set(cm, (pendingTechnicianCmCounts.get(cm) || 0) + 1);
          if (!pendingTechnicianCmsByBucket.has(bucket)) pendingTechnicianCmsByBucket.set(bucket, new Map());
          const bucketCms = pendingTechnicianCmsByBucket.get(bucket);
          bucketCms.set(cm, (bucketCms.get(cm) || 0) + 1);
        }
      }
    }
  }

  const sortedBuckets = [...buckets.entries()]
    .map(([bucket, count]) => ({ bucket, count, group: classifyBucket(bucket) }))
    .sort((left, right) => right.count - left.count || left.bucket.localeCompare(right.bucket, "pt-BR"));
  const sortedTechnicianCms = [...technicianCmCounts.entries()]
    .map(([cm, count]) => ({ cm, count }))
    .sort((left, right) => right.count - left.count || left.cm.localeCompare(right.cm, "pt-BR"));
  const technicianCmsByBucketEntries = [...technicianCmsByBucket.entries()].map(([bucket, cms]) => [
    bucket,
    [...cms.entries()]
      .map(([cm, count]) => ({ cm, count }))
      .sort((left, right) => right.count - left.count || left.cm.localeCompare(right.cm, "pt-BR"))
  ]);
  const commandCenterTotal = sortedBuckets.filter((item) => item.group === "Command Center").reduce((total, item) => total + item.count, 0);
  const technicianQueueTotal = sortedBuckets.filter((item) => item.group === "Fila de técnicos").reduce((total, item) => total + item.count, 0);
  const sortedPendingBuckets = [...pendingBuckets.entries()]
    .map(([bucket, count]) => ({ bucket, count, group: classifyBucket(bucket) }))
    .sort((left, right) => right.count - left.count || left.bucket.localeCompare(right.bucket, "pt-BR"));
  const pendingCommandCenterTotal = sortedPendingBuckets
    .filter((item) => item.group === "Command Center")
    .reduce((total, item) => total + item.count, 0);
  const pendingTechnicianQueueTotal = sortedPendingBuckets
    .filter((item) => item.group === "Fila de técnicos")
    .reduce((total, item) => total + item.count, 0);
  const sortedPendingTechnicianCms = [...pendingTechnicianCmCounts.entries()]
    .map(([cm, count]) => ({ cm, count }))
    .sort((left, right) => right.count - left.count || left.cm.localeCompare(right.cm, "pt-BR"));
  const pendingTechnicianCmsByBucketEntries = [...pendingTechnicianCmsByBucket.entries()].map(([bucket, cms]) => [
    bucket,
    [...cms.entries()]
      .map(([cm, count]) => ({ cm, count }))
      .sort((left, right) => right.count - left.count || left.cm.localeCompare(right.cm, "pt-BR"))
  ]);

  currentAnalysis = {
    sheetName: sheetLabels.join(" · "),
    reportType,
    total: matchingRows.length - excludedCompletedCount,
    completedCount,
    cancelledCount,
    openCount,
    statusCounts,
    scheduledStatusCounts,
    pendingCount: statusCounts[STATUS_VALUES.pending],
    // Backlog e Entrantes: ONLINE + NÃO AGENDADAS, com as regras descritas em COLUMN_CREATOR_RULE.
    backlogCount,
    entrantsCount,
    backlogBySource,
    entrantsBySource,
    backlogTickets,
    priorityCounts,
    pendingPriorityCounts,
    unknownStatuses,
    sortedBuckets,
    sortedPendingBuckets,
    sortedTechnicianCms,
    sortedPendingTechnicianCms,
    technicianCmsByBucket: new Map(technicianCmsByBucketEntries),
    pendingTechnicianCmsByBucket: new Map(pendingTechnicianCmsByBucketEntries),
    commandCenterTotal,
    technicianQueueTotal,
    pendingCommandCenterTotal,
    pendingTechnicianQueueTotal,
    cmRegionCounts
  };
  renderAnalysis(currentAnalysis);
  if (!reportType) {
    warnings.push("Não foi possível identificar FMT, TMG, TNE ou TRJ no nome dos arquivos ou nas abas. A máscara será copiada sem um tipo de relatório.");
  }
  if (repeatedCompletedTsks.size) {
    const details = [...repeatedCompletedTsks.entries()].map(([tsk, count]) => `${tsk} (${count}x)`).join(", ");
    warnings.push(`${repeatedCompletedTsks.size} TSK(s) concluída(s) mais de ${MAX_COMPLETIONS_PER_TSK} vezes foram retiradas do report de encerradas (${excludedCompletedCount} linhas): ${details}.`);
  }
  if (unknownStatuses.size) {
    const details = [...unknownStatuses.entries()].map(([status, count]) => `"${status}" (${count})`).join(", ");
    warnings.push(`Foram encontrados status fora das cinco opções esperadas: ${details}. Essas linhas aparecem no total, mas não entram nos grupos de encerrada, cancelada ou em aberto.`);
  }
  if (errors.length) showFeedback([...errors, ...warnings].join(" "));
  else if (warnings.length) showFeedback(warnings.join(" "), "warning");
}

function detectReportType(rows, fileName) {
  const fileReportTypes = new Set();
  const reportTypePattern = /(?:^|[^a-z0-9])(fmt|tmg|tne|trj)(?=$|[^a-z0-9])/g;
  for (const match of normalizeText(fileName).matchAll(reportTypePattern)) {
    fileReportTypes.add(match[1].toUpperCase());
  }
  if (fileReportTypes.size === 1) return [...fileReportTypes][0];

  const reportTypes = new Set();
  for (const row of rows) {
    for (const value of row) {
      for (const match of normalizeText(value).matchAll(reportTypePattern)) {
        reportTypes.add(match[1].toUpperCase());
      }
    }
  }
  return reportTypes.size === 1 ? [...reportTypes][0] : null;
}

function renderBucketViews(analysis) {
  const isPendingView = bucketViewStatus === STATUS_VALUES.pending;
  const technicianCmsByBucket = isPendingView
    ? analysis.pendingTechnicianCmsByBucket
    : analysis.technicianCmsByBucket;
  const technicianCms = isPendingView
    ? analysis.sortedPendingTechnicianCms
    : analysis.sortedTechnicianCms;
  const sourceBuckets = isPendingView ? analysis.sortedPendingBuckets : analysis.sortedBuckets;
  const visibleBuckets = technicianQueueOnly
    ? sourceBuckets.filter((item) => item.group === "Fila de técnicos")
    : sourceBuckets;
  if (technicianQueueOnly && technicianSortOrder === "cm") {
    const regionOrder = [...TECHNICIAN_LOCATION_ORDER, "Outros"];
    visibleBuckets.sort((left, right) => {
      const leftRegion = getTechnicianLocation(left.bucket, analysis, technicianCmsByBucket);
      const rightRegion = getTechnicianLocation(right.bucket, analysis, technicianCmsByBucket);
      const leftCm = getTechnicianSortCm(left.bucket, analysis, leftRegion, technicianCmsByBucket);
      const rightCm = getTechnicianSortCm(right.bucket, analysis, rightRegion, technicianCmsByBucket);
      return regionOrder.indexOf(leftRegion) - regionOrder.indexOf(rightRegion)
        || rightCm.count - leftCm.count
        || leftCm.cm.localeCompare(rightCm.cm, "pt-BR", { sensitivity: "base" })
        || left.bucket.localeCompare(right.bucket, "pt-BR", { sensitivity: "base" });
    });
  }
  const visibleTotal = isPendingView
    ? technicianQueueOnly ? analysis.pendingTechnicianQueueTotal : analysis.statusCounts[STATUS_VALUES.pending]
    : technicianQueueOnly ? analysis.technicianQueueTotal : analysis.completedCount;
  const visibleTotalLabel = isPendingView ? "pendentes" : "encerradas";
  const technicianCmTotalsByLocation = new Map(
    groupTechnicianCms(technicianCms).map(({ location, total }) => [location, total])
  );
  document.getElementById("technician-sort-wrap").classList.toggle("hidden", !technicianQueueOnly);
  document.getElementById("technician-sort-wrap").classList.toggle("flex", technicianQueueOnly);
  document.getElementById("technician-sort-count-option").textContent = isPendingView ? "Mais pendentes" : "Mais encerradas";
  document.getElementById("technician-filter-button").classList.remove("hidden");
  const bucketRows = document.getElementById("bucket-rows");
  bucketRows.replaceChildren();
  if (!visibleBuckets.length) {
    const row = document.createElement("tr");
    const cell = document.createElement("td");
    cell.colSpan = 3;
    cell.className = "px-5 py-6 text-center text-sm text-[color:var(--muted)]";
    cell.textContent = isPendingView
      ? technicianQueueOnly
        ? "Nenhuma TSK pendente na fila técnica."
        : "Nenhuma TSK pendente nesta aba."
      : technicianQueueOnly
        ? "Nenhuma TSK encerrada na fila técnica."
        : "Nenhuma TSK encerrada nesta aba.";
    row.append(cell);
    bucketRows.append(row);
  } else {
    let previousLocation = null;
    for (const item of visibleBuckets) {
      if (technicianQueueOnly && technicianSortOrder === "cm") {
        const location = getTechnicianLocation(item.bucket, analysis, technicianCmsByBucket);
        if (location !== previousLocation) {
          const groupRow = document.createElement("tr");
          groupRow.className = "border-t border-[color:var(--line)] bg-[color:var(--sunken)] font-semibold";
          const groupCell = document.createElement("th");
          groupCell.scope = "row";
          groupCell.colSpan = 3;
          groupCell.className = "px-5 py-2.5 text-[color:var(--ink-3)]";
          const groupHeader = document.createElement("div");
          groupHeader.className = "flex items-center justify-between gap-4";
          const groupLabel = document.createElement("span");
          groupLabel.textContent = location;
          const groupTotal = document.createElement("span");
          groupTotal.className = "tabular";
          groupTotal.textContent = (technicianCmTotalsByLocation.get(location) || 0).toLocaleString("pt-BR");
          groupHeader.append(groupLabel, groupTotal);
          groupCell.append(groupHeader);
          groupRow.append(groupCell);
          bucketRows.append(groupRow);
          previousLocation = location;
        }
      }
      const row = document.createElement("tr");
      const bucketCell = document.createElement("td");
      bucketCell.className = "break-all px-5 py-3 font-medium text-[color:var(--ink-2)]";
      bucketCell.textContent = item.bucket;
      const bucketCms = technicianCmsByBucket.get(item.bucket);
      if (bucketCms?.length) {
        const cmNames = document.createElement("span");
        cmNames.className = "mt-1 block break-words text-xs font-normal text-[color:var(--muted)]";
        cmNames.textContent = `CM: ${bucketCms.map(({ cm, count }) => `${cm} (${count})`).join(", ")}`;
        bucketCell.append(cmNames);
      }
      const groupCell = document.createElement("td");
      groupCell.className = "px-5 py-3 text-[color:var(--muted)]";
      groupCell.textContent = item.group;
      const countCell = document.createElement("td");
      countCell.className = "tabular px-5 py-3 text-right font-semibold";
      countCell.textContent = item.count.toLocaleString("pt-BR");
      row.append(bucketCell, groupCell, countCell);
      bucketRows.append(row);
    }
  }
  const bucketFoot = document.getElementById("bucket-foot");
  bucketFoot.replaceChildren();
  const subtotalRows = isPendingView
    ? technicianQueueOnly
      ? [["Total · Fila de técnicos pendentes", visibleTotal]]
      : [
        ["Subtotal · Command Center", analysis.pendingCommandCenterTotal],
        ["Subtotal · Fila de técnicos", analysis.pendingTechnicianQueueTotal],
        ["Total de pendentes", visibleTotal]
      ]
    : technicianQueueOnly
      ? [["Total · Fila de técnicos", analysis.technicianQueueTotal]]
      : [
        ["Subtotal · Command Center", analysis.commandCenterTotal],
        ["Subtotal · Fila de técnicos", analysis.technicianQueueTotal],
        ["Total de encerradas", analysis.completedCount]
      ];
  for (const [label, count] of subtotalRows) {
    const row = document.createElement("tr");
    const labelCell = document.createElement("td");
    labelCell.colSpan = 2;
    labelCell.className = "px-5 py-2.5 text-[color:var(--ink-3)]";
    labelCell.textContent = label;
    const countCell = document.createElement("td");
    countCell.className = "tabular px-5 py-2.5 text-right";
    countCell.textContent = count.toLocaleString("pt-BR");
    row.append(labelCell, countCell);
    bucketFoot.append(row);
  }

  const cmPanel = document.getElementById("technician-cm-panel");
  cmPanel.classList.toggle("hidden", !technicianQueueOnly || isPendingView);
  if (technicianQueueOnly && !isPendingView) {
    const cmRows = document.getElementById("technician-cm-rows");
    const groupedTechnicianCms = groupTechnicianCms(analysis.sortedTechnicianCms);
    cmRows.replaceChildren();
    if (!groupedTechnicianCms.length) {
      const row = document.createElement("tr");
      const cell = document.createElement("td");
      cell.colSpan = 2;
      cell.className = "px-5 py-6 text-center text-sm text-[color:var(--muted)]";
      cell.textContent = "Nenhuma atividade encerrada da fila técnica possui CM para exibir.";
      row.append(cell);
      cmRows.append(row);
    } else {
      for (const group of groupedTechnicianCms) {
        const groupRow = document.createElement("tr");
        groupRow.className = "border-t border-[color:var(--line)] bg-[color:var(--sunken)] font-semibold";
        const groupLabel = document.createElement("th");
        groupLabel.scope = "row";
        groupLabel.className = "px-5 py-2.5 text-[color:var(--ink-3)]";
        groupLabel.textContent = group.location;
        const groupTotal = document.createElement("td");
        groupTotal.className = "tabular px-5 py-2.5 text-right text-[color:var(--ink-3)]";
        groupTotal.textContent = group.total.toLocaleString("pt-BR");
        groupRow.append(groupLabel, groupTotal);
        cmRows.append(groupRow);

        for (const item of group.cms) {
          const row = document.createElement("tr");
          const cmCell = document.createElement("td");
          cmCell.className = "break-all px-5 py-3 pl-8 font-medium text-[color:var(--ink-2)]";
          cmCell.textContent = item.cm;
          const countCell = document.createElement("td");
          countCell.className = "tabular px-5 py-3 text-right font-semibold";
          countCell.textContent = item.count.toLocaleString("pt-BR");
          row.append(cmCell, countCell);
          cmRows.append(row);
        }
      }
    }
  }

  document.getElementById("bucket-title").textContent = isPendingView
    ? technicianQueueOnly
      ? "Pendentes por bucket · Fila de técnicos"
      : "Pendentes por bucket"
    : technicianQueueOnly
      ? "Encerradas por bucket · Fila de técnicos"
      : "Encerradas por bucket";
  document.getElementById("bucket-description").textContent = isPendingView
    ? technicianQueueOnly
      ? "Distribuição das TSKs pendentes na fila técnica."
      : "Distribuição das TSKs com status pendente, do maior para o menor volume."
    : technicianQueueOnly
      ? technicianSortOrder === "cm"
        ? `Técnicos agrupados pela ordem das regiões na tabela de CM${isPendingView ? ", considerando as pendências." : "."}`
        : `Distribuição das TSKs ${isPendingView ? "pendentes" : "concluídas"} na fila técnica.`
      : "Distribuição das TSKs concluídas, do maior para o menor volume.";
  document.getElementById("chart-title").textContent = isPendingView
    ? technicianQueueOnly
      ? "Volume pendente por bucket · Fila de técnicos"
      : "Volume pendente por bucket"
    : "Volume encerrado por bucket";
  document.getElementById("chart-description").textContent = isPendingView
    ? technicianQueueOnly
      ? "Cada barra representa a participação nas TSKs pendentes da fila técnica."
      : "Cada barra representa a participação no total de TSKs pendentes."
    : "Cada barra representa a participação no total de encerradas.";
  renderGroupDonut(analysis, isPendingView);
  const visiblePriorityCounts = isPendingView ? analysis.pendingPriorityCounts : analysis.priorityCounts;
  document.getElementById("priority-title").textContent = isPendingView ? "Pendentes por prioridade" : "Encerradas por prioridade";
  document.getElementById("priority-description").textContent = isPendingView ? "TSKs com status pendente, por prioridade." : "Encerradas por prioridade.";
  for (const priority of ["P1", "P2", "P3", "P4", "P5"]) {
    document.getElementById(`priority-${priority.toLowerCase()}`).textContent = visiblePriorityCounts[priority].toLocaleString("pt-BR");
  }
  document.getElementById("completed-view-button").setAttribute("aria-pressed", String(!isPendingView));
  document.getElementById("pending-view-button").setAttribute("aria-pressed", String(isPendingView));
  const filterButton = document.getElementById("technician-filter-button");
  filterButton.textContent = technicianQueueOnly ? "Mostrar todos os grupos" : "Filtrar fila técnica";
  filterButton.setAttribute("aria-pressed", String(technicianQueueOnly));

  const chart = document.getElementById("bucket-chart");
  chart.replaceChildren();
  document.getElementById("chart-total").textContent = `${visibleTotal.toLocaleString("pt-BR")} ${visibleTotalLabel}`;
  if (!visibleBuckets.length) {
    const empty = document.createElement("p");
    empty.className = "py-4 text-sm text-[color:var(--muted)]";
    empty.textContent = isPendingView
      ? technicianQueueOnly
        ? "Sem TSKs pendentes na fila técnica para exibir no gráfico."
        : "Sem TSKs pendentes para exibir no gráfico."
      : technicianQueueOnly
        ? "Sem encerramentos na fila técnica para exibir no gráfico."
        : "Sem dados para exibir no gráfico.";
    chart.append(empty);
  } else {
    const maxCount = visibleBuckets[0].count;
    for (const item of visibleBuckets) {
      const row = document.createElement("div");
      row.className = "grid grid-cols-[minmax(92px,1.1fr)_minmax(100px,3fr)_36px] items-center gap-3 text-xs sm:grid-cols-[minmax(150px,1.2fr)_minmax(120px,4fr)_42px]";
      const label = document.createElement("span");
      label.className = "truncate font-medium text-[color:var(--ink-3)]";
      label.title = item.bucket;
      label.textContent = item.bucket;
      const track = document.createElement("div");
      track.className = "bar-track h-2.5 overflow-hidden rounded-full";
      const bar = document.createElement("div");
      bar.className = `h-full rounded-full ${item.group === "Command Center" ? "bg-[color:var(--blue)]" : "bg-[color:var(--green-solid)]"}`;
      bar.style.width = `${Math.max((item.count / maxCount) * 100, 2)}%`;
      track.append(bar);
      const count = document.createElement("span");
      count.className = "tabular text-right font-semibold text-[color:var(--ink-3)]";
      count.textContent = item.count.toLocaleString("pt-BR");
      row.append(label, track, count);
      chart.append(row);
    }
  }
}

function renderGroupDonut(analysis, isPendingView) {
  const total = isPendingView
    ? analysis.statusCounts[STATUS_VALUES.pending]
    : analysis.completedCount;
  const commandCenterTotal = isPendingView
    ? analysis.pendingCommandCenterTotal
    : analysis.commandCenterTotal;
  const technicianQueueTotal = isPendingView
    ? analysis.pendingTechnicianQueueTotal
    : analysis.technicianQueueTotal;
  const commandCenterPercentage = total ? (commandCenterTotal / total) * 100 : 0;
  const technicianQueuePercentage = total ? (technicianQueueTotal / total) * 100 : 0;
  const groupLabel = isPendingView ? "Pendentes" : "Encerradas";
  const groups = [
    { label: "Centralizado", count: commandCenterTotal, percentage: commandCenterPercentage, color: "var(--green)" },
    { label: "Fila de técnicos", count: technicianQueueTotal, percentage: technicianQueuePercentage, color: "var(--amber)" }
  ];
  groupChartData = {
    title: `${groupLabel} por grupo`,
    description: `Percentual no total de TSKs ${isPendingView ? "pendentes" : "concluídas"}.`,
    total,
    groups
  };

  document.getElementById("group-share-title").textContent = groupChartData.title;
  document.getElementById("group-share-description").textContent = groupChartData.description;

  const groupDonut = document.getElementById("group-donut");
  groupDonut.style.background = total
    ? `conic-gradient(var(--green) 0% ${commandCenterPercentage}%, var(--amber) ${commandCenterPercentage}% 100%)`
    : "var(--track)";
  groupDonut.setAttribute(
    "aria-label",
    `${groupLabel} por grupo: Centralizado ${Math.round(commandCenterPercentage)}%, Fila de técnicos ${Math.round(technicianQueuePercentage)}%`
  );
  document.getElementById("command-center-percent").textContent = `${Math.round(commandCenterPercentage)}%`;

  const groupLegend = document.getElementById("group-donut-legend");
  groupLegend.replaceChildren();
  for (const group of groups) {
    const row = document.createElement("div");
    row.className = "flex items-center justify-between gap-3 text-xs";
    const labelWrap = document.createElement("span");
    labelWrap.className = "flex min-w-0 items-center gap-2 text-[color:var(--ink-4)]";
    const swatch = document.createElement("span");
    swatch.className = "h-2.5 w-2.5 shrink-0 rounded-full";
    swatch.style.backgroundColor = group.color;
    const label = document.createElement("span");
    label.textContent = group.label;
    const value = document.createElement("span");
    value.className = "tabular shrink-0 font-semibold text-[color:var(--ink-3)]";
    value.textContent = `${Math.round(group.percentage)}% · ${group.count.toLocaleString("pt-BR")}`;
    labelWrap.append(swatch, label);
    row.append(labelWrap, value);
    groupLegend.append(row);
  }
}

const CM_GROUP_DESCRIPTIONS = {
  all: "Todas as TSKs (fila técnica + centralizado), agrupadas por região do CM.",
  technician: "TSKs da fila técnica, agrupadas por região.",
  commandCenter: "TSKs do centralizado (Command Center), agrupadas por região do CM."
};

// Encerradas e pendentes por região do CM, na ordem das regiões, no grupo escolhido.
function renderTechnicianCmSummary(analysis) {
  const counts = analysis.cmRegionCounts[cmGroup];
  const pick = (field) => new Map([...counts].map(([region, values]) => [region, values[field]]));
  const completed = pick("completed");
  const pending = pick("pending");
  document.getElementById("technician-cm-summary-description").textContent = CM_GROUP_DESCRIPTIONS[cmGroup];
  document.querySelectorAll(".cm-group-button").forEach((button) => {
    button.setAttribute("aria-pressed", String(button.dataset.cmGroup === cmGroup));
  });
  const locations = [...TECHNICIAN_LOCATION_ORDER, "Outros"].filter((location) => completed.has(location) || pending.has(location));
  const body = document.getElementById("technician-cm-summary");
  const foot = document.getElementById("technician-cm-summary-foot");
  const cell = (tag, className, text) => {
    const node = document.createElement(tag);
    node.className = className;
    node.textContent = text;
    return node;
  };
  body.replaceChildren();
  foot.replaceChildren();
  if (!locations.length) {
    const row = document.createElement("tr");
    const empty = cell("td", "py-3 text-sm text-[color:var(--muted)]", "Nenhuma TSK encerrada ou pendente da fila técnica possui CM para exibir.");
    empty.colSpan = 3;
    row.append(empty);
    body.append(row);
    return;
  }
  for (const location of locations) {
    const row = document.createElement("tr");
    row.append(
      cell("th", "py-3 font-normal text-[color:var(--ink-4)]", location),
      cell("td", "tabular py-3 text-right font-semibold text-[color:var(--green)]", (completed.get(location) || 0).toLocaleString("pt-BR")),
      cell("td", "tabular py-3 pl-4 text-right font-semibold text-[color:var(--orange)]", (pending.get(location) || 0).toLocaleString("pt-BR"))
    );
    row.firstChild.scope = "row";
    body.append(row);
  }
  const sum = (map) => [...map.values()].reduce((total, count) => total + count, 0);
  const totalRow = document.createElement("tr");
  totalRow.append(
    cell("th", "py-3 text-[color:var(--ink-3)]", "Total"),
    cell("td", "tabular py-3 text-right text-[color:var(--green)]", sum(completed).toLocaleString("pt-BR")),
    cell("td", "tabular py-3 pl-4 text-right text-[color:var(--orange)]", sum(pending).toLocaleString("pt-BR"))
  );
  totalRow.firstChild.scope = "row";
  foot.append(totalRow);
}

function renderAnalysis(analysis) {
  if (IS_FILA_PAGE) {
    renderBacklogAging(analysis);
    results.classList.remove("hidden");
    clearButton.classList.remove("hidden");
    clearButton.classList.add("inline-flex");
    return;
  }
  document.getElementById("total-count").textContent = analysis.total.toLocaleString("pt-BR");
  document.getElementById("closed-count").textContent = analysis.completedCount.toLocaleString("pt-BR");
  document.getElementById("cancelled-count").textContent = analysis.cancelledCount.toLocaleString("pt-BR");
  document.getElementById("pending-count").textContent = analysis.statusCounts[STATUS_VALUES.pending].toLocaleString("pt-BR");
  document.getElementById("analyzed-sheet").textContent = analysis.sheetName;

  renderBucketViews(analysis);

  renderTechnicianCmSummary(analysis);
  if (HAS_AGING) renderBacklogAging(analysis);

  // Quadro "Backlog e entrantes": colunas Agendadas, Não agendadas e Total.
  const backlogRows = document.getElementById("backlog-rows");
  const backlogHeader = document.createElement("div");
  backlogHeader.className = "grid grid-cols-[1fr_auto_auto_auto] items-center gap-x-4 pb-2 text-[11px] font-semibold uppercase tracking-wide text-[color:var(--muted)]";
  for (const [text, align] of [["", ""], ["Agend.", "text-right"], ["Não agend.", "text-right"], ["Total", "text-right"]]) {
    const cell = document.createElement("span");
    cell.className = `${align} min-w-[3.5rem]`;
    cell.textContent = text;
    backlogHeader.append(cell);
  }
  backlogRows.replaceChildren(backlogHeader);
  for (const [labelText, bySource, total] of [
    ["Backlog", analysis.backlogBySource, analysis.backlogCount],
    ["Entrantes", analysis.entrantsBySource, analysis.entrantsCount]
  ]) {
    const row = document.createElement("div");
    row.className = "grid grid-cols-[1fr_auto_auto_auto] items-center gap-x-4 py-3 text-sm";
    const label = document.createElement("span");
    label.className = "text-[color:var(--ink-4)]";
    label.textContent = labelText;
    row.append(label);
    for (const [value, strong] of [[bySource.online, false], [bySource.unscheduled, false], [total, true]]) {
      const cell = document.createElement("span");
      cell.className = `tabular min-w-[3.5rem] text-right ${strong ? "font-semibold text-[color:var(--ink)]" : "text-[color:var(--ink-3)]"}`;
      cell.textContent = value.toLocaleString("pt-BR");
      row.append(cell);
    }
    backlogRows.append(row);
  }

  const statusRows = document.getElementById("status-rows");
  statusRows.replaceChildren();
  for (const status of STATUS_ORDER) {
    const row = document.createElement("div");
    row.className = "flex items-center justify-between gap-4 py-3 text-sm";
    const label = document.createElement("span");
    label.className = "text-[color:var(--ink-4)]";
    label.textContent = STATUS_LABELS[status];
    const count = document.createElement("span");
    count.className = "tabular font-semibold text-[color:var(--ink)]";
    count.textContent = analysis.scheduledStatusCounts[status].toLocaleString("pt-BR");
    row.append(label, count);
    statusRows.append(row);
  }

  results.classList.remove("hidden");
  clearButton.classList.remove("hidden");
  clearButton.classList.add("inline-flex");
}

function buildBacklogSummary(analysis, neDownCount = null) {
  const now = new Date();
  now.setMinutes(0, 0, 0);
  const time = `${String(now.getHours()).padStart(2, "0")}:00`;
  const reportType = analysis.reportType || "Não identificado";
  const formatCount = (count) => count.toLocaleString("pt-BR");
  // Backlog e Entrantes vêm calculados das planilhas (analyzeSelectedSheet).
  // Versão com os campos manuais (comentados no HTML), desativada:
  // const formatOptionalCount = (value) => value === "" ? "" : Number(value).toLocaleString("pt-BR");
  // const backlogValue = document.getElementById("backlog-input").value;
  // const backlogCount = backlogValue === "" ? null : Number(backlogValue);
  // const entrants = formatOptionalCount(document.getElementById("entrants-input").value);
  const { backlogCount, entrantsCount } = analysis;
  const analyzedCount = formatCount(backlogCount + analysis.cancelledCount + analysis.completedCount);
  const entrants = formatCount(entrantsCount);
  const backlog = formatCount(backlogCount);

  const lines = [
    `➡️ Parciais Backlog ${reportType}:`,
    "",
    `Análise de Limpeza de Fila FMMT ${reportType} - ${time}HS`,
    "",
    `✔️ Tickets Analisados: ${analyzedCount}`,
    `✅ Tickets Normalizados ${formatCount(analysis.completedCount)} - ${formatCount(analysis.commandCenterTotal)} (CCI) // ${formatCount(analysis.technicianQueueTotal)} (CAMPO)`,
    `🚫 Tickets Cancelados: ${formatCount(analysis.cancelledCount)}`,
    `⏸️ Tickets Pendenciados: ${formatCount(analysis.pendingCount)}`,
    `❌ Tickets em falha: ${backlog}`,
    `▶️ Entrantes: ${entrants}`,
    "",
    `Backlog no momento: ${backlog}`
  ];
  // Sem o TrocaIP não há contagem do Genesis, então a linha sai do parcial.
  if (neDownCount !== null) lines.push("", `SITES FORA COM FLAG 1: ${formatCount(neDownCount)}`);
  return lines.join("\n");
}

function copyTextFallback(text) {
  const textArea = document.createElement("textarea");
  textArea.value = text;
  textArea.setAttribute("readonly", "");
  textArea.style.position = "fixed";
  textArea.style.opacity = "0";
  document.body.append(textArea);
  textArea.select();
  const copied = document.execCommand("copy");
  textArea.remove();
  return copied;
}

// Retorna null se o TrocaIP.exe não estiver rodando ou o Genesis não responder.
async function fetchGenesisNeDownCount() {
  try {
    const response = await fetch(GENESIS_NE_DOWN_URL, { cache: "no-store", signal: AbortSignal.timeout(GENESIS_TIMEOUT_MS) });
    if (!response.ok) return null;
    const { neFora } = await response.json();
    return Number.isInteger(neFora) ? neFora : null;
  } catch {
    return null;
  }
}

// No site publicado (https), o navegador só deixa falar com o TrocaIP (127.0.0.1) depois
// que o usuário permite o acesso à rede local; "denied" = bloqueado nas permissões do site.
async function isGenesisAccessBlocked() {
  try {
    return (await navigator.permissions.query({ name: "loopback-network" })).state === "denied";
  } catch {
    return false;
  }
}

async function genesisUnavailableMessage() {
  if (await isGenesisAccessBlocked()) {
    return "Parcial copiado, mas sem os sites fora com flag 1: o navegador bloqueou o acesso à rede local para este site. Clique no ícone à esquerda do endereço → Permissões do site → permita o acesso a dispositivos/rede local e recarregue a página.";
  }
  return "Parcial copiado, mas sem os sites fora com flag 1: não foi possível consultar o Genesis. Confira se o TrocaIP.exe está aberto (ícone TLP perto do relógio), a VPN conectada e, se o navegador perguntar, permita o acesso à rede local.";
}

async function copyText(text) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return;
    }
  } catch {
    // Segue para a cópia pelo campo de texto.
  }
  if (!copyTextFallback(text)) throw new Error("A cópia não foi autorizada.");
}

// A cópia é pedida já no clique, com o texto como promessa: esperar o Genesis antes de
// copiar faz o navegador perder o gesto do usuário e bloquear a área de transferência.
async function copyTextWhenReady(textPromise) {
  try {
    if (navigator.clipboard?.write && typeof ClipboardItem !== "undefined") {
      const blobPromise = textPromise.then((text) => new Blob([text], { type: "text/plain" }));
      await navigator.clipboard.write([new ClipboardItem({ "text/plain": blobPromise })]);
      return;
    }
  } catch {
    // Segue para a cópia comum.
  }
  await copyText(await textPromise);
}

async function copyBacklogSummary() {
  if (!currentAnalysis) return;
  const analysis = currentAnalysis;
  const countPromise = fetchGenesisNeDownCount();
  try {
    await copyTextWhenReady(countPromise.then((count) => buildBacklogSummary(analysis, count)));
    const neDownCount = await countPromise;
    showFeedback(
      neDownCount === null
        ? await genesisUnavailableMessage()
        : `Parcial copiado para a área de transferência (sites fora com flag 1: ${neDownCount.toLocaleString("pt-BR")}).`,
      neDownCount === null ? "error" : "success"
    );
  } catch {
    showFeedback("Não foi possível copiar. Verifique a permissão de área de transferência do navegador.");
  }
}

// Desenha o card "Encerradas/Pendentes por grupo" num canvas (o html2canvas não
// renderiza conic-gradient), com as cores do tema atual.
function renderGroupChartImage() {
  const { title, description, total, groups } = groupChartData;
  const styles = getComputedStyle(document.documentElement);
  const color = (name) => styles.getPropertyValue(name).trim();
  const resolveColor = (value) => value.startsWith("var(") ? color(value.slice(4, -1)) : value;
  const fontFamily = getComputedStyle(document.body).fontFamily;
  const font = (weight, size) => `${weight} ${size}px ${fontFamily}`;

  const width = 420;
  const height = 380;
  const scale = Math.max(2, window.devicePixelRatio || 1);
  const canvas = document.createElement("canvas");
  canvas.width = width * scale;
  canvas.height = height * scale;
  const ctx = canvas.getContext("2d");
  ctx.scale(scale, scale);

  ctx.fillStyle = color("--surface");
  ctx.fillRect(0, 0, width, height);
  ctx.textBaseline = "alphabetic";

  ctx.fillStyle = color("--ink");
  ctx.font = font(600, 17);
  ctx.fillText(title, 20, 36);
  ctx.fillStyle = color("--muted");
  ctx.font = font(400, 12);
  ctx.fillText(description, 20, 56);

  const centerX = width / 2;
  const centerY = 170;
  const radius = 96;
  const lineWidth = radius * 0.52;
  ctx.lineWidth = lineWidth;
  if (total) {
    let start = -Math.PI / 2;
    for (const group of groups) {
      const end = start + (group.percentage / 100) * Math.PI * 2;
      ctx.strokeStyle = resolveColor(group.color);
      ctx.beginPath();
      ctx.arc(centerX, centerY, radius - lineWidth / 2, start, end);
      ctx.stroke();
      start = end;
    }
  } else {
    ctx.strokeStyle = color("--track");
    ctx.beginPath();
    ctx.arc(centerX, centerY, radius - lineWidth / 2, 0, Math.PI * 2);
    ctx.stroke();
  }

  ctx.textAlign = "center";
  ctx.fillStyle = color("--ink");
  ctx.font = font(600, 24);
  ctx.fillText(`${Math.round(groups[0].percentage)}%`, centerX, centerY + 4);
  ctx.fillStyle = color("--muted");
  ctx.font = font(400, 10);
  ctx.fillText(groups[0].label, centerX, centerY + 22);

  let rowY = 304;
  for (const group of groups) {
    ctx.textAlign = "left";
    ctx.fillStyle = resolveColor(group.color);
    ctx.beginPath();
    ctx.arc(25, rowY - 4, 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = color("--ink-4");
    ctx.font = font(400, 12);
    ctx.fillText(group.label, 38, rowY);
    ctx.textAlign = "right";
    ctx.fillStyle = color("--ink-3");
    ctx.font = font(600, 12);
    ctx.fillText(`${Math.round(group.percentage)}% · ${group.count.toLocaleString("pt-BR")}`, width - 20, rowY);
    rowY += 26;
  }

  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error("Falha ao gerar a imagem.")), "image/png");
  });
}

async function copyGroupChart() {
  if (!currentAnalysis || !groupChartData) return;
  // O ClipboardItem recebe a Promise na hora do clique (exigência do Safari).
  const blobPromise = renderGroupChartImage();
  try {
    if (!navigator.clipboard?.write || !window.ClipboardItem) throw new Error("Sem suporte a imagem.");
    await navigator.clipboard.write([new ClipboardItem({ "image/png": blobPromise })]);
    showFeedback("Gráfico copiado para a área de transferência.", "success");
  } catch {
    try {
      const url = URL.createObjectURL(await blobPromise);
      const link = document.createElement("a");
      link.href = url;
      link.download = "grafico-por-grupo.png";
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      showFeedback("Não foi possível copiar; o gráfico foi baixado como PNG.", "success");
    } catch {
      showFeedback("Não foi possível gerar a imagem do gráfico.");
    }
  }
}

function exportTechniciansByRegion() {
  if (!currentAnalysis) return;
  const analysis = currentAnalysis;
  const locationOrder = [...TECHNICIAN_LOCATION_ORDER, "Outros"];
  const techniciansByName = new Map();
  for (const bucket of analysis.sortedBuckets.filter((item) => item.group === "Fila de técnicos")) {
    const technician = getTechnicianName(bucket.bucket);
    const technicianRecord = techniciansByName.get(technician) || {
      technician,
      count: 0,
      cmCounts: new Map()
    };
    technicianRecord.count += bucket.count;
    for (const { cm, count } of analysis.technicianCmsByBucket.get(bucket.bucket) || []) {
      technicianRecord.cmCounts.set(cm, (technicianRecord.cmCounts.get(cm) || 0) + count);
    }
    techniciansByName.set(technician, technicianRecord);
  }

  if (!techniciansByName.size) {
    showFeedback("Não há técnicos da fila técnica com TSKs encerradas para exportar.", "warning");
    return;
  }
  if (!window.XLSX?.utils?.book_new || !window.XLSX?.utils?.aoa_to_sheet || !window.XLSX?.writeFile) {
    showFeedback("Não foi possível criar a planilha Excel. Verifique sua conexão e recarregue a página.");
    return;
  }

  const exportWorkbook = XLSX.utils.book_new();
  const techniciansByRegion = new Map(TECHNICIAN_LOCATION_ORDER.map((location) => [location, []]));
  const overviewTechnicians = [];
  for (const technician of techniciansByName.values()) {
    const cmEntries = [...technician.cmCounts.entries()]
      .map(([cm, count]) => ({ cm, count, region: classifyTechnicianLocation(cm) }));
    const regionCounts = new Map();
    for (const { region, count } of cmEntries) {
      if (region !== "Outros") regionCounts.set(region, (regionCounts.get(region) || 0) + count);
    }
    const primaryRegion = [...regionCounts.entries()]
      .sort((left, right) => right[1] - left[1] || locationOrder.indexOf(left[0]) - locationOrder.indexOf(right[0]))[0]?.[0] || "Outros";
    const overviewCm = cmEntries
      .sort((left, right) => locationOrder.indexOf(left.region) - locationOrder.indexOf(right.region)
        || left.cm.localeCompare(right.cm, "pt-BR", { sensitivity: "base" }))
      .map(({ cm }) => cm)
      .join(", ");
    overviewTechnicians.push({
      technician: technician.technician,
      cm: overviewCm || "(Sem CM)",
      count: technician.count,
      region: primaryRegion
    });

    const cmByRegion = new Map(locationOrder.map((location) => [location, []]));
    for (const entry of cmEntries) {
      if (entry.cm !== "(Sem CM)") cmByRegion.get(entry.region).push(entry);
    }
    const missingCmCount = technician.cmCounts.get("(Sem CM)") || 0;
    if (missingCmCount) cmByRegion.get(primaryRegion).push({ cm: "(Sem CM)", count: missingCmCount });

    for (const [region, regionCms] of cmByRegion) {
      if (!regionCms.length) continue;
      const cm = regionCms
        .sort((left, right) => (left.cm === "(Sem CM)") - (right.cm === "(Sem CM)")
          || left.cm.localeCompare(right.cm, "pt-BR", { sensitivity: "base" }))
        .map(({ cm }) => cm)
        .join(", ");
      const count = regionCms.reduce((total, entry) => total + entry.count, 0);
      if (!techniciansByRegion.has(region)) techniciansByRegion.set(region, []);
      techniciansByRegion.get(region).push({ technician: technician.technician, cm, count });
    }
  }

  const createRegionSheet = (regionTechnicians, sortByTechnician = true) => {
    const sortedTechnicians = sortByTechnician
      ? [...regionTechnicians].sort((left, right) =>
        left.technician.localeCompare(right.technician, "pt-BR", { sensitivity: "base" })
        || left.cm.localeCompare(right.cm, "pt-BR", { sensitivity: "base" })
      )
      : regionTechnicians;
    return XLSX.utils.aoa_to_sheet([
      ["CM", "Nome do técnico", "TSKs encerradas"],
      ...sortedTechnicians.map(({ cm, technician, count }) => [cm, technician, count])
    ]);
  };

  const overviewRows = [...overviewTechnicians]
    .sort((left, right) => locationOrder.indexOf(left.region) - locationOrder.indexOf(right.region)
      || left.technician.localeCompare(right.technician, "pt-BR", { sensitivity: "base" }));
  XLSX.utils.book_append_sheet(exportWorkbook, createRegionSheet(overviewRows, false), "Tec por região");

  for (const [region, regionTechnicians] of techniciansByRegion) {
    XLSX.utils.book_append_sheet(exportWorkbook, createRegionSheet(regionTechnicians), region);
  }

  XLSX.writeFile(exportWorkbook, `tecnicos-por-regiao-${new Date().toISOString().slice(0, 10)}.xlsx`);
}

// Botão Limpar: tira as duas planilhas (também da sessão) e volta a tela ao início.
// Aging das TSKs em backlog: dias desde a Criação do NTT (coluna AS) até agora, nas mesmas
// faixas do report do Genesis (dias < maxDays, nesta ordem).
const BACKLOG_AGING_BUCKETS = [
  { label: "<1d", maxDays: 1 },
  { label: "Entre 1d e 3d", maxDays: 3 },
  { label: "Entre 3d e 5d", maxDays: 5 },
  { label: "Entre 5d e 10d", maxDays: 10 },
  { label: ">10d", maxDays: Infinity }
];
const BACKLOG_AGING_LABELS = BACKLOG_AGING_BUCKETS.map(({ label }) => label);
const BACKLOG_AGING_TONES = {
  "<1d": "text-[color:var(--ink-3)]",
  "Entre 1d e 3d": "text-[color:var(--ink-3)]",
  "Entre 3d e 5d": "text-[color:var(--amber)]",
  "Entre 5d e 10d": "text-[color:var(--orange)]",
  ">10d": "text-[color:var(--red)]"
};
// "Parada há mais de 1 dia": a partir de 24 h desde a Criação do NTT.
const BACKLOG_STALE_DAYS = 1;
// Prioridade da coluna GI; vazia (ou fora de P1 a P5) conta como "Sem prioridade".
const BACKLOG_PRIORITIES = ["P1", "P2", "P3", "P4", "P5", "Sem prioridade"];
function agingPriorityOf(ticket) {
  const priority = ticket.priority.toUpperCase();
  return BACKLOG_PRIORITIES.includes(priority) ? priority : "Sem prioridade";
}
// Prioridade (coluna GI): P1 e P2 em destaque na lista.
const BACKLOG_PRIORITY_TONES = { P1: "text-[color:var(--red)]", P2: "text-[color:var(--orange)]" };

// Aceita "17/11/2026 08:00:00", "17/11/2026 08:00" e "17/11/26" (sem hora vale 00:00).
function parseNttCreated(value) {
  const match = String(value ?? "").trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4}|\d{2})(?:[ T]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
  if (!match) return null;
  const year = Number(match[3]) < 100 ? 2000 + Number(match[3]) : Number(match[3]);
  const date = new Date(year, Number(match[2]) - 1, Number(match[1]), Number(match[4] || 0), Number(match[5] || 0), Number(match[6] || 0));
  return Number.isNaN(date.getTime()) ? null : date;
}

// "3d 4h" / "18h": tempo parado, para a lista e a planilha.
function formatStaleTime(days) {
  const hours = Math.floor(days * 24);
  return hours >= 24 ? `${Math.floor(hours / 24)}d ${hours % 24}h` : `${hours}h`;
}

// Desenha o quadro de aging (visão, filtros e ANFs da tela) num canvas, para colar no report.
function renderBacklogAgingImage(analysis) {
  const colors = readThemeColors(["surface", "sunken", "line", "line-soft", "ink", "ink-3", "ink-4", "muted", "faint", "amber", "orange", "red"]);
  const toneColors = { "<1d": colors["ink-3"], "Entre 1d e 3d": colors["ink-3"], "Entre 3d e 5d": colors.amber, "Entre 5d e 10d": colors.orange, ">10d": colors.red };
  const font = getComputedStyle(document.body).fontFamily;
  const aging = buildBacklogAging(analysis);
  const columns = agingColumns();
  const rows = [...aging.rows.map(([anf, counts]) => ({ anf, counts })), { anf: "Total", counts: aging.total, isTotal: true }];
  const fmt = (value) => value.toLocaleString("pt-BR");
  const view = { all: "Todas", technician: "Fila técnica", commandCenter: "Centralizado" }[currentAgingGroup];
  const filters = [view];
  if (currentAgingAnfs.size) filters.push(`ANF ${[...currentAgingAnfs].sort((left, right) => BACKLOG_ANF_ORDER.indexOf(left) - BACKLOG_ANF_ORDER.indexOf(right)).join(", ")}`);
  if (agingStaleOnly) filters.push("Acima de 1 dia");
  if (agingHide2G) filters.push("Sem 2G");
  if (currentAgingPriorities.size) filters.push(BACKLOG_PRIORITIES.filter((priority) => currentAgingPriorities.has(priority)).join(", "));
  const percent = aging.tickets.length ? Math.round((aging.stale.length / aging.tickets.length) * 100) : 0;

  const labelWidth = 150;
  const valueWidth = 104;
  const width = labelWidth + (columns.length + 1) * valueWidth + 22;
  const headerHeight = 124;
  const columnHeaderHeight = 34;
  const rowHeight = 34;
  const height = headerHeight + columnHeaderHeight + rows.length * rowHeight + 1;
  const scale = Math.max(2, window.devicePixelRatio || 1);
  const canvas = document.createElement("canvas");
  canvas.width = width * scale;
  canvas.height = height * scale;
  const context = canvas.getContext("2d");
  context.scale(scale, scale);
  context.fillStyle = colors.surface;
  context.fillRect(0, 0, width, height);

  const now = new Date();
  context.textBaseline = "alphabetic";
  context.textAlign = "left";
  context.fillStyle = colors.ink;
  context.font = `600 17px ${font}`;
  context.fillText(`${IS_B2B_PAGE ? "Aging dos chamados B2B" : "Aging das TSKs em backlog"} · ${view}`, 22, 36);
  context.fillStyle = colors.muted;
  context.font = `12px ${font}`;
  context.fillText(`${now.toLocaleDateString("pt-BR")} ${now.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })} · ${filters.join(" · ")}`, 22, 58);
  context.fillStyle = colors.red;
  context.font = `600 24px ${font}`;
  const staleText = fmt(aging.stale.length);
  context.fillText(staleText, 22, 96);
  const staleWidth = context.measureText(staleText).width;
  context.fillStyle = colors["ink-3"];
  context.font = `13px ${font}`;
  context.fillText(`TSKs paradas há mais de 1 dia, de ${fmt(aging.tickets.length)} em backlog (${percent}%).`, 22 + staleWidth + 8, 96);

  let y = headerHeight;
  context.fillStyle = colors.sunken;
  context.fillRect(0, y, width, columnHeaderHeight);
  context.fillStyle = colors.muted;
  context.font = `600 11px ${font}`;
  context.fillText("ANF", 22, y + 22);
  context.textAlign = "right";
  [...columns, "Total"].forEach((label, index) => context.fillText(label.toUpperCase(), labelWidth + (index + 1) * valueWidth, y + 22));
  y += columnHeaderHeight;

  for (const row of rows) {
    if (row.isTotal) {
      context.fillStyle = colors.sunken;
      context.fillRect(0, y, width, rowHeight);
      context.fillStyle = colors.line;
    } else {
      context.fillStyle = colors["line-soft"];
    }
    context.fillRect(0, y, width, 1);
    const baseline = y + 22;
    context.textAlign = "left";
    context.fillStyle = row.isTotal ? colors.ink : colors["ink-4"];
    context.font = `${row.isTotal ? "600 " : ""}13px ${font}`;
    context.fillText(row.anf, 22, baseline);
    context.textAlign = "right";
    columns.forEach((column, index) => {
      const count = row.counts[column];
      context.fillStyle = count ? toneColors[column] : colors.faint;
      context.font = `${count ? "600 " : ""}13px ${font}`;
      context.fillText(count ? fmt(count) : "–", labelWidth + (index + 1) * valueWidth, baseline);
    });
    context.fillStyle = colors.ink;
    context.font = `600 13px ${font}`;
    context.fillText(fmt(row.counts.total), labelWidth + (columns.length + 1) * valueWidth, baseline);
    y += rowHeight;
  }
  context.strokeStyle = colors.line;
  context.strokeRect(0.5, 0.5, width - 1, height - 1);
  return new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("Falha ao gerar imagem"))), "image/png"));
}

// Botão "Copiar report": a cópia é pedida já no clique, com a imagem como promessa, para o
// navegador não perder o gesto do usuário; sem permissão, baixa o PNG.
async function copyBacklogAgingImage() {
  if (!currentAnalysis) return;
  const imagePromise = renderBacklogAgingImage(currentAnalysis);
  try {
    if (!navigator.clipboard?.write || typeof ClipboardItem === "undefined") throw new Error("Clipboard indisponível");
    await navigator.clipboard.write([new ClipboardItem({ "image/png": imagePromise })]);
    showFeedback("Report do aging copiado como imagem.", "ok");
  } catch {
    try {
      downloadBlob(await imagePromise, IS_B2B_PAGE ? "aging-b2b.png" : "aging-backlog.png");
      showFeedback("O navegador não permite copiar a imagem; o report do aging foi baixado como PNG.", "ok");
    } catch {
      showFeedback("Não foi possível gerar a imagem do report do aging.");
    }
  }
}

// Grupo e prioridades da tela (antes do "Sem 2G").
function agingScopeTickets(analysis) {
  return analysis.backlogTickets
    .filter((ticket) => !IS_B2B_PAGE || isB2BCreator(ticket.creatorGroup))
    .filter((ticket) => currentAgingGroup === "all" || ticket.group === currentAgingGroup)
    .filter((ticket) => !currentAgingPriorities.size || currentAgingPriorities.has(agingPriorityOf(ticket)));
}

// ANF × aging do grupo escolhido, mais a lista das TSKs (todas e só as paradas há mais de 1 dia).
function buildBacklogAging(analysis, now = new Date()) {
  const tickets = agingScopeTickets(analysis)
    .filter((ticket) => !agingHide2G || !isGenesis2G(ticket))
    .map((ticket) => {
      const created = parseNttCreated(ticket.createdAt);
      const days = created ? Math.max(0, (now - created) / 86400000) : null;
      return { ...ticket, days, aging: days === null ? "" : BACKLOG_AGING_BUCKETS.find((bucket) => days < bucket.maxDays).label };
    });
  const emptyCounts = () => ({ ...Object.fromEntries(BACKLOG_AGING_LABELS.map((label) => [label, 0])), total: 0 });
  const byAnf = new Map();
  const total = emptyCounts();
  // Com "Só mais de 1 dia", o quadro conta só as TSKs paradas há mais de 1 dia.
  const columns = agingColumns();
  for (const ticket of tickets) {
    if (!ticket.aging || !columns.includes(ticket.aging)) continue;
    if (!byAnf.has(ticket.anf)) byAnf.set(ticket.anf, emptyCounts());
    for (const counts of [byAnf.get(ticket.anf), total]) {
      counts[ticket.aging] += 1;
      counts.total += 1;
    }
  }
  const rows = [...byAnf].sort(([left], [right]) => BACKLOG_ANF_ORDER.indexOf(left) - BACKLOG_ANF_ORDER.indexOf(right));
  const sorted = [...tickets].sort((left, right) => (right.days ?? -1) - (left.days ?? -1));
  const stale = sorted.filter((ticket) => ticket.days !== null && ticket.days >= BACKLOG_STALE_DAYS);
  return { now, tickets, sorted, rows, total, stale, noDate: tickets.filter((ticket) => !ticket.aging).length };
}

// Faixas exibidas no quadro: sem "<1d" quando o botão "Só mais de 1 dia" está ligado.
function agingColumns() {
  return agingStaleOnly ? BACKLOG_AGING_BUCKETS.filter(({ maxDays }) => maxDays > BACKLOG_STALE_DAYS).map(({ label }) => label) : BACKLOG_AGING_LABELS;
}

function renderBacklogAging(analysis) {
  for (const button of document.querySelectorAll("[data-aging-group]")) {
    button.setAttribute("aria-pressed", String(button.dataset.agingGroup === currentAgingGroup));
  }
  const aging = buildBacklogAging(analysis);
  const make = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const fmt = (value) => value.toLocaleString("pt-BR");
  const percent = aging.tickets.length ? Math.round((aging.stale.length / aging.tickets.length) * 100) : 0;
  document.getElementById("aging-stale-count").textContent = fmt(aging.stale.length);
  document.getElementById("aging-summary").textContent =
    `TSKs paradas há mais de 1 dia, de ${fmt(aging.tickets.length)} em backlog (${percent}%).`;
  const noDate = document.getElementById("aging-no-date");
  noDate.textContent = `${fmt(aging.noDate)} TSKs sem Criação do NTT ficaram fora do aging.`;
  noDate.classList.toggle("hidden", !aging.noDate);

  const headRow = make("tr");
  headRow.append(make("th", "px-5 py-2.5 font-semibold", "ANF"));
  const columns = agingColumns();
  for (const label of [...columns, "Total"]) headRow.append(make("th", "whitespace-nowrap px-3 py-2.5 text-right font-semibold", label));
  document.getElementById("aging-pivot-head").replaceChildren(headRow);
  const buildRow = (label, counts, isTotal = false) => {
    const selected = !isTotal && currentAgingAnfs.has(label);
    const row = make("tr", isTotal ? "" : `cursor-pointer select-none transition ${selected ? "bg-[color:var(--green-soft)]" : "hover:bg-[color:var(--hover)]"}`);
    if (!isTotal) {
      row.dataset.agingAnf = label;
      row.tabIndex = 0;
      row.setAttribute("aria-selected", String(selected));
      row.title = "Clique para ver as TSKs paradas desta ANF; Ctrl + clique para juntar mais de uma ANF";
    }
    const labelCell = make(isTotal ? "th" : "td", `px-5 py-2.5 ${isTotal || selected ? "font-semibold text-[color:var(--ink)]" : "text-[color:var(--ink-4)]"}`, label);
    if (selected) labelCell.style.boxShadow = "inset 3px 0 0 var(--green)";
    if (isTotal) labelCell.scope = "row";
    row.append(labelCell);
    for (const column of columns) {
      const count = counts[column];
      row.append(make("td", `tabular px-3 py-2.5 text-right ${count ? `font-semibold ${BACKLOG_AGING_TONES[column]}` : "text-[color:var(--faint)]"}`, count ? fmt(count) : "–"));
    }
    row.append(make("td", "tabular px-3 py-2.5 text-right font-semibold text-[color:var(--ink)]", fmt(counts.total)));
    return row;
  };
  const pivotRows = document.getElementById("aging-pivot-rows");
  const pivotFoot = document.getElementById("aging-pivot-foot");
  if (!aging.rows.length) {
    const row = make("tr");
    const cell = make("td", "px-5 py-6 text-center text-sm text-[color:var(--muted)]", "Nenhuma TSK em backlog com data de criação neste grupo.");
    cell.colSpan = columns.length + 2;
    row.append(cell);
    pivotRows.replaceChildren(row);
    pivotFoot.replaceChildren();
  } else {
    pivotRows.replaceChildren(...aging.rows.map(([anf, counts]) => buildRow(anf, counts)));
    pivotFoot.replaceChildren(buildRow("Total", aging.total, true));
  }

  // Lista: todo o backlog ou, com o botão "Só mais de 1 dia", só as paradas há mais de 1 dia.
  const listTickets = agingStaleOnly ? aging.stale : aging.sorted;
  const staleOnlyButton = document.getElementById("aging-stale-only-button");
  staleOnlyButton.setAttribute("aria-pressed", String(agingStaleOnly));
  document.getElementById("aging-hide-2g-button")?.setAttribute("aria-pressed", String(agingHide2G));
  const info2G = document.getElementById("aging-2g-info");
  if (info2G) {
    if (agingHide2G) {
      const removed = agingScopeTickets(analysis).filter(isGenesis2G).length;
      const genesisText = genesisBase ? `; sem tipo, base Genesis ${genesisBase.fileName}` : "";
      info2G.textContent = `Sem 2G: ${fmt(removed)} TSKs 2G retiradas (Tipo de NE BTS, BSC ou M-MGW${genesisText}).`;
    }
    info2G.classList.toggle("hidden", !agingHide2G);
  }
  for (const button of document.querySelectorAll("[data-aging-priority]")) {
    button.setAttribute("aria-pressed", String(currentAgingPriorities.has(button.dataset.agingPriority)));
  }
  document.getElementById("aging-list-title").textContent = agingStaleOnly ? "Paradas há mais de 1 dia" : "Todo o backlog";

  // Filtro por ANF: opções com as ANFs que têm TSK na lista; várias ANFs escolhidas
  // (Ctrl + clique no quadro) aparecem numa opção só.
  const staleByAnf = new Map();
  for (const ticket of listTickets) staleByAnf.set(ticket.anf, (staleByAnf.get(ticket.anf) || 0) + 1);
  const byOrder = (left, right) => BACKLOG_ANF_ORDER.indexOf(left) - BACKLOG_ANF_ORDER.indexOf(right);
  const selectedAnfs = [...currentAgingAnfs].sort(byOrder);
  const anfFilter = document.getElementById("aging-anf-filter");
  const option = (value, text) => {
    const node = make("option", "", text);
    node.value = value;
    return node;
  };
  const optionAnfs = [...new Set([...staleByAnf.keys(), ...(selectedAnfs.length === 1 ? selectedAnfs : [])])].sort(byOrder);
  anfFilter.replaceChildren(
    option("", `Todas as ANFs (${fmt(listTickets.length)})`),
    ...(selectedAnfs.length > 1 ? [option("__multi__", `${selectedAnfs.length} ANFs: ${selectedAnfs.join(", ")}`)] : []),
    ...optionAnfs.map((anf) => option(anf, `${anf} (${fmt(staleByAnf.get(anf) || 0)})`))
  );
  anfFilter.value = selectedAnfs.length > 1 ? "__multi__" : (selectedAnfs[0] || "");
  const stale = sortAgingList(listTickets.filter((ticket) => !currentAgingAnfs.size || currentAgingAnfs.has(ticket.anf)));
  document.getElementById("aging-sort").value = currentAgingSort;
  const orderText = { cm: "ordenadas por CM", failure: "agrupadas por tipo de falha" }[currentAgingSort] || "da mais antiga para a mais recente";
  const selectedPriorities = BACKLOG_PRIORITIES.filter((priority) => currentAgingPriorities.has(priority));
  const scope = [
    selectedAnfs.length ? `em ${selectedAnfs.join(", ")}` : "",
    selectedPriorities.length ? `com ${selectedPriorities.join(", ")}` : ""
  ].filter(Boolean).join(" ");
  document.getElementById("aging-stale-description").textContent = scope
    ? `${fmt(stale.length)} TSKs ${scope}, ${orderText}.`
    : `${orderText.charAt(0).toUpperCase()}${orderText.slice(1)}. Clique numa ANF do quadro para filtrar (Ctrl + clique para mais de uma).`;
  renderAgingFailures(stale, scope, make, fmt);

  const staleRows = document.getElementById("aging-stale-rows");
  if (!stale.length) {
    const row = make("tr");
    const what = agingStaleOnly ? "Nenhuma TSK parada há mais de 1 dia" : "Nenhuma TSK em backlog";
    const cell = make("td", "px-5 py-6 text-center text-sm text-[color:var(--muted)]", scope ? `${what} ${scope}.` : `${what} neste grupo.`);
    cell.colSpan = 11;
    row.append(cell);
    staleRows.replaceChildren(row);
    return;
  }
  // Tabela de largura fixa (sem rolagem lateral): texto longo é cortado com reticências e
  // aparece inteiro ao passar o mouse.
  const textCell = (text, className, title = text) => {
    const cell = make("td", `truncate px-3 py-2.5 ${className}`, text || "–");
    if (title) cell.title = title;
    return cell;
  };
  staleRows.replaceChildren(...stale.map((ticket) => {
    const row = make("tr", "hover:bg-[color:var(--hover)]");
    const priority = ticket.priority.toUpperCase();
    row.append(
      textCell(ticket.tsk, "font-semibold text-[color:var(--ink)] sm:pl-5"),
      textCell(ticket.site, "text-[color:var(--ink-2)]"),
      textCell(ticket.anf, "text-[color:var(--ink-4)]"),
      textCell(ticket.bucket, "text-[color:var(--ink-4)]", [ticket.bucket, ticket.cm].filter(Boolean).join(" · ")),
      textCell(ticket.failureType, "text-[color:var(--ink-2)]"),
      textCell(ticket.status, "hidden text-[color:var(--ink-4)] lg:table-cell"),
      textCell(priority, `font-semibold ${BACKLOG_PRIORITY_TONES[priority] || "text-[color:var(--ink-3)]"}`),
      textCell(ticket.source === "Não agendadas" ? "Não agend." : ticket.source, "hidden text-[color:var(--ink-4)] lg:table-cell", ticket.source),
      textCell(ticket.createdAt.replace(/^(\d{1,2}\/\d{1,2})\/\d{2,4}\s+(\d{1,2}:\d{2}).*$/, "$1 $2"), "tabular hidden text-[color:var(--ink-4)] md:table-cell", ticket.createdAt),
      textCell(ticket.days === null ? "" : formatStaleTime(ticket.days), "tabular text-right font-semibold text-[color:var(--ink)]", ""),
      textCell(ticket.aging || "Sem data", `font-semibold sm:pr-5 ${BACKLOG_AGING_TONES[ticket.aging] || "text-[color:var(--muted)]"}`)
    );
    return row;
  }));
}

// Último quadro Falhas desenhado na tela (linhas, total e descrição), para o "Copiar parcial".
let lastAgingFailures = null;

// Desenha o quadro "Falhas" (todas as linhas, sem a rolagem da tela) num canvas, para colar no report.
function renderAgingFailuresImage({ rows, total, description }) {
  const colors = readThemeColors(["surface", "sunken", "line", "line-soft", "ink", "ink-2", "muted", "green-solid"]);
  const font = getComputedStyle(document.body).fontFamily;
  const fmt = (value) => value.toLocaleString("pt-BR");
  const width = 640;
  const nameWidth = 230;
  const countX = width - 22;
  const barX = 22 + nameWidth;
  const barMax = countX - 70 - barX;
  const headerHeight = 84;
  const columnHeaderHeight = 34;
  const rowHeight = 32;
  const allRows = [...rows.map(([failure, count]) => ({ failure, count })), { failure: "Total Geral", count: total, isTotal: true }];
  const height = headerHeight + columnHeaderHeight + allRows.length * rowHeight + 1;
  const scale = Math.max(2, window.devicePixelRatio || 1);
  const canvas = document.createElement("canvas");
  canvas.width = width * scale;
  canvas.height = height * scale;
  const context = canvas.getContext("2d");
  context.scale(scale, scale);
  context.fillStyle = colors.surface;
  context.fillRect(0, 0, width, height);

  const now = new Date();
  context.textBaseline = "alphabetic";
  context.textAlign = "left";
  context.fillStyle = colors.ink;
  context.font = `600 17px ${font}`;
  context.fillText("Falhas", 22, 36);
  context.fillStyle = colors.muted;
  context.font = `12px ${font}`;
  context.fillText(`${now.toLocaleDateString("pt-BR")} ${now.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}`, 22, 56);
  context.fillText(description.replace(/ \(coluna Tipo da Falha\), da maior contagem para a menor\.$/, "."), 22, 72);

  let y = headerHeight;
  context.fillStyle = colors.sunken;
  context.fillRect(0, y, width, columnHeaderHeight);
  context.fillStyle = colors.muted;
  context.font = `600 11px ${font}`;
  context.fillText("FALHAS", 22, y + 22);
  context.textAlign = "right";
  context.fillText("CONTAGEM DE NÚMERO", countX, y + 22);
  y += columnHeaderHeight;

  const max = rows[0]?.[1] || 1;
  const fitText = (text, maxWidth) => {
    if (context.measureText(text).width <= maxWidth) return text;
    let cut = text;
    while (cut.length && context.measureText(`${cut}…`).width > maxWidth) cut = cut.slice(0, -1);
    return `${cut}…`;
  };
  for (const row of allRows) {
    if (row.isTotal) {
      context.fillStyle = colors.sunken;
      context.fillRect(0, y, width, rowHeight);
      context.fillStyle = colors.line;
    } else {
      context.fillStyle = colors["line-soft"];
    }
    context.fillRect(0, y, width, 1);
    const baseline = y + 21;
    context.textAlign = "left";
    context.fillStyle = row.isTotal ? colors.ink : row.failure === AGING_NO_FAILURE ? colors.muted : colors["ink-2"];
    context.font = `${row.isTotal ? "600 " : ""}13px ${font}`;
    context.fillText(fitText(row.failure, nameWidth - 12), 22, baseline);
    if (!row.isTotal) {
      context.globalAlpha = 0.7;
      context.fillStyle = colors["green-solid"];
      context.fillRect(barX, y + 12, Math.max(barMax * 0.02, Math.round((row.count / max) * barMax)), 8);
      context.globalAlpha = 1;
    }
    context.textAlign = "right";
    context.fillStyle = colors.ink;
    context.font = `600 13px ${font}`;
    context.fillText(fmt(row.count), countX, baseline);
    y += rowHeight;
  }
  context.strokeStyle = colors.line;
  context.strokeRect(0.5, 0.5, width - 1, height - 1);
  return new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("Falha ao gerar imagem"))), "image/png"));
}

async function copyAgingFailuresImage() {
  if (!lastAgingFailures?.rows.length) {
    showFeedback("Não há falhas na lista para copiar.", "warning");
    return;
  }
  const imagePromise = renderAgingFailuresImage(lastAgingFailures);
  try {
    if (!navigator.clipboard?.write || typeof ClipboardItem === "undefined") throw new Error("Clipboard indisponível");
    await navigator.clipboard.write([new ClipboardItem({ "image/png": imagePromise })]);
    showFeedback("Parcial de falhas copiado como imagem.", "ok");
  } catch {
    try {
      downloadBlob(await imagePromise, IS_B2B_PAGE ? "falhas-b2b.png" : "falhas-backlog.png");
      showFeedback("O navegador não permite copiar a imagem; o quadro de falhas foi baixado como PNG.", "ok");
    } catch {
      showFeedback("Não foi possível gerar a imagem do quadro de falhas.");
    }
  }
}

// Quadro "Falhas" (botão Falhas): as TSKs da lista, com os mesmos filtros, por tipo de falha.
function renderAgingFailures(tickets, scope, make, fmt) {
  document.getElementById("aging-failures-button").setAttribute("aria-pressed", String(agingShowFailures));
  document.getElementById("aging-failures-panel").classList.toggle("hidden", !agingShowFailures);
  if (!agingShowFailures) return;
  const rows = agingFailureRows(tickets);
  const what = agingStaleOnly ? "TSKs paradas há mais de 1 dia" : "TSKs do backlog";
  const description = `${fmt(tickets.length)} ${what}${scope ? ` ${scope}` : ""} por tipo de falha (coluna Tipo da Falha), da maior contagem para a menor.`;
  document.getElementById("aging-failures-description").textContent = description;
  lastAgingFailures = { rows, total: tickets.length, description };
  const body = document.getElementById("aging-failures-rows");
  const foot = document.getElementById("aging-failures-foot");
  if (!rows.length) {
    const row = make("tr");
    const cell = make("td", "px-5 py-6 text-center text-sm text-[color:var(--muted)]", "Nenhuma TSK na lista.");
    cell.colSpan = 3;
    row.append(cell);
    body.replaceChildren(row);
    foot.replaceChildren();
    return;
  }
  const max = rows[0][1] || 1;
  body.replaceChildren(...rows.map(([failure, count]) => {
    const row = make("tr", "hover:bg-[color:var(--hover)]");
    const name = make("td", `truncate px-3 py-2 sm:pl-5 ${failure === AGING_NO_FAILURE ? "text-[color:var(--muted)]" : "text-[color:var(--ink-2)]"}`, failure);
    name.title = failure;
    const barCell = make("td", "px-3 py-2");
    const bar = make("div", "h-2 rounded-sm bg-[color:var(--green-solid)] opacity-70");
    bar.style.width = `${Math.max(2, Math.round((count / max) * 100))}%`;
    barCell.append(bar);
    row.append(name, barCell, make("td", "tabular px-3 py-2 text-right font-semibold text-[color:var(--ink)] sm:pr-5", fmt(count)));
    return row;
  }));
  const total = make("tr");
  const label = make("th", "px-3 py-2.5 text-[color:var(--ink)] sm:pl-5", "Total Geral");
  label.scope = "row";
  total.append(label, make("td", ""), make("td", "tabular px-3 py-2.5 text-right text-[color:var(--ink)] sm:pr-5", fmt(tickets.length)));
  foot.replaceChildren(total);
}

// TSKs que as exportações do aging levam: as da lista na tela (mesmos filtros e ordem).
function agingExportData() {
  if (!currentAnalysis) return null;
  if (!window.XLSX?.utils?.book_new || !window.XLSX?.utils?.aoa_to_sheet || !window.XLSX?.writeFile) {
    showFeedback("Não foi possível criar a planilha Excel. Verifique sua conexão e recarregue a página.");
    return null;
  }
  const aging = buildBacklogAging(currentAnalysis);
  if (!aging.tickets.length) {
    showFeedback("Não há chamados em backlog neste grupo para exportar.", "warning");
    return null;
  }
  const listed = (agingStaleOnly ? aging.stale : aging.sorted)
    .filter((ticket) => !currentAgingAnfs.size || currentAgingAnfs.has(ticket.anf));
  return { aging, listed };
}

// Aba "Falhas": contagem das TSKs por tipo de falha (coluna "Tipo da Falha"), no formato da
// dinâmica usada no report: maior contagem primeiro e "Total Geral" no fim.
function agingFailureSheet(tickets) {
  const failureRows = agingFailureRows(tickets);
  const sheet = XLSX.utils.aoa_to_sheet([
    ["Falhas", "Contagem de Número"],
    ...failureRows,
    ["Total Geral", tickets.length]
  ]);
  sheet["!cols"] = [{ wch: 30 }, { wch: 20 }];
  sheet["!autofilter"] = { ref: `A1:B${failureRows.length + 1}` };
  return sheet;
}

// Aba com a lista de TSKs do aging (uma linha por TSK).
function agingTicketsSheet(tickets) {
  const sheet = XLSX.utils.aoa_to_sheet([
    ["TSK", "NE ID", "ANF", "Planilha", "Grupo", "Bucket", "CM", "Tipo da falha", "Status", "Prioridade", "Criação do NTT", "Parada há", "Dias", "Aging", "Grupo criador"],
    ...tickets.map((ticket) => [
      ticket.tsk,
      ticket.site,
      ticket.anf,
      ticket.source,
      ticket.group === "technician" ? "Fila técnica" : "Centralizado",
      ticket.bucket,
      ticket.cm,
      ticket.failureType,
      ticket.status,
      ticket.priority.toUpperCase(),
      ticket.createdAt,
      ticket.days === null ? "" : formatStaleTime(ticket.days),
      ticket.days === null ? "" : Math.round(ticket.days * 10) / 10,
      ticket.aging || "Sem data",
      ticket.creatorGroup || ""
    ])
  ]);
  sheet["!cols"] = [16, 18, 8, 14, 14, 40, 24, 26, 14, 10, 20, 12, 8, 16, 34].map((wch) => ({ wch }));
  sheet["!autofilter"] = { ref: `A1:O${tickets.length + 1}` };
  return sheet;
}

// Parte do nome do arquivo com o grupo e os filtros da tela.
function agingExportSuffix() {
  const groupSuffix = { all: "todas", technician: "fila-tecnica", commandCenter: "centralizado" }[currentAgingGroup];
  const anfSuffix = currentAgingAnfs.size === 1 ? `-${normalizeText([...currentAgingAnfs][0]).replace(/\s+/g, "-")}`
    : currentAgingAnfs.size > 1 ? `-${currentAgingAnfs.size}-anfs` : "";
  const listSuffix = `${agingStaleOnly ? "-mais-de-1-dia" : ""}${currentAgingPriorities.size ? `-${BACKLOG_PRIORITIES.filter((priority) => currentAgingPriorities.has(priority)).map((priority) => normalizeText(priority).replace(/\s+/g, "-")).join("-")}` : ""}${agingHide2G ? "-sem-2g" : ""}`;
  return `${groupSuffix}${anfSuffix}${listSuffix}-${new Date().toISOString().slice(0, 10)}`;
}

// Planilha do aging (grupo selecionado): aba "Aging por ANF", aba "Falhas" e aba com a lista exibida
// (todo o backlog ou só as paradas há mais de 1 dia, conforme o botão).
function exportBacklogAging() {
  const data = agingExportData();
  if (!data) return;
  const { aging } = data;
  const stale = sortAgingList(data.listed);
  const workbook = XLSX.utils.book_new();
  const columns = agingColumns();
  const pivotSheet = XLSX.utils.aoa_to_sheet([
    ["ANF", ...columns, "Total"],
    ...aging.rows.map(([anf, counts]) => [anf, ...columns.map((label) => counts[label]), counts.total]),
    ["Total", ...columns.map((label) => aging.total[label]), aging.total.total]
  ]);
  pivotSheet["!cols"] = [22, ...columns.map(() => 14), 10].map((wch) => ({ wch }));
  XLSX.utils.book_append_sheet(workbook, pivotSheet, "Aging por ANF");
  XLSX.utils.book_append_sheet(workbook, agingFailureSheet(stale), "Falhas");
  XLSX.utils.book_append_sheet(workbook, agingTicketsSheet(stale), agingStaleOnly ? "Mais de 1 dia" : "Backlog");
  XLSX.writeFile(workbook, `aging-${IS_B2B_PAGE ? "b2b" : "backlog"}-${agingExportSuffix()}.xlsx`);
  showFeedback(`Aging exportado: ${stale.length.toLocaleString("pt-BR")} TSKs ${agingStaleOnly ? "paradas há mais de 1 dia" : "em backlog"}.`, "ok");
}

// Botão "Exportar falhas" (quadro Falhas): a dinâmica por tipo de falha e as TSKs da lista,
// agrupadas pelo tipo na mesma ordem da dinâmica (dentro do tipo, a mais antiga primeiro).
function exportAgingFailures() {
  const data = agingExportData();
  if (!data) return;
  const tickets = sortAgingList(data.listed, "failure");
  if (!tickets.length) {
    showFeedback("Não há TSKs na lista para exportar.", "warning");
    return;
  }
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, agingFailureSheet(tickets), "Falhas");
  XLSX.utils.book_append_sheet(workbook, agingTicketsSheet(tickets), "TSKs");
  XLSX.writeFile(workbook, `falhas-${IS_B2B_PAGE ? "b2b" : "backlog"}-${agingExportSuffix()}.xlsx`);
  showFeedback(`Falhas exportadas: ${tickets.length.toLocaleString("pt-BR")} TSKs ${agingStaleOnly ? "paradas há mais de 1 dia" : "em backlog"}.`, "ok");
}

// Cores do tema claro (as imagens copiadas saem sempre no tema claro).
function readThemeColors(names) {
  const probe = document.createElement("div");
  probe.dataset.theme = "light";
  probe.hidden = true;
  document.body.append(probe);
  const style = getComputedStyle(probe);
  const colors = Object.fromEntries(names.map((name) => [name, style.getPropertyValue(`--${name}`).trim()]));
  probe.remove();
  return colors;
}

function downloadBlob(blob, fileName) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = fileName;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

function clearAnalysis() {
  for (const slot of Object.values(slots)) clearSlot(slot, true);
  currentAnalysis = null;
  technicianQueueOnly = false;
  technicianSortOrder = "count";
  bucketViewStatus = STATUS_VALUES.completed;
  cmGroup = "technician";
  currentAgingGroup = "all";
  currentAgingAnfs = new Set();
  agingStaleOnly = false;
  currentAgingPriorities = new Set();
  if (IS_FILA_PAGE) {
    results.classList.add("hidden");
    clearButton.classList.add("hidden");
    clearButton.classList.remove("inline-flex");
    hideFeedback();
    return;
  }
  document.getElementById("technician-sort").value = technicianSortOrder;
  results.classList.add("hidden");
  clearButton.classList.add("hidden");
  clearButton.classList.remove("inline-flex");
  hideFeedback();
  // Campos manuais desativados no HTML:
  // document.getElementById("entrants-input").value = "";
  // document.getElementById("backlog-input").value = "";
  for (const priority of ["P1", "P2", "P3", "P4", "P5"]) {
    document.getElementById(`priority-${priority.toLowerCase()}`).textContent = "0";
  }
}

for (const slot of Object.values(slots)) {
  slot.input.addEventListener("change", (event) => loadFile(slot, event.target.files[0]));
  slot.picker.addEventListener("change", analyzeSelectedSheet);
  slot.zone.addEventListener("click", () => slot.input.click());
  slot.zone.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      slot.input.click();
    }
  });
  slot.zone.addEventListener("dragover", (event) => {
    event.preventDefault();
    slot.zone.classList.add("is-dragging");
  });
  slot.zone.addEventListener("dragleave", () => slot.zone.classList.remove("is-dragging"));
  slot.zone.addEventListener("drop", (event) => {
    event.preventDefault();
    slot.zone.classList.remove("is-dragging");
    loadFile(slot, event.dataTransfer.files[0]);
  });
}
document.getElementById("technician-filter-button")?.addEventListener("click", () => {
  if (!currentAnalysis) return;
  technicianQueueOnly = !technicianQueueOnly;
  renderBucketViews(currentAnalysis);
});
for (const [buttonId, status] of [
  ["completed-view-button", STATUS_VALUES.completed],
  ["pending-view-button", STATUS_VALUES.pending]
]) {
  // Só existem na página do Backlog; no Report de fila, sem o ?. o script parava aqui e os
  // botões do aging (Falhas, Sem 2G, Copiar report...) ficavam sem ação.
  document.getElementById(buttonId)?.addEventListener("click", () => {
    if (!currentAnalysis) return;
    bucketViewStatus = status;
    technicianQueueOnly = false;
    renderBucketViews(currentAnalysis);
    document.getElementById("bucket-title").scrollIntoView({ behavior: "smooth", block: "start" });
  });
}
document.getElementById("technician-sort")?.addEventListener("change", (event) => {
  technicianSortOrder = event.target.value;
  if (currentAnalysis && technicianQueueOnly) renderBucketViews(currentAnalysis);
});
document.querySelectorAll(".cm-group-button").forEach((button) => {
  button.addEventListener("click", () => {
    cmGroup = button.dataset.cmGroup;
    if (currentAnalysis) renderTechnicianCmSummary(currentAnalysis);
  });
});
for (const button of document.querySelectorAll("[data-aging-group]")) {
  button.addEventListener("click", () => {
    currentAgingGroup = button.dataset.agingGroup;
    if (currentAnalysis) renderBacklogAging(currentAnalysis);
  });
}
// "Sem 2G": usa a coluna "Tipo de NE"; sem ela, pede a base do Genesis (guardada para as próximas vezes).
const genesisBaseInput = document.getElementById("aging-genesis-input");
async function useGenesisBase(file, fromShared = false) {
  if (!window.XLSX) {
    showFeedback("Não foi possível carregar o leitor de planilhas. Verifique sua conexão e recarregue a página.");
    return false;
  }
  try {
    genesisBase = await readGenesisBase(file);
    if (!fromShared) saveSharedFile(file, GENESIS_BASE_KEY);
    return true;
  } catch (error) {
    genesisBase = null;
    if (!fromShared) showFeedback(`Base do Genesis inválida. ${error.message || ""}`.trim());
    return false;
  }
}
document.getElementById("aging-hide-2g-button")?.addEventListener("click", () => {
  if (agingHide2G) {
    agingHide2G = false;
  } else if (genesisBase || currentAnalysis?.backlogTickets.some((ticket) => ticket.neType)) {
    // Com a coluna "Tipo de NE" na planilha, o Genesis só completa as TSKs sem tipo.
    agingHide2G = true;
  } else {
    genesisBaseInput?.click();
    return;
  }
  if (currentAnalysis) renderBacklogAging(currentAnalysis);
});
genesisBaseInput?.addEventListener("change", async () => {
  const file = genesisBaseInput.files?.[0];
  genesisBaseInput.value = "";
  if (!file) return;
  if (await useGenesisBase(file)) {
    agingHide2G = true;
    if (currentAnalysis) renderBacklogAging(currentAnalysis);
  }
});
if (genesisBaseInput) {
  loadSharedFile(GENESIS_BASE_KEY).then((storedGenesis) => {
    if (storedGenesis && !genesisBase) useGenesisBase(storedGenesis, true);
  });
}
document.getElementById("aging-stale-only-button")?.addEventListener("click", () => {
  agingStaleOnly = !agingStaleOnly;
  if (currentAnalysis) renderBacklogAging(currentAnalysis);
});
// Prioridade: cada botão liga ou desliga a sua; com nenhuma ligada, valem todas.
for (const button of document.querySelectorAll("[data-aging-priority]")) {
  button.addEventListener("click", () => {
    const priority = button.dataset.agingPriority;
    if (currentAgingPriorities.has(priority)) currentAgingPriorities.delete(priority);
    else currentAgingPriorities.add(priority);
    if (currentAnalysis) renderBacklogAging(currentAnalysis);
  });
}
document.getElementById("aging-failures-button")?.addEventListener("click", () => {
  agingShowFailures = !agingShowFailures;
  if (currentAnalysis) renderBacklogAging(currentAnalysis);
});
document.getElementById("aging-sort")?.addEventListener("change", (event) => {
  currentAgingSort = ["cm", "failure"].includes(event.target.value) ? event.target.value : "days";
  if (currentAnalysis) renderBacklogAging(currentAnalysis);
});
document.getElementById("aging-anf-filter")?.addEventListener("change", (event) => {
  if (event.target.value === "__multi__") return;
  currentAgingAnfs = new Set(event.target.value ? [event.target.value] : []);
  if (currentAnalysis) renderBacklogAging(currentAnalysis);
});
// Clique numa ANF do quadro de aging: mostra só ela na lista (clicar de novo volta a todas).
// Ctrl/Cmd + clique junta ou tira a ANF da seleção.
function selectAgingAnf(anf, additive) {
  if (additive) {
    if (currentAgingAnfs.has(anf)) currentAgingAnfs.delete(anf);
    else currentAgingAnfs.add(anf);
  } else {
    currentAgingAnfs = currentAgingAnfs.size === 1 && currentAgingAnfs.has(anf) ? new Set() : new Set([anf]);
  }
  if (!currentAnalysis) return;
  renderBacklogAging(currentAnalysis);
  document.querySelector(`#aging-pivot-rows [data-aging-anf="${CSS.escape(anf)}"]`)?.focus({ preventScroll: true });
}
const agingPivotRows = document.getElementById("aging-pivot-rows");
agingPivotRows?.addEventListener("click", (event) => {
  const row = event.target.closest("[data-aging-anf]");
  if (!row || Date.now() - agingContextToggleAt < 600) return;
  selectAgingAnf(row.dataset.agingAnf, event.ctrlKey || event.metaKey);
});
agingPivotRows?.addEventListener("contextmenu", (event) => {
  const row = event.target.closest("[data-aging-anf]");
  if (!row || !event.ctrlKey) return;
  event.preventDefault();
  agingContextToggleAt = Date.now();
  selectAgingAnf(row.dataset.agingAnf, true);
});
agingPivotRows?.addEventListener("keydown", (event) => {
  const row = event.target.closest("[data-aging-anf]");
  if (!row || (event.key !== "Enter" && event.key !== " ")) return;
  event.preventDefault();
  selectAgingAnf(row.dataset.agingAnf, event.ctrlKey || event.metaKey);
});
document.getElementById("export-aging-button")?.addEventListener("click", exportBacklogAging);
document.getElementById("export-aging-failures-button")?.addEventListener("click", exportAgingFailures);
document.getElementById("copy-aging-failures-button")?.addEventListener("click", copyAgingFailuresImage);
document.getElementById("copy-aging-report-button")?.addEventListener("click", copyBacklogAgingImage);
document.getElementById("copy-summary-button")?.addEventListener("click", copyBacklogSummary);
// Consulta já ao abrir: o pedido de acesso à rede local aparece agora, e não no meio da cópia.
if (!IS_FILA_PAGE) fetchGenesisNeDownCount();
document.getElementById("copy-group-chart-button")?.addEventListener("click", copyGroupChart);
document.getElementById("export-technicians-button")?.addEventListener("click", exportTechniciansByRegion);
clearButton.addEventListener("click", () => clearAnalysis());
// Planilhas guardadas na sessão: a ONLINE pode vir da Análise de técnicos.
for (const slot of Object.values(slots)) {
  // Assíncrono (IndexedDB): se o usuário já anexou outra planilha nesse meio-tempo, ela vale.
  loadSharedFile(SOURCES[slot.key].storageKey).then((storedFile) => {
    if (storedFile && !slot.workbook && !slot.fileName) loadFile(slot, storedFile, true);
  });
}
